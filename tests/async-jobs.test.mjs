import project from "../agent/project.json" with {type:"json"};
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
// Exercise the actual queue module with a minimal DurableObject/SQLite adapter.
const source = (await readFile(new URL('../worker/queue.mjs', import.meta.url),'utf8'))
 .replace('import { DurableObject } from "cloudflare:workers";', 'class DurableObject { constructor(ctx,env){ this.ctx=ctx; this.env=env; } }')
 .replace('import { devices } from "../devices.mjs";', 'const devices=["ar","al13"];')
 .replace('"../agent/project.json"', JSON.stringify(new URL('../agent/project.json', import.meta.url).href))
 .replace('"../admin-tools.mjs"', JSON.stringify(new URL('../admin-tools.mjs', import.meta.url).href));
const {TerminalHub} = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const setup = () => { const db=new DatabaseSync(':memory:'); const storage={sql:{exec(q,...args){const s=db.prepare(q);return /^\s*SELECT/i.test(q)?s.all(...args):s.run(...args);}},transactionSync(fn){db.exec('BEGIN');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}}; return {db,storage,h:new TerminalHub({storage},{})};};
const result = {content:[{type:'text',text:'OK'}]};
test('submit, claim, repeated status and repeated finish, after object restart',async()=>{const {h,storage}=setup();await h.poll('al13',false);const id=await h.queue('al13','git_version',{});assert.equal(h.status(id).state,'queued');assert.equal((await h.poll('al13',false)).id,id);assert.equal(h.status(id).state,'claimed');assert.equal(await h.poll('al13',false),null);assert.equal(await h.finish('ar',id,result),false);assert.equal(await h.finish('al13',id,result),true);assert.equal(await h.finish('al13',id,{content:[{type:'text',text:'changed'}]}),true);const h2=new TerminalHub({storage},{});assert.equal(h2.status(id).state,'succeeded');assert.deepEqual(h2.status(id).result,result);assert.deepEqual(h2.result(id),result);assert.deepEqual(h2.result(id),result);});
test('running command survives 55 s and two-minute cleanup, rejects second pending job',async()=>{const {h,db}=setup();await h.poll('al13',false);const id=await h.queue('al13','git_version',{});await h.poll('al13',false);db.prepare('UPDATE jobs SET created=? WHERE id=?').run(Date.now()-600000,id);h.lastCleanup=0;await h.poll('al13',true);assert.equal(h.status(id).state,'claimed');await assert.rejects(h.queue('al13','git_version',{}),/pending/);assert.equal(await h.cancel(id),false);assert.equal(await h.finish('al13',id,result),true);assert.equal(h.status(id).state,'succeeded');});
test('cancel queued, expire unclaimed without running it, retain error result',async()=>{const {h,db}=setup();await h.poll('al13',false);let id=await h.queue('al13','git_version',{});assert.equal(await h.cancel(id),true);assert.equal(h.status(id).state,'cancelled');assert.equal(await h.poll('al13',false),null);id=await h.queue('al13','git_version',{});db.prepare('UPDATE jobs SET created=? WHERE id=?').run(Date.now()-project.timing.queuedMs-1,id);assert.equal(h.status(id).state,'expired');assert.equal(await h.poll('al13',false),null);id=await h.queue('al13','git_version',{});await h.poll('al13',false);await h.finish('al13',id,{...result,isError:true});assert.equal(h.status(id).state,'failed');});
test('uncertain outcome is never automatically replayed; results expire',async()=>{const {h,db}=setup();await h.poll('al13',false);const id=await h.queue('al13','git_version',{});await h.poll('al13',false);db.prepare('UPDATE jobs SET created=? WHERE id=?').run(Date.now()-7201000,id);assert.equal(h.status(id).state,'uncertain');assert.equal(await h.poll('al13',false),null);db.prepare('UPDATE jobs SET created=? WHERE id=?').run(Date.now()-86401000,id);h.lastCleanup=0;await h.poll('al13',false);assert.equal(h.status(id),null);});

test('pause blocks new work, websocket only signals, preview stays isolated',async()=>{
  const {h}=setup();
  const messages=[];
  h.ctx.getWebSockets=id=>[{send:value=>messages.push([id,value])}];
  await h.poll("ar",false,1,{paused:true});
  await assert.rejects(h.queue("ar","powershell_run",{}),/paused/);
  await h.poll("ar",false,1);
  const id=await h.queue("ar","powershell_run",{script:"Get-Date"});
  assert.deepEqual(messages,[["ar","ready"]]);
  assert.equal(h.progress("ar",id,"early"),false);
  await h.poll("ar",false,1);
  assert.equal(h.progress("al13",id,"wrong"),false);
  assert.equal(h.progress("ar",id,"x".repeat(2049)),false);
  assert.equal(h.progress("ar",id,"partial"),true);
  assert.equal(h.output(id).preview,"partial");
  await h.finish("ar",id,result);
  assert.deepEqual(h.output(id),{state:"succeeded",preview:null,result});
});

test("restarted idle session releases lost claim without replay, and accepts a late result", async()=>{
  const {h}=setup();
  const originalNow=Date.now;
  let now=originalNow();
  Date.now=()=>now;
  try {
    const session="00000000-0000-4000-8000-000000000001";
    const other="00000000-0000-4000-8000-000000000002";
    const idle={jobSession:session,activeJobId:null};
    const busy={jobSession:session,activeJobId:"00000000-0000-4000-8000-000000000003"};
    await h.poll("ar",false);
    const id=await h.queue("ar","git_version",{});
    assert.equal((await h.poll("ar",false)).id,id);
    now+=30000;
    await h.poll("ar",false,1,idle);
    assert.equal(h.status(id).state,"claimed");
    now+=11000;
    await h.poll("ar",true,1,busy);
    assert.equal(h.status(id).state,"claimed");
    await h.poll("ar",false,1,idle);
    now+=11000;
    await h.poll("ar",false,1,{jobSession:other,activeJobId:null});
    assert.equal(h.status(id).state,"claimed");
    now+=11000;
    await h.poll("ar",false,1,{jobSession:other,activeJobId:null});
    assert.equal(h.status(id).state,"uncertain");
    const next=await h.queue("ar","git_version",{});
    assert.notEqual(next,id);
    assert.equal((await h.poll("ar",false,1,{jobSession:other,activeJobId:null})).id,next);
    assert.equal(h.status(next).state,"claimed");
    assert.equal(await h.finish("ar",id,result),true);
    assert.equal(h.status(id).state,"succeeded");
    assert.equal(h.status(next).state,"claimed");
  } finally {Date.now=originalNow;}
});
test("legacy or invalid idle reports cannot release claims",async()=>{
  const {h,db}=setup();
  await h.poll("ar",false);
  const id=await h.queue("ar","git_version",{});
  await h.poll("ar",false);
  db.prepare("UPDATE jobs SET created=? WHERE id=?").run(Date.now()-60000,id);
  await h.poll("ar",false,1,{jobSession:"invalid",activeJobId:null});
  await h.poll("ar",false,1,{jobSession:"00000000-0000-4000-8000-000000000001",activeJobId:id});
  await h.poll("ar",false);
  assert.equal(h.status(id).state,"claimed");
});
