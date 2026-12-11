param(
    [ValidateSet('ar', 'al13')][string]$Device,
    [ValidatePattern('^https?://[a-zA-Z0-9.\-]+:[0-9]{1,5}$')][string]$ProxyUrl,
    [switch]$SkipDependencies
)
$ErrorActionPreference = 'Stop'
$state = Join-Path $env:LOCALAPPDATA 'TerminalHub'
if (!$Device) {
    $registered = @('ar', 'al13' | Where-Object { Test-Path -LiteralPath (Join-Path $state "$_.dpapi") })
    if ($registered.Count -ne 1) { throw 'Specify the registered device using -Device.' }
    $Device = $registered[0]
}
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

if (!$ProxyUrl) {
    $settings = @()
    if ($agentTask) { $settings += $agentTask.Actions.Arguments }
    if (Test-Path -LiteralPath $legacyLauncher -PathType Leaf) {
        $settings += (Get-Content -Raw -LiteralPath $legacyLauncher)
    }
    $proxyMatch = [regex]::Match(($settings -join "`n"), '(?i)(?:-ProxyUrl\s+["'']?|HTTPS_PROXY\s*=\s*["''])(https?://[a-zA-Z0-9.\-]+:[0-9]{1,5})(?![0-9])')
    if ($proxyMatch.Success) { $ProxyUrl = $proxyMatch.Groups[1].Value }
}

$node = (Get-Command node.exe -ErrorAction Stop).Source
$python = if ($consoleTask -and $consoleTask.Actions.Count -eq 1 -and
    $consoleTask.Actions[0].Execute -match '(?i)(?:^|\\)python(?:3(?:\.\d+)?)?\.exe$') {
    $consoleTask.Actions[0].Execute
} else {
    (Get-Command python.exe -ErrorAction Stop).Source
}
& $python -c 'import sys; assert sys.version_info >= (3, 11)'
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
if ($ProxyUrl) { $agentArguments += ' -ProxyUrl "{0}"' -f $ProxyUrl }
$agentAction = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'System32/wscript.exe') `
    -Argument $agentArguments -WorkingDirectory $agentDir
$consoleAction = New-ScheduledTaskAction -Execute $python `
    -Argument ('"{0}"' -f (Join-Path $agentDir 'consent_terminal.py')) -WorkingDirectory $agentDir
$actions = @($agentAction, $consoleAction)
$taskNames = @($agentTaskName, $consoleTaskName)
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$targetFiles = @('hub-agent.mjs', 'consent_terminal.py')

function Stop-HubInstance($Task, [string[]]$Directories, [string]$File) {
    if ($Task -and $Task.State -eq 'Running') { Stop-ScheduledTask -InputObject $Task }
    foreach ($folder in ($Directories | Where-Object { $_ } | Select-Object -Unique)) {
        $scriptPath = Join-Path $folder $File
        $argument = '(?:^|\s)"?' + [regex]::Escape($scriptPath) + '"?(?:\s|$)'
        $processes = Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name LIKE 'python%.exe'"
        foreach ($process in $processes | Where-Object CommandLine -Match $argument) {
            $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwner -ErrorAction SilentlyContinue
            if ($owner -and ("{0}\{1}" -f $owner.Domain, $owner.User) -eq $account) {
                Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
            }
        }
    }
}

$changed = @()
$startedAt = [DateTimeOffset]::UtcNow

try {
    for ($index = 0; $index -lt $taskNames.Count; $index++) {
        $name = $taskNames[$index]
        $previous = $previousTasks[$index]
        Stop-HubInstance $previous @($previous.Actions.WorkingDirectory) $targetFiles[$index]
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

    $log = Join-Path $state 'agent.log'
    do {
        Start-Sleep -Seconds 2
        $connected = Get-Content -LiteralPath $log -Tail 25 -ErrorAction SilentlyContinue | Where-Object {
            if ($_ -match ('^(\S+) Connected ' + $Device + '$')) {
                [DateTimeOffset]::Parse($Matches[1]) -ge $startedAt
            }
        } | Select-Object -Last 1
        $consoleState = (Get-ScheduledTask -TaskName $consoleTaskName).State
    } until (($connected -and $consoleState -eq 'Running') -or [DateTimeOffset]::UtcNow -gt $startedAt.AddSeconds(42))
    if (!$connected -or $consoleState -ne 'Running') {
        throw "Startup failed: hub connected=$([bool]$connected); console task=$consoleState."
    }
    Write-Output "Terminal Hub connected as $Device. Task backup: $backup"
} catch {
    $installationError = $_
    foreach ($index in $changed) {
        $name = $taskNames[$index]
        $current = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
        Stop-HubInstance $current @($agentDir) $targetFiles[$index]
        $previous = $previousTasks[$index]
        if ($previous) {
            Set-ScheduledTask -TaskName $name -Action $previous.Actions | Out-Null
            if ($previous.State -eq 'Running') { Start-ScheduledTask -TaskName $name }
        } elseif ($current) {
            Unregister-ScheduledTask -TaskName $name -Confirm:$false
        }
    }
    throw $installationError
}
