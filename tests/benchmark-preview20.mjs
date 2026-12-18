// Демо: Это замер внутри одного компьютера, а не проверка скорости интернета.
// Демо: Если в реальной работе интернет добавляет задержку, она не появится в этом числе.
// Локальный стенд Windows. Для файлов используются только данные из временного каталога.
// В рабочую очередь AR и к опубликованному Worker обращений нет.
import assert from "node:assert/strict";
import { mkdtemp, rmdir, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { adminHandlers } from "../agent/admin.mjs";
import { createResultOutbox } from "../agent/result-outbox.mjs";
import { createJobRunner } from "../agent/jobs.mjs";
import { restrictedEnvironment } from "../agent/runtime.mjs";
import { setup } from "./queue-fixture.mjs";

if (process.platform !== "win32") throw Error("Для замера нужен Windows DPAPI");
const require = createRequire(new URL("../agent/package.json", import.meta.url));
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
const root = await mkdtemp(join(tmpdir(), "terminal-hub-preview20-"));
const file = join(root, "sample.bin");
const box = createResultOutbox({directory:join(root,"results")});
const client = new Client({name:"terminal-hub-measure",version:"1.0.0"});
const log = console.log;
// Демо: На вход получает «n». Для работы обращается к «n.toFixed». Ответ передаётся туда, откуда вызвали функцию.
const rounded = n => Number(n.toFixed(2));
// Демо: На вход получает «count», «operation». Для работы обращается к «performance.now», «operation», «rounded». Ответ передаётся туда, откуда вызвали функцию.
async function measure(count, operation) {
  const samples = [];
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    await operation(i);
    samples.push(performance.now() - start);
  }
  samples.sort((a,b) => a-b);
  return {count, total_ms:rounded(samples.reduce((a,b)=>a+b,0)),
    p50_ms:rounded(samples[Math.ceil(count*.5)-1]), p95_ms:rounded(samples[Math.ceil(count*.95)-1])};
}

const metrics = {};
try {
  await client.connect(new StdioClientTransport({
    command:process.execPath, env:restrictedEnvironment(), stderr:"ignore",
    args:[fileURLToPath(new URL("../agent/server.mjs",import.meta.url))],
  }));
  const done = new Set();
  const run = createJobRunner(async (path,item) => {
    assert.equal(path,"/agent/finish");
    assert.equal(done.has(item.id),false);
    assert.ok(!item.result.isError);
    assert.match(item.result.content[0].text,/git version/i);
    done.add(item.id);
    return {ok:true};
  }, {
    outbox:box, schedule:()=>({}),
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «client.callTool». Ответ передаётся туда, откуда вызвали функцию.
    executeJob:()=>client.callTool({name:"git_version",arguments:{}}),
  });
  await run.ready;
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «run», «randomUUID». Ответ передаётся туда, откуда вызвали функцию.
  const job = () => run({id:randomUUID(),tool:"git_version",args:{}});
  console.log=()=>{};
  metrics.cold_mcp_dpapi = await measure(1,job);
  metrics.warm_mcp_dpapi = await measure(100,job);
  assert.equal(done.size,101);
  metrics.mcp_parallel_20 = await measure(1,()=>Promise.all(Array.from({length:20},job)));
  assert.equal(done.size,121);
  assert.equal((await box.list()).length,0);
  console.log=log;
  const source = randomBytes(1024*1024);
  await writeFile(file,source,{flag:"wx"});
  let prompts=0;
  const local = adminHandlers({env:restrictedEnvironment(),approve:async message=>{
    assert.ok(message.includes(file));
    prompts++;
  }});
  const handle = await local.file_open({path:file,mode:"read"});
  try {
    metrics.read_4KiB = await measure(1000,async i=>{
      const offset = (i % 256)*4096;
      const part = await local.file_read_chunk({transfer_id:handle.transfer_id,offset,length:4096});
      assert.deepEqual(Buffer.from(part.data_base64,"base64"),source.subarray(offset,offset+4096));
    });
  } finally { await local.file_close({transfer_id:handle.transfer_id}); }
  assert.equal(prompts,1);
  const {h,db} = setup();
  try {
    let pollSequence=0;
    const jobSession=randomUUID();
    // Демо: На вход получает «activeJobIds». Для работы обращается к «h.poll». Ответ передаётся туда, откуда вызвали функцию.
    const poll = activeJobIds=>h.poll("ar",!!activeJobIds.length,1,{
      jobSession,pollSequence:++pollSequence,capacity:20,maxCapacity:20,
      activeJobIds,activeJobId:activeJobIds[0]??null,
    });
    await poll([]);
    metrics.sqlite_20 = await measure(50,async ()=>{
      const ids=await Promise.all(Array.from({length:20},()=>h.queue("ar","git_version",{})));
      const active=[];
      for (const id of ids) {
        assert.equal((await poll(active)).id,id);
        active.push(id);
      }
      assert.equal(new Set(active).size,20);
      for (const id of active.reverse()) assert.equal(await h.finish("ar",id,{content:[]},0),true);
    });
    metrics.sqlite_completed = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state='done'").get().n;
    assert.equal(metrics.sqlite_completed,1000);
  } finally { db.close(); }
  log(JSON.stringify(metrics));
} finally {
  console.log=log;
  await client.close();
  box.close();
  await unlink(file).catch(e=>{if(e.code!=="ENOENT")throw e;});
  await rmdir(box.directory).catch(e=>{if(e.code!=="ENOENT")throw e;});
  await rmdir(root);
}
