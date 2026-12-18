// Демо: Повторяет тестовую операцию несколько раз и измеряет время. Подготовка и уборка отделены от измеряемого вызова.
import assert from 'node:assert/strict';
import { setup } from './queue-fixture.mjs';

let { db, h: hub, counts } = setup();
const session = crypto.randomUUID();
let sequence = 0;
// Демо: На вход получает «activeJobIds». Ответ передаётся туда, откуда вызвали функцию.
const info = (activeJobIds = []) => ({ jobSession: session, pollSequence: ++sequence, capacity: 4, activeJobIds,
  activeJobId: activeJobIds[0] ?? null, rttMs: 12 });
// Демо: На вход получает «active». Для работы обращается к «hub.poll», «info». Ответ передаётся туда, откуда вызвали функцию.
const poll = (active = []) => hub.poll('ar', active.length > 0, 1, info(active));
// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «hub.queue». Ответ передаётся туда, откуда вызвали функцию.
const submit = () => hub.queue('ar', 'git_version', {});
const result = { content: [{ type: 'text', text: 'OK' }] };
let now = Date.UTC(2026, 11, 14, 6, 59, 30);
// Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
Date.now = () => now;

// Демо: На вход получает «name», «iterations», «operation», «cleanup». Для работы обращается к «Math.min», «operation», «cleanup».
async function measure(name, iterations, operation, cleanup) {
  for (let index = 0; index < Math.min(40, iterations); index++) {
    const value = await operation();
    cleanup?.(value);
  }
  const samples = [];
  counts.statements = counts.rows = 0;
  for (let index = 0; index < iterations; index++) {
    const started = performance.now();
    const value = await operation();
    samples.push(performance.now() - started);
    cleanup?.(value);
  }
  samples.sort((left, right) => left - right);
  // Демо: На вход получает «fraction». Для работы обращается к «samples.toFixed», «Math.ceil». Ответ передаётся туда, откуда вызвали функцию.
  const percentile = fraction => samples[Math.ceil(iterations * fraction) - 1].toFixed(4);
  console.log(name, iterations, 'p50/p95/p99 ms', percentile(.5), percentile(.95), percentile(.99),
    'SQL/op', counts.statements / iterations, 'returned rows/op', counts.rows / iterations);
}

await poll();
await measure('idle', 2000, poll);
const queued = await submit();
await measure('status', 2000, () => assert.equal(hub.status(queued).state, 'queued'));
await hub.cancel(queued);
await measure('dispatch', 1000, async () => {
  const id = await submit();
  assert.equal((await poll()).id, id);
  assert.equal(await hub.finish('ar', id, result, 0), true);
});
await measure('four', 300, async () => {
  const ids = await Promise.all(Array.from({ length: 4 }, submit));
  const active = [];
  for (const id of ids) {
    assert.equal((await poll(active)).id, id);
    active.push(id);
  }
  for (const id of active) assert.equal(await hub.finish('ar', id, result, 0), true);
});
const large = { content: [{ type: 'text', text: 'x'.repeat(512 * 1024) }] };
const remove = db.prepare('DELETE FROM jobs WHERE id=?');
await measure('512KiB with waiter', 80, async () => {
  const id = await submit();
  assert.equal((await poll()).id, id);
  const waiting = hub.waitResult(id);
  assert.equal(await hub.finish('ar', id, large, 0), true);
  assert.equal((await waiting).content[0].text.length, 512 * 1024);
  return id;
}, id => remove.run(id));
db.close();
({ db, h:hub, counts } = setup());
const insert = db.prepare('INSERT INTO timings VALUES (?,?,?,?,?,?)');
db.exec('BEGIN');
for (let index = 1; index <= 10000; index++) {
  const end = now - index * 300;
  insert.run('sample' + index, 'ar', end - 120, index % 233, end, 100);
}
db.exec('COMMIT');
await measure('dashboard', 60, async () => assert.equal((await hub.dashboard('hour'))[0].count, 10000));
await measure('dashboard cold summary', 60, async () => {
  hub.commandHistory?.clear();
  assert.equal((await hub.dashboard('hour'))[0].count, 10000);
});
const horizon = now;
await measure('dashboard moving 15s', 60, async () => {
  now += 15000;
  const since = Math.floor(now / 60000) * 60000 - 3600000;
  const expected = Math.min(10000, Math.floor((horizon-since)/300));
  assert.equal((await hub.dashboard('hour'))[0].count, expected);
});
await measure('month moving 15s', 80, async () => {
  now += 15000;
  assert.equal((await hub.dashboard('month'))[0].count, 10000);
});
const connect = db.prepare('INSERT INTO connections VALUES (?,?)');
for (let index = 0; index < 10000; index++) connect.run('ar', now-index*5000);
await measure('panel 10k connections', 80, async () => {
  assert.equal((await hub.list(true, 'month', false))[0].count, 10000);
});
db.close();

for (const concurrency of [1, 4, 16, 64]) {
  const { h:server, db:database } = setup();
  const devices = ['ar','al13'];
  // Демо: На вход получает «device», «active». Для работы обращается к «server.poll», «info». Ответ передаётся туда, откуда вызвали функцию.
  const report = (device, active) => server.poll(device, !!active.length, 1, info(active));
  for (const device of devices) await report(device, []);
  let accepted = 0, rejected = 0, peak = 0;
  const latencies = [];
  const started = performance.now();
  for (let wave=0; wave<80; wave++) {
    const issued = new Map();
    const submitted = performance.now();
    await Promise.all(Array.from({length:concurrency}, async (_,index) => {
      const device = devices[(wave+index)%devices.length];
      try {
        const id = await server.queue(device,'git_version',{});
        issued.set(id,device);
        accepted++;
      } catch (error) {
        assert.match(error.message,/pending command/);
        rejected++;
      }
    }));
    assert.equal(issued.size,Math.min(8,concurrency));
    peak = Math.max(peak,issued.size);
    const panel = server.list(true,'hour',false);
    await Promise.all(devices.map(async device => {
      const active = [];
      const count = [...issued.values()].filter(target=>target===device).length;
      for (let index=0;index<count;index++) {
        const {id} = await report(device,active);
        assert.equal(issued.get(id),device);
        assert.equal(server.status(id).state,'claimed');
        latencies.push(performance.now()-submitted);
        active.push(id);
        issued.delete(id);
      }
      while (active.length) {
        const [id] = active.splice((wave+active.length)%active.length,1);
        assert(await server.finish(device,id,result,0));
      }
    }));
    await panel;
    assert.equal(issued.size,0);
  }
  const elapsed = performance.now()-started;
  latencies.sort((left,right)=>left-right);
  const percentiles = [.50,.95,.99].map(fraction=>latencies[Math.ceil(fraction*latencies.length)-1].toFixed(4));
  console.log('burst',concurrency,'p50/p95/p99 to claim ms',...percentiles,'completed/s',Math.round(accepted*1000/elapsed),
    'peak',peak,'accepted/rejected',accepted,rejected);
  database.close();
}
