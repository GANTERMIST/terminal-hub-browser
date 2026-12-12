import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import project from "./project.json" with { type: "json" };
export const installedBuild = project.build;
const remote = "https://raw.githubusercontent.com/"+project.repository+"/";
const feed = remote + project.channel + "/windows.json";
const key = project.updateKey ? createPublicKey({format:"jwk",key:project.updateKey}) : null;
const digest = data => createHash("sha256").update(data).digest("hex");

export function authenticate(record, signer=key) {
  if (!signer) throw Error("No trusted signing key");
  const {build,commit,sha256,size,signature} = record;
  if (!Number.isSafeInteger(build) || build<1 ||
      !Number.isSafeInteger(size) || size<1 || size>16*1024*1024 ||
      typeof commit!=="string" || !/^[a-f0-9]{40}$/.test(commit) ||
      typeof sha256!=="string" || !/^[a-f0-9]{64}$/.test(sha256) ||
      typeof signature!=="string") throw Error("invalid manifest");
  const payload = ["TerminalHub-Windows-v1",build,commit,sha256,size].join("\n");
  if (!verify("sha256",Buffer.from(payload),signer,Buffer.from(signature,"base64")))
    throw Error("invalid signature");
  return {build,commit,sha256,size,signature};
}

async function download(url,limit) {
  const response = await fetch(url,{redirect:"error",signal:AbortSignal.timeout(45000),
    headers:{"cache-control":"no-cache"}});
  if (!response.ok) throw Error("HTTP "+response.status);
  const chunks=[];
  let bytes=0;
  for await (const chunk of response.body) {
    bytes+=chunk.length;
    if(bytes>limit) throw Error("download too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function optional(path) {
  try {return await readFile(path);}
  catch(e){if(e.code!=="ENOENT") throw e;return null;}
}
async function atomic(path,data) {
  const temp=path+"."+randomUUID()+".part";
  try {await writeFile(temp,data,{flag:"wx"});await rename(temp,path);}
  finally {await rm(temp,{force:true});}
}

export async function receive(dir,current=installedBuild,get=download,signer=key) {
  await mkdir(dir,{recursive:true});
  const state=join(dir,"verified.json");
  const old=await optional(state);
  const previous=old && authenticate(JSON.parse(old),signer);
  const next=authenticate(JSON.parse(await get(feed,8192)),signer);
  if (next.build < (previous?.build??0)) throw Error("rollback blocked");
  if (previous?.build===next.build && previous.sha256!==next.sha256) throw Error("build reused");
  if (next.build<=current) return "current";
  const file=join(dir,"TerminalHubSetup-"+next.build+".exe");
  const cached=await optional(file);
  if (!cached || digest(cached)!==next.sha256) {
    const data=await get(remote+next.commit+"/installer/TerminalHubSetup.exe",next.size);
    if(data.length!==next.size || digest(data)!==next.sha256) throw Error("invalid package");
    await atomic(file,data);
  }
  await atomic(state,JSON.stringify(next));
  return cached && digest(cached)===next.sha256 ? "cached" : "downloaded";
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const dir=join(process.env.LOCALAPPDATA,"TerminalHub","Updates");
  await mkdir(dir,{recursive:true});
  let status;
  try {
    status=!key ? "disabled" : await receive(dir,process.argv.includes("--legacy")?1:installedBuild);
  } catch(e) {
    status="failed";
    console.error("Update check failed:",e.message);
    process.exitCode=1;
  }
  await atomic(join(dir,"check.json"),JSON.stringify({at:Date.now(),status}));
  console.log(status);
}
