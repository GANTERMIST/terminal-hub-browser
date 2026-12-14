import integrity from "./integrity.json" with { type: "json" };
import { policy, localAllowed, visible } from "../policy.mjs";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import {attachWindows} from "./windows-tools.mjs";
import { terminalTool, runTerminal } from "./terminal-commands.mjs";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { digest, restrictedEnvironment, textResult as message, verifyHash } from "./runtime.mjs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { adminTools } from "../admin-tools.mjs";
import { adminHandlers, adminSchema } from "./admin.mjs";

const defaultConfig = new URL("./local-mcp.json", import.meta.url);
const machineConfig = join(process.env.LOCALAPPDATA, "TerminalHub", "local-mcp.json");

function permittedSources(transports) {
  return Object.fromEntries(Object.entries(transports)
    .filter(([source]) => Object.hasOwn(policy.localTools, source))
    .map(([source, config]) => [source, { ...config, tools: policy.localTools[source] }]));
}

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
function desktop(action, args, description) {
  const current = prompt.then(() => desktopRequest(action,args,description));
  prompt = current.catch(() => {});
  return current;
}

async function desktopRequest(action, args, description) {
  const files = ["desktop.py", "consent_terminal.py", "usage_history.py", "windows-tools.mjs"];
  if (action === "approve_metadata") files.push("codex-workspace.mjs");
  await Promise.all(files.map(name => verifyHash(new URL(name, import.meta.url), integrity[name])));
  const child = spawn("python.exe", [localHelper], { env: safeEnv, windowsHide: true, timeout: 35000 });
  let output = "";
  let errors = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    errors = (errors + chunk).slice(-600);
  });
  const result = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.stdin.on("error", reject);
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

async function using(transport, callback) {
  const client = new Client({ name: "laptop-hub", version: "2.0.0" });
  try {
    await client.connect(transport);
    return await callback(client);
  } finally {
    await client.close();
  }
}

async function approveWorkspace(tool, preview) {
  const script = await readFile(new URL("./codex-consent.py", import.meta.url));
  if (digest(script) !== integrity["codex-consent.py"])
    throw Error("Изменился модуль подтверждения рабочей папки.");
  const workspaceModule = await readFile(new URL("./codex-workspace.mjs", import.meta.url));
  const implementation = digest(workspaceModule);
  const child = spawn("python.exe", ["-I", "-S", "-c", script.toString("utf8")], {
    env: safeEnv,
    windowsHide: true,
    timeout: 33000,
    stdio: ["pipe", "ignore", "ignore"],
  });
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.stdin.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(Error("Действие не подтверждено на выбранном ноутбуке."))
    );
    child.stdin.end(JSON.stringify({ tool, preview, implementation, rememberWorkspace: policy.rememberWorkspace === true, allowed: policy.localTools.codex }));
  });
}

// Дополнительное согласие доступно только для имён и свойств во встроенной рабочей папке.
export function metadataRequest(profile, config, { source, tool, args }) {
  if (source !== "codex" || config.builtin !== "codex-workspace") return null;
  if (["command", "args", "url"].some(key => key in config))
    throw Error("Нельзя совмещать встроенную рабочую папку и внешний MCP.");
  if (profile.rememberMetadata !== true || profile.rememberWorkspace !== false || config.manual === true ||
      !args || Object.getPrototypeOf(args) !== Object.prototype) return null;
  const keys = Reflect.ownKeys(args);
  if (tool === "search_files") {
    if (keys.length !== 1 || keys[0] !== "query" || typeof args.query !== "string" ||
        !args.query.trim() || args.query.length > 128 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(args.query)) return null;
  } else if (tool === "file_info" || tool === "list_files") {
    if (keys.length !== 0 || tool === "file_info") {
      if (keys.length !== 1 || keys[0] !== "path" || typeof args.path !== "string" || args.path.length > 240) return null;
      // Проверки ссылок, типа файла и корневой папки остаются в codex-workspace.mjs.
      if (args.path !== "." && !args.path.split(/[\\/]/).every(part =>
        /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,100}$/u.test(part) && !/[. ]$/.test(part) &&
        !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) return null;
    }
  } else return null;
  return ["approve_metadata", { tool, preview: JSON.stringify(args) }, "Метаданные рабочей папки Codex"];
}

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

export function attach(server) {
  let browserSession;
  if (visible("list_devices")) server.registerTool("list_devices", { description: "Показать имя этого ноутбука." }, async () =>
    message(JSON.stringify({ local: hostname(), devices: [] }))
  );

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
  attachWindows(tool,desktop,safeEnv,policy.resourceMonitorAutoApproveMs);
  const admin = adminHandlers({
    approve: (description) => desktop("approve_manual", {}, description),
    env: safeEnv,
  });
  for (const [name, spec] of Object.entries(adminTools)) {
    tool(name, spec.description, adminSchema(name), async (args,extra) => {
      const progressToken=extra?._meta?.progressToken;
      const progress=progressToken==null ? undefined : (progress,message)=>extra.sendNotification({
        method:"notifications/progress", params:{progressToken,progress,message}
      }).catch(()=>{});
      const result = await admin[name](args,progress);
      return result.content ? result : message(JSON.stringify(result));
    }, spec.readOnly);
  }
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
      child.once("error", reject);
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
      const entries = await Promise.all(
        Object.entries(await readConfig()).map(async ([name, config]) => {
          if (config.builtin === "terminal") return [name, config.tools.includes("run_command") ? [terminalTool] : []];
          if (config.command || typeof config.url === "string") {
            return [name, {
              tools: config.tools,
              confirmation: config.manual === true ? "manual" : "local",
              status: "Внешний MCP не подключается при обнаружении; вызов выполняется только через call_local_mcp после локального подтверждения.",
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
      const sources = await readConfig();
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
        const result = await runTerminal(a.args, admin.powershell_run, a.timeout_ms);
        return { ...message(JSON.stringify(result)), isError: result.exitCode !== 0 };
      }
      const metadata = metadataRequest(policy, config, a);
      if (metadata) {
        await desktop(...metadata);
        // Во время диалога файл мог измениться. Повторяем проверку перед запуском.
        await verifyHash(new URL("codex-workspace.mjs", import.meta.url), integrity["codex-workspace.mjs"]);
      } else if (a.source === "codex" && config.builtin === "codex-workspace" && config.manual !== true)
        await approveWorkspace(a.tool, preview);
      else await desktop(config.manual === true ? "approve_manual" : "approve", {}, description);
      return using(localSource(config), async (client) => {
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
