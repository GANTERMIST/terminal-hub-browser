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
import { panel } from "../worker/panel.mjs";
import { hash } from "../worker/auth.mjs";
import { quota } from "../worker/usage.mjs";

test("Панель проверяет владельца, срок действия сеанса и выход", async () => {
  const {h,db} = setup();
  const queue = setup().h;
  const key = await hash(crypto.randomUUID());
  let reads = 0;
  const env = {
    HUB: {idFromName: x => x, get: id => id === "terminal-hub-panel-v1" ? h : queue},
    OWNER_HASH: await hash(key),
    OAUTH_KV: {get: async () => {reads++; return {at:new Date().toISOString(),used:20};}},
  };
  const origin = "https://hub.example.org";
  const get = (path, cookie="") => panel(new Request(origin+path,{headers:{cookie}}),env);
  const post = (path, value, cookie="", from=origin) => panel(new Request(origin+path,{
    method:"POST", headers:{cookie,origin:from}, body:new URLSearchParams({key:value})
  }),env);
  for(const path of ["/","/usage","/dashboard"]) {
    assert.doesNotMatch(await (await get(path)).text(), /AL13|квоты|В сети/);
  }
  assert.equal((await post("/login",key,"","https://other.invalid")).status,403);
  assert.equal((await post("/login","bad")).status,401);
  assert.equal(reads,0);
  const response = await post("/login",key);
  assert.equal(response.status,303);
  const set = response.headers.get("set-cookie");
  assert.match(set,/Secure; HttpOnly; SameSite=Strict/);
  const cookie = set.split(";")[0];
  const page = await get("/",cookie);
  assert.match(page.headers.get("content-security-policy"),/script-src 'nonce-[a-f0-9]+'/);
  const fragment = "/dashboard?fragment=1";
  assert.equal((await get(fragment)).status,401);
  const responseBody = await get(fragment,cookie);
  assert.equal(responseBody.headers.get("X-Hub-View"),"1");
  const content = await responseBody.text();
  assert.equal(content.match(/<canvas/g).length,1);
  assert.match(content,/data-metric="10"/);
  assert.doesNotMatch(content,/<script|Вход владельца/);
  assert.match(page.headers.get("cache-control"),/no-store/);
  assert.match(await page.text(),/AL13/);
  await post("/logout","",cookie);
  assert.match(await (await get("/",cookie)).text(),/Вход владельца/);
  const next = (await post("/login",key)).headers.get("set-cookie").split(";")[0];
  db.exec("UPDATE panel_sessions SET expires=0");
  assert.match(await (await get("/usage",next)).text(),/Вход владельца/);
  assert.equal((await get(fragment,cookie)).status,401);
  assert.equal(reads,2);
});

test("Квота сбрасывается по UTC и не показывает отрицательный остаток", async () => {
  const env={OAUTH_KV:{get:async()=>({at:"2026-12-13T23:00:00Z",used:100001})}};
  assert.match(await quota(env,new Date("2026-12-13T23:30:00Z")),/<strong>0<\/strong>/);
  assert.doesNotMatch(await quota(env,new Date("2026-12-14T00:00:00Z")),/<strong>/);
});

