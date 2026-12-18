# Демо: Для старых установок настраивает фоновое скачивание проверенного обновления без автоматического запуска.
param([switch]$Disable)
# Optional bridge for clients predating the tray. Only downloads verified packages.
$ErrorActionPreference='Stop'
$name='Terminal Hub Update Downloads'
$folder=Join-Path $env:LOCALAPPDATA 'TerminalHub\Updates'
$existing=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if($existing -and $existing.Description -ne 'Terminal Hub signed downloads only'){throw 'Task name already in use'}
if($Disable){
  if($existing){Unregister-ScheduledTask -TaskName $name -Confirm:$false}
  return
}
$node=(Get-Command node.exe).Source
New-Item $folder -ItemType Directory -Force | Out-Null
$path=Join-Path $folder 'updates.mjs'
$source=Join-Path (Split-Path $PSScriptRoot) 'agent\updates.mjs'
Copy-Item (Join-Path (Split-Path $source) 'project.json') $folder -Force
Copy-Item $source $path -Force
$entry=Join-Path $folder 'legacy.mjs'
@'
import {existsSync,readFileSync} from "node:fs";
import {join} from "node:path";
const profile=process.env.LOCALAPPDATA;
if (existsSync(new URL("./disabled.flag",import.meta.url))) process.exit(0);
const marker=join(profile,"TerminalHubClient","installed.txt");
if(existsSync(marker) && existsSync(join(readFileSync(marker,"utf8").trim(),"agent","updates.mjs"))) process.exit(0);
const heartbeat=join(profile,"TerminalHub","status.json");
try {
 const status=JSON.parse(readFileSync(heartbeat,"utf8"));
 if(Date.now()-status.at<30000 && status.build && status.build!=="2.0-preview.1") process.exit(0);
} catch {}
process.argv[1]=join(profile,"TerminalHub","Updates","updates.mjs");
process.argv.push("--legacy");
await import("./updates.mjs");
'@ | Set-Content -LiteralPath $entry -Encoding ASCII
$action=New-ScheduledTaskAction -Execute $node -Argument ('"'+$entry+'"') -WorkingDirectory $folder
$trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Hours 6)
$principal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 4) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $name -Description 'Terminal Hub signed downloads only' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $name
