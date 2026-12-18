import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { heartbeat, observeReconnect, wakeChannel } from '../agent/monitor.mjs';
import { mkdtemp, readFile, readdir, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createResourceLimit, nextDelay, pollForever } from '../agent/polling.mjs';
import { failureSummary } from '../agent/transport.mjs';
import { progressChannel, reportResult } from '../agent/jobs.mjs';
import { setup } from './queue-fixture.mjs';
import { execute } from '../worker/commands.mjs';
import project from '../agent/project.json' with { type: 'json' };

test('concurrent watchdog reads only observe complete heartbeat snapshots', async context => {
  const directory = await mkdtemp(join(process.cwd(), 'test-heartbeat-'));
  const file = join(directory, 'status.json');
  context.after(async () => {
    await unlink(file);
    await rmdir(directory);
  });
  await heartbeat({ busy:false, activeJobIds:[] }, directory);
  const sample = async () => {
    const status = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(status.busy, status.activeJobIds.length > 0);
    assert(Number.isSafeInteger(status.at));
  };
  for (let index = 0; index < 40; index++) {
    const busy = index % 2 === 1;
    await Promise.all([heartbeat({ busy, activeJobIds:busy ? [crypto.randomUUID()] : [] }, directory), sample()]);
  }
  await heartbeat({ busy:true, activeJobIds:['last'] }, directory);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).activeJobIds, ['last']);
  assert.deepEqual(await readdir(directory), ['status.json']);
});

function simulatedChannel(context) {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const sockets = [];
  let manual = false;
  const channel = wakeChannel('https://example.invalid', {}, {
    random: () => 1,
    reconnect() {
      if (!manual) throw Error('No flag');
      manual = false;
    },
    open() {
      const socket = Object.assign(new EventEmitter(), {
        readyState: 1, frames: [],
        send(frame) { this.frames.push(JSON.parse(frame)); },
        terminate() { this.readyState = 3; },
      });
      sockets.push(socket);
      return socket;
    },
  });
  return { channel, sockets, reconnect() { manual = true; } };
}

test('socket timeout releases all requests, applies backoff and ignores retired callbacks', async context => {
  const { channel, sockets } = simulatedChannel(context);
  await channel.connect();
  const pending = [channel.request('/agent/poll', {}), channel.request('/agent/finish', {})];
  context.mock.timers.tick(4000);
  assert.deepEqual(await Promise.all(pending), [null, null]);
  assert.equal(channel.online(), false);
  context.mock.timers.tick(4999);
  await channel.connect();
  assert.equal(sockets.length, 1);
  context.mock.timers.tick(1);
  await channel.connect();
  const second = sockets[1];
  second.emit('open');
  sockets[0].emit('close');
  assert.equal(channel.online(), true);
  second.emit('error', Error('dropped'));
  context.mock.timers.tick(9999);
  await channel.connect();
  assert.equal(sockets.length, 2);
  context.mock.timers.tick(1);
  await channel.connect();
  assert.equal(sockets.length, 3);
});

test('manual reconnect immediately replaces socket and matches out-of-order results', async context => {
  const { channel, sockets, reconnect } = simulatedChannel(context);
  await channel.connect();
  const old = channel.request('/agent/poll', {});
  reconnect();
  await channel.connect();
  assert.equal(await old, null);
  const current = sockets[1];
  const poll = channel.request('/agent/poll', {});
  const finish = channel.request('/agent/finish', {});
  sockets[0].emit('close');
  const [first, second] = current.frames;
  sockets[0].emit('message', JSON.stringify({ seq:first.seq, response:{ job:'stale' } }));
  current.emit('message', JSON.stringify({ seq:second.seq, response:{ ok:true } }));
  current.emit('message', JSON.stringify({ seq:first.seq, response:{ job:null } }));
  assert.deepEqual(await Promise.all([poll, finish]), [{ job:null }, { ok:true }]);
  assert.equal(await channel.request('/agent/progress', {}), null);
  assert.equal(await channel.request('/agent/finish', { text:'x'.repeat(950000) }), null);
  assert.equal(current.frames.length, 2);
  context.mock.timers.tick(5000);
  assert.equal(channel.online(), true);
  current.send = (frame, callback) => callback(Error('write failed'));
  assert.equal(await channel.request('/agent/poll', {}), null);
  assert.equal(channel.online(), false);
});