test("WebSocket привязан к устройству, повтор результата не меняет статистику", async () => {
  const {h, db} = setup();
  const socket = {send: value => {if (value !== "ready") socket.reply = JSON.parse(value).response;},
    close: code => {socket.code = code;}};
  h.ctx.getTags = () => ["ar"];
  h.ctx.getWebSockets = id => id === "ar" ? [socket] : [];
  const send = (path, body) => h.webSocketMessage(socket, JSON.stringify({seq:1,path,body}));
  await send("/agent/poll",{rttMs:150,device:"al13"});
  await assert.rejects(h.queue("ar","mouse_click",{capture_after_ms:1}), /обновите/);
  const id = await h.queue("ar","git_version",{});
  await send("/agent/poll",{rttMs:130});
  assert.equal(socket.reply.job.id,id);
  await send("/agent/finish",{id,result,executionMs:0});
  assert.equal(socket.reply.ok,true);
  await h.finish("ar",id,result,400);
  const rows = await h.list(true);
  const ar = rows.find(row=>row.device==="ar");
  assert.equal(ar.ws,true);
  assert.equal(ar.count,1);
  assert.equal(ar.last.execution,0);
  assert.equal(ar.average,ar.p95);
  assert.equal(ar.rtt,130);
  assert.equal(rows.find(row=>row.device==="al13").count,0);
  db.exec("UPDATE timings SET finished=1");
  assert.equal((await h.dashboard()).find(row=>row.device==="ar").count,0);
  await send("/agent/other",{});
  assert.equal(socket.code,1008);
});

test("Снимок отдельно запрашивается только после успешного действия", async () => {
  const {withCapture} = await import("../agent/jobs.mjs");
  const {validate} = await import("../worker/tool-catalog.mjs");
  const job = {tool:"mouse_click",args:{x:1,y:2,capture_after_ms:0}};
  validate(job.tool, job.args);
  assert.throws(()=>validate(job.tool,{...job.args,capture_after_ms:3001}));
  const calls = [];
  const combined = await withCapture(job, async j => { calls.push(j.tool);return result; });
  assert.equal(combined.content.length,2);
  assert.deepEqual(calls,["mouse_click","take_screenshot"]);
  const failed = await withCapture(job, async j => {calls.push(j.tool);return {...result,isError:true};});
  assert.equal(failed.isError,true);
  assert.equal(calls.length,3);
  const denied = await withCapture(job, async j => ({...result,isError:j.tool==="take_screenshot"}));
  assert.match(denied.content.at(-1).text,/Не повторяйте/);
});

test("Графики сохраняют пропуски, нули и границы интервалов", async () => {
  const {h,db}=setup();
  await h.poll("ar",false,1,{rttMs:0});
  const id=await h.queue("ar","git_version",{});
  await h.poll("ar",false,1,{rttMs:80});
  await h.finish("ar",id,result,0);
  db.prepare("INSERT INTO connections VALUES (?,?)").run("ar",Date.now()-4000000);
  const ar=(await h.dashboard()).find(d=>d.device==="ar");
  assert.equal(ar.network.at(-1).rtt,0);
  assert.equal(ar.network[0],null);
  assert.equal(ar.commands.at(-1).count,1);
  assert.equal(ar.commands[0].avg,null);
  assert.equal(ar.links[22],1);
  const {chartData}=await import("../worker/charts.mjs");
  const {series}=chartData(ar,[[Math.floor(ar.sampledAt/60000)*60000,30]]);
  assert.equal(series[0].at(-1),0);
  assert.equal(series[0][0],null);
  assert.equal(series[1].at(-1),1);
  assert.equal(series[5].at(-1),0);
  assert.equal(series[10].at(-1),99970);
});

test("Час, сутки, неделя и 30 дней ограничивают данные, сохраняя историю после очистки команд",async()=>{
  const {h,db}=setup();
  const {chartData}=await import("../worker/charts.mjs");
  const now=Date.now();
  const day=86400000;
  for(const [i,age] of [0,0.5,4,20,31].entries()){
    const at=now-age*day-1000;
    db.prepare("INSERT INTO timings VALUES (?,?,?,?,?,?)").run(String(i),"ar",at-150,100,at,50);
    db.prepare("INSERT INTO network_samples VALUES (?,?,?)").run("ar",Math.floor(at/60000),80);
  }
  await h.poll("ar",false,1,{rttMs:90});
  for(const [period,count,minutes,length] of [["hour",1,1,61],["day",2,10,145],["week",3,60,169],["month",4,360,121],["other",1,1,61]]){
    const row=(await h.list(true,period)).find(r=>r.device==="ar");
    assert.equal(row.count,count);
    assert.equal(row.interval,minutes*60000);
    assert.equal(row.network.length,length);
    assert.equal(row.average,250);
    const data=chartData(row,[[now-20*day,30],[now,60]]);
    assert.equal(data.series[1].reduce((a,b)=>a+(b??0),0),count);
    assert.equal(data.series[9].includes(30),period==="month");
    assert.equal(data.series[10].at(-1),99940);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM timings").get().n,4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM network_samples WHERE minute<?").get(Math.floor((now-30*day)/60000)).n,0);
});

