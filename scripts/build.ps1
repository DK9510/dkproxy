# Build the production desktop executable -> bin\dkproxy.exe
#
# R78/A2: prints the MEASURED toolchain and the go.mod floor before building, and refuses to build
# if the selected Go is older than go.mod requires. Every delivery report should quote this block
# instead of restating a version from memory (the machine has two Go installs; see scripts\env.ps1).
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\env.ps1"
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  # wails3 writes its version to stderr, which trips $ErrorActionPreference = "Stop".
  $prevEAP = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  $goVersionLine = (& go version 2>&1 | Out-String).Trim()
  $wailsLine = (& wails3 version 2>&1 | Select-Object -First 1 | Out-String).Trim()
  $ErrorActionPreference = $prevEAP
  $modLine = (Select-String -Path .\go.mod -Pattern '^go\s+([0-9]+\.[0-9]+(\.[0-9]+)?)$' | Select-Object -First 1).Matches.Groups[1].Value

  Write-Host ""
  Write-Host "==== dkproxy build toolchain (measured) ===="
  Write-Host "  go      : $goVersionLine"
  Write-Host "  wails3  : $wailsLine"
  Write-Host "  go.mod  : go $modLine (minimum)"
  Write-Host "  GOROOT  : $env:GOROOT"
  Write-Host "  built at: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss K')"
  Write-Host "============================================"

  # Compare major.minor of the selected toolchain against the go.mod floor.
  if ($goVersionLine -match 'go(\d+)\.(\d+)') {
    $haveMajor = [int]$Matches[1]; $haveMinor = [int]$Matches[2]
    if ($modLine -match '(\d+)\.(\d+)') {
      $needMajor = [int]$Matches[1]; $needMinor = [int]$Matches[2]
      if (($haveMajor -lt $needMajor) -or ($haveMajor -eq $needMajor -and $haveMinor -lt $needMinor)) {
        throw "Toolchain go$haveMajor.$haveMinor is older than the go.mod floor go$needMajor.$needMinor. Source this script's env.ps1 and use the pinned GOROOT."
      }
    }
  } else {
    throw "Could not parse the Go version string: $goVersionLine"
  }

  & wails3 build
  if ($LASTEXITCODE -ne 0) { throw "wails3 build failed with exit code $LASTEXITCODE" }

  $exe = Get-Item .\bin\dkproxy.exe
  $hash = (Get-FileHash $exe.FullName -Algorithm SHA256).Hash.ToLower()
  Write-Host ""
  Write-Host "==== dkproxy.exe (measured) ===="
  Write-Host "  path    : $($exe.FullName)"
  Write-Host "  bytes   : $($exe.Length)"
  Write-Host "  sha256  : $hash"
  Write-Host "  modified: $($exe.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss'))"
  Write-Host "================================"
} finally { Pop-Location }
