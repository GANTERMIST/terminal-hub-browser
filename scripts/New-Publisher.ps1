$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$path=Join-Path $root 'agent/project.json'
$config=Get-Content $path -Raw -Encoding UTF8 | ConvertFrom-Json
$name=$config.signingKeyName
if($config.updateKey){throw 'This project already has a publisher. Configure your fork first.'}
if($name -notmatch '^[a-zA-Z0-9_.-]+$'){throw 'Invalid key name'}
$provider=[Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
if([Security.Cryptography.CngKey]::Exists($name,$provider)){throw 'Key name already in use'}
$options=[Security.Cryptography.CngKeyCreationParameters]::new()
$options.Provider=$provider
$options.ExportPolicy=[Security.Cryptography.CngExportPolicies]::None
# Демо: Ключ предназначен для подписи обновлений. Клиенту нужна только открытая часть.
$options.KeyUsage=[Security.Cryptography.CngKeyUsages]::Signing
$options.Parameters.Add([Security.Cryptography.CngProperty]::new('Length',[BitConverter]::GetBytes(3072),[Security.Cryptography.CngPropertyOptions]::None))
$key=[Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::Rsa,$name,$options)
$rsa=[Security.Cryptography.RSACng]::new($key)
try {
  $public=$rsa.ExportParameters($false)
  # Демо: На вход получает «bytes».
  function Convert-Base64Url($bytes){[Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')}
  $config.updateKey=[ordered]@{ kty='RSA';e=(Convert-Base64Url $public.Exponent);n=(Convert-Base64Url $public.Modulus) }
  [IO.File]::WriteAllText($path,($config|ConvertTo-Json -Depth 10),[Text.UTF8Encoding]::new($false))
}finally{$rsa.Dispose();$key.Dispose()}
