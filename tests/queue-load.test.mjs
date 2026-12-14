import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, TerminalHub } from './queue-fixture.mjs';
import project from '../agent/project.json' with { type: 'json' };

const result = { content: [{ type: 'text', text: 'ok' }] };
const session = crypto.randomUUID();
const info = (activeJobIds = [], jobSession = session) => ({ capacity: 4, jobSession,
  activeJobIds, activeJobId: activeJobIds[0] ?? null });
const poll = (hub, device, active = []) => hub.poll(device, active.length > 0, 1, info(active));

test('idle polls and fresh status use one statement and failed claims roll back', async context => {
  context.mock.timers.enable({ apis:['Date'], now:Date.now() });
  const { h: hub, counts, db } = setup();
  await poll(hub, 'ar');
  counts.statements = 0;
  await poll(hub, 'ar');
  assert.equal(counts.statements, 1);
  const id = await hub.queue('', 'git_version', {});
  counts.statements = 0;
  assert.equal(hub.status(id).state, 'queued');
  assert.equal(counts.statements, 1);
  db.exec("CREATE TRIGGER fail_claim BEFORE INSERT ON timings BEGIN SELECT RAISE(ABORT,'rollback'); END");
  await assert.rejects(hub.poll('ar', false, 1, { ...info([], crypto.randomUUID()), build:'2.5' }), /rollback/);
  assert.equal((await hub.list())[0].build, null);
  assert.equal(hub.status(id).state, 'queued');
  db.exec('DROP TRIGGER fail_claim');
  assert.equal((await poll(hub, 'ar')).id, id);
  assert.equal(db.prepare('SELECT snapshot FROM claim_sessions WHERE device=?').get('ar').snapshot, null);
});

test('all waiters settle on finish and cancellation, including late subscribers', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { h: hub } = setup();
  await poll(hub, 'ar');
  for (const cancel of [true, false]) {
    const id = await hub.queue('ar', 'git_version', {});
    const received = [];
    const subscribe = () => hub.waitResult(id).then(value => received.push(value));
    const waiting = [subscribe(), subscribe()];
    if (cancel) {
      assert.equal(await hub.cancel(id), true);
      assert.equal(await hub.cancel(id), true);
    } else {
      await poll(hub, 'ar');
      assert.equal(await hub.finish('al13', id, result), false);
      assert.equal(await hub.cancel(id), false);
      assert.equal(await hub.finish('ar', id, result), true);
    }
    waiting.push(subscribe());
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(hub.waiters.size, 0);
    assert.deepEqual(received, Array(3).fill(cancel ? null : result));
    await Promise.all(waiting);
  }
});

test('each waiter keeps its own deadline and timeout never cancels a claim', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { h: hub } = setup();
  await poll(hub, 'ar');
  const id = await hub.queue('ar', 'git_version', {});
  await poll(hub, 'ar');
  const first = hub.waitResult(id);
  context.mock.timers.tick(1000);
  const second = hub.waitResult(id);
  context.mock.timers.tick(project.timing.waitMs - 1000);
  assert.equal(await first, null);
  assert.equal(hub.status(id).state, 'claimed');
  assert.equal(hub.waiters.size, 1);
  await hub.finish('ar', id, result);
  assert.deepEqual(await second, result);
  assert.equal(hub.waiters.size, 0);
});

test('unclaimed work releases waiters at queue TTL, claimed work keeps its original deadline', async context => {
  context.mock.timers.enable({ apis:['Date','setTimeout'], now:Date.now() });
  const { h: hub } = setup();
  await poll(hub, 'ar');
  const expired = await hub.queue('ar', 'git_version', {});
  const first = hub.waitResult(expired);
  context.mock.timers.tick(project.timing.queuedMs);
  assert.equal(await first, null);
  assert.equal(hub.status(expired).state, 'expired');
  assert.equal(hub.waiters.size, 0);
  const claimed = await hub.queue('ar', 'git_version', {});
  const second = hub.waitResult(claimed);
  assert.equal((await poll(hub, 'ar')).id, claimed);
  context.mock.timers.tick(project.timing.queuedMs);
  assert.equal(hub.waiters.size, 1);
  context.mock.timers.tick(project.timing.waitMs - project.timing.queuedMs);
  assert.equal(await second, null);
  assert.equal(hub.status(claimed).state, 'claimed');
});