test("Квота принимает старые и новые замеры при смене суток",async()=>{
  const now=new Date("2026-12-14T00:05:00Z");
  const points=[];
  const prev=Date.parse("2026-12-13T23:50:00Z")/1000;
  await quota({OAUTH_KV:{get:async()=>({at:now.toISOString(),used:4,history:[{at:prev,used:20},{slot:0,used:3}]})}},now,points);
  assert.deepEqual(points,[[prev*1000,20],[Date.parse("2026-12-14T00:00:00Z"),3],[now.getTime(),4]]);
});

test("Четыре независимых задания, пятое отклонено, вывод и результаты разделены",async()=>{
  const {h}=setup();
  const jobs=[];
  const poll=(paused=false)=>h.poll("ar",jobs.length>0,1,{capacity:4,activeJobIds:jobs,activeJobId:jobs[0]??null,paused});
  await poll();
  const ids=await Promise.all(Array.from({length:4},()=>h.queue("ar","git_version",{})));
  await assert.rejects(h.queue("ar","uptime",{}),/pending/);
  assert.equal(await poll(true),null);
  for(let i=0;i<4;i++){
    const job=await poll();
    assert.equal(job.parallel,true);
    jobs.push(job.id);
  }
  assert.equal(new Set(jobs).size,4);
  assert.equal((await h.list()).find(x=>x.device==="ar").pending_jobs.length,4);
  assert.equal(await poll(),null);
  for(const id of [...ids].reverse()){
    await h.finish("ar",id,{content:[{type:"text",text:id}]});
    assert.equal(h.result(id).content[0].text,id);
  }
});

test("Разные MCP могут работать одновременно, общий источник и ввод на экране заняты",async()=>{
  const {h}=setup();
  const info={capacity:4,activeJobIds:[],activeJobId:null};
  await h.poll("ar",false,1,info);
  const id=await h.queue("ar","call_local_mcp",{source:"one"});
  await h.poll("ar",false,1,info);
  await assert.rejects(h.queue("ar","call_local_mcp",{source:"one"}),/pending/);
  await assert.rejects(h.queue("ar","mouse_click",{}),/pending/);
  const other=await h.queue("ar","call_local_mcp",{source:"two"});
  assert.equal(await h.poll("ar",true,1),null);
  const second=await h.poll("ar",true,1,{capacity:4,activeJobId:id,activeJobIds:[id]});
  assert.equal(second.id,other);
  assert.equal(await h.finish("ar",id,result),true);
  assert.equal(h.status(other).state,"claimed");
});

test("Предпросмотр двух заданий PowerShell изолирован",async()=>{
  const {h}=setup();
  const info={capacity:4,activeJobIds:[],activeJobId:null};
  await h.poll("ar",false,1,info);
  const a=await h.queue("ar","powershell_run",{script:"Get-Date"});
  await h.poll("ar",false,1,info);
  const b=await h.queue("ar","powershell_run",{script:"Get-Location"});
  await h.poll("ar",true,1,{capacity:4,activeJobId:a,activeJobIds:[a]});
  assert.equal(h.progress("ar",a,"one"),true);
  assert.equal(h.progress("ar",b,"two"),true);
  assert.equal(h.output(a).preview,"one");
  await h.finish("ar",a,result);
  assert.equal(h.output(b).preview,"two");
});
