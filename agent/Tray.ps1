param([switch]$SelfTest)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$base=Join-Path $env:LOCALAPPDATA TerminalHub
$pause=Join-Path $base pause.flag
$root=Split-Path $PSScriptRoot
$created=$false
$mutex=New-Object System.Threading.Mutex($true,'Local\TerminalHubTrayV2',[ref]$created)
if(!$created -and !$SelfTest){return}
$icon=New-Object Windows.Forms.NotifyIcon
$icon.Icon=[Drawing.SystemIcons]::Warning
$menu=New-Object Windows.Forms.ContextMenuStrip
$icon.ContextMenuStrip=$menu
function Add-ItemAction($title,$action) {
  $item=$menu.Items.Add($title)
  $item.add_Click($action)
  return $item
}
$state=Add-ItemAction 'Ожидание агента' {}
$state.Enabled=$false
$toggle=Add-ItemAction 'Пауза' {
  if(Test-Path $pause){Remove-Item -LiteralPath $pause}else{New-Item $pause -ItemType File | Out-Null}
}
[void](Add-ItemAction 'Осторожный режим' {New-Item "$base\revoke.flag" -Force -ItemType File | Out-Null})
[void](Add-ItemAction 'Выбрать срок в консоли' {
  $w=New-Object -ComObject WScript.Shell
  if(!$w.AppActivate('Terminal Hub - local confirmations')){[Windows.Forms.MessageBox]::Show('Откройте консоль Terminal Hub. Для доступа нажмите 2 и Enter.') }
})
[void](Add-ItemAction 'Переподключить уведомления' {New-Item "$base\reconnect.flag" -Force -ItemType File | Out-Null})
[void](Add-ItemAction 'Панель и история' {Start-Process node.exe -ArgumentList ('"'+$root+'\settings-server.mjs" --dashboard') -WindowStyle Hidden})
[void](Add-ItemAction 'Как всё работает' {Start-Process "$root\docs\ARCHITECTURE.html"})
[void](Add-ItemAction 'Проверить обновления' {
  try {
    $release=Invoke-RestMethod 'https://api.github.com/repos/GANTERMIST/terminal-hub-browser/releases/latest' -TimeoutSec 8
    $answer=[Windows.Forms.MessageBox]::Show("Текущая версия 2.0-preview.1. Последний релиз $($release.tag_name). Открыть GitHub?",'Terminal Hub','YesNo')
    if($answer -eq 'Yes'){Start-Process 'https://github.com/GANTERMIST/terminal-hub-browser/releases/latest'}
  }catch{[void][Windows.Forms.MessageBox]::Show('Нет доступного релиза или GitHub недоступен.')}
})
[void](Add-ItemAction 'Закрыть значок' {[Windows.Forms.Application]::ExitThread()})
$timer=New-Object Windows.Forms.Timer
$timer.Interval=2000
$timer.add_Tick({
  $paused=Test-Path $pause
  $toggle.Text=if($paused){'Возобновить'}else{'Пауза'}
  try{
    $s=Get-Content "$base\status.json" -Raw | ConvertFrom-Json
    $live=$s.online -and ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$s.at -lt 30000)
  }catch{$live=$false}
  $state.Text=if(!$live){'Нет связи'}elseif($paused){'Пауза'}elseif($s.busy){'Выполняется задание'}else{'На связи'}
  $icon.Icon=if(!$live){[Drawing.SystemIcons]::Error}elseif($paused){[Drawing.SystemIcons]::Warning}else{[Drawing.SystemIcons]::Information}
  $icon.Text='Terminal Hub | '+$state.Text
  if(Test-Path "$base\warning.flag"){
    Remove-Item "$base\warning.flag" -ErrorAction SilentlyContinue
    $icon.ShowBalloonTip(8000,'Terminal Hub','Осталось 10 минут. Продление доступно в консоли.',[Windows.Forms.ToolTipIcon]::Info)
  }
})
if($SelfTest){$icon.Dispose();return}
try{$icon.Visible=$true;$timer.Start();[Windows.Forms.Application]::Run()}finally{$timer.Dispose();$icon.Dispose()}
