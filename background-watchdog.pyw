# Демо: Фоновая оболочка мониторинга Windows: работает без отдельного консольного окна.
import os
from pathlib import Path
import subprocess
import sys


powershell = (
    Path(os.environ["SystemRoot"])
    / "System32/WindowsPowerShell/v1.0/powershell.exe"
)
watchdog = Path(__file__).with_name("Watchdog.ps1")
result = subprocess.run(
    [str(powershell), "-NoLogo", "-NoProfile", "-NonInteractive", "-File",
     str(watchdog), *sys.argv[1:]],
    creationflags=subprocess.CREATE_NO_WINDOW,
)
sys.exit(result.returncode)
