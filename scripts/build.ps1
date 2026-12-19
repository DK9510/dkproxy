# Build the production desktop executable -> bin\dkproxy.exe
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\env.ps1"
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  & wails3 build
  if ($LASTEXITCODE -ne 0) { throw "wails3 build failed with exit code $LASTEXITCODE" }
  Get-Item .\bin\dkproxy.exe | Select-Object FullName, Length, LastWriteTime
} finally { Pop-Location }
