$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory release | Out-Null
$inputDir = Join-Path $env:RUNNER_TEMP 'signing-input'
Copy-Item (Join-Path $inputDir 'HyperCord-win-x64.exe') release/HyperCord-win-x64.exe
Copy-Item (Join-Path $inputDir 'HyperCord-windows-notices.zip') release/HyperCord-windows-notices.zip
if ((Get-AuthenticodeSignature release/HyperCord-win-x64.exe).Status -ne 'NotSigned') {
  throw 'Unexpected already signed Windows input.'
}
$hasPfx = -not [string]::IsNullOrWhiteSpace($env:WINDOWS_CERT_PFX_BASE64)
$hasPassword = -not [string]::IsNullOrWhiteSpace($env:WINDOWS_CERT_PASSWORD)
if ($hasPfx -ne $hasPassword) { throw 'Incomplete Windows signing configuration.' }
if (-not [string]::IsNullOrWhiteSpace($env:WINDOWS_CERT_PFX_BASE64) -and -not [string]::IsNullOrWhiteSpace($env:WINDOWS_CERT_PASSWORD)) {
  $pfxPath = Join-Path $env:RUNNER_TEMP "hypercord-code-sign.pfx"
  try {
    [IO.File]::WriteAllBytes($pfxPath, [Convert]::FromBase64String($env:WINDOWS_CERT_PFX_BASE64))
    $signtool = Get-ChildItem -Path "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Filter signtool.exe -Recurse -ErrorAction SilentlyContinue | Sort-Object FullName | Select-Object -Last 1 -ExpandProperty FullName
    if (-not $signtool) { throw "signtool.exe not found on runner." }
    & $signtool sign /fd SHA256 /f $pfxPath /p $env:WINDOWS_CERT_PASSWORD /tr http://timestamp.digicert.com /td SHA256 release/HyperCord-win-x64.exe
    if ($LASTEXITCODE -ne 0) { throw "Authenticode signing failed with exit code $LASTEXITCODE" }
    & $signtool verify /pa release/HyperCord-win-x64.exe
    if ($LASTEXITCODE -ne 0) { throw "Authenticode verification failed with exit code $LASTEXITCODE" }
    Write-Host "Authenticode signature applied and verified on release/HyperCord-win-x64.exe"
  } finally {
    Remove-Item -Path $pfxPath -Force -ErrorAction SilentlyContinue
  }
} else {
  Write-Warning 'The Windows executable is not Authenticode-signed. Configure WINDOWS_CERT_PFX_BASE64 and WINDOWS_CERT_PASSWORD secrets to enable Authenticode signing.'
}
