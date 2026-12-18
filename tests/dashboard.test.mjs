// Демо: Проверяет данные, которые сервер готовит для панели устройств.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readFile } from 'node:fs/promises';
import { setup } from './queue-fixture.mjs';
import { plot } from '../worker/charts.mjs';

// Демо: Проверка поведения «empty new minute extends the chart without rescanning or mutating its previous response». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('empty new minute extends the chart without rescanning or mutating its previous response', async context => {
  const now = Math.floor(Date.now() / 60000) * 60000;
  context.mock.timers.enable({ apis:['Date'], now });
  const { h: hub, db, counts } = setup();
  const add = db.prepare('INSERT INTO timings VALUES (?,?,?,?,?,?)');
  for (let index = 1; index <= 50; index++) add.run('sample'+index, 'ar', now-5000, 0, now-index, 0);
  const initial = (await hub.dashboard())[0];
  assert.equal(initial.commands.length, 60);
  context.mock.timers.tick(15000);
  counts.rows = 0;
  const next = (await hub.dashboard())[0];
  assert.equal(initial.commands.length, 60);
  assert.equal(next.commands.length, 61);
  assert.equal(next.commands.at(-1).count, 0);
  assert.equal(next.count, 50);
  assert(counts.rows < 10);
});

// Демо: Проверка поведения «summary follows half-open bounds, exact p95, device isolation and late results». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('summary follows half-open bounds, exact p95, device isolation and late results', async context => {
  const minute = 60000;
  const now = Math.floor(Date.now() / minute) * minute + 20000;
  context.mock.timers.enable({ apis:['Date'], now });
  const { h: hub, db, counts } = setup();
  await hub.poll('ar', false);
  const add = db.prepare('INSERT INTO timings VALUES (?,?,?,?,?,?)');
  for (let index = 1; index <= 20; index++) add.run('test'+index, 'ar', now-1000-index, 1, now-1000, index);
  add.run('edge', 'ar', now-50, 10, now, null);
  add.run('other', 'al13', now-80, 0, now-50, 0);
  const initial = await hub.dashboard();
  assert.equal(initial[0].count, 20);
  assert.equal(initial[0].p95, 20);
  assert.deepEqual(initial[0].commands.at(-1), { count:20, avg:12, p95:20, queue:1, execution:11, transfer:0 });
  assert.equal(initial[1].count, 1);
  context.mock.timers.tick(1);
  const moved = (await hub.dashboard())[0];
  assert.equal(moved.count, 21);
  assert.equal(moved.last.finished, now);
  assert.equal(moved.commands.at(-1).execution, null);
  counts.rows = 0;
  context.mock.timers.tick(5000);
  assert.equal((await hub.dashboard())[0].count, 21);
  assert(counts.rows < 10);
  const id = await hub.queue('ar', 'git_version', {});
  await hub.poll('ar', false);
  await hub.finish('ar', id, { content:[] }, 0);
  context.mock.timers.tick(1);
  assert.equal((await hub.dashboard())[0].count, 22);
  for (let index = 0; index < 100; index++) {
    const fixed = { from:now-60000-index, to:now };
    assert.equal((await hub.dashboard(fixed))[0].count, 20);
  }
  assert.equal(hub.commandHistory.size, 2);
  context.mock.timers.tick(3600000 + minute);
  assert.equal((await hub.dashboard())[0].count, 0);
});

