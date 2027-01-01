import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, TerminalHub } from './queue-fixture.mjs';

const MINUTE = 60000;
const RETENTION = 30 * 86400000;

test('15 idle cleanups and a DO restart never rescan retained metrics after migration', async t => {
  const now = Date.UTC(2027, 0, 1, 10, 12, 10);
  t.mock.timers.enable({ apis:['Date'], now });
  const {h, db, storage} = setup();
  const timings = db.prepare('INSERT INTO timings VALUES (?,?,?,?,?,?)');
  const metrics = db.prepare('INSERT INTO tool_metrics VALUES (?,?,?,?)');
  db.exec('BEGIN');
  for (let i=0; i<2000; i++) {
    timings.run('retained'+i,'ar',now-86400000-i,0,now-86400000,1);
    metrics.run('retained'+i,'git_version',0,1);
  }
  timings.run('expired','ar',now-RETENTION-1,0,now-RETENTION,1);
  metrics.run('expired','git_version',0,1);
  metrics.run('legacy-orphan','git_version',0,1);
  db.exec('COMMIT');
  const raw = storage.sql.exec;
  let wholeMetricScans = 0, wholeScopeScans = 0, indexedPlans = 0;
  const plans = [];
  storage.sql.exec = (query, ...args) => {
    if (/^DELETE FROM tool_metrics WHERE NOT EXISTS/i.test(query)) wholeMetricScans++;
    if (/^DELETE FROM job_scopes WHERE NOT EXISTS/i.test(query)) wholeScopeScans++;
    if (/^DELETE FROM tool_metrics WHERE id IN/i.test(query)) {
      const plan = db.prepare('EXPLAIN QUERY PLAN '+query).all(...args).map(r=>r.detail).join(' ');
      plans.push(plan);
      assert.match(plan,/SEARCH timings USING INDEX timings_claimed \(claimed<\?\)/);
      assert.doesNotMatch(plan,/SCAN tool_metrics/);
      indexedPlans++;
    }
    return raw(query,...args);
  };
  await h.poll('ar',false);
  assert.equal(wholeMetricScans,1);
  assert.equal(wholeScopeScans,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tool_metrics').get().n,2000);
  assert.equal(db.prepare('SELECT count(*) AS n FROM timings').get().n,2000);
  assert(db.prepare('SELECT version FROM metrics_migrations WHERE version=2').get());
  for(let i=0; i<15; i++) {
    t.mock.timers.tick(MINUTE);
    await h.poll('ar',false);
  }
  const cold = new TerminalHub({storage},{});
  t.mock.timers.tick(MINUTE);
  await cold.poll('ar',false);
  assert.equal(wholeMetricScans,1,'legacy scan happens exactly once per database');
  assert.equal(wholeScopeScans,1);
  assert.equal(indexedPlans,17);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tool_metrics').get().n,2000);
  // A conservative simulation: previous anti-join visited at least 2,000 retained
  // rows per minute, before correlated lookup. Indexed expiry visits no retained
  // metrics in this fixture because the expired range is empty.
  assert.equal(15*2000,30000);
  assert.equal(db.prepare('SELECT count(*) AS n FROM timings WHERE claimed<?').get(Date.now()-RETENTION).n,0);
  db.close();
});

test('metric and timing expiry rolls back together and migration marker is not half-applied', async t=>{
  const now=Date.UTC(2027,0,1,10);
  t.mock.timers.enable({apis:['Date'],now});
  const {h,db,storage}=setup();
  db.prepare('INSERT INTO timings VALUES (?,?,?,?,?,?)').run('e','ar',now-RETENTION-1,0,now-1,1);
  db.prepare('INSERT INTO tool_metrics VALUES (?,?,?,?)').run('e','git_version',0,1);
  const raw=storage.sql.exec;
  storage.sql.exec=(q,...args)=>{
    if(q==='DELETE FROM timings WHERE claimed<?')throw Error('simulated write failure');
    return raw(q,...args);
  };
  await assert.rejects(h.poll('ar',false),/simulated write failure/);
  assert(db.prepare("SELECT id FROM tool_metrics WHERE id='e'").get());
  assert(db.prepare("SELECT id FROM timings WHERE id='e'").get());
  assert.equal(db.prepare('SELECT version FROM metrics_migrations WHERE version=2').get(),undefined);
  storage.sql.exec=raw;
  await h.poll('ar',false);
  assert.equal(db.prepare("SELECT id FROM tool_metrics WHERE id='e'").get(),undefined);
  assert.equal(db.prepare("SELECT id FROM timings WHERE id='e'").get(),undefined);
  assert(db.prepare('SELECT version FROM metrics_migrations WHERE version=2').get());
  db.close();
});

test('scope migration and triggers retain live scopes and remove terminal or deleted scopes atomically', async t=>{
  const now=Date.UTC(2027,0,1,10);
  t.mock.timers.enable({apis:['Date'],now});
  const {h,db}=setup();
  const jobs=db.prepare('INSERT INTO jobs VALUES (?,?,?,?,?,?,NULL)');
  const scopes=db.prepare('INSERT INTO job_scopes VALUES (?,?)');
  for (const [id,state] of [['live-q','queued'],['live-c','claimed'],['legacy-d','done']]) {
    jobs.run(id,'al13','git_version','{}',state,now);
    scopes.run(id,'scope:'+id);
  }
  scopes.run('legacy-orphan','scope:orphan');
  await h.poll('ar',false);
  const remaining=()=>db.prepare('SELECT id FROM job_scopes ORDER BY id').all().map(x=>x.id);
  assert.deepEqual(remaining(),['live-c','live-q']);
  db.prepare("UPDATE jobs SET state='claimed' WHERE id=?").run('live-q');
  assert.deepEqual(remaining(),['live-c','live-q']);
  db.exec('BEGIN');
  db.prepare("UPDATE jobs SET state='uncertain' WHERE id=?").run('live-c');
  assert.deepEqual(remaining(),['live-q']);
  db.exec('ROLLBACK');
  assert.deepEqual(remaining(),['live-c','live-q']);
  db.prepare("UPDATE jobs SET state='done' WHERE id=?").run('live-c');
  db.prepare("DELETE FROM jobs WHERE id=?").run('live-q');
  assert.deepEqual(remaining(),[]);
  // Normal late result for a legacy inconsistent job must not manufacture an orphan.
  jobs.run('no-timing','ar','git_version','{}','claimed',now);
  assert(await h.finish('ar','no-timing',{content:[]},10));
  assert.equal(db.prepare("SELECT id FROM tool_metrics WHERE id='no-timing'").get(),undefined);
  db.close();
});

test('monthly edge buckets reuse identical minute bounds and invalidate on a committed sample', async t=>{
  const now=Date.UTC(2027,0,1,10,12,10);
  t.mock.timers.enable({apis:['Date'],now});
  const {h,db,storage}=setup();
  await h.poll('ar',false,1,{rttMs:null});
  const add=db.prepare('INSERT OR REPLACE INTO network_samples VALUES (?,?,?)');
  const end=Math.floor(now/MINUTE);
  db.exec('BEGIN');
  for(let i=1;i<=30*1440;i++)add.run('ar',end-i,20+(i%15));
  db.exec('COMMIT');
  const raw=storage.sql.exec;
  let networkQueries=0, visited=0;
  const count=db.prepare('SELECT count(*) AS n FROM network_samples WHERE device=? AND minute BETWEEN ? AND ?');
  storage.sql.exec=(q,...args)=>{
    if(/^SELECT CAST.*FROM network_samples/.test(q)){
      networkQueries++;
      visited+=count.get(args[2],args[3],args[4]).n;
    }
    return raw(q,...args);
  };
  const initial=await h.dashboard('month',false);
  assert(networkQueries>0&&visited>43000);
  let cached;
  networkQueries=0;visited=0;
  for(let i=0;i<3;i++) {
    t.mock.timers.tick(10000);
    cached=await h.dashboard('month',false);
    assert.deepEqual(cached[0].network,initial[0].network);
  }
  assert.equal(networkQueries,0);
  assert.equal(visited,0);
  await h.poll('ar',false,1,{rttMs:500});
  const updated=await h.dashboard('month',false);
  assert(networkQueries>0);
  assert.notDeepEqual(updated[0].network,initial[0].network);
  assert(networkQueries<=4, 'fresh sample re-reads edges only, not full month');
  assert(visited<721,'fresh sample reads at most two six-hour edge ranges');
  h.networkHistory.clear();
  assert.deepEqual(updated,await h.dashboard('month',false));
  db.close();
});