test('TTL boundary hides pending jobs and expires before cancellation', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { h: hub, db } = setup();
  await poll(hub, 'ar');
  const id = await hub.queue('ar', 'git_version', {});
  db.prepare("UPDATE jobs SET tool='file_write_chunk' WHERE id=?").run(id);
  context.mock.timers.tick(project.timing.queuedMs);
  assert.deepEqual((await hub.list())[0].pending_jobs, []);
  assert.equal(await hub.cancel(id), false);
  assert.equal(hub.status(id).state, 'expired');
  assert.equal(db.prepare('SELECT args FROM jobs WHERE id=?').get(id).args, '{}');
  assert.equal(await poll(hub, 'ar'), null);
});

test('lost claim needs two consistent idle reports across eviction, never replays', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { h: hub, storage } = setup();
  await poll(hub, 'ar');
  const id = await hub.queue('ar', 'git_version', {});
  assert.equal((await poll(hub, 'ar')).id, id);
  context.mock.timers.tick(12000);
  assert.equal(await poll(hub, 'ar'), null);
  context.mock.timers.tick(9000);
  const cold = new TerminalHub({ storage }, {});
  assert.equal(await poll(cold, 'ar'), null);
  assert.equal(cold.status(id).state, 'claimed');
  context.mock.timers.tick(1000);
  assert.equal(await poll(cold, 'ar'), null);
  assert.equal(cold.status(id).state, 'uncertain');
  assert.equal(await cold.finish('ar', id, result), true);
  assert.equal(await cold.finish('ar', id, { content: [] }), true);
  assert.deepEqual(cold.result(id), result);
});

test('two devices sustain 100 four-job waves without overlap or duplicate claims', async () => {
  const { h: hub, db } = setup();
  const ids = new Set();
  const devices = ['ar', 'al13'];
  await Promise.all(devices.map(device => poll(hub, device)));
  await assert.rejects(hub.queue('', 'git_version', {}), /Select one/);
  for (let wave = 0; wave < 100; wave++) {
    await Promise.all(devices.map(async device => {
      const queued = await Promise.all(Array.from({ length: 4 }, () => hub.queue(device, 'git_version', {})));
      await assert.rejects(hub.queue(device, 'git_version', {}), /pending/);
      const active = [];
      for (const id of queued) {
        const job = await poll(hub, device, active);
        assert.equal(job.id, id);
        assert.equal(ids.has(id), false);
        ids.add(id);
        active.push(id);
      }
      assert.equal(await poll(hub, device, active), null);
      for (const id of active.reverse()) assert.equal(await hub.finish(device, id, result), true);
    }));
  }
  assert.equal(ids.size, 800);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM jobs WHERE state='done'").get().count, 800);
  db.close();
});

test('exclusive lanes, duplicate IDs, unknown active work and stale agents fail closed', async () => {
  const { h: hub } = setup();
  await poll(hub, 'ar');
  const first = await hub.queue('ar', 'call_local_mcp', { source: 'one' });
  await assert.rejects(hub.queue('ar', 'call_local_mcp', { source: 'one' }), /pending/);
  await assert.rejects(hub.queue('ar', 'call_local_mcp', { source: 'browser' }), /pending/);
  const second = await hub.queue('ar', 'call_local_mcp', { source: 'two' });
  assert.equal(await poll(hub, 'ar', [crypto.randomUUID()]), null);
  assert.equal((await poll(hub, 'ar')).id, first);
  assert.equal(await poll(hub, 'ar', [first, first]), null);
  assert.equal(await hub.poll('ar', false), null);
  assert.equal((await poll(hub, 'ar', [first])).id, second);
});

test('older poll formats keep their response shape and cannot opt into extra capacity', async () => {
  const { h: hub } = setup();
  await hub.poll('ar', false);
  const id = await hub.queue('ar', 'git_version', {});
  await assert.rejects(hub.queue('ar', 'git_version', {}), /pending/);
  assert.deepEqual(await hub.poll('ar', false), { id, tool:'git_version', args:{} });
  await hub.finish('ar', id, result);
  await poll(hub, 'ar');
  const next = await hub.queue('ar', 'git_version', {});
  assert.deepEqual(await poll(hub, 'ar'), { id:next, tool:'git_version', args:{}, parallel:true });
});

