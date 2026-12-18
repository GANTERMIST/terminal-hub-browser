import { test } from "node:test";
import assert from "node:assert/strict";
import { appCheckArgs } from "../worker/app-check.mjs";
import { tools, validate } from "../worker/tool-catalog.mjs";
import { execute } from "../worker/commands.mjs";
import { policy } from "../policy.mjs";

const request = { device: "ar", name: "Obsidian" };

test("app_check принимает имя приложения и исключает произвольные команды и пути", () => {
  const { inputSchema } = tools.find(tool => tool.name === "app_check");
  assert.deepEqual(Object.keys(inputSchema.properties).sort(), ["device", "name"]);
  assert.equal(inputSchema.additionalProperties, false);
  assert.ok(inputSchema.required.includes("name"));
  for (const name of ["A", "Obsidian", "7-Zip", "My Editor_2", "A".repeat(48)]) {
    validate("app_check", { ...request, name });
    validate("powershell_run", appCheckArgs({ name }));
  }
  for (const name of ["", " ", " App", "App ", "App\n", "A\tB", "-App", "_App", "A".repeat(49),
    "Приложение", "App.exe", "C:\\App", "App/dir", "App*", "A?", "A[1]", "A'", 'A"', "A;", "A|", "A$",
    null, 1, {}, ["App"]]) {
    assert.throws(() => validate("app_check", { ...request, name }), JSON.stringify(name));
    assert.throws(() => appCheckArgs({ name }), JSON.stringify(name));
  }
  assert.throws(() => validate("app_check", { device: "ar" }));
  for (const arg of [{ script: "Get-Date" }, { cwd: "C:\\" }, { timeout_ms: 1000 }]) {
    assert.throws(() => validate("app_check", { ...request, ...arg }));
  }
});

test("app_check формирует одну проверку процесса, типовых каталогов и подписи без запуска или чтения настроек", () => {
  const args = appCheckArgs({ name: request.name });
  assert.deepEqual(Object.keys(args).sort(), ["script", "timeout_ms"]);
  validate("powershell_run", args);
  for (const token of ["Obsidian", "Get-Process", "LOCALAPPDATA", "ProgramFiles", "Downloads", "Get-AuthenticodeSignature"]) {
    assert.ok(args.script.toLowerCase().includes(token.toLowerCase()), token);
  }
  assert.doesNotMatch(args.script, /\b(?:Start-Process|Stop-Process|Invoke-\w+|Get-Content|Set-Content|Add-Content|Out-File|Remove-Item|Copy-Item|Move-Item|New-Item|ReadAll\w+|WriteAll\w+|iex|whoami)\b/i);
  assert.doesNotMatch(args.script, /\$env:APPDATA\b|\\Documents\\|\\Desktop\\|-Recurse\b/i);
});

test("app_check ставит одно задание PowerShell и учитывает запреты до постановки в очередь", async t => {
  const previous = { actions: policy.actions, blockedCommands: policy.blockedCommands };
  t.after(() => Object.assign(policy, previous));
  policy.actions = ["powershell_run"];
  policy.blockedCommands = [];
  const calls = [];
  const denied = { isError: true, content: [{ type: "text", text: "Отказано" }] };
  const hub = {
    async queue(...args) { calls.push(args); return "test-id"; },
    async waitResult(id) { assert.equal(id, "test-id"); return denied; },
  };
  const env = { HUB: { idFromName: name => name, get: () => hub } };
  const args = appCheckArgs({ name: request.name });
  await assert.rejects(execute(env, "app_check", request), /Tool disabled/);
  assert.equal(calls.length, 0);
  policy.actions = ["app_check", "powershell_run"];
  assert.deepEqual(await execute(env, "app_check", request), denied);
  assert.deepEqual(calls, [[request.device, "powershell_run", args]]);
  await assert.rejects(execute(env, "app_check", { ...request, script: "Get-Date" }));
  policy.blockedCommands = [args.script];
  await assert.rejects(execute(env, "app_check", request));
  policy.blockedCommands = [];
  policy.actions = ["app_check"];
  await assert.rejects(execute(env, "app_check", request), /denied by policy/);
  assert.equal(calls.length, 1);
});