test('wake bursts coalesce and failure jitter remains bounded', async context => {
  const { channel } = simulatedChannel(context);
  for (let index = 0; index < 1000; index++) channel.wake();
  await channel.wait(5000);
  let settled = false;
  const waiting = channel.wait(5000).then(() => { settled = true; });
  context.mock.timers.tick(4999);
  await Promise.resolve();
  assert.equal(settled, false);
  context.mock.timers.tick(1);
  await waiting;
  for (let failures = 2; failures < 100; failures++) {
    const low = nextDelay(project.timing, failures, '', () => 0);
    const high = nextDelay(project.timing, failures, '', () => 1);
    assert(low >= 0.8 * high && low < high && high <= project.timing.backoffMaxMs);
  }
});

test('progress burst retains only latest bounded preview, drops stale updates after close', async () => {
  const calls = [];
  let release;
  const progress = progressChannel((path, payload) => {
    calls.push([path, payload]);
    return new Promise(resolve => { release = resolve; });
  }, 'job');
  for (let index = 0; index < 10000; index++) progress.update({ message:'x'.repeat(2050) + index });
  assert.equal(calls.length, 1);
  release();
  await Promise.resolve();
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1].preview.length, 2048);
  assert(calls[1][1].preview.endsWith('9999'));
  progress.update({ message:'obsolete' });
  progress.close();
  release();
  await Promise.resolve();
  assert.equal(calls.length, 2);
});

test('lost finish acknowledgement retries identical payload once, never changes first result', async () => {
  const { h: hub } = setup();
  await hub.poll('ar', false);
  const id = await hub.queue('ar', 'git_version', {});
  await hub.poll('ar', false);
  const payload = { id, result:{ content:[{ text:'ok' }] }, executionMs:10 };
  let calls = 0;
  await reportResult(async (path, body) => {
    assert.equal(path, '/agent/finish');
    assert.equal(body, payload);
    const ok = await hub.finish('ar', id, body.result, body.executionMs);
    if (++calls === 1) throw Error('lost ack');
    return { ok };
  }, payload, ms => assert.equal(ms, 1200));
  assert.equal(calls, 2);
  assert.deepEqual(hub.result(id), payload.result);
  for (const status of [403, 413, 429, 503, 0]) {
    let attempts = 0;
    await assert.rejects(reportResult(async () => {
      attempts++;
      if (status) throw Object.assign(Error('private'), { status });
      return { ok:false };
    }, payload, () => {}));
    assert.equal(attempts, [429, 503].includes(status) ? 5 : 1);
  }
  assert.equal(failureSummary(Object.assign(Error('private'), { code:'\nprivate', status:403 })), 'code=unknown status=HTTP 403');
});

test('transient delivery failure recovers after two lost attempts with the same result', async () => {
  const payload = { id:crypto.randomUUID(), result:{content:[]} };
  const delays = [];
  await reportResult(async (path, value) => {
    assert.equal(path, '/agent/finish');
    assert.equal(value, payload);
    if (delays.length < 2) throw Error('offline');
    return {ok:true};
  }, payload, delay => delays.push(delay));
  assert.deepEqual(delays, [1200,2400]);
});

test('completion between wait timeout and status lookup wins the timeout race', async () => {
  const { h:hub } = setup();
  await hub.poll('ar', false);
  const result = {content:[{type:'text', text:'finished'}]};
  hub.waitResult = async id => {
    await hub.poll('ar', false);
    await hub.finish('ar', id, result);
    return null;
  };
  const env = { HUB:{ idFromName:name => name, get:() => hub } };
  assert.deepEqual(await execute(env, 'git_version', {device:'ar'}), result);
});

test('synchronous Worker calls report cancellation and expiry with original IDs', async context => {
  context.mock.timers.enable({ apis:['Date','setTimeout'], now:Date.now() });
  const { h: hub } = setup();
  const env = { HUB:{ idFromName:name => name, get:() => hub } };
  for (const state of ['cancelled', 'expired']) {
    await hub.poll('ar', false);
    const waiting = execute(env, 'git_version', { device:'ar' });
    await new Promise(resolve => setImmediate(resolve));
    const id = (await hub.list())[0].pending_job.id;
    const rejected = assert.rejects(waiting, new RegExp(`${state} before execution.*${id}`));
    if (state === 'cancelled') await hub.cancel(id);
    else context.mock.timers.tick(project.timing.queuedMs);
    await rejected;
    assert.equal(hub.status(id).state, state);
    assert.equal(await hub.poll('ar', false), null);
  }
});

