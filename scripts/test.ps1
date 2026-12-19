# Run Go backend tests + vet for the desktop app. For UI smokes see README.
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\env.ps1"
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  & go test ./...
  if ($LASTEXITCODE -ne 0) { throw "go test failed" }
  & go vet ./...
  if ($LASTEXITCODE -ne 0) { throw "go vet failed" }
} finally { Pop-Location }
