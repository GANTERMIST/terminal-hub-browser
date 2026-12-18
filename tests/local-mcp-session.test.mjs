// Демо: Проверяет сохранение состояния подключённого сервера между вызовами и завершение старого соединения.
import assert from "node:assert/strict";
import { test } from "node:test";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { policy } from "../policy.mjs";

// Отдельный процесс с реальным stdio и счётчиком, который живёт только в памяти.
const fixture = `
const log = value => require("node:fs").appendFileSync(process.argv[1], value + "\\n");
let counter = 0;
log("start");
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  const reply = result => console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
  if (method === "initialize") reply({
    protocolVersion:params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:"fixture",version:"1"}
  });
  if (method === "tools/call") {
    log(params.name);
    if (params.name === "disconnect") process.exit(3);
    reply({content:[{type:"text",text:String(++counter)}]});
  }
}).on("close", () => log("stop"));
`;

const previous = process.env.LOCALAPPDATA;
const root = await mkdtemp(join(tmpdir(), "terminal-hub-mcp-"));
process.env.LOCALAPPDATA = root;
const { attach } = await import("../agent/actions.mjs");
const directory = join(root, "TerminalHub");
await mkdir(directory);
// Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «rm».
test.after(async () => {
  if (previous === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = previous;
  await rm(root, {recursive:true, force:true});
});

// Демо: На вход получает «t». Для работы обращается к «writeFile», «configure», «syncBuiltinESMExports». Ответ передаётся туда, откуда вызвали функцию.
async function setup(t) {
  const log = join(root, t.name.slice(0, 8) + ".log");
  await writeFile(log, "");
  const original = policy.localTools;
  policy.localTools = {node_repl:["next", "disconnect"]};
  const profile = { command:process.execPath, args:["-e", fixture, log], persistent:true };
  // Демо: На вход получает «entry». Для работы обращается к «writeFile». Ответ передаётся туда, откуда вызвали функцию.
  const configure = entry => writeFile(join(directory, "local-mcp.json"), JSON.stringify({node_repl:entry}));
  await configure(profile);
  const response = {deny:false, approvals:[]};
  const { spawn, execFile } = childProcess;
  // Демо: На вход получает «exe», «args», «options», «done». Для работы обращается к «done».
  childProcess.execFile = (exe, args, options, done) => {
    assert.match(args[1], /configured-mcp\.py$/);
    done(null, {stdout:'["node_repl"]'});
  };
  // Демо: На вход получает «exe», «args», «options». Для работы обращается к «spawn», «assert.equal», «Object.assign». Ответ передаётся туда, откуда вызвали функцию.
  childProcess.spawn = (exe, args, options) => {
    if (exe === process.execPath) return spawn(exe, args, options);
    assert.equal(exe, "python.exe");
    assert.match(args[0], /desktop\.py$/);
    const child = Object.assign(new EventEmitter(), {
      stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(),
    });
    let body = "";
    // Демо: Этот обработчик запускается, когда приходит событие «новый кусок данных».
    child.stdin.on("data", part => { body += part; });
    // Демо: Этот обработчик запускается, когда приходит событие «end». Для работы обращается к «child.stdout.end», «child.emit».
    child.stdin.on("end", () => {
      response.approvals.push(JSON.parse(body));
      child.stdout.end(JSON.stringify(response.deny ? {error:"Отказ консоли"} : {ok:true}));
      child.emit("close", response.deny ? 1 : 0);
    });
    return child;
  };
  syncBuiltinESMExports();
  const handlers = new Map();
  const server = {};
  // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «server.onclose», «Object.assign», «syncBuiltinESMExports».
  t.after(async () => {
    await server.onclose?.();
    Object.assign(childProcess, {spawn, execFile});
    syncBuiltinESMExports();
    policy.localTools = original;
  });
  attach({server, registerTool:(name, spec, handler) => handlers.set(name, handler)});
  // Демо: На вход получает «tool», «args». Ответ передаётся туда, откуда вызвали функцию.
  const call = async (tool="next", args={}) => (await handlers.get("call_local_mcp")({
    device:"local", source:"node_repl", tool, args, timeout_ms:5000,
  })).content[0].text;
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
  const list = async () => JSON.parse((await handlers.get("list_local_mcp")({device:"local"})).content[0].text).node_repl;
  return {call, list, configure, profile, response, server, events:() => readFile(log, "utf8")};
}

// Демо: Проверка поведения «Состояние сохраняется, отказ консоли и ограничения действуют на каждый вызов». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Состояние сохраняется, отказ консоли и ограничения действуют на каждый вызов", async t => {
  const {call, response, events, server} = await setup(t);
  assert.deepEqual((await Promise.all([call(), call()])).sort(), ["1","2"]);
  response.deny = true;
  await assert.rejects(call(), /Отказ консоли/);
  response.deny = false;
  await assert.rejects(call("other"), /не разрешён/);
  await assert.rejects(call("next", {body:"x".repeat(2001)}), /Слишком длинные/);
  assert.equal(await call(), "3");
  assert.deepEqual(response.approvals.map(r => r.action), Array(4).fill("approve"));
  await server.onclose();
  assert.equal(await events(), "start\nnext\nnext\nnext\nstop\n");
});