test('lost WebSocket poll response cannot replay the claim through HTTP fallback', async context => {
  const { channel, sockets } = simulatedChannel(context);
  await channel.connect();
  const { h: hub } = setup();
  const body = { capacity:4, busy:false, activeJobId:null, activeJobIds:[], jobSession:crypto.randomUUID() };
  await hub.poll('ar', false, 1, body);
  const id = await hub.queue('ar', 'git_version', {});
  const pending = channel.request('/agent/poll', body);
  const frame = sockets[0].frames[0];
  hub.ctx.getTags = () => ['ar'];
  let sent;
  await hub.webSocketMessage({ send(data) { sent = JSON.parse(data); } }, JSON.stringify(frame));
  assert.equal(sent.response.job.id, id);
  context.mock.timers.tick(4000);
  assert.equal(await pending, null);
  assert.equal(await hub.poll('ar', false, 1, body), null);
  assert.equal(hub.status(id).state, 'claimed');
  context.mock.timers.tick(10000);
  assert.equal(await hub.poll('ar', false, 1, body), null);
  assert.equal(hub.status(id).state, 'uncertain');
});

test('lost socket claim prompts a fresh report before the next parallel job expires', async context => {
  const { channel, sockets } = simulatedChannel(context);
  context.mock.method(console, 'log', () => {});
  const { h:hub, db } = setup();
  const started = Date.now();
  const seen = [];
  const stop = Error('stop');
  let ids, lost, attempts = 0;
  const events = { ...channel, async wait(ms) {
    if (seen.length === 2 || ++attempts > 8) throw stop;
    let ready = false;
    const waiting = channel.wait(ms).then(()=>{ready=true;});
    await Promise.resolve();
    if (!ready) context.mock.timers.tick(ms);
    await waiting;
  } };
  await assert.rejects(pollForever({device:'ar',events,timing:project.timing,readPause:()=>false,publish(){},
    run(job){seen.push(job.id);return new Promise(()=>{});},
    async post(path, info) {
      const send = () => hub.poll('ar', info.busy, info.admin, info);
      if (!ids) {
        await hub.poll('ar',false,info.admin,{...info,pollSequence:undefined});
        ids = await Promise.all(Array.from({length:3},()=>hub.queue('ar','git_version',{})));
      }
      if (info.pollSequence===2) {
        const pending=channel.request(path,info);
        lost=await send();
        assert.equal(sockets[0].frames[0].body.pollSequence,2);
        context.mock.timers.tick(4000);
        assert.equal(await pending,null);
      }
      return {job:await send()};
    },
  }),stop);
  assert.equal(Date.now()-started,14000);
  assert.equal(lost.id,ids[1]);
  assert.deepEqual(seen,[ids[0],ids[2]]);
  assert.equal(hub.status(lost.id).state,'uncertain');
  db.close();
});

test('poll samples occupancy after asynchronous checks and never logs raw network errors', async context => {
  const log = context.mock.method(console, 'log', () => {});
  const reports = [];
  const stop = Error('stop');
  let release;
  const events = {
    async connect() {
      if (reports.length === 1) { release(); await new Promise(resolve => setImmediate(resolve)); }
    },
    online: () => false,
    wait() { if (reports.length === 3) throw stop; },
  };
  await assert.rejects(pollForever({ device:'test', timing:project.timing, events,
    readPause: () => false, publish() {},
    run: () => new Promise(resolve => { release = resolve; }),
    async post(path, body) {
      reports.push(body);
      if (reports.length === 3) throw Error('private');
      return { job:reports.length === 1 ? { id:crypto.randomUUID(), parallel:true } : null };
    },
  }), stop);
  assert.deepEqual(reports[1].activeJobIds, []);
  assert(!JSON.stringify(log.mock.calls.map(call => call.arguments)).includes('private'));
});

