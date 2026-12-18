// Демо: Здесь собран список действий, которые местный сервер умеет выполнять.
// Демо: Имя из запроса связываем с функцией: например, просьбу узнать версию переводим в запуск конкретной проверки.
import integrity from "./integrity.json" with { type: "json" };
import { policy, localAllowed, visible } from "../policy.mjs";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import {attachWindows} from "./windows-tools.mjs";
import { terminalTool, runTerminal } from "./terminal-commands.mjs";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { restrictedEnvironment, textResult as message, verifyHash } from "./runtime.mjs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { adminTools } from "../admin-tools.mjs";
import { adminHandlers, adminSchema } from "./admin.mjs";
import { createProcessSessions } from "./process-sessions.mjs";

const defaultConfig = new URL("./local-mcp.json", import.meta.url);
const machineConfig = join(process.env.LOCALAPPDATA, "TerminalHub", "local-mcp.json");
const modeFile = join(process.env.LOCALAPPDATA, "TerminalHub", "approval-mode.json");
const sessionIdleMs = 30 * 60 * 1000;

// Это только подпись в каталоге. Решение по каждому вызову принимает консоль.
// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «readFile». Ответ передаётся туда, откуда вызвали функцию.
async function confirmationMode() {
  try {
    const raw = await readFile(modeFile);
    if (raw.length > 1024) return "manual";
    const record = JSON.parse(raw);
    return record?.mode === "auto" && Object.keys(record).length === 1 ? "auto" : "manual";
  } catch (error) {
    return error.code === "ENOENT" ? "auto" : "manual";
  }
}

// Демо: На вход получает «transports». Для работы обращается к «Object.fromEntries», «Object.entries». Ответ передаётся туда, откуда вызвали функцию.
function permittedSources(transports) {
  return Object.fromEntries(Object.entries(transports)
    .filter(([source]) => Object.hasOwn(policy.localTools, source))
    .map(([source, config]) => [source, { ...config, tools: policy.localTools[source] }]));
}

// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «permittedSources», «readFile». Ответ передаётся туда, откуда вызвали функцию.
async function readConfig() {
  try {
    return permittedSources(JSON.parse(await readFile(machineConfig, "utf8")));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return permittedSources(JSON.parse(await readFile(defaultConfig, "utf8")));
  }
}
const device = z
  .string()
  .max(80)
  .default("local")
  .describe("Локальный сервер принимает значение local.");
const safeEnv = restrictedEnvironment();
const localHelper = fileURLToPath(new URL("desktop.py", import.meta.url));

// Диалоги идут по одному. После подтверждения задачи выполняются независимо.
let prompt = Promise.resolve();
// Демо: На вход получает «action», «args», «description». Ответ передаётся туда, откуда вызвали функцию.
function desktop(action, args, description) {
  const current = prompt.then(() => desktopRequest(action,args,description));
  prompt = current.catch(() => {});
  return current;
}

// Демо: На вход получает «action», «args», «description». Для работы обращается к «Promise.all», «spawn», «on». Ответ передаётся туда, откуда вызвали функцию.
async function desktopRequest(action, args, description) {
  const files = ["desktop.py", "consent_terminal.py", "usage_history.py", "windows-tools.mjs"];
  await Promise.all(files.map(name => verifyHash(new URL(name, import.meta.url), integrity[name])));
  const child = spawn("python.exe", [localHelper], { env: safeEnv, windowsHide: true, timeout: 35000 });
  let output = "";
  let errors = "";
  // Демо: Этот обработчик запускается, когда приходит событие «новый кусок данных».
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
  });
  // Демо: Этот обработчик запускается, когда приходит событие «новый кусок данных».
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    errors = (errors + chunk).slice(-600);
  });
  const result = new Promise((resolve, reject) => {
    // Демо: Этот обработчик запускается, когда приходит событие «ошибка».
    child.on("error", reject);
    // Демо: Этот обработчик запускается, когда приходит событие «ошибка».
    child.stdin.on("error", reject);
    // Демо: Этот обработчик запускается, когда приходит событие «закрытие соединения или потока». Для работы обращается к «Error».
    child.on("close", (code) => {
      try {
        const value = JSON.parse(output);
        if (code !== 0 || value?.error) throw Error(value?.error || "Ошибка Windows");
        resolve(value);
      } catch (error) {
        reject(Error(errors || error.message));
      }
    });
  });
  child.stdin.end(JSON.stringify({ action, args, description }));
  return result;
}

