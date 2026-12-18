' Демо: Запускает локальный сервер, который открывает страницу настроек на ноутбуке.
Option Explicit
Dim shell, fso, folder, node, args
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
folder = fso.GetParentFolderName(WScript.ScriptFullName)
node = shell.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe")
If Not fso.FileExists(node) Then node = "node.exe"
args = Chr(34) & node & Chr(34) & " " & Chr(34) & fso.BuildPath(folder, "settings-server.mjs") & Chr(34)
' Демо: Передаём имя скрипта Windows и запускаем местный сервер без консольного окна.
shell.Run args, 0, False