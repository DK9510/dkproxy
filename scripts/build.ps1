# Build the production desktop executable -> bin\dkproxy.exe
#
#   scripts\build.ps1                    # plain build (uses a system Chromium/Chrome at run time)
#   scripts\build.ps1 -EmbedBrowser      # shipping build: Chromium (Chrome for Testing) is compiled into the exe
#
# R78/A2: prints the MEASURED toolchain and the go.mod floor before building, and refuses to build
# if the selected Go is older than go.mod requires. Every delivery report should quote this block
# instead of restating a version from memory (the machine has two Go installs; see scripts\env.ps1).
param([switch]$EmbedBrowser)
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
  $modLine = (Select-String -Path .\src\go.mod -Pattern '^go\s+([0-9]+\.[0-9]+(\.[0-9]+)?)$' | Select-Object -First 1).Matches.Groups[1].Value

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

  # R79: the Windows app hosts its UI in a Chromium app window (Wails server mode + the
  # chromiumhost tag), so no WebView2 / Microsoft Edge runtime is used or bundled.
  # `wails3 build` would produce the WebView2 window build and its npm install prunes devDeps, so the
  # steps are run here explicitly.
  $ErrorActionPreference = "Continue"
  # R79 P6: the multi-flag -f string (with \"-s\" inside -ldflags) is rejected by wails3 v3.1.0
  # ("flag provided but not defined: -s"), and the old Out-Null hid the failure — the bindings were
  # silently stale. -tags production is all the generator needs; surface any failure.
  & wails3 generate bindings -dir src -d frontend/bindings -f '-tags production' -clean=true -time-type=Date 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "wails3 generate bindings failed (exit $LASTEXITCODE)" }
  Push-Location frontend
  # npm install under PowerShell prunes vite into a state where `vite` is not resolvable, so only
  # install when the shim is actually missing and call the shim directly afterwards.
  if (-not (Test-Path ./node_modules/.bin/vite.cmd)) { & npm install --include=dev 2>&1 | Out-Null }
  $frontOut = & ./node_modules/.bin/vite.cmd build --mode production 2>&1 | Out-String
  $frontExit = $LASTEXITCODE
  Pop-Location
  # R79 P74: the Go package is src/, and go:embed cannot reach ../frontend/dist — copy the built
  # frontend next to the Go sources before compiling.
  if ($frontExit -eq 0) {
    if (Test-Path .\src\frontend\dist) { Remove-Item -Recurse -Force .\src\frontend\dist }
    New-Item -ItemType Directory -Force -Path .\src\frontend | Out-Null
    Copy-Item -Recurse -Force .\frontend\dist .\src\frontend\dist
  }
  if ($frontExit -ne 0) { Write-Host ($frontOut.Trim() | Select-Object -Last 1); Write-Host "--- vite output tail:"; ($frontOut -split "`n" | Select-Object -Last 12) -join "`n"; throw "frontend build failed with exit code $frontExit" }
  Push-Location build
  & wails3 generate syso -arch amd64 -icon windows/icon.ico -manifest windows/wails.exe.manifest -info windows/info.json -out ../src/wails_windows_amd64.syso 2>&1 | Out-Null
  Pop-Location
  # R79 P40: dkproxy carries its own browser. -EmbedBrowser downloads the Chromium payload
  # (scripts/fetch-chromium.py, cached under build/browser/) and compiles it into the exe
  # (`embedbrowser` tag), so one dkproxy.exe is self-contained — no system browser.
  $tags = "server,chromiumhost,production"
  if ($EmbedBrowser) {
    Write-Host ""
    Write-Host "==== dkproxy's own browser (Chromium) ===="
    & python "$PSScriptRoot\fetch-chromium.py" --platform win64 --out src\browser_payload\payload.zip
    if ($LASTEXITCODE -ne 0) { throw "fetch-chromium.py failed (exit $LASTEXITCODE)" }
    # Burp Suite's DOM Invader extension: extracted from burpsuite.jar when present, else an empty
    # zip is written and the browser simply starts without the extension.
    & python "$PSScriptRoot\extract-dominvader.py" --out src\browser_payload\ext\dominvader --zip src\browser_payload\ext.zip
    if ($LASTEXITCODE -ne 0) { throw "extract-dominvader.py failed (exit $LASTEXITCODE)" }
    $payload = Get-Item .\src\browser_payload\payload.zip
    Write-Host "  payload : $($payload.FullName)"
    Write-Host "  bytes   : $($payload.Length)"
    Write-Host "===================================================="
    $tags += ",embedbrowser"
  }
  Push-Location src
  & go build -tags "$tags" -trimpath -buildvcs=false -ldflags="-w -s -H windowsgui" -o ..\bin\dkproxy.exe .
  $goExit = $LASTEXITCODE
  Pop-Location
  Remove-Item -Force src\wails_windows_amd64.syso -ErrorAction SilentlyContinue
  $ErrorActionPreference = $prevEAP
  if ($goExit -ne 0) { throw "go build failed with exit code $goExit" }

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