test('pause survives eviction, malformed reports and failed resume, with explicit device-local resume', async () => {
  const { h:hub, db, storage } = setup();
  await hub.poll('ar', false, 1, { paused:true });
  const cold = new TerminalHub({ storage }, {});
  assert.equal((await cold.list())[0].paused, true);
  await assert.rejects(cold.queue('ar', 'git_version', {}), /paused/);
  await poll(cold, 'al13');
  await cold.queue('al13', 'git_version', {});
  for (const paused of [undefined, null, 'false']) {
    await cold.poll('ar', false, 1, { paused });
    await assert.rejects(cold.queue('ar', 'git_version', {}), /paused/);
  }
  db.exec("CREATE TRIGGER reject_resume BEFORE DELETE ON paused_devices BEGIN SELECT RAISE(ABORT,'rollback'); END");
  await assert.rejects(cold.poll('ar', false, 1, { paused:false }), /rollback/);
  await assert.rejects(cold.queue('ar', 'git_version', {}), /paused/);
  db.exec('DROP TRIGGER reject_resume');
  await cold.poll('ar', false, 1, { paused:false });
  await cold.queue('ar', 'git_version', {});
  db.close();
});

test('stale polls cannot resume a paused device or claim newly queued work', async () => {
  const { h:hub, storage, db } = setup();
  const send = (server,pollSequence,paused,extra={}) => server.poll('ar',false,1,{...info(),pollSequence,paused,...extra});
  await send(hub,1,false);
  await send(hub,2,true);
  const cold = new TerminalHub({storage},{});
  await send(cold,1,false);
  await send(cold,3,false,{busy:true});
  await assert.rejects(cold.queue('ar','git_version',{}),/paused/);
  await send(cold,4,false);
  const first = await cold.queue('ar','git_version',{});
  await send(cold,5,false);
  await cold.finish('ar',first,result);
  await send(cold,7,false);
  const next = await cold.queue('ar','git_version',{});
  assert.equal(await send(cold,6,false),null);
  assert.equal((await send(cold,8,false)).id,next);
  db.close();
});

test('concurrent duplicate polls claim once and foreign idle reports cannot release a claim', async context => {
  context.mock.timers.enable({ apis:['Date'], now:Date.now() });
  const { h:hub, db, storage } = setup();
  await poll(hub, 'ar');
  const id = await hub.queue('ar', 'git_version', {});
  const jobs = await Promise.all(Array.from({ length:20 }, () => poll(hub, 'ar')));
  assert.deepEqual(jobs.filter(Boolean).map(job => job.id), [id]);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM timings').get().count, 1);
  const cold = new TerminalHub({ storage }, {});
  const foreign = info([], crypto.randomUUID());
  for (let index = 0; index < 2; index++) {
    context.mock.timers.tick(10000);
    assert.equal(await cold.poll('ar', false, 1, foreign), null);
    assert.equal(cold.status(id).state, 'claimed');
  }
  await assert.rejects(cold.queue('ar', 'mouse_click', {}), /pending/);
  context.mock.timers.tick(10000);
  await assert.rejects(cold.queue('ar', 'git_version', {}), /offline/);
  db.close();
});

test('only fresh, consistent reports recover a lost parallel claim across eviction', async context => {
  context.mock.timers.enable({ apis:['Date','setTimeout'], now:Date.now() });
  const { h:hub, db, storage } = setup();
  const send = (server, active, pollSequence) => server.poll('ar', !!active.length, 1, { ...info(active), pollSequence });
  await send(hub, [], 1);
  const [running, missing, next] = await Promise.all(Array.from({length:3}, () => hub.queue('ar','git_version',{})));
  assert.equal((await send(hub, [], 2)).id, running);
  assert.equal((await send(hub, [running], 3)).id, missing);
  context.mock.timers.tick(4000);
  assert.equal(await send(hub, [running], 3), null);
  assert.equal(await send(hub, [running], 4), null);
  context.mock.timers.tick(10000);
  const cold = new TerminalHub({ storage }, {});
  const waiting = cold.waitResult(missing);
  assert.equal(await send(cold, [running], 4), null);
  assert.equal(cold.status(missing).state, 'claimed');
  assert.equal((await send(cold, [running], 5)).id, next);
  assert.equal(cold.status(running).state, 'claimed');
  assert.equal(cold.status(missing).state, 'uncertain');
  assert.equal(cold.waiters.size, 0);
  assert.equal(await waiting, null);
  assert.equal(await cold.finish('ar', missing, result), true);
  assert.equal(await cold.finish('ar', missing, {content:[]}), true);
  assert.deepEqual(cold.result(missing), result);
  db.close();
});