// Демо: Проверка поведения «tool metrics count errors and repeated finish deliveries without replacing the first result». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('tool metrics count errors and repeated finish deliveries without replacing the first result', async context => {
  const now = Math.floor(Date.now()/60000)*60000;
  context.mock.timers.enable({apis:['Date'], now});
  const {h:hub} = setup();
  await hub.poll('ar', false, 1);
  const okId = await hub.queue('ar','git_version',{});
  await hub.poll('ar', false, 1);
  context.mock.timers.tick(10);
  const success = {content:[{type:'text',text:'ok'}]};
  assert.equal(await hub.finish('ar',okId,success,10),true);
  context.mock.timers.tick(1);
  assert.equal((await hub.dashboard())[0].retries,0);
  assert.equal(await hub.finish('ar',okId,{...success,isError:true},10),true);
  const errorId = await hub.queue('ar','powershell_run',{script:'Get-Date'});
  await hub.poll('ar', false, 1);
  context.mock.timers.tick(30);
  assert.equal(await hub.finish('ar',errorId,{...success,isError:true},30),true);
  context.mock.timers.tick(1);
  const row = (await hub.dashboard())[0];
  assert.equal(row.errors,1);
  assert.equal(row.retries,1);
  assert.deepEqual(row.tools.map(({tool,count,errors,retries,average,p95})=>({tool,count,errors,retries,average,p95})),[
    {tool:'git_version',count:1,errors:0,retries:1,average:10,p95:10},
    {tool:'powershell_run',count:1,errors:1,retries:0,average:30,p95:30},
  ]);
  assert.equal(hub.status(okId).state,'succeeded');
  assert.deepEqual(hub.status(okId).result,success);
});

// Демо: Проверка поведения «tool metrics cleanup removes expired and orphaned rows with their timings». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('tool metrics cleanup removes expired and orphaned rows with their timings', async context => {
  const now = Date.now();
  context.mock.timers.enable({apis:['Date'], now});
  const {h:hub,db} = setup();
  db.prepare('INSERT INTO timings VALUES (?,?,?,?,?,?)').run('expired','ar',now-30*86400000-1,0,now-30*86400000,1);
  db.prepare('INSERT INTO tool_metrics VALUES (?,?,?,?)').run('expired','git_version',0,1);
  db.prepare('INSERT INTO tool_metrics VALUES (?,?,?,?)').run('orphan','git_version',0,1);
  await hub.poll('ar',false,1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM timings WHERE id=?').get('expired').count,0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tool_metrics').get().count,0);
});

// Демо: Проверка поведения «legacy timing rows migrate to tool/error aggregates and cache survives DO reconstruction». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('legacy timing rows migrate to tool/error aggregates and cache survives DO reconstruction', async context => {
  const now = Date.now();
  context.mock.timers.enable({apis:['Date'], now});
  const {h:hub,storage,db} = setup(db => {
    db.exec("CREATE TABLE timings (id TEXT PRIMARY KEY, device TEXT, claimed INTEGER, queued INTEGER, finished INTEGER, execution INTEGER)");
    db.exec("CREATE TABLE jobs (id TEXT PRIMARY KEY,device TEXT NOT NULL,tool TEXT NOT NULL,args TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,result TEXT)");
    db.prepare("INSERT INTO timings VALUES (?,?,?,?,?,?)").run('legacy','ar',now-100,5,now,20);
    db.prepare("INSERT INTO jobs VALUES (?,?,?,?,?,?,?)").run('legacy','ar','powershell_run','{}','done',now-100,JSON.stringify({isError:true,content:[]}));
  });
  context.mock.timers.tick(1);
  const migrated = (await hub.dashboard())[0];
  assert.equal(migrated.errors,1);
  assert.equal(migrated.tools[0].tool,'powershell_run');
  assert.equal(migrated.tools[0].p95,105);
  const restored = new (hub.constructor)({storage},{});
  assert.deepEqual((await restored.dashboard())[0],migrated);
  db.close();
});

// Демо: Проверка поведения «panel history uses bounded index searches, including the aggregate returning one row». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('panel history uses bounded index searches, including the aggregate returning one row', async context => {
  context.mock.timers.enable({apis:['Date'], now:Date.now()});
  const { h:hub, db, storage } = setup();
  const execute = storage.sql.exec;
  const plans = new Map();
  // Демо: На вход получает «query», «args». Для работы обращается к «test», «all», «db.prepare». Ответ передаётся туда, откуда вызвали функцию.
  storage.sql.exec = (query,...args) => {
    if (/^SELECT .* FROM (timings|network_samples|connections) /.test(query)) {
      plans.set(query,db.prepare('EXPLAIN QUERY PLAN '+query).all(...args).map(row=>row.detail).join(' '));
    }
    return execute(query,...args);
  };
  await hub.list(true,'month',false);
  context.mock.timers.tick(15000);
  await hub.list(true,'month',false);
  assert.equal(plans.size,3);
  for (const [query,plan] of plans) {
    assert.doesNotMatch(query,/connections/);
    assert.match(plan,/SEARCH (timings|network_samples) USING (COVERING )?INDEX/);
    assert.match(plan,/device=\? AND (finished|minute)>\? AND (finished|minute)<\?/);
  }
  db.close();
});

