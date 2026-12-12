import {test} from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,sign,createHash} from "node:crypto";
import {mkdtemp,rm,readFile,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {receive} from "../agent/updates.mjs";

const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
function record(build,data){
  const commit="a".repeat(40);
  const sha256=createHash("sha256").update(data).digest("hex");
  const size=data.length;
  const bytes=Buffer.from(["TerminalHub-Windows-v1",build,commit,sha256,size].join("\n"));
  return {build,commit,sha256,size,signature:sign("sha256",bytes,privateKey).toString("base64")};
}
test("automatic receipt verifies before saving and never executes",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"hub-check-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let data=Buffer.from("harmless bytes"),manifest=record(3,data),downloads=0;
  const get=async url=>{
    if(url.endsWith(".json"))return JSON.stringify(manifest);
    downloads++;
    return data;
  };
  const run=()=>receive(dir,2,get,publicKey);
  assert.equal(await run(),"downloaded");
  assert.equal(await run(),"cached");
  assert.equal(downloads,1);
  const file=join(dir,"TerminalHubSetup-3.exe");
  await writeFile(file,"corrupt");
  assert.equal(await run(),"downloaded");
  const good=await readFile(file);
  manifest=record(2,data);
  await assert.rejects(run(),/rollback/);
  manifest=record(4,data);
  manifest.commit="b".repeat(40);
  await assert.rejects(run(),/signature/);
  manifest=record(4,data);
  data=Buffer.from("different bytes");
  await assert.rejects(run(),/package/);
  assert.deepEqual(await readFile(file),good);
  manifest=record(3,data);
  await assert.rejects(run(),/reused/);
});
test("no download of the installed build",async t=>{
 const dir=await mkdtemp(join(tmpdir(),"hub-check-"));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const m=record(2,Buffer.from("ok"));
 assert.equal(await receive(dir,2,async()=>JSON.stringify(m),publicKey),"current");
});
test("a local development build ahead of the channel does not download older packages",async t=>{
 const dir=await mkdtemp(join(tmpdir(),"hub-local-"));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const m=record(2,Buffer.from("ok"));
 assert.equal(await receive(dir,3,async()=>JSON.stringify(m),publicKey),"current");
});
