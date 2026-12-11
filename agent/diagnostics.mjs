import { visible } from "../policy.mjs";
import { textResult } from "./runtime.mjs";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
const run = promisify(execFile);
const ps = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const get = async (script) => {
  const { stdout } = await run(ps, ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 262144,
  });
  return JSON.parse(stdout.trim() || "null");
};
const gb = (x) => Math.round((x / 1073741824) * 100) / 100;
const memory = () => ({
  totalGiB: gb(os.totalmem()),
  freeGiB: gb(os.freemem()),
  usedPercent: Math.round(100 * (1 - os.freemem() / os.totalmem())),
});
const cpu = () => ({ model: os.cpus()[0]?.model, logicalCores: os.cpus().length });
const queries = {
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
  cpu_info: async () => cpu(),
  memory_info: async () => memory(),
  uptime: async () => ({ seconds: Math.round(os.uptime()) }),
  disk_usage: () =>
    get(
      "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress"
    ),
  battery_status: () =>
    get(
      "Get-CimInstance Win32_Battery | Select-Object BatteryStatus,EstimatedChargeRemaining,EstimatedRunTime | ConvertTo-Json -Compress"
    ),
  running_apps: () =>
    get(
      "Get-Process | Where-Object MainWindowHandle -ne 0 | Group-Object ProcessName | Select-Object Name,Count | ConvertTo-Json -Compress"
    ),
  network_status: () => ({
    interfaces: Object.entries(os.networkInterfaces())
      .filter(([, v]) => v.some((a) => !a.internal))
      .map(([name, v]) => ({
        name,
        ipv4: v.some((a) => a.family === "IPv4"),
        ipv6: v.some((a) => a.family === "IPv6"),
      })),
  }),
  browser_status: () =>
    get(
      "Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -in @('chrome','msedge','firefox','brave','opera','browseros') } | Group-Object ProcessName | Select-Object Name,Count | ConvertTo-Json -Compress"
    ),
  display_info: () =>
    get(
      "Get-CimInstance Win32_VideoController | Select-Object Name,CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate | ConvertTo-Json -Compress"
    ),
};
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
