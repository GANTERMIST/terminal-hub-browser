// Демо: Проверяет сценарии долгих заданий: получение ID, дальнейший опрос состояния и выдачу результата.
import project from "../agent/project.json" with {type:"json"};
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, TerminalHub } from './queue-fixture.mjs';
const result = {content:[{type:'text',text:'OK'}]};
// Демо: Проверка поведения «submit, claim, repeated status and repeated finish, after object restart». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('submit, claim, repeated status and repeated finish, after object restart',async()=>{const {h,storage}=setup();await h.poll('al13',false);const id=await h.queue('al13','git_version',{});assert.equal(h.status(id).state,'queued');assert.equal((await h.poll('al13',false)).id,id);assert.equal(h.status(id).state,'claimed');assert.equal(await h.poll('al13',false),null);assert.equal(await h.finish('ar',id,result),false);assert.equal(await h.finish('al13',id,result),true);assert.equal(await h.finish('al13',id,{content:[{type:'text',text:'changed'}]}),true);const h2=new TerminalHub({storage},{});assert.equal(h2.status(id).state,'succeeded');assert.deepEqual(h2.status(id).result,result);assert.deepEqual(h2.result(id),result);assert.deepEqual(h2.result(id),result);});
// Демо: Проверка поведения «running command survives 55 s and two-minute cleanup, rejects second pending job». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('running command survives 55 s and two-minute cleanup, rejects second pending job',async()=>{const {h,db}=setup();await h.poll('al13',false);const id=await h.queue('al13','git_version',{});await h.poll('al13',false);db.prepare('UPDATE jobs SET created=? WHERE id=?').run(Date.now()-600000,id);h.lastCleanup=0;await h.poll('al13',true);assert.equal(h.status(id).state,'claimed');await assert.rejects(h.queue('al13','git_version',{}),/pending/);assert.equal(await h.cancel(id),false);assert.equal(await h.finish('al13',id,result),true);assert.equal(h.status(id).state,'succeeded');});
// Демо: Проверка поведения «cancel queued, expire unclaimed without running it, retain error result». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('cancel queued, expire unclaimed without running it, retain error result',async()=>{const {h,db}=setup();await h.poll('al13',false);let id=await h.queue('al13','git_version',{});assert.equal(await h.cancel(id),true);assert.equal(h.status(id).state,'cancelled');assert.equal(await h.poll('al13',false),null);id=await h.queue('al13','git_version',{});db.prepare('UPDATE jobs SET created=? WHERE id=?').run(Date.now()-project.timing.queuedMs-1,id);assert.equal(h.status(id).state,'expired');assert.equal(await h.poll('al13',false),null);id=await h.queue('al13','git_version',{});await h.poll('al13',false);await h.finish('al13',id,{...result,isError:true});assert.equal(h.status(id).state,'failed');});
// Демо: Проверка поведения «uncertain outcome is never automatically replayed; results expire». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('uncertain outcome is never automatically replayed; results expire',async()=>{const {h,db}=setup();await h.poll('al13',false);const id=await h.queue('al13','git_version',{});await h.poll('al13',false);db.prepare('UPDATE jobs SET created=? WHERE id=?').run(Date.now()-7201000,id);assert.equal(h.status(id).state,'uncertain');assert.equal(await h.poll('al13',false),null);db.prepare('UPDATE jobs SET created=? WHERE id=?').run(Date.now()-86401000,id);h.lastCleanup=0;await h.poll('al13',false);assert.equal(h.status(id),null);});

// Демо: Проверка поведения «pause blocks new work, websocket only signals, preview stays isolated». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('pause blocks new work, websocket only signals, preview stays isolated',async()=>{
  const {h}=setup();
  const messages=[];
  // Демо: На вход получает «id». Ответ передаётся туда, откуда вызвали функцию.
  h.ctx.getWebSockets=id=>[{send:value=>messages.push([id,value])}];
  await h.poll("ar",false,1,{paused:true});
  await assert.rejects(h.queue("ar","powershell_run",{}),/paused/);
  await h.poll("ar",false,1,{paused:false});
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

// Демо: Проверка поведения «dashboard uses only chosen interval and aligns minute buckets». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("dashboard uses only chosen interval and aligns minute buckets",async()=>{
  const {h,db}=setup();
  const end=Math.floor(Date.now()/60000)*60000-60000, from=end-120000;
  db.prepare("INSERT INTO network_samples VALUES (?,?,?)").run("ar",from/60000-1,999);
  db.prepare("INSERT INTO network_samples VALUES (?,?,?)").run("ar",from/60000,20);
  db.prepare("INSERT INTO network_samples VALUES (?,?,?)").run("ar",from/60000+1,40);
  db.prepare("INSERT INTO network_samples VALUES (?,?,?)").run("ar",end/60000,999);
  const add=db.prepare("INSERT INTO timings VALUES (?,?,?,?,?,?)");
  add.run("before","ar",from-200,0,from-100,50);
  add.run("inside","ar",from,0,from+100,50);
  add.run("after","ar",end,0,end+100,50);
  const row=(await h.dashboard({from,to:end}))[0];
  assert.equal(row.count,1);
  assert.equal(row.start,from);
  assert.deepEqual(row.network,[{rtt:20},{rtt:40}]);
  assert.equal(row.commands[0].count,1);
});
