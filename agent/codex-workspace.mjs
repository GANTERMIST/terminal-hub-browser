// Демо: Предоставляет MCP-инструменты для файлов в выделенной папке. Обработчик получает имя файла или папки и возвращает результат операции.
import { policy } from "../policy.mjs";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { access, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const state = join(process.env.LOCALAPPDATA, "TerminalHub");
const profile = join(state, "codex-tool-profile");
const workspace = join(process.env.USERPROFILE, "Documents", "Terminal Hub Workspace");
await mkdir(workspace, { recursive: true });
await mkdir(profile, { recursive: true });
if ((await realpath(workspace)).toLowerCase() !== resolve(workspace).toLowerCase())
  throw Error("Рабочая папка должна быть обычным каталогом.");
const bin = join("node_modules", "@openai", "codex", "node_modules", "@openai", "codex-win32-x64",
  "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe");
const embedded = join(state, "codex-runtime", "node_modules", "@openai", "codex-win32-x64",
  "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe");
const exe = await access(embedded).then(() => embedded, () => join(process.env.APPDATA, "npm", bin));
await access(exe);
const env = { ...process.env, CODEX_HOME: profile };
const run = promisify(execFile);

// Демо: Отправляет локальной программе имя операции и данные; читает её JSON-ответ.
async function rpc(method, params) {
  const child = spawn(exe, ["app-server", "--stdio"], { cwd: workspace, env, windowsHide: true, stdio: ["pipe","pipe","ignore"] });
  const lines = createInterface({ input: child.stdout });
  // Демо: На вход получает «value». Для работы обращается к «child.stdin.write». Ответ передаётся туда, откуда вызвали функцию.
  const send = value => child.stdin.write(JSON.stringify(value) + "\n");
  let timer;
  try {
    return await new Promise((done, fail) => {
      // Демо: Этот обработчик запускается, когда приходит событие «ошибка».
      child.once("error", fail);
      // Демо: Этот обработчик запускается, когда приходит событие «ошибка».
      child.stdin.once("error", fail);
      // Демо: Этот обработчик запускается, когда приходит событие «закрытие соединения или потока». Для работы обращается к «fail», «Error». Ответ передаётся туда, откуда вызвали функцию.
      child.once("close", code => fail(Error("Codex завершился с кодом " + code)));
      timer = setTimeout(() => fail(Error("Codex не ответил вовремя.")), 12000);
      // Демо: Этот обработчик запускается, когда приходит событие «line». Для работы обращается к «Error», «send», «done».
      lines.on("line", line => {
        try {
          const msg = JSON.parse(line);
          if (msg.error) throw Error(msg.error.message);
          if (msg.id === 1) {
            send({ method: "initialized" });
            send({ id: 2, method, params });
          } else if (msg.id === 2) done(msg.result);
        } catch (err) { fail(err); }
      });
      send({ id: 1, method: "initialize", params: { clientInfo: { name: "terminal-hub", version: "1.0" },
        capabilities: { experimentalApi: true, requestAttestation: false } } });
    });
  } finally { clearTimeout(timer); lines.close(); child.stdin.end(); child.kill(); }
}

// Демо: Получает путь и проверяет, что он относится к рабочей папке. Для создания допускается ещё не существующий последний элемент.
async function checked(name, allowMissing = false) {
  if (name === ".") return workspace;
  const parts = name.split(/[\\/]/);
  let path = workspace;
  for (const [i, part] of parts.entries()) {
    if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,100}$/u.test(part) || /[. ]$/.test(part) ||
        // Демо: Этот блок подготавливает условия проверки и сравнивает фактический результат с ожидаемым.
        /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)) throw Error("Нужен относительный путь рабочей папки.");
    path = join(path, part);
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink() || (info.isFile() && info.nlink !== 1) ||
          (!info.isDirectory() && !info.isFile())) throw Error("Для этого пути доступ закрыт.");
    } catch (err) { if (!(allowMissing && i === parts.length - 1 && err.code === "ENOENT")) throw err; }
  }
  return path;
}
// Демо: На вход получает «name», «limit». Для работы обращается к «checked», «lstat», «s.isFile». Ответ передаётся туда, откуда вызвали функцию.
async function file(name, limit) {
  const path = await checked(name);
  const s = await lstat(path);
  if (!s.isFile() || s.size > limit) throw Error("Проверьте тип и размер файла.");
  return path;
}
// Демо: На вход получает «s». Ответ передаётся туда, откуда вызвали функцию.
const text = s => ({ content: [{ type: "text", text: typeof s === "string" ? s : JSON.stringify(s) }] });
const server = new McpServer({ name: "codex-workspace", version: "1.0.0" });
const nameSchema = z.string().min(1).max(240).describe("Путь относительно Documents/Terminal Hub Workspace.");
// Демо: На вход получает «name», «description», «inputSchema», «readOnlyHint», «handler». Для работы обращается к «server.registerTool».
function tool(name, description, inputSchema, readOnlyHint, handler) {
  if (!policy.localTools.codex?.includes(name)) return;
  server.registerTool(name, { description, inputSchema, annotations: {readOnlyHint, openWorldHint: false} }, handler);
}
tool("list_files","Показать содержимое рабочей папки.",{ path: nameSchema.default(".") },true, async a =>
  text((await rpc("fs/readDirectory",{path:await checked(a.path)})).entries));
