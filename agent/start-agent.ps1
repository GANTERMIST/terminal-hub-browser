# Демо: Подготавливает запуск Windows-агента и передаёт управление основному процессу.
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-z][a-z0-9_]{0,30}$')][string]$Device,
    [string]$PythonPath, [string]$ProxyUrl, [switch]$Direct
)
$ErrorActionPreference = 'Stop'
$state = Join-Path $env:LOCALAPPDATA 'TerminalHub'
$env:HUB_DEVICE = $Device
$env:HUB_URL = (Get-Content -Raw -LiteralPath (Join-Path $state 'url.txt')).Trim()
if ($Direct) {
    Remove-Item Env:HTTP_PROXY,Env:HTTPS_PROXY,Env:ALL_PROXY,Env:NODE_USE_ENV_PROXY -ErrorAction SilentlyContinue
} elseif ($ProxyUrl) {
    $env:NODE_USE_ENV_PROXY = '1'
    $env:HTTPS_PROXY = $ProxyUrl
    $env:HTTP_PROXY = $ProxyUrl
}
$node = (Get-Command node.exe -ErrorAction Stop).Source
if ($PythonPath) {
    $env:Path = (Split-Path -Parent $PythonPath) + ';' + $env:Path
}
$log = Join-Path $state 'agent.log'
Add-Type -AssemblyName System.Security
$key = [Security.Cryptography.ProtectedData]::Unprotect(
    [IO.File]::ReadAllBytes((Join-Path $state "$Device.dpapi")),
    $null,
    [Security.Cryptography.DataProtectionScope]::CurrentUser
)
try {
    $tray = Join-Path $PSScriptRoot 'Tray.ps1'
    if (Test-Path $tray) {
        Start-Process powershell.exe -WindowStyle Hidden -ArgumentList "-NoProfile -STA -File `"$tray`"" -ErrorAction SilentlyContinue
    }
    # Демо: Передаём ключ устройства дочернему процессу Node.js через HUB_TOKEN.
    $env:HUB_TOKEN = ([BitConverter]::ToString($key)).Replace('-', '').ToLowerInvariant()
    [Array]::Clear($key, 0, $key.Length)
    if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 524288) {
        Move-Item -LiteralPath $log -Destination "$log.old" -Force
    }
    # Native stderr is not itself a terminating PowerShell error.
    $ErrorActionPreference = 'Continue'
    & $node (Join-Path $PSScriptRoot 'hub-agent.mjs') 2>&1 | ForEach-Object {
        Add-Content -LiteralPath $log -Value $_.ToString() -Encoding UTF8
    }
    $code = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    Add-Content -LiteralPath $log -Value ("{0} Agent exited code={1}" -f [DateTimeOffset]::UtcNow.ToString('o'),$code) -Encoding UTF8
    # The poll loop should never exit normally. Let Task Scheduler recover it.
    if ($code -eq 0) { $code = 1 }
    exit $code
} catch {
    Add-Content -LiteralPath $log -Value ("{0} Agent launcher failed type={1} line={2}" -f [DateTimeOffset]::UtcNow.ToString('o'),$_.Exception.GetType().Name,$_.InvocationInfo.ScriptLineNumber) -Encoding UTF8
    exit 1
} finally {
    Remove-Item Env:HUB_TOKEN -ErrorAction SilentlyContinue
}
