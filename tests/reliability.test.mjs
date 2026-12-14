import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { heartbeat, wakeChannel } from '../agent/monitor.mjs';
import { mkdtemp, readFile, readdir, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { nextDelay, pollForever } from '../agent/polling.mjs';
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
