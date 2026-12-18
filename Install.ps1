# Демо: Подготавливает установленного агента для выбранного компьютера и проверяет, что после установки он выходит на связь.
param(
    [ValidatePattern('^[a-z][a-z0-9_]{0,30}$')][string]$Device,
    [ValidatePattern('^https?://[a-zA-Z0-9.\-]+:[0-9]{1,5}$')][string]$ProxyUrl,
    [string]$PythonPath,
    [switch]$SkipDependencies, [switch]$Direct, [switch]$NoAutoStart, [switch]$AutoStart
)
$ErrorActionPreference = 'Stop'
$state = Join-Path $env:LOCALAPPDATA 'TerminalHub'
$devices = (Get-Content (Join-Path $PSScriptRoot 'permissions.json') -Raw -Encoding UTF8 | ConvertFrom-Json).devices
if ($Direct -and $ProxyUrl) { throw 'Choose Direct or ProxyUrl' }
if ($AutoStart -and $NoAutoStart) { throw 'Conflicting startup options' }
if (!$Device) {
    $registered = @($devices | Where-Object { Test-Path -LiteralPath (Join-Path $state "$_.dpapi") })
    if ($registered.Count -ne 1) { throw 'Specify the registered device using -Device.' }
    $Device = $registered[0]
}
if ($Device -cnotin $devices -or $Device -cnotmatch '^[a-z][a-z0-9_]{0,30}$') { throw 'Device not configured' }
# Демо: Ищем существующую регистрацию устройства; новый ключ здесь не создаём.
$keyPath = Join-Path $state "$Device.dpapi"
$urlPath = Join-Path $state 'url.txt'
if (!(Test-Path -LiteralPath $keyPath -PathType Leaf) -or !(Test-Path -LiteralPath $urlPath -PathType Leaf)) {
    throw "The existing Terminal Hub registration for $Device is required."
}
$hubUrl = (Get-Content -Raw -LiteralPath $urlPath).Trim()
if ($hubUrl -notmatch '^https://[a-z0-9.-]+\.workers\.dev/?$') { throw 'Invalid existing hub URL.' }

$agentDir = Join-Path $PSScriptRoot 'agent'
$agentTaskName = 'Terminal Hub Agent'
$consoleTaskName = 'Terminal Hub Confirmation Console'
$agentTask = Get-ScheduledTask -TaskName $agentTaskName -ErrorAction SilentlyContinue
$consoleTask = Get-ScheduledTask -TaskName $consoleTaskName -ErrorAction SilentlyContinue
$previousTasks = @($agentTask, $consoleTask)
$legacyLauncher = Join-Path $state 'start-agent.ps1'
$localConfig = Join-Path $state 'local-mcp.json'
if (!(Test-Path -LiteralPath $localConfig)) {
    $sourceDirs = @($agentTask, $consoleTask) | ForEach-Object { $_.Actions.WorkingDirectory }
    foreach ($sourceDir in $sourceDirs) {
        if (!$sourceDir -or $sourceDir -eq $agentDir) { continue }
        $existingConfig = Join-Path $sourceDir 'local-mcp.json'
        if (Test-Path -LiteralPath $existingConfig -PathType Leaf) {
            Copy-Item -LiteralPath $existingConfig -Destination $localConfig
            break
        }
    }
}

if (!$ProxyUrl -and !$Direct) {
    $settings = @()
    if ($agentTask) { $settings += $agentTask.Actions.Arguments }
    if (Test-Path -LiteralPath $legacyLauncher -PathType Leaf) {
        $settings += (Get-Content -Raw -LiteralPath $legacyLauncher)
    }
    $proxyMatch = [regex]::Match(($settings -join "`n"), '(?i)(?:-ProxyUrl\s+["'']?|HTTPS_PROXY\s*=\s*["''])(https?://[a-zA-Z0-9.\-]+:[0-9]{1,5})(?![0-9])')
    if ($proxyMatch.Success) { $ProxyUrl = $proxyMatch.Groups[1].Value }
}

$node = (Get-Command node.exe -ErrorAction Stop).Source
$python = if ($PythonPath) {
    (Get-Item -LiteralPath $PythonPath -ErrorAction Stop).FullName
} elseif ($consoleTask -and $consoleTask.Actions.Count -eq 1 -and
    $consoleTask.Actions[0].Execute -match '(?i)(?:^|\\)python(?:3(?:\.\d+)?)?\.exe$') {
    $consoleTask.Actions[0].Execute
} else {
    (Get-Command python.exe -ErrorAction Stop).Source
}
if (!$PythonPath -and (Split-Path $python -Leaf) -ne 'python.exe') { $python = Join-Path (Split-Path $python) 'python.exe' }
if ((Split-Path $python -Leaf) -ne 'python.exe') { throw 'Select python.exe for both the console and the agent.' }
& $python -c 'import sys; sys.exit(sys.version_info < (3, 11))'
if ($LASTEXITCODE) { throw 'Python 3.11 or later is required.' }
if (!$SkipDependencies) {
    & npm.cmd ci --prefix $agentDir --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE) { throw 'npm ci failed.' }
}
& $node (Join-Path $agentDir 'smoke-test.mjs')
if ($LASTEXITCODE) { throw 'Local MCP smoke test failed.' }