// Демо: На вход получает «transport», «callback». Для работы обращается к «Client», «client.connect», «callback». Ответ передаётся туда, откуда вызвали функцию.
async function using(transport, callback) {
  const client = new Client({ name: "laptop-hub", version: "2.0.0" });
  try {
    await client.connect(transport);
    return await callback(client);
  } finally {
    await client.close();
  }
}

// Демо: На вход получает «config». Для работы обращается к «Array.isArray», «StdioClientTransport», «fileURLToPath». Ответ передаётся туда, откуда вызвали функцию.
function localSource(config) {
  if (config.command && Array.isArray(config.args)) {
    return new StdioClientTransport({
      command: config.command,
      args: config.args,
      env: safeEnv,
      stderr: "ignore",
    });
  }
  if (config.builtin === "codex-workspace") {
    return new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("./codex-workspace.mjs", import.meta.url))],
      env: safeEnv,
      stderr: "ignore",
    });
  }
  const url = new URL(config.url);
  if (
    !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) ||
    !["http:", "https:"].includes(url.protocol)
  )
    throw Error("Нужен локальный MCP-адрес.");
  return new StreamableHTTPClientTransport(url);
}

// Демо: Храним соединения с локальными MCP, чтобы не запускать один и тот же процесс на каждый вызов.
function localSessions(server) {
  const sessions = new Map();
  let closed = false;

  // Демо: На вход получает «source», «entry». Для работы обращается к «sessions.delete», «clearTimeout», «entry.client.close».
  async function close(source, entry) {
    if (sessions.get(source) !== entry) return;
    sessions.delete(source);
    clearTimeout(entry.timer);
    await entry.client.close().catch(() => {});
  }

  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «process.stdin.off», «process.off», «Promise.all».
  async function shutdown() {
    closed = true;
    process.stdin.off("end", shutdown);
    process.off("exit", shutdown);
    await Promise.all([...sessions].map(([source, entry]) => close(source, entry)));
  }

  if (server.server) {
    // StdioServerTransport не вызывает onclose при EOF от родительского процесса.
    // Демо: Этот обработчик запускается, когда приходит событие «end».
    process.stdin.once("end", shutdown);
    // Демо: Этот обработчик запускается, когда приходит событие «завершение процесса».
    process.once("exit", shutdown);
    const previous = server.server.onclose;
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «previous.call», «shutdown». Ответ передаётся туда, откуда вызвали функцию.
    server.server.onclose = () => {
      previous?.call(server.server);
      return shutdown();
    };
  }

  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «readConfig», «Promise.all». Ответ передаётся туда, откуда вызвали функцию.
  async function load() {
    let sources;
    try {
      sources = await readConfig();
      return sources;
    } finally {
      await Promise.all([...sessions].map(([source, entry]) => {
        if (!sources || !Object.hasOwn(sources, source) || JSON.stringify(sources[source]) !== entry.config)
          return close(source, entry);
      }));
    }
  }

  // Демо: На вход получает «source», «config», «callback». Для работы обращается к «Array.isArray», «using», «localSource». Ответ передаётся туда, откуда вызвали функцию.
  async function call(source, config, callback) {
    if (config.persistent !== true || !config.command || !Array.isArray(config.args) || config.builtin)
      return using(localSource(config), callback);
    // За время ручного подтверждения профиль мог измениться.
    const current = await load();
    const snapshot = JSON.stringify(config);
    if (closed || !Object.hasOwn(current, source) || JSON.stringify(current[source]) !== snapshot)
      throw Error("Сеанс MCP закрыт или настройки изменились.");
    let entry = sessions.get(source);
    if (entry && entry.config !== snapshot) throw Error("Настройки MCP изменились.");
    if (!entry) {
      const client = new Client({ name: "laptop-hub", version: "2.0.0" });
      entry = { client, config: snapshot, active: 0 };
      sessions.set(source, entry);
      client.onclose = client.onerror = () => close(source, entry);
      entry.ready = client.connect(localSource(config));
    }
    clearTimeout(entry.timer);
    entry.active++;
    try {
      await entry.ready;
      return await callback(entry.client);
    } catch (error) {
      await close(source, entry);
      throw error;
    } finally {
      if (--entry.active === 0 && sessions.get(source) === entry)
        entry.timer = setTimeout(() => close(source, entry), sessionIdleMs).unref();
    }
  }

  return { load, call };
}

