// Демо: Этот файл запускает местный сервер инструментов. «Местный» означает: он работает на ноутбуке, а не в облаке.
// Демо: MCP — правила, по которым агент просит список инструментов, вызывает нужный и получает ответ.
import { visible } from "../policy.mjs";
import { attachDiagnostics } from "./diagnostics.mjs";
import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import { join, parse } from "node:path";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { attach } from "./actions.mjs";
import { textResult } from "./runtime.mjs";

const execute = promisify(execFile);
import project from "./project.json" with { type: "json" };
const server = new McpServer({ name: "laptop-terminal", version: project.version+"."+project.build });
const windows = process.env.SystemRoot;
const shell = join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const git = join(process.env.ProgramFiles, "Git", "cmd", "git.exe");
const flags = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"];
const env = Object.fromEntries(
  ["SystemRoot", "ProgramFiles", "TEMP", "TMP", "WINDIR"]
    .filter((key) => process.env[key])
    .map((key) => [key, process.env[key]])
);

// Демо: В каталог кладём понятное имя инструмента, его описание и функцию, которая собирает ответ.
// Демо: Здесь подключаем простые проверки: например, узнать версию PowerShell или свободное место.
function register(name, description, read) {
  if (!visible(name)) return;
  server.registerTool(
    name,
    {
      description,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      return textResult(await read());
    }
  );
}

// Демо: На вход получает «file», «args». Для работы обращается к «execute». Ответ передаётся туда, откуда вызвали функцию.
async function output(file, args) {
  const { stdout } = await execute(file, args, { env, windowsHide: true, timeout: 15000 });
  return stdout.trim();
}

// Демо: На вход получает «file», «args». Ответ передаётся туда, откуда вызвали функцию.
function version(file, args) {
  let pending;
  let value;
  let expires = 0;
  return () => {
    if (performance.now() < expires) return value;
    pending ??= output(file, args)
      .then((result) => {
        value = result;
        expires = performance.now() + 60_000;
        return result;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}

// Демо: Добавляем инструмент «git_version» в каталог. Клиент сможет вызвать его по имени и передать нужные данные.
register("git_version", "Показать установленную версию Git.", version(git, ["--version"]));
// Демо: Добавляем инструмент «powershell_version» в каталог. Клиент сможет вызвать его по имени и передать нужные данные.
register(
  "powershell_version",
  "Показать версию Windows PowerShell.",
  version(shell, [...flags, "$PSVersionTable.PSVersion.ToString()"])
);
// Демо: Добавляем инструмент «disk_free» в каталог. Клиент сможет вызвать его по имени и передать нужные данные.
register("disk_free", "Показать свободное место на системном диске в байтах.", async () => {
  const disk = await statfs(parse(windows).root, { bigint: true });
  return (disk.bavail * disk.bsize).toString();
});

// Демо: Добавляем инструменты, которые умеет выполнять этот компьютер.
// Демо: Команды действий и проверок подключаются из разных файлов.
attach(server);
attachDiagnostics(server);
// Демо: Сервер читает запросы агента из стандартного ввода, а ответы пишет в стандартный вывод.
// Демо: Это два потока обмена между программами на одном компьютере, а не запросы в интернет.
await server.connect(new StdioServerTransport());