tool("file_info","Получить метаданные файла или папки.",{path:nameSchema},true, async a =>
  text(await rpc("fs/getMetadata",{path:await checked(a.path)})));
tool("search_files","Найти файл по части имени с помощью поиска Codex.",{query:z.string().min(1).max(128)},true, async a =>
  text((await rpc("fuzzyFileSearch",{query:a.query,roots:[workspace],cancellationToken:null})).files.map(f=>({path:f.path,score:f.score}))));
tool("read_file","Прочитать текст UTF-8 до 64 КиБ.",{path:nameSchema},true,async a => {
  const value = await rpc("fs/readFile",{path:await file(a.path,policy.maxTextBytes)});
  return text(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.from(value.dataBase64,"base64")));
});
tool("view_image","Открыть PNG или JPEG размером до 750 КиБ.",{path:nameSchema},true,async a => {
  const value = await rpc("fs/readFile",{path:await file(a.path,policy.maxImageBytes)});
  const data = Buffer.from(value.dataBase64,"base64");
  const mime = data.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex")) ? "image/png" :
    data.subarray(0,3).equals(Buffer.from("ffd8ff","hex")) ? "image/jpeg" : null;
  if (!mime) throw Error("Нужен PNG или JPEG.");
  return {content:[{type:"image",mimeType:mime,data:value.dataBase64}]};
});
tool("create_directory","Создать подкаталог в существующей рабочей папке.",{path:nameSchema},false,async a => {
  await rpc("fs/createDirectory",{path:await checked(a.path,true),recursive:false});
  return text(a.path);
});
const textName = nameSchema.refine(s=>policy.textFileExtensions.includes(/\.([a-z0-9]+)$/i.exec(s)?.[1].toLowerCase()),"Нужен путь текстового файла.");
tool("write_file","Записать текст UTF-8 в рабочую папку.",{path:textName,content:z.string().max(1800)},false,async a => {
  const path = await checked(a.path,true);
  const tmp = join(dirname(path),".terminal-hub-"+randomUUID());
  try {
    await rpc("fs/writeFile",{path:tmp,dataBase64:Buffer.from(a.content).toString("base64")});
    await rename(tmp,path);
  } finally { await rm(tmp,{force:true}); }
  return text(a.path);
});
tool("apply_patch","Применить патч Codex к одному текстовому файлу. Допустим Add File или Update File.",{patch:z.string().max(1800)},false,async a=>{
  const lines = a.patch.trimEnd().split(/\r?\n/);
  const header = /^\*\*\* (Add|Update) File: (.+)$/.exec(lines[1]??"");
  if (lines[0]!=="*** Begin Patch" || lines.at(-1)!=="*** End Patch" || !header ||
      lines.slice(2,-1).some(l=>l!=="*** End of File" && (l.trimStart().startsWith("***") || !/^(?:[ +@-]|$)/.test(l)))) throw Error("Ожидается патч одного файла.");
  const name = textName.parse(header[2]);
  const add = header[1]==="Add";
  const path = add ? await checked(name,true) : await file(name,policy.maxTextBytes);
  if (add && await lstat(path).then(()=>true,e=>{if(e.code==="ENOENT")return false;throw e;})) throw Error("Файл уже существует.");
  const stage = await mkdtemp(join(tmpdir(),"terminal-hub-patch-"));
  const staged = join(stage,"document.txt");
  const tmp = join(dirname(path),".terminal-hub-"+randomUUID());
  try {
    const original = add ? undefined : await readFile(path);
    if (!add) await writeFile(staged,original);
    lines[1] = "*** "+header[1]+" File: document.txt";
    await run(exe,["--codex-run-as-apply-patch",lines.join("\n")],{cwd:stage,env,windowsHide:true,timeout:12000});
    const updated = await readFile(staged);
    if (add) await writeFile(path,updated,{flag:"wx"});
    else {
      await writeFile(tmp,updated,{flag:"wx"});
      if (!original.equals(await readFile(path))) throw Error("Файл изменился во время правки.");
      await rename(tmp,path);
    }
    return text(name);
  } finally { await rm(tmp,{force:true}); await rm(stage,{recursive:true,force:true}); }
});
await server.connect(new StdioServerTransport());
