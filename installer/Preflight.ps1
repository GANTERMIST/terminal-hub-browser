# Демо: Проверки перед сборкой или установкой, чтобы обнаружить недостающие зависимости заранее.
param([switch]$Desktop)
$ErrorActionPreference='Stop'
try {
  $node=(Get-Command node.exe -ErrorAction Stop).Source
  & $node -e "if(+process.versions.node.split('.')[0]<24) process.exit(1)"
  if($LASTEXITCODE){throw 'Node.js 24 LTS or later required.'}
  $null=Get-Command npm.cmd -ErrorAction Stop
  $python=(Get-Command python.exe -ErrorAction Stop).Source
  & $python -c 'import sys; assert sys.version_info >= (3,11)'
  if($LASTEXITCODE){throw 'Python 3.11+ required.'}
  if($Desktop) {
    & $python -c 'import PIL,pyautogui,pynput'
    if($LASTEXITCODE){throw 'Install Python packages Pillow, PyAutoGUI, pynput before using desktop profile.'}
  }
  Write-Host 'Prerequisites OK'
  exit 0
} catch {Write-Host $_ -ForegroundColor Red; Read-Host 'Press Enter'; exit 1}
