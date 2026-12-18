// Демо: Каталог как меню: перечисляет инструменты и объясняет, какие данные нужны каждому.
// Демо: Он сам не запускает ничего. Клиент читает список и затем вызывает выбранный инструмент.
import {transferSpec} from "./transfer.mjs";
import { codexTools } from "./codex-tools.mjs";
import { adminTools, BASE64_LIMIT, validateValue } from "../admin-tools.mjs";
import { appName } from "./app-check.mjs";

const descriptions = {
  app_check: "Для проверки приложения сначала используй app_check вместо серии вызовов PowerShell. Одно локальное подтверждение для проверки процесса, типовых путей и подписей до трёх последних EXE с этим префиксом в Downloads. Не запускает файлы. Отсутствие совпадений не исключает установку.",
  clipboard_read:"Read clipboard text with consent",
  clipboard_write:"Replace clipboard text with consent",
  window_list:"List visible windows with titles",
  window_focus:"Focus application by PID",
  list_processes:"List process names and memory",
  resource_monitor:"CPU, memory and maximum GPU engine usage",
  get_logs:"Last 20 sanitized job summaries",
  connection_diagnostics:"Read-only DNS status, current poll and proxy modes, last HTTPS error class and next poll wait",
  system_status: "Combined system overview: CPU, memory, disk, OS and uptime.",
  cpu_info: "CPU model and logical cores",
  memory_info: "RAM usage and free memory",
  uptime: "Time since Windows startup",
  disk_usage: "Capacity and free space of all fixed disks",
  battery_status: "Battery charge and estimated remaining time",
  running_apps: "List visible running applications, without window titles",
  network_status: "Network interface status, without addresses",
  browser_status: "List running browser processes",
  display_info: "Display adapter and current display resolution",
  open_url: "Open an HTTPS website in the default browser with local approval.",
  youtube_search: "Open YouTube search results directly in the default browser with local approval.",
  git_version: "Installed Git version",
  powershell_version: "Windows PowerShell version",
  disk_free: "Free bytes on system drive",
  take_screenshot: "Screen capture; requires approval on the selected laptop",
  mouse_click: "Click; requires local approval",
  mouse_scroll: "Scroll; requires local approval",
  keyboard_text: "Type text; requires local approval",
  keyboard_keys: "Press keys; requires local approval",
  list_local_mcp: "Показать локальные MCP и разрешённые имена инструментов без запуска внешних серверов",
  call_local_mcp: "Вызвать инструмент из list_local_mcp. В режиме Auto Terminal Hub одобряет вызов автоматически.",
};
import {choices} from "../devices.mjs";
const dev = {
  type: "string",
  enum: choices,
  description: "Select a laptop. Omit only when exactly one is online.",
};
// Демо: На вход получает «min», «max». Ответ передаётся туда, откуда вызвали функцию.
const int = (min, max) => ({ type: "integer", minimum: min, maximum: max });
const point = { x: int(0, 20000), y: int(0, 20000) };
const extras = {
  app_check: {name: appName},
  clipboard_write:{text:{type:"string",minLength:1,maxLength:4096}},
  window_focus:{pid:int(1,2147483647)},
  open_url: { url: { type: "string", minLength: 1, maxLength: 2048 } },
  youtube_search: { query: { type: "string", minLength: 1, maxLength: 300 } },
  mouse_click: {
    ...point,
    count: { ...int(1, 2), default: 1 },
    button: { type: "string", enum: ["left", "right", "middle"], default: "left" },
  },
  mouse_scroll: { ...point, steps: int(-20, 20) },
  keyboard_text: { text: { type: "string", minLength: 1, maxLength: 1500 } },
  keyboard_keys: {
    keys: {
      type: "array",
      items: { type: "string", pattern: "^[A-Za-z0-9]{1,14}$" },
      minItems: 1,
      maxItems: 4,
    },
  },
  call_local_mcp: {
    source: { type: "string", maxLength: 100 },
    tool: { type: "string", maxLength: 100 },
    args: { type: "object" },
    timeout_ms: int(1000, 3_600_000),
  },
};
for (const name of ["mouse_click", "mouse_scroll", "keyboard_keys", "keyboard_text", "open_url"]) {
  extras[name].capture_after_ms = {
    ...int(0, 3000),
    description: "После успешного действия подождать указанное число миллисекунд и запросить снимок с отдельной проверкой разрешения.",
  };
}
const required = {
  app_check: ["name"],
  clipboard_write:["text"],window_focus:["pid"],
  open_url: ["url"],
  youtube_search: ["query"],
  mouse_click: ["x", "y"],
  mouse_scroll: ["x", "y", "steps"],
  keyboard_text: ["text"],
  keyboard_keys: ["keys"],
  call_local_mcp: ["source", "tool", "args"],
};
const readOnly = new Set([
  "app_check",
  "system_status",
  "cpu_info",
  "memory_info",
  "uptime",
  "disk_usage",
  "battery_status",
  "running_apps",
  "network_status",
  "browser_status",
  "display_info",
  "git_version",
  "powershell_version",
  "disk_free",
  "list_local_mcp",
]);
descriptions.codex_tools = "Показать инструменты Codex, установленные на выбранном ноутбуке.";
readOnly.add("codex_tools");
for (const [name, spec] of Object.entries(codexTools)) {
  descriptions[name] = spec.description;
  extras[name] = spec.props;
  required[name] = spec.required ?? Object.keys(spec.props);
  if (spec.readOnly) readOnly.add(name);
}
for (const [name, spec] of Object.entries(adminTools)) {
  descriptions[name] = spec.description;
  extras[name] = spec.properties;
  required[name] = spec.required;
  if (spec.readOnly) readOnly.add(name);
}
descriptions.powershell_run += " Каждый вызов требует отдельного согласия. Для проверки программ используй app_check. Для других проверок одной задачи объединяй связанные операции только чтения в один понятный скрипт. Изменения и запуск программ согласуй отдельно.";
const jobId = { type: "string", pattern: "^[0-9a-f-]{36}$", minLength: 36, maxLength: 36 };
// Демо: Этот список видит клиент MCP, когда узнаёт имена и параметры доступных инструментов.
export const tools = [
  transferSpec,
  {name:"agent_status",description:"Online, paused, build and notifications per device",inputSchema:{type:"object",properties:{},additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:"job_output",description:"Read latest temporary PowerShell or interactive-session output, or a completed job result",inputSchema:{type:"object",properties:{job_id:jobId},required:["job_id"],additionalProperties:false},annotations:{readOnlyHint:true}},
  {
    name: "job_submit", description: "Отправить задание без ожидания. До 20 совместимых заданий на устройство в пределах согласованного лимита. Возвращает job_id. Do not resubmit on timeout; use job_status.",
    inputSchema: { type: "object", properties: { tool: { type: "string", enum: Object.keys(descriptions) }, args: { type: "object" } }, required: ["tool", "args"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true }
  },
  {
    name: "job_status", description: "Read durable job state and final result. Repeat safely. uncertain means outcome unknown: do not retry automatically.",
    inputSchema: { type: "object", properties: { job_id: jobId }, required: ["job_id"], additionalProperties: false },
    annotations: { readOnlyHint: true }
  },
  {
    name: "job_cancel", description: "Cancel a queued job only. Never stops a claimed or running action.",
    inputSchema: { type: "object", properties: { job_id: jobId }, required: ["job_id"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false }
  },
  {
    name: "list_devices",
    description: "List registered laptops and current online status",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  ...Object.entries(descriptions).map(([name, description]) => ({
    name,
    description,
    inputSchema: {
      type: "object",
      properties: { device: dev, ...extras[name] },
      required: required[name] ?? [],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: readOnly.has(name), destructiveHint: !readOnly.has(name) },
  })),
];

// Демо: На вход получает «name», «args». Для работы обращается к «Object.hasOwn», «Array.isArray», «Error».
export function validate(name, args) {
  if (!Object.hasOwn(descriptions, name) || !args || Array.isArray(args) || typeof args !== "object")
    throw Error("Invalid tool");
  const schema = extras[name] ?? {};
  for (const k of Object.keys(args))
    if (k !== "device" && !Object.hasOwn(schema, k)) throw Error("Unknown argument");
  for (const k of required[name] ?? []) if (!Object.hasOwn(args, k)) throw Error("Missing " + k);
  for (const [k, v] of Object.entries(args)) {
    if (k !== "device") validateValue(schema[k], v, k);
  }
  const limit = name === "file_write_chunk" ? BASE64_LIMIT + 512 : 9000;
  if (JSON.stringify(args).length > limit) throw Error("Arguments too large");
}