// Демо: Проверка поведения «Изменение профиля закрывает сеанс, обычный stdio начинает с нуля». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Изменение профиля закрывает сеанс, обычный stdio начинает с нуля", async t => {
  const {call, configure, profile, list, events} = await setup(t);
  assert.equal(await call(), "1");
  await configure({...profile, persistent:false});
  await list();
  assert.equal(await events(), "start\nnext\nstop\n");
  assert.equal(await call(), "1");
  assert.equal(await call(), "1");
  assert.equal(await events(), "start\nnext\nstop\n".repeat(3));
});

// Демо: Проверка поведения «Разрыв соединения не повторяет команду, следующий запрос открывает новый сеанс». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Разрыв соединения не повторяет команду, следующий запрос открывает новый сеанс", async t => {
  const {call, events} = await setup(t);
  assert.equal(await call(), "1");
  await assert.rejects(call("disconnect"), /Connection closed/i);
  assert.equal(await call(), "1");
  assert.equal(await events(), "start\nnext\ndisconnect\nstart\nnext\n");
});

// Демо: Проверка поведения «Таймер простоя закрывает процесс через 30 минут после последнего ответа». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Таймер простоя закрывает процесс через 30 минут после последнего ответа", async t => {
  const {call, events} = await setup(t);
  const set = globalThis.setTimeout;
  let expire;
  t.mock.method(globalThis, "setTimeout", (callback, ms, ...args) => {
    if (ms === 30 * 60 * 1000) expire = callback;
    return set(callback, ms, ...args);
  });
  assert.equal(await call(), "1");
  const first = expire;
  assert.equal(await call(), "2");
  assert.notEqual(expire, first);
  await expire();
  assert.equal(await events(), "start\nnext\nnext\nstop\n");
  assert.equal(await call(), "1");
});

// Демо: Проверка поведения «Каталог показывает режим без запуска сервера и раскрытия параметров». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Каталог показывает режим без запуска сервера и раскрытия параметров", async t => {
  const {list, events} = await setup(t);
  const path = join(directory, "approval-mode.json");
  for (const [mode, expected] of [[undefined,"auto"], [{mode:"manual"},"manual"], [{mode:"auto"},"auto"],
    [{mode:"auto",extra:true},"manual"], [null,"manual"]]) {
    if (mode !== undefined) await writeFile(path, JSON.stringify(mode));
    const entry = await list();
    assert.equal(entry.confirmation, expected);
    assert.match(entry.status, expected === "auto" ? /автоподтверждение/ : /подтверждение в консоли/);
    assert.deepEqual(entry.tools, ["next","disconnect"]);
    assert.equal(JSON.stringify(entry).includes("fixture"), false);
    assert.equal(JSON.stringify(entry).includes("node.exe"), false);
  }
  assert.equal(await events(), "");
});
