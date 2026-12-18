// Демо: Подготовительные проверки исходников и согласованности файлов перед сборкой.
// Run only on a trusted working tree. This never runs on agent startup.
import {readFile,writeFile,rename,rm} from "node:fs/promises";
import {createHash,randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import {join,resolve} from "node:path";
import {devices} from "../devices.mjs";
import project from "../agent/project.json" with {type:"json"};
const root=fileURLToPath(new URL("../",import.meta.url));
// Демо: На вход получает «p». Для работы обращается к «Number.isSafeInteger», «Error», «test».
export function validateProject(p){
  const t=p.timing;
  for(const name of ["pollMs","requestMs","backoffMaxMs","queuedMs","waitMs","offlineMs"]){
    if(!Number.isSafeInteger(t?.[name]) || t[name]<250 || t[name]>3600000)
      throw Error("Invalid timing: "+name);
  }
  if(t.pollMs>=t.queuedMs || t.queuedMs>=t.waitMs || t.pollMs>=t.offlineMs || t.backoffMaxMs<t.pollMs)
    throw Error("Inconsistent timing settings");
  if (p.maxParallelJobs !== undefined &&
      (!Number.isSafeInteger(p.maxParallelJobs) || p.maxParallelJobs < 1 || p.maxParallelJobs > 20))
    throw Error("Invalid maxParallelJobs");
  if(!/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(p.repository) || p.repository.includes("..") ||
     !/^https:\/\/[a-z0-9.-]+\.workers\.dev$/.test(p.workerOrigin) ||
     !Number.isSafeInteger(p.build)||p.build<1 ||
     !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/.test(p.version) ||
     !/^[a-z0-9_-]+$/i.test(p.channel))throw Error("Check agent/project.json");
}
// Демо: На вход получает «dir», «write». Для работы обращается к «digest», «update», «createHash». Ответ передаётся туда, откуда вызвали функцию.
export async function prepare(dir,write=false){
  const files=["desktop.py","consent_terminal.py","codex-consent.py","usage_history.py","windows-tools.mjs","codex-workspace.mjs"];
  const hashes={};
  for(const name of files)
    hashes[name]=createHash("sha256").update(await readFile(join(dir,name))).digest("hex");
  const path=join(dir,"integrity.json");
  const expected=JSON.stringify(hashes,null,2)+"\n";
  const old=await readFile(path,"utf8").catch(e=>{if(e.code!=="ENOENT") throw e;return "";});
  if(old.replaceAll("\r\n","\n")===expected)return false;
  if(!write)throw Error("Approval modules changed. Review git diff, then run node scripts/prepare.mjs --write");
  const tmp=path+"."+randomUUID();
  try {await writeFile(tmp,expected,{flag:"wx"});await rename(tmp,path);}
  finally {await rm(tmp,{force:true});}
  return true;
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  validateProject(project);
  if(!devices.length)throw Error("Select at least one device before packaging");
  const changed=await prepare(join(root,"agent"),process.argv.includes("--write"));
  console.log(changed?"Updated integrity.json":"Project checks passed");
}
