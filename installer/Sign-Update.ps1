param([Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$Build)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$project=Get-Content (Join-Path $root 'agent/project.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if($Build -ne $project.build){throw 'Build must match agent/project.json'}
$commit=(git -C $root rev-parse HEAD).Trim()
if($commit -notmatch '^[a-f0-9]{40}$'){throw 'Invalid revision'}
$exe=Join-Path $PSScriptRoot 'TerminalHubSetup.exe'
$blob=git -C $root rev-parse HEAD:installer/TerminalHubSetup.exe
if(!$blob -or (git -C $root hash-object $exe) -ne $blob){throw 'Commit the tested installer first'}
$sha=(Get-FileHash $exe -Algorithm SHA256).Hash.ToLowerInvariant()
$size=(Get-Item $exe).Length
$message=@('TerminalHub-Windows-v1',$Build,$commit,$sha,$size) -join [char]10
# Демо: Закрытый ключ издателя используется локально для подписи описания пакета. В GitHub отправляется подпись, не ключ.
$key=[Security.Cryptography.CngKey]::Open($project.signingKeyName)
$rsa=[Security.Cryptography.RSACng]::new($key)
try{
 $modulus=[Convert]::ToBase64String($rsa.ExportParameters($false).Modulus).TrimEnd('=').Replace('+','-').Replace('/','_')
 if($modulus -cne $project.updateKey.n){throw 'Wrong signing key for this project'}
 $sig=$rsa.SignData([Text.Encoding]::UTF8.GetBytes($message),[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
 $record=@{build=$Build;commit=$commit;sha256=$sha;size=$size;signature=[Convert]::ToBase64String($sig)}
 [IO.File]::WriteAllText((Join-Path $root '.git/windows.json'),($record|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
}finally{$rsa.Dispose();$key.Dispose()}
