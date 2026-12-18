// Демо: Проверяет конфигурацию устройств, предел параллельной работы и настройки для отдельной копии проекта.
import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {deviceRegistry} from "../devices.mjs";
import {prepare,validateProject} from "../scripts/prepare.mjs";
import {configure} from "../scripts/configure.mjs";
import project from "../agent/project.json" with {type:"json"};
// Демо: Проверка поведения «custom devices work without borrowing owner permissions». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("custom devices work without borrowing owner permissions",()=>{
 const registry=deviceRegistry(["desk","lab2"],{local:"desk"});
 assert.equal(registry.normalize("LOCAL"),"desk");
 assert.equal(registry.secretName("lab2"),"LAB2_HASH");
 for(const bad of ["owner","__proto__","../lab","con",""]){
   assert.throws(()=>deviceRegistry([bad]));
   assert.throws(()=>registry.secretName(bad));
 }
 assert.throws(()=>deviceRegistry(["one","one"]));
 assert.throws(()=>registry.normalize("constructor"));
});
// Демо: Проверка поведения «parallel task capacity is optional for old configs and bounded for new agents». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("parallel task capacity is optional for old configs and bounded for new agents",()=>{
 for(let maxParallelJobs=1;maxParallelJobs<=20;maxParallelJobs++)
   assert.equal(validateProject({...project,maxParallelJobs}),undefined);
 const old={...project};delete old.maxParallelJobs;
 assert.equal(validateProject(old),undefined);
 for(const maxParallelJobs of [-1,0,21,1.5,"20",null])
   assert.throws(()=>validateProject({...project,maxParallelJobs}),/maxParallelJobs/);
});
// Демо: При смене репозитория конфигурация должна перейти на новый адрес и не переносить доверие к подписи прежнего проекта.
test("fork changes local settings and discards inherited signing trust",()=>{
 const config={kv_namespaces:[{binding:"OAUTH_KV"}]};
 const args=["sample/fork","https://hub.example.workers.dev","1".repeat(32),"2".repeat(32),"desk,lab2"];
 const [p,policy,w]=configure({...project,repository:"before/project"}, {},config,args);
 assert.equal(p.updateKey,null);assert.equal(p.build,1);
 assert.deepEqual(policy.devices,["desk","lab2"]);assert.equal(w.name,"hub");
 assert.throws(()=>configure(project,{},config,[...args.slice(0,4),"owner"]));
});
// Демо: Проверка поведения «only explicit preparation refreshes changed digests». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("only explicit preparation refreshes changed digests",async t=>{
 const dir=await mkdtemp(join(tmpdir(),"hub-prep-"));
 // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «rm». Ответ передаётся туда, откуда вызвали функцию.
 t.after(()=>rm(dir,{recursive:true,force:true}));
 for(const name of ["desktop.py","consent_terminal.py","codex-consent.py","usage_history.py","windows-tools.mjs","codex-workspace.mjs"])await writeFile(join(dir,name),"test");
 await prepare(dir,true);
 const path=join(dir,"integrity.json");
 const original=await readFile(path,"utf8");
 await writeFile(join(dir,"desktop.py"),"changed");
 await assert.rejects(prepare(dir),/changed/);
 assert.equal(await readFile(path,"utf8"),original);
 assert.equal(await prepare(dir,true),true);
 assert.equal(await prepare(dir),false);
});

// Демо: Проверка поведения «configure command reads the real Wrangler template in an isolated fork». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("configure command reads the real Wrangler template in an isolated fork",async t=>{
  const {mkdir,copyFile}=await import("node:fs/promises");
  const {execFileSync}=await import("node:child_process");
  const dir=await mkdtemp(join(tmpdir(),"hub-fork-"));
  // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «rm». Ответ передаётся туда, откуда вызвали функцию.
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const name of ["worker","agent","scripts"])await mkdir(join(dir,name));
  for(const path of ["worker/read-config.mjs","scripts/configure.mjs","scripts/prepare.mjs","agent/project.json",
      "policy.mjs","devices.mjs","worker/wrangler.jsonc"])
    await copyFile(new URL("../"+path,import.meta.url),join(dir,path));
  await copyFile(new URL("./permissions.fixture.json",import.meta.url),join(dir,"permissions.json"));
  execFileSync(process.execPath,["scripts/configure.mjs","sample/fork",
    "https://hub.example.workers.dev","1".repeat(32),"2".repeat(32),"pc,lab2"],{cwd:dir,stdio:"inherit",windowsHide:true});
  // Демо: На вход получает «path». Для работы обращается к «readFile». Ответ передаётся туда, откуда вызвали функцию.
  const read=async path=>JSON.parse(await readFile(join(dir,path),"utf8"));
  assert.equal((await read("worker/wrangler.jsonc")).name,"hub");
  assert.deepEqual((await read("permissions.json")).devices,["pc","lab2"]);
});