test('heartbeat retains a redacted DNS failure after the next HTTPS poll recovers', async context => {
  const reports = [], states = [], waits = [];
  const stop = Error('stop');
  context.mock.method(console, 'log', () => {});
  const events = {
    connect() {}, online:() => false,
    wait(ms) { waits.push(ms); if (waits.length === 2) throw stop; },
  };
  await assert.rejects(pollForever({ device:'ar', timing:project.timing, events, readPause:() => false,
    publish(state) { states.push(state); }, run() {},
    async post(path, info) {
      reports.push(info);
      if (reports.length === 1) throw Object.assign(Error('private resolver detail'), { code:'EAI_AGAIN' });
      return { job:null };
    },
  }), stop);
  assert.equal(states[0].online, false);
  assert.equal(states[0].lastFailure.phase, 'dns');
  assert.equal(states[0].lastFailure.code, 'EAI_AGAIN');
  assert.equal(states[0].pollWaitMs, 5000);
  assert.equal(states[1].online, true);
  assert.equal(states[1].failedPolls, 0);
  assert.deepEqual(states[1].lastFailure, states[0].lastFailure);
  assert.equal(states[1].pollWaitMs, project.timing.pollMs);
  assert.equal(waits.length, 2);
  assert(!JSON.stringify(states).includes('private resolver detail'));
  assert(['direct','environment'].includes(states[1].transport.https.mode));
});

test('queue hints avoid empty probes and drain four parallel slots without a poll delay', async context => {
  context.mock.method(console, 'log', () => {});
  for (const count of [1, 2, 3, 4]) {
    const { h: hub } = setup();
    const active = [];
    let wakes = 0, polls = 0;
    const stop = Error('stop');
    const events = { connect() {}, online:() => true, wake() { wakes++; },
      wait() { if (wakes < polls) throw stop; } };
    await assert.rejects(pollForever({ device:'ar', timing:project.timing, events,
      readPause:() => false, publish() {},
      run(job) { active.push(job.id); return new Promise(() => {}); },
      async post(path, info) {
        if (++polls === 1) {
          await hub.poll('ar', false, info.admin, { ...info, pollSequence:undefined });
          for (let index = 0; index < count; index++) await hub.queue('ar', 'git_version', {});
        }
        return { job:await hub.poll('ar', info.busy, info.admin, info) };
      },
    }), stop);
    assert.equal(active.length, count);
    assert.equal(new Set(active).size, count);
    assert.equal(polls, count);
    assert.equal(wakes, count - 1);
  }
});

test("Прежний Worker получает совместимый отчёт, агент соблюдает локальный лимит", async t => {
  t.mock.method(console, "log", () => {});
  for (const maximum of [1,2,3,4,5,20]) {
    let posts = 0, waits = 0;
    const stop = Error("стоп"), states = [];
    await assert.rejects(pollForever({
      device:"ar", maximum, timing:project.timing, readPause:() => false,
      events:{connect(){},online:()=>true,wait(){if (++waits===6) throw stop;}},
      run:()=>new Promise(()=>{}), publish(state){ states.push(state); },
      async post(_, body) {
        posts++;
        assert.equal(body.capacity,4);
        return {job:{id:crypto.randomUUID(),parallel:true}};
      },
    }),stop);
    assert.equal(posts,Math.min(maximum,4));
    assert.equal(states.at(-1).capacity,posts);
    assert.equal(states.at(-1).acceptingJobs,false);
  }
});

test("Одинаковые фрагменты вывода исключаются только после подтверждения сервера", async () => {
  const deliveries = [];
  const channel = progressChannel(async (_,entry) => {
    deliveries.push(entry.preview);
    return {ok:deliveries.length>1};
  },crypto.randomUUID());
  for (const message of ["A","A","A","Б","Б","A"]) {
    channel.update({message});
    await Promise.resolve();
  }
  channel.close();
  assert.deepEqual(deliveries,["A","A","Б","A"]);
});

test("Ограничение по загрузке CPU и памяти откладывает приём задач, затем постепенно отпускает очередь", () => {
  let at = 0, idle = 0, sum = 0, gb = 8;
  const resourceLimit = createResourceLimit({
    cpuTimes:()=>[{times:{idle,user:sum-idle,nice:0,sys:0,irq:0}}],
    free:()=>gb*1024**3, total:()=>16*1024**3, now:()=>at,
  });
  const sample = (cpu,freeGB) => {
    at += 2000;
    sum += 100;
    idle += 100-cpu;
    gb = freeGB;
    return resourceLimit(20);
  };
  assert.equal(sample(10,8),20);
  assert.equal(sample(89,8),10);
  assert.equal(sample(98,8),1);
  assert.equal(sample(10,8),5);
  assert.equal(sample(10,8),10);
  assert.equal(sample(10,0.4),1);
  for (const n of [5,10,15,20]) assert.equal(sample(30,8),n);
  assert.equal(resourceLimit(3),3);
});