$backup = Join-Path $state ('task-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
[void](New-Item -Path $backup -ItemType Directory)
foreach ($task in $previousTasks) {
    if ($task) {
        Export-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath |
            Set-Content -LiteralPath (Join-Path $backup ($task.TaskName + '.xml')) -Encoding Unicode
    }
}

$agentArguments = '//B //NoLogo "{0}" -Device {1}' -f (Join-Path $agentDir 'background-agent.vbs'), $Device
$agentArguments += ' -PythonPath "{0}"' -f $python
if ($ProxyUrl) { $agentArguments += ' -ProxyUrl "{0}"' -f $ProxyUrl }
if ($Direct) { $agentArguments += ' -Direct' }
$agentAction = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'System32/wscript.exe') `
    -Argument $agentArguments -WorkingDirectory $agentDir
$consoleAction = New-ScheduledTaskAction -Execute $python `
    -Argument ('"{0}"' -f (Join-Path $agentDir 'consent_terminal.py')) -WorkingDirectory $agentDir
$actions = @($agentAction, $consoleAction)
$taskNames = @($agentTaskName, $consoleTaskName)
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$targetFiles = @('hub-agent.mjs', 'consent_terminal.py')

. (Join-Path $PSScriptRoot 'Hub.ps1') -Mode Library

$changed = @()
$startedAt = [DateTimeOffset]::UtcNow

try {
    for ($index = 0; $index -lt $taskNames.Count; $index++) {
        $name = $taskNames[$index]
        $previous = $previousTasks[$index]
        Stop-HubInstance $previous @($previous.Actions.WorkingDirectory, $consoleTask.Actions.WorkingDirectory) $targetFiles[$index]
        $changed += $index
        if ($previous) {
            Set-ScheduledTask -TaskName $name -Action $actions[$index] | Out-Null
        } else {
            $trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
            $principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
            $defaults = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([timespan]::Zero) `
                -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
            Register-ScheduledTask -TaskName $name -Action $actions[$index] -Trigger $trigger `
                -Principal $principal -Settings $defaults | Out-Null
        }
    }
    Start-ScheduledTask -TaskName $consoleTaskName
    Start-ScheduledTask -TaskName $agentTaskName

    if ($NoAutoStart -or $AutoStart) {
        foreach ($name in $taskNames) {
            $triggers = @((Get-ScheduledTask -TaskName $name).Triggers)
            foreach ($trigger in $triggers) { $trigger.Enabled = !$NoAutoStart }
            if ($triggers.Count) { Set-ScheduledTask -TaskName $name -Trigger $triggers | Out-Null }
        }
    }
    Wait-HubReady $Device $startedAt $consoleTaskName
    Remove-Item -LiteralPath (Join-Path $state 'stopped.flag') -ErrorAction SilentlyContinue
    try {
        $autoEnabled = @((Get-ScheduledTask -TaskName $agentTaskName).Triggers | Where-Object Enabled).Count -gt 0
        if ($autoEnabled) { & (Join-Path $PSScriptRoot 'Watchdog.ps1') -Install }
        else { & (Join-Path $PSScriptRoot 'Watchdog.ps1') -Uninstall }
    } catch { Write-Warning ('Watchdog setup failed: ' + $_.Exception.Message) }
    try { New-HubShortcut $PSScriptRoot } catch { Write-Warning $_.Exception.Message }
    Write-Output "Terminal Hub connected as $Device. Task backup: $backup"
} catch {
    $installationError = $_
    foreach ($index in $changed) {
        $name = $taskNames[$index]
        $current = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
        Stop-HubInstance $current @($agentDir) $targetFiles[$index]
        $previous = $previousTasks[$index]
        if ($previous) {
            $restore = @{TaskName=$name; Action=$previous.Actions}
            if ($previous.Triggers) { $restore.Trigger=$previous.Triggers }
            Set-ScheduledTask @restore | Out-Null
            if ($previous.State -eq 'Running') { Start-ScheduledTask -TaskName $name }
        } elseif ($current) {
            Unregister-ScheduledTask -TaskName $name -Confirm:$false
        }
    }
    throw $installationError
}
