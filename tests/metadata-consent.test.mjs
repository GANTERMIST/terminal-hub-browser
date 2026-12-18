// Демо: Проверяет, что консоль получает сведения именно о запрошенной операции и может вернуть отказ.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { syncBuiltinESMExports } from "node:module";
import childProcess from "node:child_process";
import { policy } from "../policy.mjs";

// С Preview 14 подтверждения MCP идут через общую консоль. Исключаем запуск
// реальных программ, в том числе при ошибке маршрутизации запроса.
const root = await mkdtemp(join(tmpdir(), "terminal-hub-consent-"));
const old = process.env.LOCALAPPDATA;
process.env.LOCALAPPDATA = root;
process.env.USERPROFILE ??= tmpdir();
const { attach } = await import("../agent/actions.mjs");
const directory = join(root, "TerminalHub");
await mkdir(directory);
// Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «rm».
test.after(async () => {
  if (old === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = old;
  await rm(root, { recursive: true, force: true });
});
const config = { builtin: "codex-workspace" };
// Демо: На вход получает «tool», «args». Ответ передаётся туда, откуда вызвали функцию.
const input = (tool, args) => ({ device: "local", source: "codex", tool, args });
// Демо: На вход получает «t», «source». Для работы обращается к «t.after», «writeFile», «t.mock.method». Ответ передаётся туда, откуда вызвали функцию.
async function mockConsole(t, source = config) {
  const original = policy.localTools;
  policy.localTools = { codex: ["file_info", "list_files", "search_files", "read_file"] };
  // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь.
  t.after(() => { policy.localTools = original; });
  await writeFile(join(directory, "local-mcp.json"), JSON.stringify({codex: source}));
  const received = [];
  const stub = t.mock.method(childProcess, "spawn", (exe, args) => {
    assert.equal(exe, "python.exe");
    assert.match(args[0], /[\\/]desktop\.py$/);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    });
    let body = "";
    // Демо: Этот обработчик запускается, когда приходит событие «новый кусок данных».
    child.stdin.on("data", part => { body += part; });
    // Демо: Этот обработчик запускается, когда приходит событие «end». Для работы обращается к «child.stdout.end», «child.emit».
    child.stdin.on("end", () => {
      received.push(JSON.parse(body));
      child.stdout.end(JSON.stringify({error: "Тестовый отказ"}));
      child.emit("close", 1);
    });
    return child;
  });
  syncBuiltinESMExports();
  // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «stub.mock.restore», «syncBuiltinESMExports».
  t.after(() => { stub.mock.restore(); syncBuiltinESMExports(); });
  const handlers = new Map();
  attach({ registerTool: (name, spec, handler) => handlers.set(name, handler) });
  return { call: handlers.get("call_local_mcp"), received, handlers };
}

// Демо: Проверка поведения «Для каждой операции MCP консоль получает точные параметры и может отказать». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Для каждой операции MCP консоль получает точные параметры и может отказать", async t => {
  const {call, received} = await mockConsole(t);
  for (const [tool, args] of [
    ["list_files", {}], ["list_files", {path:"."}], ["list_files", {path:"папка 1/данные"}],
    ["file_info", {path:"папка\\файл.txt"}], ["search_files", {query:"Отчёт 12"}],
    ["list_files", {}], ["read_file", {path:"пример.txt"}],
  ]) {
    await assert.rejects(call(input(tool, args)), /Тестовый отказ/);
    assert.deepEqual(received.splice(0), [{
      action: "approve", args: {},
      description: "codex / MCP: codex-workspace\n" + tool + "\n" + JSON.stringify(args),
    }]);
  }
});

// Демо: Проверка поведения «Недоступные источники, запись и команды отклоняются до запроса согласия». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Недоступные источники, запись и команды отклоняются до запроса согласия", async t => {
  const {call, received} = await mockConsole(t);
  for (const tool of ["view_image", "create_directory", "write_file", "apply_patch", "run_command", "file_info ", "constructor"])
    await assert.rejects(call(input(tool, {path:"file.txt"})), /не разрешён/);
  for (const source of ["other", "Codex", "terminal", "browser", "__proto__"])
    await assert.rejects(call({...input("list_files", {}), source}), /не разрешён/);
  await assert.rejects(call(input("search_files", {query:"x".repeat(2001)})), /Слишком длинные/);
  assert.equal(received.length, 0);
});

// Демо: Проверка поведения «Встроенная папка исключает совмещение с внешним транспортом». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Встроенная папка исключает совмещение с внешним транспортом", async t => {
  const {call, received} = await mockConsole(t);
  for (const key of ["command", "args", "url"]) {
    await writeFile(join(directory, "local-mcp.json"), JSON.stringify({codex: {...config, [key]:null}}));
    await assert.rejects(call(input("list_files", {})), /внешний MCP/);
  }
  assert.equal(received.length, 0);
});

// Демо: Проверка поведения «Файлы, процессы и команды проходят общую проверку и соблюдают отказ консоли». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Файлы, процессы и команды проходят общую проверку и соблюдают отказ консоли", async t => {
  const {handlers, received} = await mockConsole(t);
  for (const [name, args] of [
    ["list_sessions", {}], ["directory_list", {path: directory}],
    ["file_open", {path: join(directory, "local-mcp.json"), mode:"read"}],
    ["powershell_run", {script: "Get-Date", cwd: directory}],
    ["process_start", {executable:process.execPath, arguments:["--version"], cwd:directory}],
    ["start_process", {shell:"node", cwd:directory}],
  ]) {
    await assert.rejects(handlers.get(name)({device:"local", ...args}), /Тестовый отказ/);
    assert.equal(received.length, 1);
    const request = received.pop();
    assert.equal(request.action, "approve");
    assert.deepEqual(request.args, {});
    assert.ok(request.description.length > 0);
  }
});
