// Демо: Регистрирует диагностические инструменты: они собирают сведения о компьютере и связи, а не выполняют произвольные команды.
import { visible } from "../policy.mjs";
import { textResult } from "./runtime.mjs";
import {open,readFile} from "node:fs/promises";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import project from "./project.json" with { type: "json" };
import { dnsStatus, directHttpsStatus } from "./network-diagnostics.mjs";
const run = promisify(execFile);
const ps = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
// Демо: На вход получает «script». Для работы обращается к «run». Ответ передаётся туда, откуда вызвали функцию.
const get = async (script) => {
  const { stdout } = await run(ps, ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 262144,
  });
  return JSON.parse(stdout.trim() || "null");
};
// Демо: На вход получает «x». Для работы обращается к «Math.round». Ответ передаётся туда, откуда вызвали функцию.
const gb = (x) => Math.round((x / 1073741824) * 100) / 100;
// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «gb», «os.totalmem», «os.freemem». Ответ передаётся туда, откуда вызвали функцию.
const memory = () => ({
  totalGiB: gb(os.totalmem()),
  freeGiB: gb(os.freemem()),
  usedPercent: Math.round(100 * (1 - os.freemem() / os.totalmem())),
});
// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «os.cpus». Ответ передаётся туда, откуда вызвали функцию.
const cpu = () => ({ model: os.cpus()[0]?.model, logicalCores: os.cpus().length });
const state=join(process.env.LOCALAPPDATA,"TerminalHub");
// Демо: На вход получает «readStatus», «resolveDns», «probeHttps». Для работы обращается к «readStatus», «URL», «Promise.all». Ответ передаётся туда, откуда вызвали функцию.
export async function connectionDiagnostic(
  readStatus = async () => JSON.parse(await readFile(join(state,"status.json"),"utf8")),
  resolveDns = dnsStatus,
  probeHttps = directHttpsStatus,
) {
  const {at,online,acceptingJobs,outboxBlocked,notifications,paused,build,failedPolls,lastFailure,pollWaitMs,transport}=await readStatus();
  const transportOnline = online === true;
  const blocked = outboxBlocked === true;
  const host = new URL(project.workerOrigin).hostname;
  const [dns, directHttps] = await Promise.all([resolveDns(host), probeHttps(project.workerOrigin)]);
  return {
    age_ms:Date.now()-at,online:transportOnline && !blocked,transportOnline,
    acceptingJobs:acceptingJobs !== false && !blocked,outboxBlocked:blocked,notifications,paused,build,
    failedPolls,lastFailure,pollWaitMs,transport,
    dns,
    directHttps,
  };
}
// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «open», «Buffer.alloc», «f.read». Ответ передаётся туда, откуда вызвали функцию.
export async function summaries(){
  const f=await open(join(state,"agent.log"),"r");
  try{
    const b=Buffer.alloc(32768);
    const {bytesRead}=await f.read(b,0,b.length,Math.max(0,(await f.stat()).size-b.length));
    return b.toString("utf8",0,bytesRead).split(/\r?\n/).filter(line=>/^[0-9T:Z.-]+ [a-z0-9_/-]+ finished [0-9a-f-]{36} [a-z_]+ elapsed_ms=\d+$/i.test(line)).slice(-20);
  }finally{await f.close();}
}
const queries = {
  get_logs:summaries,
  connection_diagnostics:connectionDiagnostic,
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «os.hostname», «os.version», «Math.round». Ответ передаётся туда, откуда вызвали функцию.
  system_status: async () => ({
    device: os.hostname(),
    os: os.version(),
    uptimeSeconds: Math.round(os.uptime()),
    cpu: cpu(),
    memory: memory(),
    disks: await get(
      "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress"
    ),
  }),
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «cpu». Ответ передаётся туда, откуда вызвали функцию.
  cpu_info: async () => cpu(),
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «memory». Ответ передаётся туда, откуда вызвали функцию.
  memory_info: async () => memory(),
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Math.round», «os.uptime». Ответ передаётся туда, откуда вызвали функцию.
  uptime: async () => ({ seconds: Math.round(os.uptime()) }),
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
  disk_usage: () =>
    get(
      "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress"
    ),
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
  battery_status: () =>
    get(
      "Get-CimInstance Win32_Battery | Select-Object BatteryStatus,EstimatedChargeRemaining,EstimatedRunTime | ConvertTo-Json -Compress"
    ),
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
  running_apps: () =>
    get(
      "Get-Process | Where-Object MainWindowHandle -ne 0 | Group-Object ProcessName | Select-Object Name,Count | ConvertTo-Json -Compress"
    ),
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Object.entries», «os.networkInterfaces». Ответ передаётся туда, откуда вызвали функцию.
  network_status: () => ({
    interfaces: Object.entries(os.networkInterfaces())
      .filter(([, v]) => v.some((a) => !a.internal))
      .map(([name, v]) => ({
        name,
        ipv4: v.some((a) => a.family === "IPv4"),
        ipv6: v.some((a) => a.family === "IPv6"),
      })),
  }),
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
  browser_status: () =>
    get(
      "Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -in @('chrome','msedge','firefox','brave','opera','browseros') } | Group-Object ProcessName | Select-Object Name,Count | ConvertTo-Json -Compress"
    ),
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
  display_info: () =>
    get(
      "Get-CimInstance Win32_VideoController | Select-Object Name,CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate | ConvertTo-Json -Compress"
    ),
};
// Демо: Добавляет инструменты, которые показывают состояние ноутбука и связи без изменения настроек.
export function attachDiagnostics(server) {
  for (const [name, fn] of Object.entries(queries)) {
    if (!visible(name)) continue;
    server.registerTool(
      name,
      {
        description: "Read-only local diagnostic: " + name,
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
      async () => textResult(JSON.stringify(await fn()))
    );
  }
}
