// Демо: Сверяет, что профиль этой версии не добавил неожиданных прав по сравнению с предыдущей версией.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import policy from "../permissions.json" with { type: "json" };

const preview15Diagnostics = [
  "git_version", "powershell_version", "disk_free", "system_status", "cpu_info", "memory_info",
  "uptime", "disk_usage", "battery_status", "running_apps", "network_status", "browser_status",
  "display_info", "connection_diagnostics", "get_logs", "list_processes",
];
const preview15Actions = [
  "take_screenshot", "mouse_click", "mouse_scroll", "keyboard_text", "keyboard_keys", "open_url",
  "youtube_search", "list_local_mcp", "call_local_mcp", "powershell_run", "process_start", "process_stop",
  "start_process", "read_process_output", "interact_with_process", "list_sessions", "terminate_process",
  "directory_list", "file_open", "file_read_chunk", "file_write_chunk", "file_commit", "file_close",
];

// Демо: Проверка поведения «Профиль Preview 20 в точности повторяет разрешения Preview 15». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Профиль Preview 20 в точности повторяет разрешения Preview 15", () => {
  assert.deepEqual(policy, {
    diagnostics: preview15Diagnostics,
    actions: preview15Actions,
    devices: ["ar", "al13"],
    hubTools: ["list_devices"],
    ownerCheck: ["list_devices", "git_version", "powershell_version", "disk_free", "codex_tools"],
    oauthRedirectHosts: ["chatgpt.com", "www.chatgpt.com", "chat.openai.com"],
    desktopAutoApproveMs: null,
    rememberWorkspace: false,
    localTools: {},
    textFileExtensions: ["txt", "md", "csv", "json", "yaml", "yml", "toml", "log", "xml", "js", "mjs", "ts", "py", "rs", "go", "c", "cpp", "h", "css", "html"],
    maxTextBytes: 65536,
    maxImageBytes: 768000,
    blockedCommands: [],
  });
});

// Демо: Проверка поведения «Маршрут MCP с сохранением сеанса и исходные модули согласия проверены по SHA-256». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Маршрут MCP с сохранением сеанса и исходные модули согласия проверены по SHA-256", async () => {
  const baseline = {
    "actions.mjs": "cfc11666948db480c8e2109dc98d148a18992c70bb4cf0e7cdf58683c91b5aa4",
    "integrity.json": "4efa3c075c19382b307d29da71645d8e144c1f8cad64dcc768867b017f2c1de4",
  };
  for (const [file, hash] of Object.entries(baseline)) {
    const bytes = await readFile(new URL("../agent/" + file, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hash, file);
  }
});

// Демо: Проверка поведения «Сборка не расширяет права при включении Auto». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Сборка не расширяет права при включении Auto", async () => {
  const { visible, toolAllowed } = await import("../policy.mjs");
  for (const name of ["list_sessions", "directory_list", "file_open", "powershell_run"]) {
    assert.equal(visible(name), true, name);
  }
  for (const name of ["job_submit", "file_transfer", "codex_write_file"]) {
    assert.equal(visible(name), false, name);
  }
  assert.equal(toolAllowed("call_local_mcp", {source:"codex", tool:"read_file"}), false);
});
