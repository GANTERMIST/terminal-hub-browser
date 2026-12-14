import {test} from "node:test";
import assert from "node:assert/strict";
import {transfer} from "../worker/transfer.mjs";
import {eventName,category} from "../agent/monitor.mjs";
import {validate} from "../worker/tool-catalog.mjs";
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";

test("log names exclude command data and classify failures",()=>{
 const job={tool:"call_local_mcp",args:{source:"terminal",tool:"run_command",args:{command:"private"}}};
 assert.equal(eventName(job),"call_local_mcp/terminal/run_command");
 job.args.tool="private"; assert.equal(eventName(job),"call_local_mcp");
 assert.equal(category({isError:true,content:[{text:'{"timed_out":true}'}]}),"timeout");
 assert.throws(()=>validate("window_focus",{pid:-1}));
 assert.throws(()=>validate("clipboard_write",{}));
});
test("transfer validates hash, closes both handles, never repeats a write",async()=>{
 const args={from:"ar",to:"al13",source:"a",destination:"b",sha256:"a".repeat(64)};
 const closed=[];
 let count=0;
 const call=async (tool,a)=>{
   if(tool==="file_open")return{size:1,transfer_id:a.device};
   if(tool==="file_read_chunk")return {data_base64:"QQ==",next_offset:1};
   if(tool==="file_write_chunk"){count++;throw Error("timeout");}
   if(tool==="file_close")closed.push(a.device);
 };
 await assert.rejects(transfer({...args,sha256:"bad"},call));
 await assert.rejects(transfer(args,call),/timeout/);
 assert.equal(count,1);
 assert.deepEqual(closed.sort(),["al13","ar"]);
});
test("approval modules match pinned digests",async()=>{
 const hashes=JSON.parse(await readFile(new URL("../agent/integrity.json",import.meta.url),"utf8"));
 for(const name of ["consent_terminal.py","desktop.py","codex-consent.py","usage_history.py","windows-tools.mjs","codex-workspace.mjs"]){
   const b=await readFile(new URL("../agent/"+name,import.meta.url));
   assert.equal(hashes[name],createHash("sha256").update(b).digest("hex"),name);
 }
});
