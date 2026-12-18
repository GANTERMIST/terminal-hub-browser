' Демо: Находит скрипт запуска рядом с собой и передаёт ему аргументы без открытия консольного окна.
Option Explicit
Dim shell, files, script, powershell, command, index
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
' Демо: Находим скрипт запуска рядом с этим файлом и затем передаём ему исходные аргументы.
script = files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "start-agent.ps1")
powershell = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")
command = Quote(powershell) & " -NoLogo -NoProfile -NonInteractive -File " & Quote(script)
For index = 0 To WScript.Arguments.Count - 1
    command = command & " " & Quote(WScript.Arguments(index))
Next
WScript.Quit shell.Run(command, 0, True)

' Демо: Заключаем путь или аргумент в кавычки, чтобы Windows не разбила значение с пробелами.
Function Quote(value)
    Quote = Chr(34) & value & Chr(34)
End Function