test('interrupted evidence cannot release a claim, and failed recovery rolls back', async context => {
  context.mock.timers.enable({ apis:['Date'], now:Date.now() });
  const { h:hub, db } = setup();
  let sequence = 0;
  const send = (active, extra = {}) => hub.poll('ar', !!active.length, 1,
    { ...info(active), pollSequence:++sequence, paused:false, ...extra });
  await send([]);
  const first = await hub.queue('ar','git_version',{});
  const lost = await hub.queue('ar','git_version',{});
  await send([]);
  await send([first]);
  for (const interrupt of [{paused:true}, {jobSession:crypto.randomUUID()}, {activeJobIds:[first,first]},
    {activeJobIds:[crypto.randomUUID()]}, {activeJobIds:[first,lost]}]) {
    await send([first]);
    context.mock.timers.tick(10000);
    await send([first], interrupt);
    await send([first]);
    assert.equal(hub.status(lost).state, 'claimed');
  }
  context.mock.timers.tick(10000);
  const next = await hub.queue('ar','git_version',{});
  db.exec("CREATE TRIGGER reject_next BEFORE INSERT ON timings BEGIN SELECT RAISE(ABORT,'rollback'); END");
  await assert.rejects(send([first]), /rollback/);
  assert.equal(hub.status(lost).state, 'claimed');
  assert.equal(hub.status(next).state, 'queued');
  db.exec('DROP TRIGGER reject_next');
  assert.equal((await send([first])).id, next);
  assert.equal(hub.status(lost).state, 'uncertain');
  db.close();
});

test('legacy partial activity interrupts idle recovery across eviction', async context => {
  context.mock.timers.enable({apis:['Date'],now:Date.now()});
  const { h:hub, storage, db } = setup();
  await poll(hub,'ar');
  const first = await hub.queue('ar','git_version',{});
  const second = await hub.queue('ar','git_version',{});
  await poll(hub,'ar');
  await poll(hub,'ar',[first]);
  await poll(hub,'ar');
  context.mock.timers.tick(5000);
  await poll(hub,'ar',[first]);
  const cold = new TerminalHub({storage},{});
  context.mock.timers.tick(5000);
  await poll(cold,'ar');
  for (const id of [first,second]) assert.equal(cold.status(id).state,'claimed');
  context.mock.timers.tick(10000);
  await poll(cold,'ar');
  for (const id of [first,second]) assert.equal(cold.status(id).state,'uncertain');
  db.close();
});

test('cleanup on another device releases expired ownership without granting stale work', async context => {
  context.mock.timers.enable({apis:['Date'],now:Date.now()});
  const { h:hub, db } = setup();
  await poll(hub,'ar');
  const expired = await hub.queue('ar','git_version',{});
  await poll(hub,'ar');
  context.mock.timers.tick(2*60*60*1000);
  await poll(hub,'al13');
  const nextSession = info([],crypto.randomUUID());
  assert.equal(await hub.poll('ar',false,1,nextSession),null);
  const next = await hub.queue('ar','git_version',{});
  assert.equal((await hub.poll('ar',false,1,nextSession)).id,next);
  assert.equal(hub.status(expired).state,'uncertain');
  assert.equal(await hub.finish('ar',expired,result),false);
  db.close();
});

test('chunk result TTL applies independently to every cold result reader', async context => {
  context.mock.timers.enable({ apis:['Date'], now:Date.now() });
  for (const reader of ['status','result','waitResult','output']) {
    for (const age of [599999,600000,600001]) {
      const { h:hub, db, storage } = setup();
      await poll(hub, 'ar');
      const id = await hub.queue('ar', 'file_read_chunk', {});
      await poll(hub, 'ar');
      await hub.finish('ar', id, result);
      context.mock.timers.tick(age);
      const cold = new TerminalHub({ storage }, {});
      const value = await cold[reader](id);
      if (age > 600000) assert.deepEqual(value, reader === 'output' ? {state:'not_found'} : null);
      else assert.deepEqual(value.result ?? value, result);
      db.close();
    }
  }
});
