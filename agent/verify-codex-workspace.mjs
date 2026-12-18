// Демо: Проверяет сценарии работы с файлами через локальные инструменты рабочей папки.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { writeFile, unlink, rmdir } from "node:fs/promises";
import assert from "node:assert/strict";
const client=new Client({name:"hub-verify",version:"1"});
const root=join(process.env.USERPROFILE,"Documents","Terminal Hub Workspace");
const folder="verify-"+randomUUID();
const path=folder+"/sample.txt";
const imagePath=folder+"/sample.png";
const mode=process.argv[2]??"codex-workspace";
// Демо: На вход получает «name», «args». Для работы обращается к «client.callTool», «assert». Ответ передаётся туда, откуда вызвали функцию.
async function call(name,args) {
  const r=await client.callTool(mode==="server"?{name:"call_local_mcp",arguments:{device:"local",source:"codex",tool:name,args}}:{name,arguments:args});
  assert(!r.isError,JSON.stringify(r));return r.content[0];
}
try{
 await client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL("./"+mode+".mjs",import.meta.url))],env:process.env}));
 const list=mode==="server"?JSON.parse((await client.callTool({name:"list_local_mcp",arguments:{device:"local"}})).content[0].text).codex:(await client.listTools()).tools;
 assert.equal(list.length,8,JSON.stringify(list)); console.log("Каталог:",list.map(t=>t.name).join(", "));
 await call("create_directory",{path:folder});
 await call("write_file",{path,content:"Привет\n"});
 assert.equal((await call("read_file",{path})).text,"Привет\n");
 assert.equal(JSON.parse((await call("file_info",{path})).text).isFile,true);
 assert(JSON.parse((await call("list_files",{path:folder})).text).some(e=>e.fileName==="sample.txt"));
 assert(JSON.parse((await call("search_files",{query:"sample.txt"})).text).some(e=>e.path.includes(folder)));
 await call("apply_patch",{patch:["*** Begin Patch","*** Update File: "+path,"@@","-Привет","+Готово","*** End Patch"].join("\n")});
 assert.equal((await call("read_file",{path})).text.trim(),"Готово");
 await writeFile(join(root,imagePath),Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jM1kAAAAASUVORK5CYII=","base64"),{flag:"wx"});
 assert.equal((await call("view_image",{path:imagePath})).mimeType,"image/png");
 await assert.rejects(call("read_file",{path:"../outside.txt"}));console.log("Проверены все 8 инструментов и граница рабочей папки.");
} finally {
 await client.close();
 await unlink(join(root,path)).catch(()=>{});
 await unlink(join(root,imagePath)).catch(()=>{});
 await rmdir(join(root,folder)).catch(()=>{});
}
