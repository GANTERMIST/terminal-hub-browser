// Демо: Проверяет, как правила отвечают на тестовый текст команды, прежде чем передать работу исполнителю.
import { test } from "node:test";
import assert from "node:assert/strict";
import { terminalCommandAllowed } from "../policy.mjs";
import { terminalTool, runTerminal } from "../agent/terminal-commands.mjs";
// Демо: Проверка поведения «denylist rejects exact commands, allows new text, rejects invalid policy». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("denylist rejects exact commands, allows new text, rejects invalid policy", () => {
  assert.equal(terminalCommandAllowed("  Get-Date  ", ["get-date"]), false);
  assert.equal(terminalCommandAllowed("Write-Output 123", ["Get-Date"]), true);
  assert.equal(terminalCommandAllowed("Get-Date", []), true);
  assert.equal(terminalCommandAllowed("Get-Date", null), false);
  assert.equal(terminalCommandAllowed("   ", []), false);
  assert.equal("enum" in terminalTool.inputSchema.properties.command, false);
});
// Демо: Проверка поведения «terminal delegates only to approved PowerShell executor». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("terminal delegates only to approved PowerShell executor", async () => {
  let called=0;
  const result=await runTerminal({command:"Write-Output 123"},async args=>{called++;assert.equal(args.script,"Write-Output 123");return {content:[{text:JSON.stringify({exit_code:0,stdout:"123",stderr:"",timed_out:false,truncated:false})}]};});
  assert.equal(called,1); assert.equal(result.exitCode,0); assert.equal(result.stdout,"123");
});
