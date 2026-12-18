# Демо: Обновляет данные, которые используются при отображении расхода облачной квоты.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$config = & node.exe ./read-config.mjs | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$config.account_id) { throw 'Invalid Wrangler configuration' }
$wrangler = Join-Path $PSScriptRoot 'node_modules/.bin/wrangler.cmd'
$ErrorActionPreference = 'Continue'
$rawCredential = & $wrangler auth token --json 2>$null
$ErrorActionPreference = 'Stop'
$credential = $rawCredential | Out-String | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$credential.token) { throw 'Wrangler authentication failed' }
# Демо: Этот отдельный пропуск нужен программе Wrangler, чтобы прочитать статистику из Cloudflare и записать замер.
# Демо: Он не подходит для запуска команды на ноутбуке.
$http = @{ Headers = @{Authorization = 'Bearer ' + $credential.token}; TimeoutSec = 30 }
if ($env:HTTPS_PROXY) { $http.Proxy = $env:HTTPS_PROXY }
$now = [datetime]::UtcNow
$query = 'query($id:string!, $start:Time!, $end:Time!){viewer{accounts(filter:{accountTag:$id}){workersInvocationsAdaptive(limit:1,filter:{datetime_geq:$start,datetime_leq:$end}){sum{requests}}}}}'
$variables = @{id=$config.account_id; start=$now.Date.ToString('yyyy-MM-ddTHH:mm:ssZ'); end=$now.ToString('yyyy-MM-ddTHH:mm:ssZ')}
$body = @{query=$query;variables=$variables} | ConvertTo-Json
$api = 'https://api.cloudflare.com/client/v4'
$data = Invoke-RestMethod @http -Uri "$api/graphql" -Method Post -ContentType application/json -Body $body
if ($data.errors -or $data.data.viewer.accounts.Count -ne 1) { throw 'Workers Analytics unavailable' }
$rows = $data.data.viewer.accounts[0].workersInvocationsAdaptive
if ($null -eq $rows) { throw 'Missing usage data' }
$used = 0
if ($rows.Count -gt 0) {
    $used = $rows[0].sum.requests
    if ($null -eq $used -or $used -notmatch '^\d+$') { throw 'Invalid usage data' }
}
$namespace = ($config.kv_namespaces | Where-Object binding -eq 'OAUTH_KV').id
$uri = "$api/accounts/$($config.account_id)/storage/kv/namespaces/$namespace/values/terminal-hub:workers-usage:v1"
$cache = Join-Path $env:LOCALAPPDATA 'TerminalHub/workers-history.json'
$history = @()
if (Test-Path -LiteralPath $cache) {
    try {
        $previous = Get-Content -Raw -LiteralPath $cache | ConvertFrom-Json
        if ($previous.version -eq 2) { $history = @($previous.points) }
        elseif ($previous.day) {
            $base = ([DateTimeOffset]$previous.day).ToUnixTimeSeconds()
            $history = @($previous.points | ForEach-Object { @{at=$base+600*$_.slot;used=$_.used} })
        }
    } catch { Write-Warning 'Cannot read usage history' }
}
$stamp = ([DateTimeOffset]$now).ToUnixTimeSeconds()
$slot = $stamp - ($stamp % 600)
$history = @($history | Where-Object { $_.at -ge ($stamp-2592000) -and $_.at -lt $slot }) + @(@{at=$slot;used=[long]$used})
$snapshot = @{at=$variables.end;used=[long]$used;history=$history} | ConvertTo-Json -Depth 4 -Compress
$result = Invoke-RestMethod @http -Uri $uri -Method Put -Body $snapshot -ContentType application/json
if (!$result.success) { throw 'Failed to publish usage' }
@{version=2;points=$history} | ConvertTo-Json -Depth 4 -Compress | Set-Content -LiteralPath $cache -Encoding UTF8
Write-Output "OK"
