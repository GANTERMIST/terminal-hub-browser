// Демо: Подготавливает параметры форка: привязывает копию проекта к её настройкам развёртывания.
import { parseConfig } from "../worker/read-config.mjs";
import {readFile, writeFile} from "node:fs/promises";
import {validateProject} from "./prepare.mjs";
import {deviceRegistry} from "../devices.mjs";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";

// Демо: На вход получает «project», «policy», «wrangler», «args». Для работы обращается к «Error», «deviceRegistry», «validateProject». Ответ передаётся туда, откуда вызвали функцию.
export function configure(project, policy, wrangler, args) {
  const [repository, origin, account, kv, names] = args;
  if (args.length!==5 || ![account,kv].every(x=>/^[a-f0-9]{32}$/i.test(x)))
    throw Error("Use: node scripts/configure.mjs owner/repo https://name.subdomain.workers.dev ACCOUNT_ID KV_ID pc,laptop");
  const devices=names.split(",").map(s=>s.trim());
  deviceRegistry(devices);
  const next={...project,repository,workerOrigin:origin,aliases:{}};
  validateProject(next);
  const host=new URL(origin);
  if (host.origin!==origin || !/^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(host.hostname))
    throw Error("Expected an HTTPS workers.dev origin without a path");
  if(repository!==project.repository || origin!==project.workerOrigin){
    next.updateKey=null;
    next.signingKeyName="TerminalHub-"+repository.replace("/","-");
    next.build=1;
  }
  const config=structuredClone(wrangler);
  config.account_id=account;
  config.name=host.hostname.split(".")[0];
  config.kv_namespaces.find(x=>x.binding==="OAUTH_KV").id=kv;
  return [next,{...policy,devices},config];
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const paths=["agent/project.json","permissions.json","worker/wrangler.jsonc"].map(p=>new URL("../"+p,import.meta.url));
  const sources=await Promise.all(paths.map(p=>readFile(p,"utf8")));
  const values=sources.map((source,index)=>{
    const text=source.replace(/^\uFEFF/,"");
    if(index!==2) return JSON.parse(text);
    return parseConfig(text);
  });
  const output=configure(...values,process.argv.slice(2));
  try{
    for (const [i,path] of paths.entries()) await writeFile(path,JSON.stringify(output[i],null,2)+"\n");
  }catch(e){
    await Promise.allSettled(paths.map((path,i)=>writeFile(path,sources[i])));
    throw e;
  }
  console.log("Review git diff. Configure OWNER_HASH and device secrets separately. No deployment performed.");
}