// Демо: Проверка поведения «moving month matches cold calculations across boundaries and skips unused connection history». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('moving month matches cold calculations across boundaries and skips unused connection history', async context => {
  const start = Date.UTC(2026,11,14,6,59,30);
  context.mock.timers.enable({apis:['Date'], now:start});
  const { h:hub, db, counts } = setup();
  const add = db.prepare('INSERT INTO timings VALUES (?,?,?,?,?,?)');
  const earliest = start-30*86400000;
  for (let index=1; index<=100; index++) add.run('mid'+index,'ar',start-1000-index,0,start-1000,index);
  add.run('left','ar',earliest+44999,0,earliest+45000,1);
  add.run('right','ar',start,0,start+60000,60000);
  db.prepare('INSERT INTO connections VALUES (?,?)').run('ar',start);
  const initial = (await hub.dashboard('month'))[0];
  assert.equal(initial.opens,1);
  assert.equal(initial.commands.length,121);
  assert.equal(initial.count,101);
  const original = structuredClone(initial.commands);
  for (let index=1; index<=10; index++) {
    context.mock.timers.tick(15000);
    counts.rows=0;
    const cached = await hub.list(true,'month',false);
    if (![4,5].includes(index)) assert(counts.rows<10);
    assert.equal(cached[0].commands.length,index===2?120:121);
    assert.equal(cached[0].count,index===4?100:101);
    assert.equal('links' in cached[0],false);
    hub.commandHistory.clear();
    assert.deepEqual(cached,await hub.dashboard('month',false));
  }
  assert.deepEqual(initial.commands,original);
  db.close();
});

// Демо: Проверка поведения «cleanup invalidates summaries only when persisted timings actually expire». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('cleanup invalidates summaries only when persisted timings actually expire', async context => {
  const now = Date.now();
  context.mock.timers.enable({apis:['Date'], now});
  const { h:hub, db } = setup();
  db.prepare('INSERT INTO timings VALUES (?,?,?,?,?,?)').run('late','ar',now-30*86400000-1,0,now-1,1);
  assert.equal((await hub.dashboard())[0].count,1);
  await hub.poll('ar',false);
  assert.equal((await hub.dashboard())[0].count,0);
  context.mock.timers.tick(60000);
  await hub.poll('ar',false);
  assert.equal(hub.commandHistory.size,2);
  db.close();
});

// Демо: Проверка поведения «chart reuses parsed data and schedules one frame per pointer burst». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('chart reuses parsed data and schedules one frame per pointer burst', () => {
  const listeners = new Map();
  let parses = 0, paints = 0, points = 0;
  const metrics = Array.from({length:3}, () => ({dataset:{unit:''},querySelector:()=>({}),
    setAttribute(){},style:{getPropertyValue:()=>'red'}}));
  const frames = [];
  const canvas = { clientWidth:500, clientHeight:200, matches:() => true,
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Proxy». Ответ передаётся туда, откуда вызвали функцию.
    getContext:() => new Proxy({ clearRect() { paints++; }, arc(){points++;}, measureText:() => ({width:10}) },
      { get:(target, name) => target[name] ?? (() => {}) }) };
  const chart = { dataset:{ range:'{"from":0,"to":600000}', get values() {
    parses++;
    return JSON.stringify([{ series:metrics.map(()=>Array(10).fill(5)), start:0, end:600000, interval:60000 }]);
  } }, querySelector:selector => selector === 'canvas' ? canvas : {}, querySelectorAll:selector => selector==='[data-metric]'?metrics:[] };
  const view = { querySelector:() => chart, addEventListener:(name, handler) => listeners.set(name, handler) };
  runInNewContext(plot, { view, window:{ addEventListener() {} }, location:{ search:'' }, URLSearchParams,
    // Демо: На вход получает «handler». Ответ передаётся туда, откуда вызвали функцию.
    requestAnimationFrame(handler) { frames.push(handler); return frames.length; } });
  for (let index = 0; index < 1000; index++) listeners.get('pointermove')({ target:canvas, offsetX:index%500 });
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.equal(paints, 2);
  assert.equal(points, 60);
  assert.equal(parses, 1);
});