// Демо: На вход получает «name», «config». Для работы обращается к «Array.isArray», «URL». Ответ передаётся туда, откуда вызвали функцию.
function sourceDescription(name, config) {
  const safeName = String(name).replace(/[\x00-\x1f\x7f]/g, "?").slice(0, 80);
  if (config.command && Array.isArray(config.args)) {
    const command = String(config.command).replace(/[\x00-\x1f\x7f]/g, "?").slice(0, 240);
    return safeName + " / MCP executable: " + command + " / args: " + config.args.length + " (значения скрыты)";
  }
  if (typeof config.url === "string") {
    try {
      const url = new URL(config.url);
      return safeName + " / MCP origin: " + url.origin.slice(0, 240) + " / path and parameters скрыты";
    } catch {
      return safeName + " / MCP URL: [invalid]";
    }
  }
  return safeName + " / MCP: " + String(config.builtin ?? "unknown").slice(0, 80);
}

// Демо: На вход получает «client», «allow». Для работы обращается к «client.listTools». Ответ передаётся туда, откуда вызвали функцию.
async function exposedTools(client, allow) {
  let cursor;
  const tools = [];
  do {
    const page = await client.listTools({ cursor });
    tools.push(...page.tools.filter((tool) => allow.includes(tool.name)));
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

// Демо: Регистрируем инструменты и связываем вызовы MCP с нужными локальными обработчиками.
export function attach(server) {
  let browserSession;
  const mcp = localSessions(server);
  if (visible("list_devices")) server.registerTool("list_devices", { description: "Показать имя этого ноутбука." }, async () =>
    message(JSON.stringify({ local: hostname(), devices: [] }))
  );

  // Демо: На вход получает «name», «description», «schema», «local», «readOnly». Для работы обращается к «visible», «server.registerTool».
  function tool(name, description, schema, local, readOnly = false) {
    if (!visible(name)) return;
    server.registerTool(
      name,
      { description, inputSchema: { device, ...schema }, annotations: { readOnlyHint: readOnly } },
      ({ device: target, ...args }, extra) => {
        if (target !== "local") throw Error("Выберите устройство через облачный Terminal Hub.");
        return local(args,extra);
      }
    );
  }
  attachWindows(tool,desktop,safeEnv);
  // Демо: На вход получает «description». Для работы обращается к «desktop». Ответ передаётся туда, откуда вызвали функцию.
  const approveLocal = (description) => desktop("approve", {}, description);
  const admin = adminHandlers({
    // Демо: На вход получает «description». Для работы обращается к «desktop». Ответ передаётся туда, откуда вызвали функцию.
    approve: (description) => desktop("approve", {}, description),
    env: safeEnv,
  });
  const sessions = createProcessSessions({ approve: approveLocal, env: safeEnv });
  const sessionTools = new Set([
    "start_process", "read_process_output", "interact_with_process", "list_sessions", "terminate_process",
  ]);
  for (const [name, spec] of Object.entries(adminTools)) {
    tool(name, spec.description, adminSchema(name), async (args,extra) => {
      const progressToken=extra?._meta?.progressToken;
      const progress=progressToken==null ? undefined : (progress,message)=>extra.sendNotification({
        method:"notifications/progress", params:{progressToken,progress,message}
      }).catch(()=>{});
      const result = sessionTools.has(name)
        ? await sessions[name](args,progress)
        : await admin[name](args,progress);
      return result.content ? result : message(JSON.stringify(result));
    }, spec.readOnly);
  }
  // Демо: На вход получает «raw». Для работы обращается к «test», «Error», «URL». Ответ передаётся туда, откуда вызвали функцию.
  async function openWebsite(raw) {
    if (typeof raw !== "string" || raw.length > 2048 || /[\x00-\x20\x7f]/.test(raw))
      throw Error("Invalid URL");
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname)
      throw Error("Only HTTPS URLs without credentials are allowed");
    await desktop("approve", {}, "Open in default browser: " + url.href);
    const child = spawn(
      "python.exe",
      [
        "-c",
        "import sys, webbrowser; sys.exit(0 if webbrowser.open(sys.argv[1], new=2) else 1)",
        url.href,
      ],
      { env: safeEnv, windowsHide: true, timeout: 12000, stdio: "ignore" }
    );
    await new Promise((resolve, reject) => {
      // Демо: Этот обработчик запускается, когда приходит событие «ошибка».
      child.once("error", reject);
      // Демо: Этот обработчик запускается, когда приходит событие «закрытие соединения или потока». Для работы обращается к «Error». Ответ передаётся туда, откуда вызвали функцию.
      child.once("close", (code) => (code === 0 ? resolve() : reject(Error("Browser launch failed"))));
    });
    return message("Browser launch requested: " + url.href);
  }
  tool(
    "open_url",
    "Open an HTTPS site directly with local approval;",
    { url: z.string().min(1).max(2048) },
    (a) => openWebsite(a.url)
  );
  tool(
    "youtube_search",
    "Open YouTube search results directly with local approval.",
    { query: z.string().min(1).max(300) },
    (a) => openWebsite("https://www.youtube.com/results?search_query=" + encodeURIComponent(a.query))
  );

  tool(
    "take_screenshot",
    "Снимок основного экрана выбранного ноутбука с локальным разрешением.",
    {},
    async () => {
      const shot = await desktop("screen", {}, "Передать в чат снимок основного экрана.");
      return {
        content: [
          { type: "text", text: shot.width + " × " + shot.height },
          { type: "image", mimeType: "image/jpeg", data: shot.data },
        ],
      };
    },
    true
  );
  const point = { x: z.number().int().nonnegative(), y: z.number().int().nonnegative() };
  tool(
    "mouse_click",
    "Нажать кнопку мыши по координатам последнего снимка.",
    {
      ...point,
      count: z.number().int().min(1).max(2).default(1),
      button: z.enum(["left", "right", "middle"]).default("left"),
    },
    async (a) => message(await desktop("click", a, "Щелчок мышью: " + JSON.stringify(a)))
  );
  tool(
    "mouse_scroll",
    "Прокрутить колесо в точке экрана.",
    { ...point, steps: z.number().int().min(-20).max(20) },
    async (a) => message(await desktop("scroll", a, "Прокрутка: " + JSON.stringify(a)))
  );
  tool(
    "keyboard_text",
    "Ввести текст в активное окно.",
    { text: z.string().min(1).max(1500) },
    async (a) => message(await desktop("text", a, "Ввести в активное окно:\n" + JSON.stringify(a.text)))
  );
  tool(
    "keyboard_keys",
    "Нажать клавишу или сочетание, например ctrl и s.",
    {
      keys: z
        .array(z.string().regex(/^[a-z0-9]{1,14}$/i))
        .min(1)
        .max(4),
    },
    async (a) => message(await desktop("keys", a, "Нажать: " + a.keys.join(" + ")))
  );
  tool(
    "list_local_mcp",
    "Показать разрешённые локальные MCP, инструменты и параметры; внешние MCP не запускаются при обнаружении.",
    {},
    async () => {
      const script = fileURLToPath(new URL("configured-mcp.py", import.meta.url));
      const catalog = await promisify(execFile)("python.exe", ["-I", script], {
        windowsHide: true,
        timeout: 5000,
        env: safeEnv,
      });
      const confirmation = await confirmationMode();
      const entries = await Promise.all(
        Object.entries(await mcp.load()).map(async ([name, config]) => {
          if (config.builtin === "terminal") return [name, config.tools.includes("run_command") ? [terminalTool] : []];
          if (config.command || typeof config.url === "string") {
            return [name, {
              tools: config.tools,
              confirmation,
              status: confirmation === "auto"
                ? "Для вызовов через call_local_mcp включено автоподтверждение Terminal Hub."
                : "Для каждого вызова через call_local_mcp нужно подтверждение в консоли Terminal Hub.",
            }];
          }
          try {
            return [name, await using(localSource(config), (c) => exposedTools(c, config.tools))];
          } catch (error) {
            return [name, { error: error.message }];
          }
        })
      );
      return message(
        JSON.stringify({
          ...Object.fromEntries(
            JSON.parse(catalog.stdout).map((name) => [
              name,
              { status: "Обнаружен в Codex, вызовы через хаб не настроены" },
            ])
          ),
          ...Object.fromEntries(entries),
        })
      );
    },
    true
  );
  tool(
    "call_local_mcp",
    "Вызвать разрешённый инструмент из list_local_mcp.",
    {
      source: z.string(),
      tool: z.string(),
      args: z.record(z.unknown()),
      timeout_ms: z.number().int().min(1000).max(3_600_000).optional(),
    },
    async (a) => {
      const sources = await mcp.load();
      const config = Object.hasOwn(sources, a.source) && sources[a.source];
      if (!config || !localAllowed(a.source, a.tool, a.args))
        throw Error("Инструмент не разрешён на устройстве.");
      if (
        a.source === "browseros" &&
        ["tabs", "navigate"].includes(a.tool) &&
        a.args.url !== undefined
      ) {
        const url = new URL(a.args.url);
        if (
          url.href !== "about:blank" &&
          (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
        ) {
          throw Error("Для навигации нужен адрес HTTP(S) или about:blank.");
        }
      }
      const preview = JSON.stringify(a.args);
      if (preview.length > 2000) throw Error("Слишком длинные параметры для локальной проверки.");
      const description = sourceDescription(a.source, config) + "\n" + a.tool + "\n" + preview;
      if (config.builtin === "terminal" && a.tool === "run_command") {
        const result = await runTerminal(a.args, args => admin.powershell_run(args, undefined, approveLocal), a.timeout_ms);
        return { ...message(JSON.stringify(result)), isError: result.exitCode !== 0 };
      }
      const workspace = config.builtin === "codex-workspace";
      if (workspace && ["command", "args", "url"].some(key => key in config))
        throw Error("Нельзя совмещать встроенную рабочую папку и внешний MCP.");
      await approveLocal(description);
      if (workspace)
        await verifyHash(new URL("./codex-workspace.mjs", import.meta.url), integrity["codex-workspace.mjs"]);
      return mcp.call(a.source, config, async (client) => {
        const managed = a.source === "browseros" && !a.args.session;
        const args = managed && browserSession ? { ...a.args, session: browserSession } : a.args;
        const result = await client.callTool(
          { name: a.tool, arguments: args }, undefined, { timeout: a.timeout_ms ?? 3_600_000 }
        );
        if (managed && result._meta?.["com.browseros/session"])
          browserSession = result._meta["com.browseros/session"];
        return { content: result.content, isError: result.isError ?? false };
      });
    }
  );
}
