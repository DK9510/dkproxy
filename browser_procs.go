package main

// The Chromium windows dkproxy opens (the app window and every "Open browser" window) belong to the
// app: when dkproxy exits they go with it (R79 P40c). Each browser we start is registered here and
// killed on shutdown — closing the app window quits dkproxy, and quitting dkproxy (File → Quit,
// signal, anything that ends app.Run) must not leave a browser window behind.

import (
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"sync"
)

var browserProcs struct {
	mu   sync.Mutex
	pids []int
}

// trackBrowserProcess remembers a browser process dkproxy started so shutdown can close it.
func trackBrowserProcess(cmd *exec.Cmd) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	browserProcs.mu.Lock()
	browserProcs.pids = append(browserProcs.pids, cmd.Process.Pid)
	browserProcs.mu.Unlock()
}

// trackedBrowserPIDs returns a copy of the registered PIDs (tests, diagnostics).
func trackedBrowserPIDs() []int {
	browserProcs.mu.Lock()
	defer browserProcs.mu.Unlock()
	out := make([]int, len(browserProcs.pids))
	copy(out, browserProcs.pids)
	return out
}

// killTrackedBrowsers closes every browser window dkproxy started. It is called once when the app
// exits; idempotent, and never fatal (a process that already exited is skipped).
func killTrackedBrowsers() {
	browserProcs.mu.Lock()
	pids := browserProcs.pids
	browserProcs.pids = nil
	browserProcs.mu.Unlock()
	for _, pid := range pids {
		killBrowserProcess(pid)
	}
}

// killBrowserProcess ends one browser process and its children (Chromium forks a renderer/GPU
// process tree; on Windows taskkill /T takes the tree down, elsewhere killing the root is enough
// because the children die with their browser process).
func killBrowserProcess(pid int) {
	if pid <= 0 {
		return
	}
	switch runtime.GOOS {
	case "windows":
		_ = exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(pid)).Run()
	default:
		if p, err := os.FindProcess(pid); err == nil {
			_ = p.Kill()
		}
	}
}
