// Демо: Сверяет свойства конкретной preview-сборки: журнал, доставку файлов и проверяемые при сборке модули.
import {test} from "node:test";
import {policy} from "../policy.mjs";
import assert from "node:assert/strict";
import {transfer} from "../worker/transfer.mjs";
import {eventName,category} from "../agent/monitor.mjs";
import {validate} from "../worker/tool-catalog.mjs";
import {readFile} from "node:fs/promises";
import {createHash,randomUUID} from "node:crypto";

// Демо: Проверка поведения «Имена в журнале показывают только разрешённые MCP и скрывают параметры». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Имена в журнале показывают только разрешённые MCP и скрывают параметры",t=>{
 const original=policy.localTools;
 // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь.
 t.after(()=>{policy.localTools=original;});
 const job={tool:"call_local_mcp",args:{source:"terminal",tool:"run_command",args:{command:"private"}}};
 policy.localTools={};
 assert.equal(eventName(job),"call_local_mcp");
 policy.localTools={terminal:["run_command"]};
 assert.equal(eventName(job),"call_local_mcp/terminal/run_command");
 job.args.tool="private"; assert.equal(eventName(job),"call_local_mcp");
 assert.equal(category({isError:true,content:[{text:'{"timed_out":true}'}]}),"timeout");
 assert.throws(()=>validate("window_focus",{pid:-1}));
 assert.throws(()=>validate("clipboard_write",{}));
});
// Демо: Проверка поведения «transfer validates hash and retains sessions after a lost write acknowledgement». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("transfer validates hash and retains sessions after a lost write acknowledgement",async()=>{
 const data=Buffer.from("A"),sha256=createHash("sha256").update(data).digest("hex"),id=randomUUID();
 const args={from:"ar",to:"al13",source:"a",destination:"b",sha256,transfer_id:id};
 const closed=[];let count=0;
 // Демо: На вход получает «tool», «a». Для работы обращается к «Error». Ответ передаётся туда, откуда вызвали функцию.
 const call=async (tool,a)=>{
   if(tool==="file_open")return{size:1,transfer_id:id,sha256,offset:0,complete:false};
   if(tool==="file_read_chunk")return {offset:0,data_base64:data.toString("base64"),next_offset:1,eof:true};
   if(tool==="file_write_chunk"){count++;throw Error("timeout");}
   if(tool==="file_close")closed.push(a.device);
 };
 await assert.rejects(transfer(args,call),/timeout/);
 assert.equal(count,1);
 assert.deepEqual(closed,[]);
});
// Демо: Проверка поведения «approval modules match pinned digests». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("approval modules match pinned digests",async()=>{
 const hashes=JSON.parse(await readFile(new URL("../agent/integrity.json",import.meta.url),"utf8"));
 for(const name of ["consent_terminal.py","desktop.py","codex-consent.py","usage_history.py","windows-tools.mjs","codex-workspace.mjs"]){
   const b=await readFile(new URL("../agent/"+name,import.meta.url));
   assert.equal(hashes[name],createHash("sha256").update(b).digest("hex"),name);
 }
});