// Демо: Проверка поведения «zoom at the minute limit skips requests and dragging uses the visible scale». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('zoom at the minute limit skips requests and dragging uses the visible scale', () => {
  const handlers = {}, queries = [];
  const start = Math.floor(Date.now()/60000)*60000-3600000;
  const canvas = {clientWidth:500,clientHeight:220,matches:()=>true,setPointerCapture(){},
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Proxy». Ответ передаётся туда, откуда вызвали функцию.
    getContext:()=>new Proxy({measureText:()=>({width:10})},{get:(target,name)=>target[name]??(()=>{})})};
  const chart = {dataset:{range:JSON.stringify({from:start,to:start+60000}),
    values:JSON.stringify([{start,interval:60000,end:start+3600000,series:[Array(60).fill(5)]}])},
    // Демо: На вход получает «name». Ответ передаётся туда, откуда вызвали функцию.
    querySelector:name=>name==='canvas'?canvas:{},querySelectorAll:()=>[]};
  const page = {view:{querySelector:()=>chart,addEventListener(name,handler){handlers[name]=handler;}},
    window:{addEventListener(){}},location:{search:''},URLSearchParams,requestAnimationFrame:()=>1,
    // Демо: На вход получает «query».
    setQuery(query){queries.push(query);}};
  runInNewContext(plot,page);
  page.zoom(0.8,0.5);
  assert.equal(queries.length,0);
  page.selectRange(start+600000,start+1200000);
  const event = {target:canvas,pointerType:'mouse',button:0,offsetX:38};
  handlers.pointerdown(event);
  handlers.pointermove({...event,offsetX:262});
  handlers.pointerup({...event,offsetX:262});
  assert.equal(queries[1],`from=${start+600000}&to=${start+900000}`);
});

// Демо: Проверка поведения «refresh drops stale responses, debounces changes and reports timeouts». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('refresh drops stale responses, debounces changes and reports timeouts', async () => {
  const source = await readFile(new URL('../worker/panel.mjs', import.meta.url), 'utf8');
  const script = source.split('const refresh = `')[1].split('${plot}')[0];
  const timers = new Map(), requests = [];
  const view = { querySelector:() => null, addEventListener() {}, innerHTML:'initial' };
  const status = {};
  const page = {
    document:{ querySelector:name => name === '#view' ? view : status, addEventListener() {} },
    history:{ replaceState() {} }, location:{ search:'' }, window:{ addEventListener() {}, scrollTo() {} },
    // Демо: На вход получает «action», «delay». Ответ передаётся туда, откуда вызвали функцию.
    setTimeout(action, delay) { timers.set(action, delay); return action; },
    // Демо: На вход получает «action». Для работы обращается к «timers.delete».
    clearTimeout(action) { timers.delete(action); },
    // Демо: На вход получает «url», «options». Для работы обращается к «Promise». Ответ передаётся туда, откуда вызвали функцию.
    fetch(url, options) { return new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })); },
    AbortController, drag:null, draw() {},
  };
  runInNewContext(script, page);
  const first = page.update();
  page.setQuery('period=day');
  page.setQuery('period=week');
  assert(requests[0].options.signal.aborted);
  requests[0].resolve({ status:401 });
  await first;
  assert.equal(view.innerHTML, 'initial');
  assert.deepEqual([...timers.values()], [250]);
  const action = [...timers.keys()][0];
  timers.delete(action);
  action();
  assert.equal(requests.length, 2);
  assert.match(requests[1].url, /period=week$/);
  const timeout = [...timers.keys()][0];
  timeout();
  assert(requests[1].options.signal.aborted);
  requests[1].reject(Error('timeout'));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(status.textContent, /Нет связи/);
  assert.deepEqual([...timers.values()], [15000]);
});

