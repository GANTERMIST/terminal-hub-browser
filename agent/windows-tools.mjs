import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {join} from "node:path";
import {z} from "zod";
import {textResult} from "./runtime.mjs";
const run=promisify(execFile);
const specs={
  clipboard_read:["Прочитать текст буфера обмена",{}, "(Get-Clipboard -Raw -Format Text)"],
  clipboard_write:["Заменить текст буфера обмена",{text:z.string().min(1).max(4096)}, "Set-Clipboard -Value $env:HUB_CLIP; 'OK'"],
  window_list:["Список окон с заголовками",{},"Get-Process | Where-Object MainWindowHandle | Where-Object {$_.MainWindowHandle -ne 0} | Select-Object -First 100 Id,MainWindowTitle"],
  window_focus:["Переключить окно",{pid:z.number().int().min(1).max(2147483647)},"(New-Object -ComObject WScript.Shell).AppActivate([int]$env:HUB_PID)"],
  list_processes:["Список процессов",{},"Get-Process | Select-Object -First 500 Id,ProcessName,WorkingSet64"],
  resource_monitor:["Загрузка CPU, GPU и памяти",{},"$os=Get-CimInstance Win32_OperatingSystem; $gpu=Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction SilentlyContinue; [pscustomobject]@{cpu=(Get-CimInstance Win32_Processor|Measure-Object LoadPercentage -Average).Average;gpuMaxEngine=($gpu|Measure-Object UtilizationPercentage -Maximum).Maximum;freeKiB=$os.FreePhysicalMemory;totalKiB=$os.TotalVisibleMemorySize}"]
};
export function attachWindows(tool,desktop,env,resourceMonitorAutoApproveMs=null){
  const resourceTimer = Number.isInteger(resourceMonitorAutoApproveMs)
    && resourceMonitorAutoApproveMs >= 3000 && resourceMonitorAutoApproveMs <= 10000;
  for(const [name,[description,schema,script]] of Object.entries(specs)){
    tool(name,description,schema,async args=>{
      // Только фиксированная сводка без параметров может использовать отдельный таймер.
      const summary = resourceTimer && name === "resource_monitor" && Object.keys(schema).length === 0
        && Object.getPrototypeOf(args) === Object.prototype && Reflect.ownKeys(args).length === 0;
      if (summary) await desktop("approve_resources", {}, description);
      else await desktop("approve_manual",{},description+(args.pid?" PID "+args.pid:"")+(args.text?"\n"+args.text:""));
      const {stdout}=await run(join(env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe"),
        ["-NoProfile","-NonInteractive","-Command","[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$ErrorActionPreference='Stop'; & {"+script+"} | ConvertTo-Json -Compress"],
        {env:{...env,HUB_PID:String(args.pid??""),HUB_CLIP:args.text??""},windowsHide:true,timeout:12000,maxBuffer:131072});
      return textResult(stdout.trim()||"null");
    });
  }
}
