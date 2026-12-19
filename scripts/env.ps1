# Dot-source this file before building/testing the Go/Wails desktop app in PowerShell:
#   . .\scripts\env.ps1
# Paths are for this machine; adjust if the toolchain lives elsewhere.
$env:GOROOT = "C:\Users\DK\tools\go1.27.5"
$env:PATH = "C:\Users\DK\tools\go1.27.5\bin;C:\Users\DK\go\bin;C:\Users\DK\tools\w64devkit\w64devkit\bin;C:\Program Files\nodejs;" + $env:PATH
Write-Host "Go: $(& go version)"
Write-Host "Wails: $(& wails3 version 2>&1 | Select-Object -First 1)"
