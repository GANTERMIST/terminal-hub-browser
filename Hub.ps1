# Демо: Единая точка входа для запуска, перезапуска и просмотра состояния установленного клиента.
param(
  [ValidateSet('Launch','Start','Restart','Stop','Status','Shortcut','Library')]
  [string]$Mode='Launch',
  [switch]$Watchdog
)
# Два компонента Windows, одна точка управления. Установщик подключает функции через Library.
# Демо: На вход получает «Folder», «File». Внутри обращается к «Join-Path», «Get-CimInstance», «Invoke-CimMethod».
function Get-HubChild($Folder,$File) {
  $pattern='^\s*(?:"[^"]+"|\S+)\s+(?:-[a-zA-Z]+\s+)*"?' + [regex]::Escape((Join-Path $Folder $File)) + '"?(?:\s|$)'
  $filter=if($File -eq 'hub-agent.mjs'){"Name='node.exe'"}else{"Name LIKE 'python%.exe'"}
  foreach($proc in Get-CimInstance Win32_Process -Filter $filter){
    if($proc.CommandLine -notmatch $pattern){continue}
    $owner=Invoke-CimMethod -InputObject $proc -MethodName GetOwnerSid -ErrorAction SilentlyContinue
    if($owner.Sid -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value){$proc}
  }
}

# Демо: На вход получает «Task», «Directories», «File». Внутри обращается к «Stop-ScheduledTask», «Where-Object», «Select-Object».
function Stop-HubInstance($Task,[string[]]$Directories,[string]$File){
  if($Task -and $Task.State -eq 'Running'){Stop-ScheduledTask -InputObject $Task}
  foreach($folder in ($Directories | Where-Object {$_} | Select-Object -Unique)){
    foreach($proc in (Get-HubChild $folder $File)){
      $live=Get-Process -Id $proc.ProcessId -ErrorAction SilentlyContinue
      if($live -and [Math]::Abs(($live.StartTime-$proc.CreationDate).TotalMilliseconds) -lt 50){
        $live.Kill()
        if(!$live.WaitForExit(15000)){throw "Не удалось остановить $File."}
      }
    }
  }
}

# Демо: После запуска ждёт свежую отметку от нужного агента и проверяет, что его консоль запущена.
function Wait-HubReady($Device,$Since,$ConsoleName){
  $log=Join-Path $env:LOCALAPPDATA 'TerminalHub\agent.log'
  $pattern='^(\S+) Connected '+[regex]::Escape($Device)+'(?:\s|$)'
  $statusFile=Join-Path $env:LOCALAPPDATA 'TerminalHub/status.json'
  $project=Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'agent/project.json') -Encoding UTF8 | ConvertFrom-Json
  $expectedBuild="$($project.version).$($project.build)"
  $deadline=[DateTimeOffset]::UtcNow.AddSeconds(42)
  do {
    Start-Sleep -Milliseconds 700
    $lines=Get-Content -LiteralPath $log -Tail 35 -ErrorAction SilentlyContinue
    # При блокировке журнала сверяем свежий ответ Worker и оба процесса новой установки.
    if(!$lines){
      try {
        $s=Get-Content -Raw -LiteralPath $statusFile -ErrorAction Stop | ConvertFrom-Json
        $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        if($s.device -ceq $Device -and $s.build -ceq $expectedBuild -and $s.online -eq $true -and
           $s.failedPolls -eq 0 -and $s.at -ge $Since.ToUnixTimeMilliseconds() -and $s.at -le $now -and
           $now-$s.at -lt 15000 -and $s.pollSequence -gt 0){
          $folder=Join-Path $PSScriptRoot 'agent'
          $agent=@(Get-HubChild $folder 'hub-agent.mjs')
          $console=@(Get-HubChild $folder 'consent_terminal.py')
          if($agent.Count -eq 1 -and $console.Count -eq 1 -and
             $agent[0].CreationDate.ToUniversalTime() -ge $Since.UtcDateTime -and
             $console[0].CreationDate.ToUniversalTime() -ge $Since.UtcDateTime -and
             (Get-ScheduledTask -TaskName $ConsoleName).State -eq 'Running' -and
             (Get-ScheduledTask -TaskName 'Terminal Hub Agent').State -eq 'Running') {return}
        }
      } catch {continue}
    }
    foreach($line in $lines){
      if($line -match $pattern -and [DateTimeOffset]::Parse($Matches[1]) -ge $Since){
        if((Get-ScheduledTask -TaskName $ConsoleName).State -eq 'Running' -and
           (Get-ScheduledTask -TaskName 'Terminal Hub Agent').State -eq 'Running'){return}
      }
    }
  }while([DateTimeOffset]::UtcNow -lt $deadline)
  $last=$lines | Where-Object {$_ -match 'Connection unavailable'} | Select-Object -Last 1
  throw "Нет подтверждения связи за 42 с. Проверьте сеть и консоль. $last Журнал: $log"
}

