# Демо: Применяет выбранный профиль к установке и, если это запросили, публикует его для Worker. Это отдельная операция, не обычный вызов из чата.
[CmdletBinding()]
param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = (Join-Path $PSHOME 'Modules') + ';' + $env:PSModulePath
$agentDir = Join-Path $PSScriptRoot 'agent'
$workerDir = Join-Path $PSScriptRoot 'worker'
$policyPath = Join-Path $PSScriptRoot 'permissions.json'
$agentTask = 'Terminal Hub Agent'
$consoleTask = 'Terminal Hub Confirmation Console'

# Демо: На вход получает «Name», «Entry». Внутри обращается к «Get-ScheduledTask», «Join-Path».
function Get-ProjectTask($Name, $Entry) {
    $task = Get-ScheduledTask -TaskName $Name -TaskPath '\'
    $action = @($task.Actions)
    $entryPath = Join-Path $agentDir $Entry
    if ($action.Count -ne 1 -or $action[0].Arguments.IndexOf(('"' + $entryPath + '"'), [StringComparison]::OrdinalIgnoreCase) -lt 0) {
        throw "Задача «$Name» указывает на другую копию проекта."
    }
    return $task
}

# Демо: На вход получает «Name», «Entry», «Filter». Внутри обращается к «Stop-ScheduledTask», «Get-ScheduledTask», «Start-Sleep».
function Stop-ProjectTask($Name, $Entry, $Filter) {
    Stop-ScheduledTask -TaskName $Name -TaskPath '\'
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    while ((Get-ScheduledTask -TaskName $Name -TaskPath '\').State -eq 'Running') {
        if ([DateTime]::UtcNow -gt $deadline) { throw "Планировщик не остановил задачу «$Name»." }
        Start-Sleep -Milliseconds 300
    }
    # Планировщик может завершить оболочку раньше её дочернего процесса.
    $pattern = '(?:^|\s)"?' + [regex]::Escape((Join-Path $agentDir $Entry)) + '"?(?:\s|$)'
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    foreach ($p in (Get-CimInstance Win32_Process -Filter $Filter | Where-Object CommandLine -Match $pattern)) {
        $owner = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid
        if ($owner.Sid -eq $sid) {
            $result = Invoke-CimMethod -InputObject $p -MethodName Terminate
            if ($result.ReturnValue -notin @(0,9)) { throw "Не удалось остановить процесс $Entry." }
        }
    }
}

# Демо: На вход получает «p». Внутри обращается к «Assert-List».
function Assert-Permissions($p) {
    # Демо: На вход получает «v», «name».
    function Assert-List($v, $name) {
        if ($v -isnot [array]) { throw "Поле $name должно содержать список." }
        foreach ($item in $v) {
            if ($item -isnot [string] -or [string]::IsNullOrWhiteSpace($item)) { throw "Недопустимое значение в $name." }
        }
    }
    foreach ($key in 'devices','diagnostics','actions','hubTools','ownerCheck','oauthRedirectHosts','blockedCommands','textFileExtensions') {
        Assert-List $p.$key $key
    }
    if ($p.localTools -isnot [PSCustomObject] -or $p.rememberWorkspace -isnot [bool]) { throw 'Проверьте localTools и rememberWorkspace.' }
    if ('rememberMetadata' -in $p.PSObject.Properties.Name -and $p.rememberMetadata -isnot [bool]) { throw 'Проверьте rememberMetadata.' }
    foreach ($source in $p.localTools.PSObject.Properties) { Assert-List $source.Value $source.Name }
    foreach ($key in 'maxTextBytes','maxImageBytes','desktopAutoApproveMs') {
        if ($key -notin $p.PSObject.Properties.Name) { throw "Отсутствует поле $key." }
        $value = $p.$key
        if ($key -eq 'desktopAutoApproveMs' -and $null -eq $value) { continue }
        if (($value -isnot [int] -and $value -isnot [long]) -or $value -lt 0 -or $value -gt 9007199254740991) { throw "Недопустимое число в $key." }
    }
}

# Демо: На вход получает «NodePath», «WranglerPath». Внутри обращается к «Push-Location», «ForEach-Object», «Pop-Location».
function Publish-Worker($NodePath, $WranglerPath) {
    Push-Location -LiteralPath $workerDir
    try {
        $flags = @('deploy','--keep-vars')
        if ($CheckOnly) { $flags += '--dry-run' }
        # Wrangler пишет обычные предупреждения в stderr, в том числе при использовании Happ.
        $ErrorActionPreference = 'Continue'
        & $NodePath $WranglerPath @flags 2>&1 | ForEach-Object {
            $line = $_.ToString()
            if ($line -notmatch '(?i)\b(?:AR|AL13|OWNER)_HASH\b') { Write-Host $line }
        }
        if ($LASTEXITCODE -ne 0) { throw "Wrangler завершился с кодом $LASTEXITCODE." }
    } finally { Pop-Location }
}

$mutex = New-Object Threading.Mutex($false, 'Local\TerminalHubApplySavedPolicy')
$held = $false
$policyLock = $null
$published = $false
$resultCode = 0
try {
    try { $held = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $held = $true }
    if (!$held) { throw 'Применение уже запущено в другом окне.' }
    # И Worker, и агент читают одну сохранённую редакцию. Блокировка снимается даже при ошибке.
    $policyLock = [IO.File]::Open($policyPath,'Open','Read','Read')
    $policy = Get-Content -LiteralPath $policyPath -Raw -Encoding UTF8 | ConvertFrom-Json
    Assert-Permissions $policy
    $rev = (Get-FileHash -Algorithm SHA256 -LiteralPath $policyPath).Hash.Substring(0,12)
    $task = Get-ProjectTask $agentTask 'background-agent.vbs'
    $null = Get-ProjectTask $consoleTask 'consent_terminal.py'
    if ($task.Actions.Arguments -notmatch '(?i)(?:^|\s)-Device\s+"?([a-z][a-z0-9_]{0,30})"?(?:\s|$)') { throw 'Не удалось определить зарегистрированное устройство.' }
    $device = $Matches[1].ToLowerInvariant()
    $enabled = $device -cin $policy.devices
    if (-not $env:HTTPS_PROXY -and $task.Actions.Arguments -match '(?i)-ProxyUrl\s+"(https?://[a-z0-9.-]+:[0-9]+)"') {
        $env:HTTPS_PROXY = $Matches[1]
        $env:HTTP_PROXY = $env:HTTPS_PROXY
    }
    $nodePath = (Get-Command node.exe).Source
    $wrangler = (Get-Item -LiteralPath (Join-Path $workerDir 'node_modules\wrangler\bin\wrangler.js')).FullName
    Write-Host "Проверка настроек $rev. Компьютер $device."
    & $nodePath (Join-Path $agentDir 'smoke-test.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Не пройдена проверка локального агента.' }
    Publish-Worker $nodePath $wrangler
    if ($CheckOnly) { Write-Host "Проверены настройки и сборка Worker. Режим проверки завершён." }
    else {
        $published = $true
        Write-Host "Worker опубликован. Применение настроек на $device..."
        Stop-ProjectTask $agentTask 'hub-agent.mjs' "Name='node.exe'"
        Stop-ProjectTask $consoleTask 'consent_terminal.py' "Name LIKE 'python%.exe'"
        if (!$enabled) { Write-Host "Готово. Устройство $device отключено в permissions.json, локальный агент остановлен." }
        else {
            $started = [DateTimeOffset]::UtcNow
            Start-ScheduledTask -TaskName $consoleTask -TaskPath '\'
            Start-ScheduledTask -TaskName $agentTask -TaskPath '\'
            $log = Join-Path $env:LOCALAPPDATA 'TerminalHub\agent.log'
            $connected = $false
            do {
                Start-Sleep -Seconds 2
                $lines = Get-Content -LiteralPath $log -Tail 30 -ErrorAction SilentlyContinue
                foreach ($line in $lines) {
                    if ($line -match ("^(\S+) Connected " + [regex]::Escape($device) + '(?:\s|$)') -and [DateTimeOffset]::Parse($Matches[1]) -ge $started) { $connected = $true }
                }
                $running = (Get-ScheduledTask -TaskName $consoleTask -TaskPath '\').State -eq 'Running' -and (Get-ScheduledTask -TaskName $agentTask -TaskPath '\').State -eq 'Running'
            } until (($connected -and $running) -or [DateTimeOffset]::UtcNow -gt $started.AddSeconds(90))
            if (!$connected -or !$running) { throw "Повторное подключение не подтверждено. Журнал агента: $log" }
            Write-Host "Готово. Агент $device подключился после перезапуска. Редакция $rev."
        }
    }
} catch {
    if ($published) { Write-Host 'Сервер уже обновлён. Ошибка на локальном этапе.' -ForegroundColor Yellow }
    Write-Host ("Ошибка: " + $_.Exception.Message) -ForegroundColor Red
    $resultCode = 1
} finally {
    if ($policyLock) { $policyLock.Dispose() }
    if ($held) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
exit $resultCode
