//go:build server

package main

// supportsServerMode is true for `-tags server` builds (Wails' HTTP platform app, no native
// window). The Windows shipping build is `server,chromiumhost,production`, so the installed
// dkproxy.exe can run headless.
const supportsServerMode = true
