// Демо: Локальный сервер интерфейса Terminal Hub. Не путать с облачным Worker: этот процесс обслуживает настройки и панель Windows.
import {deviceRegistry} from "./devices.mjs";
import http from "node:http";
import {randomBytes,createHash} from "node:crypto";
import {readFileSync,writeFileSync,renameSync,rmSync,openSync,closeSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {spawn} from "node:child_process";

const panel=process.argv.includes("--dashboard");
const policy = fileURLToPath(new URL("./permissions.json", import.meta.url));
const html = new URL("./permissions.html",import.meta.url);
// Демо: При запуске придумываем пропуск для браузера. Он нужен, чтобы браузер мог обращаться к местному интерфейсу.
// Демо: В облако этот пропуск не отправляется.
const session = randomBytes(32).toString("hex");
// Демо: На вход получает «bytes». Для работы обращается к «digest», «update», «createHash». Ответ передаётся туда, откуда вызвали функцию.
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
let origin, lastRequest=Date.now();

const server = http.createServer(async (req,res) => {
  // Демо: На вход получает «status», «body», «type». Для работы обращается к «res.writeHead», «res.end».
  const send = (status, body, type="text/plain; charset=utf-8") => {
    res.writeHead(status,{"Content-Type":type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"}); res.end(body);
  };
  if ("http://"+req.headers.host !== origin) return send(403,"Доступ закрыт");
  try {
    if (req.method==="GET" && req.url==="/") return send(200,readFileSync(panel?new URL("./dashboard.html",import.meta.url):html),"text/html; charset=utf-8");
    if(req.url==="/guide" && req.method==="GET")return send(200,readFileSync(new URL("./docs/ARCHITECTURE.html",import.meta.url)),"text/html; charset=utf-8");
    if(panel){
      if(req.method!=="GET"||req.url!=="/status"||req.headers.authorization!=="Bearer "+session)return send(403,"Доступ закрыт");
      const {summaries}=await import("./agent/diagnostics.mjs");
      const state=JSON.parse(readFileSync(process.env.LOCALAPPDATA+"/TerminalHub/status.json","utf8"));
      lastRequest=Date.now();
      return send(200,JSON.stringify({state,jobs:await summaries()}),"application/json");
    }
    if (req.url!=="/policy" || req.headers.authorization!=="Bearer "+session) return send(403,"Доступ закрыт");
    lastRequest=Date.now();
    if (req.method==="GET") {
      const bytes=readFileSync(policy); 
      return send(200,JSON.stringify({policy:JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/,"")),rev:digest(bytes)}),"application/json");
    }
    if (req.method!=="PUT" || req.headers.origin!==origin || req.headers["content-type"]!=="application/json") return send(403,"Доступ закрыт");
    let parts=[], size=0;
    for await (const part of req) {size+=part.length;if(size>512*1024)return send(413,"Файл слишком большой");parts.push(part);}
    const {policy:value,rev}=JSON.parse(Buffer.concat(parts).toString());
    // Демо: На вход получает «list». Для работы обращается к «Array.isArray». Ответ передаётся туда, откуда вызвали функцию.
    const strings = list=>Array.isArray(list)&&list.every(i=>typeof i==="string"&&i.trim());
    const fields=["devices","diagnostics","actions","hubTools","ownerCheck","oauthRedirectHosts","blockedCommands","textFileExtensions"];
    if (!value || !fields.every(k=>strings(value[k])) || !value.localTools || typeof value.localTools!=="object" || Array.isArray(value.localTools)
        || !Object.values(value.localTools).every(strings) || typeof value.rememberWorkspace!=="boolean"
        || ("rememberMetadata" in value && typeof value.rememberMetadata!=="boolean")
        || (value.resourceMonitorAutoApproveMs != null && (!Number.isSafeInteger(value.resourceMonitorAutoApproveMs)
            || value.resourceMonitorAutoApproveMs < 3000 || value.resourceMonitorAutoApproveMs > 10000))
        || ![value.maxTextBytes,value.maxImageBytes,...(value.desktopAutoApproveMs===null?[]:[value.desktopAutoApproveMs])].every(n=>Number.isSafeInteger(n)&&n>=0))
      return send(400,"Проверьте типы настроек.");
    try {deviceRegistry(value.devices);} catch {return send(400,"Проверьте имена и повторы устройств.");}
    const lock=policy+".editor-lock";
    let fd;
    try {fd=openSync(lock,"wx");} catch(error) {if(error.code==="EEXIST")return send(409,"Файл занят другим редактором.");throw error;}
    const tmp=policy+"."+randomBytes(8).toString("hex")+".tmp";
    try {
      if(digest(readFileSync(policy))!==rev)return send(409,"Файл изменён в другом окне. Откройте его заново.");
      const bytes=JSON.stringify(value,null,2)+"\n";
      writeFileSync(tmp,bytes,{flag:"wx"});renameSync(tmp,policy);
      return send(200,JSON.stringify({rev:digest(bytes)}),"application/json");
    } finally {rmSync(tmp,{force:true});closeSync(fd);rmSync(lock,{force:true});}
  } catch {send(400,"Не удалось прочитать или записать permissions.json.");}
});
server.listen(0,"127.0.0.1",()=>{
  origin="http://127.0.0.1:"+server.address().port;
  const url=origin+"/#"+session;
  if(process.argv.includes("--test-url")) console.log(url);
  else spawn("rundll32.exe",["url.dll,FileProtocolHandler",url],{windowsHide:true,stdio:"ignore"}).unref();
});
// Демо: Таймер повторяет этот блок через заданные промежутки. Для работы обращается к «Date.now», «server.close».
setInterval(()=>{if(Date.now()-lastRequest>12*3600000) server.close();},60000).unref();
