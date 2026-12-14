$ErrorActionPreference = 'Stop'
$src = Split-Path $PSScriptRoot
& node (Join-Path $src 'scripts/prepare.mjs')
if($LASTEXITCODE){throw 'Configuration or integrity preparation failed'}
$out = $PSScriptRoot
$stage = Join-Path $out ('payload-' + [guid]::NewGuid().ToString('N'))
New-Item "$stage\agent" -ItemType Directory -Force | Out-Null
try {
  $rootFiles = @('Hub.ps1','Install.ps1','Watchdog.ps1','background-watchdog.pyw','policy.mjs','devices.mjs','admin-tools.mjs','README.md','settings-server.mjs','permissions.html','dashboard.html','open-settings.vbs')
  foreach($f in $rootFiles){Copy-Item -LiteralPath "$src\$f" -Destination "$stage\$f"}
  New-Item "$stage\docs" -ItemType Directory | Out-Null
  Copy-Item "$src\docs\TerminalHub.html" "$stage\docs\ARCHITECTURE.html"
  $agentFiles = @('project.json','integrity.json','updates.mjs','monitor.mjs','transport.mjs','polling.mjs','jobs.mjs','windows-tools.mjs','Tray.ps1','actions.mjs','admin.mjs','background-agent.vbs','codex-consent.py','codex-workspace.mjs','configured-mcp.py','consent_terminal.py','usage_history.py','desktop.py','diagnostics.mjs','hub-agent.mjs','LICENSE','NOTICE','package-lock.json','package.json','powershell-job.py','runtime.mjs','server.mjs','smoke-test.mjs','start-agent.ps1','terminal-commands.mjs','verify-codex-workspace.mjs')
  foreach($f in $agentFiles){Copy-Item -LiteralPath "$src\agent\$f" -Destination "$stage\agent\$f"}
  # Do not package the host's credentials, configuration, worker, node_modules, logs or workspace.
  $utf8 = New-Object Text.UTF8Encoding($false)
  [IO.File]::WriteAllText("$stage\agent\local-mcp.json",'{}',$utf8)
  $policy = Get-Content -LiteralPath "$src\permissions.json" -Raw -Encoding UTF8 | ConvertFrom-Json
  $policy.desktopAutoApproveMs = $null
  $policy.PSObject.Properties.Remove('resourceMonitorAutoApproveMs')
  $policy.PSObject.Properties.Remove('rememberMetadata')
  $policy.rememberWorkspace = $false
  $policy.localTools = [pscustomobject]@{}
  $policy.hubTools = @('list_devices')
  $policy.actions = @($policy.actions | Where-Object {$_ -in @('take_screenshot','mouse_click','mouse_scroll','keyboard_text','keyboard_keys','open_url','youtube_search')})
  [IO.File]::WriteAllText("$stage\permissions.json",($policy | ConvertTo-Json -Depth 20),$utf8)
  $policy.actions = @()
  [IO.File]::WriteAllText("$stage\permissions.diagnostics.json",($policy | ConvertTo-Json -Depth 20),$utf8)
  [IO.File]::WriteAllLines("$stage\devices.txt",[string[]]$policy.devices,$utf8)
  foreach($f in @('Preflight.ps1','Manage.ps1','GUIDE.md')){Copy-Item -LiteralPath "$out\$f" -Destination "$stage\$f"}
  foreach($f in (Get-ChildItem $stage -Recurse -Filter '*.ps1')) {
    $tokens=$null;$errors=$null;[void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName,[ref]$tokens,[ref]$errors)
    if($errors.Count){throw "Parse error: $($f.Name) $errors"}
  }
  $zip=Join-Path $out 'payload.zip'
  if(Test-Path $zip){Remove-Item $zip}
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::CreateFromDirectory($stage,$zip,[IO.Compression.CompressionLevel]::Optimal,$false)
  $csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  & $csc /nologo /target:winexe /platform:anycpu /optimize+ /codepage:65001 /r:System.dll /r:System.Core.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Security.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll "/resource:$zip,payload.zip" "/out:$out\TerminalHubSetup.exe" "$out\Setup.cs"
  if($LASTEXITCODE -ne 0){throw 'C# build failed'}
  $test=Start-Process "$out\TerminalHubSetup.exe" -WindowStyle Hidden -ArgumentList '--self-test' -Wait -PassThru
  if($test.ExitCode -ne 0){throw "Payload test failed: $($test.ExitCode)"}
  Get-FileHash "$out\TerminalHubSetup.exe" -Algorithm SHA256 | Format-List
  Get-Item "$out\TerminalHubSetup.exe" | Select-Object Name,Length
  Write-Host 'BUILD AND PAYLOAD SELF-TEST OK'
} finally { if(Test-Path $stage){Remove-Item -LiteralPath $stage -Recurse -Force} }
