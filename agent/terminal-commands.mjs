// Демо: run_command — короткое имя инструмента для обычной команды Windows.
// Демо: Этот файл берёт её текст и передаёт обработчику PowerShell в том формате, который тот ожидает.
import { terminalCommandAllowed } from "../policy.mjs";
import { join } from "node:path";
const workspace = join(process.env.USERPROFILE, "Documents", "Terminal Hub Workspace");
export const terminalTool = { name: "run_command", description: "Выполнить команду PowerShell с учётом режима подтверждения на ноутбуке.",
  inputSchema: { type: "object", properties: { command: { type: "string", minLength: 1, maxLength: 1500 } }, required: ["command"], additionalProperties: false } };
// Демо: Преобразуем вход простого терминального инструмента в вызов обработчика PowerShell.
export async function runTerminal(args, powershellRun, timeout = 8000) {
  if (!args || Object.keys(args).length !== 1 || !terminalCommandAllowed(args.command) || args.command.length > 1500) throw Error("Команда запрещена или недопустима.");
  const result = await powershellRun({ script: args.command, cwd: workspace, timeout_ms: Math.min(timeout, 15000) });
  const value = JSON.parse(result.content[0].text);
  return { exitCode: value.exit_code, stdout: value.stdout, stderr: value.stderr, timed_out: value.timed_out, truncated: value.truncated };
}