test("При нехватке памяти Worker учитывает временный предел и сохраняет выполняющиеся задания",async () => {
  const {h, db} = setup();
  let sequence = 0;
  const jobSession=crypto.randomUUID();
  const report=(activeJobIds,loadLimit)=>h.poll("ar",!!activeJobIds.length,1,{
    jobSession,pollSequence:++sequence,activeJobIds,activeJobId:activeJobIds[0]??null,
    capacity:20,maxCapacity:20,loadLimit,
  });
  await report([],20);
  const first=await h.queue("ar","git_version",{});
  const second=await h.queue("ar","git_version",{});
  assert.equal((await report([],20)).id,first);
  assert.equal(await report([first],1),null);
  assert.equal(h.status(first).state,"claimed");
  assert.equal(h.status(second).state,"queued");
  assert.equal((await h.list())[0].capacity,1);
  assert.equal((await report([first],20)).id,second);
  db.close();
});

test("Потеря работавшего WebSocket будит опрос раньше обычного интервала",async t=>{
  const {channel,sockets}=simulatedChannel(t);
  await channel.connect();
  const request=channel.request("/agent/poll",{});
  const {seq}=sockets[0].frames[0];
  sockets[0].emit("message",JSON.stringify({seq,response:{job:null}}));
  await request;
  const waiting=channel.wait(5000);
  sockets[0].emit("close");
  t.mock.timers.tick(749);
  await channel.connect();
  assert.equal(sockets.length,1);
  t.mock.timers.tick(1);
  await waiting;
  await channel.connect();
  assert.equal(sockets.length,2);
  sockets[1].emit("error",Error("нет сети"));
  t.mock.timers.tick(1000);
  await channel.connect();
  assert.equal(sockets.length,2);
});

test("Восстановление ждёт открытия WebSocket кратко и оставляет HTTPS при превышении лимита",async t=>{
  t.mock.timers.enable({apis:["Date","setTimeout"],now:Date.now()});
  const sockets=[];
  const channel=wakeChannel("https://example.invalid",{},{
    reconnect(){},open(){
      const ws=Object.assign(new EventEmitter(),{readyState:0,terminate(){}});
      sockets.push(ws);
      return ws;
    },
  });
  const first=channel.connect();
  await Promise.resolve();
  sockets[0].readyState=1;
  sockets[0].emit("open");
  await first;
  assert.ok(channel.online());
  assert.equal(channel.generation(),1);
  const second=channel.connect();
  await Promise.resolve();
  t.mock.timers.tick(1200);
  await second;
  assert.equal(await channel.request("/agent/poll",{}),null);
  assert.equal(sockets[1].listenerCount("open"),1);
  assert.equal(channel.generation(),1);
  sockets[1].readyState=1;
  sockets[1].emit("open");
  assert.equal(channel.generation(),2);
});

test("Наблюдатель реагирует только на флаг переподключения, отказ подписки оставляет обычный опрос",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"terminal-hub-watch-"));
  const file=join(dir,"reconnect.flag");
  const {writeFile}=await import("node:fs/promises");
  let onChange,wakes=0,closed=0;
  const events=Object.assign(new EventEmitter(),{close(){closed++;}});
  const watch=observeReconnect(()=>wakes++,dir,(_,options,fn)=>{
    assert.equal(options.persistent,false);
    onChange=fn;
    return events;
  });
  assert.equal(watch,events);
  try {
    onChange("rename","reconnect.flag");
    await writeFile(file,"",{flag:"wx"});
    onChange("rename","status.json");
    onChange("change",null);
    assert.equal(wakes,0);
    onChange("rename","reconnect.flag");
    assert.equal(wakes,1);
    events.emit("error",Error("недоступно"));
    assert.equal(closed,1);
    assert.equal(observeReconnect(()=>{},dir,()=>{throw Error("недоступно");}),null);
  } finally {
    await unlink(file);
    await rmdir(dir);
  }
});
