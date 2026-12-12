$ErrorActionPreference = 'Stop'
$src = Split-Path $PSScriptRoot
$out = $PSScriptRoot
$stage = Join-Path $out ('payload-' + [guid]::NewGuid().ToString('N'))
New-Item "$stage\agent" -ItemType Directory -Force | Out-Null
try {
  $rootFiles = @('Hub.ps1','Install.ps1','policy.mjs','devices.mjs','admin-tools.mjs','README.md','settings-server.mjs','permissions.html','dashboard.html','open-settings.vbs')
  foreach($f in $rootFiles){Copy-Item -LiteralPath "$src\$f" -Destination "$stage\$f"}
  New-Item "$stage\docs" -ItemType Directory | Out-Null
  Copy-Item "$src\docs\ARCHITECTURE.html" "$stage\docs"
  $agentFiles = @('updates.mjs','monitor.mjs','windows-tools.mjs','Tray.ps1','actions.mjs','admin.mjs','background-agent.vbs','codex-consent.py','codex-workspace.mjs','configured-mcp.py','consent_terminal.py','desktop.py','diagnostics.mjs','hub-agent.mjs','LICENSE','NOTICE','package-lock.json','package.json','powershell-job.py','runtime.mjs','server.mjs','smoke-test.mjs','start-agent.ps1','terminal-commands.mjs','verify-codex-workspace.mjs')
  foreach($f in $agentFiles){Copy-Item -LiteralPath "$src\agent\$f" -Destination "$stage\agent\$f"}
  # Do not package the host's credentials, configuration, worker, node_modules, logs or workspace.
  $utf8 = New-Object Text.UTF8Encoding($false)
  [IO.File]::WriteAllText("$stage\agent\local-mcp.json",'{}',$utf8)
  $policy = Get-Content -LiteralPath "$src\permissions.json" -Raw | ConvertFrom-Json
  $policy.desktopAutoApproveMs = 100
  $policy.rememberWorkspace = $false
  $policy.localTools = [pscustomobject]@{}
  $policy.hubTools = @('list_devices')
  $policy.actions = @($policy.actions | Where-Object {$_ -in @('take_screenshot','mouse_click','mouse_scroll','keyboard_text','keyboard_keys','open_url','youtube_search')})
  [IO.File]::WriteAllText("$stage\permissions.json",($policy | ConvertTo-Json -Depth 20),$utf8)
  $policy.actions = @()
  [IO.File]::WriteAllText("$stage\permissions.diagnostics.json",($policy | ConvertTo-Json -Depth 20),$utf8)
  $f="$stage\Install.ps1"; $s=Get-Content $f -Raw -Encoding UTF8
  $s=$s.Replace('[switch]$SkipDependencies','[switch]$SkipDependencies, [switch]$Direct, [switch]$NoAutoStart')
  $s=$s.Replace('if (!$ProxyUrl) {','if (!$ProxyUrl -and !$Direct) {')
  $s=$s.Replace('$consoleAction = New-ScheduledTaskAction','if ($Direct) { $agentArguments += '' -Direct'' }'+"`r`n"+'$consoleAction = New-ScheduledTaskAction')
  $s=$s.Replace('    Write-Output "Terminal Hub connected as $Device. Task backup: $backup"','    foreach ($name in $taskNames) { $t=Get-ScheduledTask -TaskName $name; $tr=@($t.Triggers); if ($tr.Count) { foreach($one in $tr){$one.Enabled = !$NoAutoStart}; Set-ScheduledTask -TaskName $name -Trigger $tr | Out-Null } }'+"`r`n"+'    Write-Output "Terminal Hub connected as $Device. Task backup: $backup"')
  $s=$s.Replace('Set-ScheduledTask -TaskName $name -Action $previous.Actions | Out-Null','Set-ScheduledTask -TaskName $name -Action $previous.Actions -Trigger $previous.Triggers | Out-Null')
  if($s -notmatch '\$NoAutoStart' -or $s -notmatch 'if \(\$Direct\)'){throw 'Install script patch failed'}
  [IO.File]::WriteAllText($f,$s,$utf8)
  $f="$stage\agent\start-agent.ps1"; $s=Get-Content $f -Raw -Encoding UTF8
  $s=$s.Replace('[string]$ProxyUrl','[string]$ProxyUrl, [switch]$Direct')
  $s=$s.Replace('if ($ProxyUrl) {','if ($Direct) { Remove-Item Env:HTTP_PROXY,Env:HTTPS_PROXY,Env:ALL_PROXY,Env:NODE_USE_ENV_PROXY -ErrorAction SilentlyContinue }'+"`r`n"+'if ($ProxyUrl) {')
  [IO.File]::WriteAllText($f,$s,$utf8)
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
  $test=Start-Process "$out\TerminalHubSetup.exe" -ArgumentList '--self-test' -Wait -PassThru
  if($test.ExitCode -ne 0){throw "Payload test failed: $($test.ExitCode)"}
  Get-FileHash "$out\TerminalHubSetup.exe" -Algorithm SHA256 | Format-List
  Get-Item "$out\TerminalHubSetup.exe" | Select-Object Name,Length
  Write-Host 'BUILD AND PAYLOAD SELF-TEST OK'
} finally { if(Test-Path $stage){Remove-Item -LiteralPath $stage -Recurse -Force} }
