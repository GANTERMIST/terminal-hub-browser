// Демо: Подготавливает параметры диагностики установленного приложения Windows.
import { validateValue } from "../admin-tools.mjs";

export const appName = {
  type: "string", minLength: 1, maxLength: 48,
  pattern: "^[A-Za-z0-9](?:[A-Za-z0-9 _-]*[A-Za-z0-9_-])?$",
  description: "Имя программы без пути и расширения, например Obsidian.",
};

// Демо: На вход получает поля объекта. Для работы обращается к «validateValue». Ответ передаётся туда, откуда вызвали функцию.
export function appCheckArgs({ name }) {
  validateValue(appName, name, "name");
  const script = String.raw`# Проверить ${name} — процесс, типовые пути и подпись до трёх установщиков. Без запуска.
$ProgressPreference = 'SilentlyContinue'
$app = '${name}'
$running = @(Get-Process -Name $app -ErrorAction SilentlyContinue)
$roots = @($env:LOCALAPPDATA, "$env:LOCALAPPDATA\Programs", $env:ProgramFiles)
$paths = @($roots | ForEach-Object { "$_\$app\$app.exe" } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
$files = @(Get-ChildItem -LiteralPath "$env:USERPROFILE\Downloads" -File -Filter "$app*.exe" -ErrorAction SilentlyContinue |
  Where-Object { $_.Extension -eq '.exe' -and $_.Name.StartsWith($app, [StringComparison]::OrdinalIgnoreCase) -and !($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
  Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 3)
$installers = @(foreach ($file in $files) {
  $sig = Get-AuthenticodeSignature -LiteralPath $file.FullName -ErrorAction SilentlyContinue
  [ordered]@{name=$file.Name; bytes=$file.Length; status=[string]$sig.Status; signer=$sig.SignerCertificate.Subject}
})
[ordered]@{running=($running.Count -gt 0); paths=$paths; installers=$installers} | ConvertTo-Json -Depth 4 -Compress`;
  return { script, timeout_ms: 15000 };
}
