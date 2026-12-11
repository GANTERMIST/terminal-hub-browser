$ErrorActionPreference='Stop'
$names=@('Terminal Hub Agent','Terminal Hub Confirmation Console')
function Get-OwnedTask($name) {
  $t=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if($t -and $t.Actions.WorkingDirectory -eq (Join-Path $PSScriptRoot 'agent')){return $t}
}
while($true) {
  Write-Host ''
  Write-Host 'Terminal Hub | local management'
  foreach($name in $names){$t=Get-OwnedTask $name;if($t){Write-Host "$name : $($t.State)"}else{Write-Host "$name : not owned by this installation"}}
  Write-Host '1 Start    2 Stop    3 Autostart on    4 Autostart off'
  Write-Host '5 Open log 6 Uninstall tasks (keep credentials)  7 Open settings file'
  Write-Host '0 Exit'
  $v=Read-Host 'Select'
  try {
    switch($v) {
      '1' {
        $c=Get-OwnedTask $names[1];$a=Get-OwnedTask $names[0]
        if(!$c -or !$a){throw 'Both tasks must belong to this installation.'}
        Start-ScheduledTask -InputObject $c
        Start-ScheduledTask -InputObject $a
      }
      '2' {foreach($n in $names){$t=Get-OwnedTask $n;if($t){Stop-ScheduledTask -InputObject $t}}}
      {$_ -in @('3','4')} {foreach($n in $names){$t=Get-OwnedTask $n;if($t){$tr=@($t.Triggers);foreach($i in $tr){$i.Enabled=($v -eq '3')};if($tr.Count){Set-ScheduledTask -TaskName $n -Trigger $tr|Out-Null}}}}
      '5' {notepad.exe (Join-Path $env:LOCALAPPDATA 'TerminalHub\agent.log')}
      '6' {if((Read-Host 'Remove this installation tasks? Type YES') -ceq 'YES'){
        foreach($n in $names){$t=Get-OwnedTask $n;if($t){Stop-ScheduledTask -InputObject $t -ErrorAction SilentlyContinue;Unregister-ScheduledTask -TaskName $n -Confirm:$false}}
        $marker=Join-Path $env:LOCALAPPDATA 'TerminalHubClient\installed.txt'
        if(Test-Path $marker){if((Get-Content $marker -Raw).Trim() -eq $PSScriptRoot){Remove-Item $marker}}
        Write-Host 'Tasks removed. Registration and project files retained for review.';break
      }}
      '7' {notepad.exe (Join-Path $PSScriptRoot 'permissions.json')}
      '0' {return}
    }
  } catch {Write-Host $_ -ForegroundColor Red}
}
