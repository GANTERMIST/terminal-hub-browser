# Демо: Интерфейс в области уведомлений Windows: показывает состояние и предоставляет команды управления клиентом.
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
# Демо: На вход получает «title», «action».
function Add-ItemAction($title,$action) {
  $item=$menu.Items.Add($title)
  # Демо: Этот блок вызывается без входных данных. Внутри обращается к «add_Click».
  $item.add_Click($action)
  return $item
}
$state=Add-ItemAction 'Ожидание агента' {}
$state.Enabled=$false
$toggle=Add-ItemAction 'Пауза' {
  if(Test-Path $pause){Remove-Item -LiteralPath $pause}else{New-Item $pause -ItemType File | Out-Null}
}
[void](Add-ItemAction 'Включить ручное подтверждение' {New-Item "$base\revoke.flag" -Force -ItemType File | Out-Null})
[void](Add-ItemAction 'Открыть консоль подтверждений' {
  $w=New-Object -ComObject WScript.Shell
  if(!$w.AppActivate('Terminal Hub - local confirmations')){[Windows.Forms.MessageBox]::Show('Откройте консоль Terminal Hub. Нажмите Enter для меню. При запросе выберите ответ стрелками и нажмите Enter.') }
})
[void](Add-ItemAction 'Перезапустить Terminal Hub' {
  Start-Process powershell.exe -ArgumentList ('-NoProfile -File "'+$root+'\Hub.ps1" -Mode Launch')
})
[void](Add-ItemAction 'Переподключить уведомления' {New-Item "$base\reconnect.flag" -Force -ItemType File | Out-Null})
[void](Add-ItemAction 'Панель и история' {Start-Process node.exe -ArgumentList ('"'+$root+'\settings-server.mjs" --dashboard') -WindowStyle Hidden})
[void](Add-ItemAction 'Как всё работает' {Start-Process "$root\docs\ARCHITECTURE.html"})
$updates=Join-Path $base Updates
$off=Join-Path $updates 'disabled.flag'
$script:nextCheck=[DateTime]::MinValue
$script:checkTime=0
$script:manual=$false
# Демо: Проверяет наличие новой версии из значка Windows. Саму установку эта функция не запускает.
function Start-UpdateCheck {
  $script:nextCheck=(Get-Date).AddHours(6)
  Start-Process node.exe -ArgumentList ('"'+$PSScriptRoot+'\updates.mjs"') -WindowStyle Hidden
}
$auto=Add-ItemAction 'Автоматически получать обновления' {
  if(Test-Path $off){Remove-Item $off;$script:nextCheck=[DateTime]::MinValue}
  else{New-Item $updates -ItemType Directory -Force | Out-Null;New-Item $off -ItemType File -Force | Out-Null}
  $auto.Checked=!(Test-Path $off)
}
$auto.Checked=!(Test-Path $off)
[void](Add-ItemAction 'Проверить обновления' {$script:manual=$true;Start-UpdateCheck})
[void](Add-ItemAction 'Папка обновлений' {New-Item $updates -ItemType Directory -Force | Out-Null;Start-Process explorer.exe -ArgumentList ('"'+$updates+'"')})
[void](Add-ItemAction 'Закрыть значок' {[Windows.Forms.Application]::ExitThread()})
$timer=New-Object Windows.Forms.Timer
$timer.Interval=2000
# Демо: Этот блок вызывается без входных данных. Внутри обращается к «add_Tick».
$timer.add_Tick({
  if($auto.Checked -and (Get-Date) -ge $script:nextCheck){Start-UpdateCheck}
  try{
    $check=Get-Content "$updates\check.json" -Raw | ConvertFrom-Json
    if($check.at -gt $script:checkTime){
      $script:checkTime=$check.at
      if($script:manual -or $check.status -eq 'downloaded'){
        $msg=switch($check.status){
          'current' {'Установлена актуальная сборка.'}
          'disabled' {'Издатель ещё не настроил ключ подписи.'}
          'failed' {'Ошибка проверки. Рабочая версия сохранена.'}
          default {'Обновление проверено. Откройте папку обновлений для установки.'}
        }
        $icon.ShowBalloonTip(7000,'Terminal Hub',$msg,[Windows.Forms.ToolTipIcon]::Info)
        $script:manual=$false
      }
    }
  }catch{}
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
