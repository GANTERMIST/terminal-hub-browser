// Демо: Этот файл отвечает на вопросы о правилах, которые берёт из permissions.json. Сам он ничего не запускает и не меняет.
import policy from "./permissions.json" with { type: "json" };
export { policy };
// Exact command-text filter; the local approval mode is applied by the agent.
// Демо: Получает текст команды и проверяет его по правилам терминала. Возвращает да или нет. Да ещё не означает, что владелец подтвердил запуск.
export function terminalCommandAllowed(command, blocked = policy.blockedCommands) {
  if (typeof command !== "string" || !command.trim() || command.length > 4000 || command.includes("\0") || !Array.isArray(blocked) || blocked.some(x => typeof x !== "string" || !x.trim())) return false;
  const normalized = command.trim().toLowerCase();
  return !blocked.some(x => x.trim().toLowerCase() === normalized);
}
// Демо: Получает имя локального сервера и название инструмента. Сверяет их с разрешённым списком; для терминала дополнительно проверяет текст команды.
export function localAllowed(source, tool, args = {}, tools = policy.localTools) {
  const list = Object.hasOwn(tools, source) && tools[source];
  if (!Array.isArray(list) || !list.includes(tool)) return false;
  return source !== "terminal" || tool !== "run_command" || terminalCommandAllowed(args?.command);
}
// Демо: Проверяет конкретный запрос: название инструмента и, где нужно, аргументы. Диспетчер проверяет запрос до очереди, агент — до выполнения.
export function toolAllowed(name, args = {}) {
  if (typeof name !== "string") return false;
  if (name.startsWith("codex_") && name !== "codex_tools")
    return policy.actions.includes("call_local_mcp") && localAllowed("codex", name.slice(6));
  if (name === "codex_tools") return policy.actions.includes("list_local_mcp");
  if (!policy.diagnostics.includes(name) && !policy.actions.includes(name) && !policy.hubTools.includes(name)) return false;
  if (name === "powershell_run") return terminalCommandAllowed(args.script);
  return name !== "call_local_mcp" || localAllowed(args.source, args.tool, args.args);
}
// Демо: Решает, показывать ли название в списке инструментов, когда входных данных ещё нет. Показать инструмент и разрешить конкретный запуск — разные проверки.
export function visible(name) {
  return ["call_local_mcp", "powershell_run"].includes(name) ? policy.actions.includes(name) : toolAllowed(name);
}
