import policy from "./permissions.json" with { type: "json" };
export { policy };
// Exact command-text filter; local manual approval remains the security boundary.
export function terminalCommandAllowed(command, blocked = policy.blockedCommands) {
  if (typeof command !== "string" || !command.trim() || command.length > 4000 || command.includes("\0") || !Array.isArray(blocked) || blocked.some(x => typeof x !== "string" || !x.trim())) return false;
  const normalized = command.trim().toLowerCase();
  return !blocked.some(x => x.trim().toLowerCase() === normalized);
}
export function localAllowed(source, tool, args = {}) {
  const list = Object.hasOwn(policy.localTools, source) && policy.localTools[source];
  if (!Array.isArray(list) || !list.includes(tool)) return false;
  return source !== "terminal" || tool !== "run_command" || terminalCommandAllowed(args?.command);
}
export function toolAllowed(name, args = {}) {
  if (typeof name !== "string") return false;
  if (name.startsWith("codex_") && name !== "codex_tools")
    return policy.actions.includes("call_local_mcp") && localAllowed("codex", name.slice(6));
  if (name === "codex_tools") return policy.actions.includes("list_local_mcp");
  if (!policy.diagnostics.includes(name) && !policy.actions.includes(name) && !policy.hubTools.includes(name)) return false;
  if (name === "powershell_run") return terminalCommandAllowed(args.script);
  return name !== "call_local_mcp" || localAllowed(args.source, args.tool, args.args);
}
export function visible(name) {
  if (name === "app_check") return policy.actions.includes("powershell_run");
  return ["call_local_mcp", "powershell_run"].includes(name) ? policy.actions.includes(name) : toolAllowed(name);
}