// Демо: Проверка поведения «a slow refresh respects new edits and drag, and access denial stops updates». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('a slow refresh respects new edits and drag, and access denial stops updates', async () => {
  const source = await readFile(new URL('../worker/panel.mjs', import.meta.url), 'utf8');
  const script = source.split('const refresh = `')[1].split('${plot}')[0];
  const handlers = {}, timers = new Set();
  const view = { innerHTML:'original', querySelector:()=>null, replaceChildren(){this.innerHTML='';},
    // Демо: На вход получает «name», «callback».
    addEventListener(name,callback){handlers[name]=callback;} };
  let finish, requests=0, redirected=false;
  const page = {
    document:{querySelector:name=>name==='#view'?view:{}, addEventListener(){}},
    window:{addEventListener(){},scrollTo(){}}, location:{search:'',replace(){redirected=true;}},
    // Демо: На вход получает «action». Для работы обращается к «timers.add». Ответ передаётся туда, откуда вызвали функцию.
    setTimeout(action){timers.add(action);return action;},clearTimeout(action){timers.delete(action);},
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Promise». Ответ передаётся туда, откуда вызвали функцию.
    fetch(){requests++;return new Promise(resolve=>{finish=resolve;});},AbortController,drag:null,draw(){},
  };
  runInNewContext(script,page);
  for (const edit of [()=>handlers.input(),()=>{page.drag={};}]) {
    const pending = page.update();
    finish({ok:true,headers:{get:()=>'1'},text:async()=>{edit();return 'stale';}});
    await pending;
    assert.equal(view.innerHTML,'original');
    page.drag=null;
  }
  const pending = page.update();
  finish({status:401});
  await pending;
  await page.update(true);
  assert.equal(requests,3);
  assert.equal(view.innerHTML,'');
  assert.equal(view.hidden,true);
  assert(redirected);
  assert.equal(timers.size,0);
});

// Демо: Проверка поведения «local dashboard bounds slow requests, clears hidden data and stops on denial». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('local dashboard bounds slow requests, clears hidden data and stops on denial', async () => {
  const source = await readFile(new URL('../dashboard.html',import.meta.url),'utf8');
  const nodes = {refresh:{},device:{},status:{},rows:{replaceChildren(){this.textContent='';}}};
  const handlers = {}, timers = new Map(), requests = [];
  const page = {
    document:{hidden:false,getElementById:id=>nodes[id],addEventListener(name,callback){handlers[name]=callback;}},
    location:{hash:'',pathname:'/'},history:{replaceState(){}},window:{addEventListener(){}},AbortController,
    // Демо: На вход получает «action», «delay». Ответ передаётся туда, откуда вызвали функцию.
    setTimeout(action,delay){timers.set(action,delay);return action;},clearTimeout(action){timers.delete(action);},
    // Демо: На вход получает «url», «options». Для работы обращается к «Promise». Ответ передаётся туда, откуда вызвали функцию.
    fetch(url,options){return new Promise(resolve=>requests.push({resolve,signal:options.signal}));},
  };
  runInNewContext(source.split('<script>')[1].split('</script>')[0],page);
  for (let index=0;index<20;index++) await nodes.refresh.onclick();
  assert.equal(requests.length,1);
  assert.deepEqual([...timers.values()],[10000]);
  [...timers.keys()][0]();
  assert(requests[0].signal.aborted);
  requests[0].resolve({status:403});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual([...timers.values()],[5000]);
  const pending = nodes.refresh.onclick();
  requests[1].resolve({ok:true,json:async()=>{
    page.document.hidden=true;
    handlers.visibilitychange();
    return {state:{device:'stale'},jobs:[]};
  }});
  await pending;
  assert.doesNotMatch(nodes.device.textContent,/STALE/);
  assert.equal(timers.size,0);
  page.document.hidden=false;
  handlers.visibilitychange();
  requests[2].resolve({status:403});
  await new Promise(resolve=>setImmediate(resolve));
  await nodes.refresh.onclick();
  assert.equal(requests.length,3);
  assert.equal(timers.size,0);
});