# Демо: На вход получает «Root». Внутри обращается к «Join-Path», «New-Object».
function New-HubShortcut($Root){
  $desktop=[Environment]::GetFolderPath('DesktopDirectory')
  $path=Join-Path $desktop 'Terminal Hub - Запуск и перезапуск.lnk'
  $link=(New-Object -ComObject WScript.Shell).CreateShortcut($path)
  $link.TargetPath=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $link.WorkingDirectory=$Root
  $link.Arguments='-NoLogo -NoProfile -File "'+(Join-Path $Root 'Hub.ps1')+'" -Mode Launch'
  $link.Description='Запустить Terminal Hub или перезапустить оба компонента'
  $link.Save()
}
if($Mode -eq 'Library'){return}
$ErrorActionPreference='Stop'
if($Mode -eq 'Shortcut'){New-HubShortcut $PSScriptRoot;return}
$guard=New-Object Threading.Mutex($false,'Local\TerminalHubLauncher')
$locked=$false
try {
  try{$locked=$guard.WaitOne(0)}catch [Threading.AbandonedMutexException]{$locked=$true}
  if(!$locked){Write-Host 'Terminal Hub уже запускается.';return}
  $folder=Join-Path $PSScriptRoot 'agent'
  $names=@('Terminal Hub Agent','Terminal Hub Confirmation Console')
  $files=@('hub-agent.mjs','consent_terminal.py')
  $tasks=foreach($name in $names){
    $t=Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
    if(!$t -or $t.Actions.Count -ne 1 -or $t.Actions[0].WorkingDirectory -ne $folder){
      throw "Эта копия не зарегистрирована. Запустите Install.ps1 для нужной установки."
    }
    $t
  }
  if($tasks[0].Actions[0].Arguments -notmatch '(?i)-Device\s+"?([a-z][a-z0-9_]{0,30})"?(?:\s|$)'){throw 'Не удалось определить устройство.'}
  $device=$Matches[1].ToLowerInvariant()
  if($Mode -eq 'Status'){
    foreach($i in 0,1){
      $count=@(Get-HubChild $folder $files[$i]).Count
      Write-Output "$($names[$i]) / $($tasks[$i].State) / процессов: $count"
    }
    return
  }
  $state=Join-Path $env:LOCALAPPDATA 'TerminalHub'
  $stopFlag=Join-Path $state 'stopped.flag'
  if($Watchdog -and ($Mode -ne 'Restart' -or (Test-Path $stopFlag) -or (Test-Path (Join-Path $state 'pause.flag')))){return}
  if($Mode -ne 'Stop' -and $tasks.State -contains 'Disabled'){throw 'Задача Terminal Hub отключена в планировщике.'}
  if($Mode -eq 'Start' -and $tasks[0].State -eq 'Running' -and $tasks[1].State -eq 'Running'){
    if(!$Watchdog){Remove-Item -LiteralPath $stopFlag -ErrorAction SilentlyContinue}
    Write-Output 'Обе задачи уже запущены.';return
  }
  $status=Join-Path $state 'status.json'
  if(Test-Path $status){
    $info=$null
    try{$info=Get-Content $status -Raw | ConvertFrom-Json}catch{if(!$Watchdog){throw}}
    if($info.busy -and ($Watchdog -or [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$info.at -lt 30000)){throw 'Выполняется задание. Дождитесь окончания.'}
  }
  $event=Get-Content (Join-Path $state 'agent.log') -Tail 80 -ErrorAction SilentlyContinue |
    Where-Object {$_ -match ' (started |finished |result delivery failed |Starting )'} | Select-Object -Last 1
  if($event -match '^(\S+) \S+ started ' -and [DateTimeOffset]::Parse($Matches[1]) -gt [DateTimeOffset]::UtcNow.AddHours(-2) -and (Get-HubChild $folder $files[0])){
    throw 'В журнале есть незавершённое задание. Проверьте agent.log.'
  }
  if($Mode -eq 'Stop'){New-Item -Path $stopFlag -ItemType File -Force | Out-Null}
  elseif(!$Watchdog){Remove-Item -LiteralPath $stopFlag -ErrorAction SilentlyContinue}
  Write-Host "Terminal Hub / $device"
  foreach($i in 0,1){Stop-HubInstance $tasks[$i] @($folder) $files[$i]}
  if($Mode -eq 'Stop'){Write-Output 'Остановлено.';return}
  Write-Host 'Запускаю консоль подтверждений и агент…'
  $since=[DateTimeOffset]::UtcNow
  Start-ScheduledTask -InputObject $tasks[1]
  Start-ScheduledTask -InputObject $tasks[0]
  Wait-HubReady $device $since $names[1]
  Write-Host "Подключено: $device. Оставьте консоль подтверждений открытой." -ForegroundColor Green
  if(Test-Path (Join-Path $state 'pause.flag')){Write-Host 'Приём заданий на паузе.'}
  if($Mode -eq 'Launch'){Start-Sleep -Seconds 2}
}catch{
  if($Mode -ne 'Launch'){throw}
  Write-Host $_.Exception.Message -ForegroundColor Yellow
  [void](Read-Host 'Нажмите Enter для закрытия')
  exit 1
}finally{
  if($locked){$guard.ReleaseMutex()}
  $guard.Dispose()
}
