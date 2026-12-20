# Dot-source this file before building/testing the Go/Wails desktop app in PowerShell:
#   . .\scripts\env.ps1
#
# IMPORTANT (R78/A2): this machine has TWO Go toolchains.
#   - C:\Users\DK\tools\go1.27.5  <- pinned build toolchain, selected below
#   - C:\Program Files\Go         <- on the default PATH, currently go1.26.0
# A bare `go` in a fresh shell (or in bash) resolves to the 1.26.0 one, so tests/builds run there
# are NOT the toolchain the shipped binary is built with. The check below fails loudly instead of
# silently falling through to the wrong compiler.
$GoRoot = "C:\Users\DK\tools\go1.27.5"
if (-not (Test-Path (Join-Path $GoRoot "bin\go.exe"))) {
  throw "Pinned Go toolchain not found: $GoRoot\bin\go.exe. Do not fall back to the 'go' on PATH (a different version is installed there); install the pinned toolchain or update `$GoRoot in scripts\env.ps1."
}
$env:GOROOT = $GoRoot
$env:PATH = "$GoRoot\bin;C:\Users\DK\go\bin;C:\Users\DK\tools\w64devkit\w64devkit\bin;C:\Program Files\nodejs;" + $env:PATH
# cmd.exe cannot search a PATH that has grown past its buffer (node/vite then report "not
# recognized"), so drop duplicate entries before anything spawns cmd.
$env:PATH = (($env:PATH -split ";") | Where-Object { $_ -ne "" } | Select-Object -Unique) -join ";"
Write-Host "Go: $(& go version)"
# wails3 prints its version on stderr; PowerShell 5.1 turns that into a NativeCommandError when
# merged with 2>&1, and callers that run with $ErrorActionPreference='Stop' (scripts\test.ps1)
# then abort before any test runs. Run it through cmd so only stdout reaches PowerShell.
$wailsVer = (& cmd /c "wails3 version 2>&1" | Select-Object -First 1)
Write-Host "Wails: $wailsVer"
