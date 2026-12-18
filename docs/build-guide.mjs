// Демо: Собирает документацию проекта в HTML для просмотра в браузере.
// Build from tracked files at HEAD. Never bundle the local profile, logs or credentials.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cwd=fileURLToPath(new URL("../",import.meta.url));
const git=(...args)=>execFileSync("git",args,{cwd,encoding:"utf8",maxBuffer:2**20});
const ref=git("rev-parse","HEAD").trim();
const read=path=>git("show",ref+":"+path);
const project=JSON.parse(read("agent/project.json"));
const html=read("docs/ARCHITECTURE.html");
const rows=html.split("const files=[")[1].split("const link=")[0];
const paths=[...rows.matchAll(/^\["([^"]+)"/gm)].map(x=>x[1]);
if(!paths.length) throw Error("Empty file map");
const sources=paths.map(path=>{
  if(!/^[a-z0-9_./-]+\.(mjs|html|py|ps1|cs|jsonc?)$/i.test(path) ||
     /local-mcp|\.\.|\\/i.test(path)) throw Error("Unexpected guide path");
  if (path === "permissions.json") return JSON.stringify({...JSON.parse(read(path)), desktopAutoApproveMs:null, rememberWorkspace:false},null,2);
  return read(path);
});
const viewer=`
<style>
dialog{width:min(980px,90%);border:none;border-radius:16px;padding:18px;color:#153a34}
dialog::backdrop{background:#071d21b8}
dialog pre{max-height:58vh;overflow:auto;white-space:pre;tab-size:2;background:#102e32;color:#e3fff6}
dialog h3{overflow-wrap:anywhere}dialog form{float:right}dialog a{display:inline-block;margin-left:10px}
</style>
<dialog id="source"><form method="dialog"><button>Закрыть ×</button></form>
<h3 id="filename"></h3><small style="color:#12675e">GIT · ${ref.slice(0,8)}</small>
<p>Выделите фрагмент или скопируйте весь файл. Изменения в своей версии проверьте тестами.</p>
<pre id="code" tabindex="0"></pre><button id="copy">Копировать код</button>
<a id="origin" target="_blank" rel="noopener noreferrer">Открыть на GitHub ↗</a></dialog>
<script>
const sources=${JSON.stringify(sources).replaceAll("<","\\u003c")};
document.addEventListener("click",event=>{
 const anchor=event.target.closest('a[href^="../"]');
 if(!anchor)return;
 const path=anchor.getAttribute("href").slice(3);
 const i=files.findIndex(f=>f[0]===path);
 if(i<0)return;
 event.preventDefault();
 $("filename").textContent=path;
 $("code").textContent=sources[i];
 $("code").scrollTop=0;
 $("copy").textContent="Копировать код";
 $("origin").href="https://github.com/${project.repository}/blob/${ref}/"+path;
 $("source").showModal();
});
$("copy").onclick=async()=>{
 try{await navigator.clipboard.writeText($("code").textContent);$("copy").textContent="Скопировано"}
 catch{
 const range=document.createRange();range.selectNodeContents($("code"));
 getSelection().removeAllRanges();getSelection().addRange(range);
 $("copy").textContent="Выделено · Ctrl+C";
 }
};
</script>`;
const output=html.replace(/<p>В исходном дереве[^<]+<\/p>/,"<p>Исходники встроены в справочник. Выберите файл, чтобы открыть его код, скопировать текст или перейти на GitHub.</p>")
 .replace("</html>",()=>viewer+"</html>");
writeFileSync(new URL("./TerminalHub.html",import.meta.url),output);
console.log("Embedded files:",paths.length);
