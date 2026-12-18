# Демо: Следит за признаками зависания агента. Проверку связи и наличие текущей задачи учитывает до решения о перезапуске.
param([switch]$Install,[switch]$Uninstall,[switch]$SelfTest)
$ErrorActionPreference = 'Stop'
$state = Join-Path $env:LOCALAPPDATA 'TerminalHub'
$agentName = 'Terminal Hub Agent'
$consoleName = 'Terminal Hub Confirmation Console'
$watchName = 'Terminal Hub Watchdog'
$stopFlag = Join-Path $state 'stopped.flag'
$log = Join-Path $state 'watchdog.log'

# Демо: Решает, нужен ли перезапуск, по последней отметке и признакам занятости или остановки.
function Get-WatchdogDecision($Agent,$Console,$Age,$StartupAge,$Limit,$Stopped,$Paused,$Busy,$Unfinished) {
    if ($Stopped -or $Paused -or $Agent -eq 'Disabled' -or $Console -eq 'Disabled') { return 'disabled' }
    if ($Busy -or $Unfinished) { return 'busy' }
    if ($StartupAge -lt $Limit) { return 'startup-grace' }
    if ($Agent -ne 'Running' -or $Console -ne 'Running') { return 'task-stopped' }
    if ($Age -gt $Limit) { return 'heartbeat-stale' }
    return 'healthy'
}
# Демо: На вход получает «Message». Внутри обращается к «Test-Path», «Get-Item», «Move-Item».
function Write-WatchLog($Message) {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 262144) {
        Move-Item $log "$log.old" -Force
    }
    Add-Content -LiteralPath $log -Encoding UTF8 -Value ("{0} {1}" -f [DateTimeOffset]::UtcNow.ToString('o'),$Message)
}
if ($SelfTest) {
    $cases = @(
        @('Running','Running',5000,180000,120000,$false,$false,$false,$false,'healthy'),
        @('Running','Running',140000,180000,120000,$false,$false,$false,$false,'heartbeat-stale'),
        @('Ready','Running',1000,180000,120000,$false,$false,$false,$false,'task-stopped'),
        @('Running','Ready',1000,180000,120000,$false,$false,$false,$false,'task-stopped'),
        @('Running','Running',140000,180000,120000,$true,$false,$false,$false,'disabled'),
        @('Running','Running',140000,180000,120000,$false,$true,$false,$false,'disabled'),
        @('Disabled','Running',140000,180000,120000,$false,$false,$false,$false,'disabled'),
        @('Running','Running',140000,180000,120000,$false,$false,$true,$false,'busy'),
        @('Ready','Running',140000,180000,120000,$false,$false,$false,$true,'busy'),
        @('Running','Running',140000,1000,120000,$false,$false,$false,$false,'startup-grace')
    )
    foreach ($c in $cases) {
        $args2 = $c[0..8]
        $actual = Get-WatchdogDecision @args2
        if ($actual -ne $c[9]) { throw "Expected $($c[9]), got $actual" }
    }
    Write-Output "Watchdog: $($cases.Count) tests passed"
    return
}
if ($Uninstall) {
    if (Get-ScheduledTask -TaskName $watchName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $watchName -Confirm:$false
    }
    return
}
$agent = Get-ScheduledTask -TaskName $agentName -ErrorAction SilentlyContinue
$console = Get-ScheduledTask -TaskName $consoleName -ErrorAction SilentlyContinue
$agentDir = Join-Path $PSScriptRoot 'agent'
if (!$agent -or !$console -or $agent.Actions.WorkingDirectory -ne $agentDir -or $console.Actions.WorkingDirectory -ne $agentDir) {
    if ($Install) { throw 'Agent and console must belong to this installation.' }
    return
}
if ($Install) {
    $pythonw = Join-Path (Split-Path -Parent $console.Actions[0].Execute) 'pythonw.exe'
    $launcher = Join-Path $PSScriptRoot 'background-watchdog.pyw'
    if (!(Test-Path -LiteralPath $pythonw -PathType Leaf)) { throw 'pythonw.exe is required for the Watchdog task.' }
    $action = New-ScheduledTaskAction -Execute $pythonw -Argument ('"' + $launcher + '"') -WorkingDirectory $PSScriptRoot
    $repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
    $logon = New-ScheduledTaskTrigger -AtLogOn -User $agent.Principal.UserId
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -StartWhenAvailable
    Register-ScheduledTask -TaskName $watchName -Action $action -Trigger @($repeat,$logon) -Principal $agent.Principal -Settings $settings -Description 'Recover a stopped or hung idle Terminal Hub without changing authorization.' -Force | Out-Null
    Write-Output 'Watchdog registered (every minute).'
    return
}
$guard = New-Object Threading.Mutex($false,'Local\TerminalHubWatchdog')
$locked = $false
try {
    try { $locked = $guard.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { return }
    # Never use connectivity alone: a healthy poll loop can legitimately be offline.
    if ((Test-Path $stopFlag) -or (Test-Path (Join-Path $state 'pause.flag')) -or !@($agent.Triggers | Where-Object Enabled).Count) { return }
    $t = (Get-Content (Join-Path $PSScriptRoot 'agent\project.json') -Raw | ConvertFrom-Json).timing
    $limit = [Math]::Max(120000,3*($t.pollMs+$t.requestMs+$t.backoffMaxMs))
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $heartbeat = Join-Path $state 'status.json'
    $status = $null
    $age = [long]::MaxValue
    try {
        $status = Get-Content -LiteralPath $heartbeat -Raw | ConvertFrom-Json
        if ($status.at) { $age = [Math]::Max(0, $now - [long]$status.at) }
    } catch {
        # A concurrent write may briefly make the JSON unreadable.
        if (Test-Path $heartbeat) { $age = ([DateTime]::UtcNow - (Get-Item $heartbeat).LastWriteTimeUtc).TotalMilliseconds }
    }
    $lastStart = (Get-ScheduledTaskInfo -TaskName $agentName).LastRunTime
    $startupAge = ((Get-Date) - $lastStart).TotalMilliseconds
    $event = Get-Content (Join-Path $state 'agent.log') -Tail 100 -ErrorAction SilentlyContinue |
        Where-Object { $_ -match ' (started |finished |result delivery failed |Starting )' } | Select-Object -Last 1
    $unfinished = $event -match '^\S+ \S+ started '
    $reason = Get-WatchdogDecision ([string]$agent.State) ([string]$console.State) $age $startupAge $limit $false $false ([bool]$status.busy) $unfinished
    if ($reason -notin @('task-stopped','heartbeat-stale')) { return }
    # Hub.ps1 takes the same mutex as manual Start/Stop and rechecks work/stop state.
    Write-WatchLog ("restart reason={0} heartbeat_age_ms={1}" -f $reason,$age)
    & (Join-Path $PSScriptRoot 'Hub.ps1') -Mode Restart -Watchdog
    $after = Get-Content -LiteralPath $heartbeat -Raw | ConvertFrom-Json
    if ($after.online -and $after.at -ge $now -and (Get-ScheduledTask -TaskName $agentName).State -eq 'Running' -and (Get-ScheduledTask -TaskName $consoleName).State -eq 'Running') {
        Write-WatchLog 'restart confirmed'
    } else { Write-WatchLog 'restart deferred or not yet confirmed' }
} catch {
    Write-WatchLog ('recovery failed: ' + $_.Exception.Message)
    throw
} finally {
    if ($locked) { $guard.ReleaseMutex() }
    $guard.Dispose()
}
