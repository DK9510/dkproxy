//go:build chromiumhost

package main

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// chromiumHost is true for the Windows shipping build: instead of the Wails WebView2 window the
// exe runs Wails in server mode (the "server" tag) and hosts the UI in a Chromium app window.
// WebView2 / msedge is deliberately not used: no fixed-version Edge runtime is shipped and the
// installer no longer bundles the Edge WebView2 bootstrapper.
const chromiumHost = true

// chromiumHostPort returns the loopback port the embedded HTTP server listens on. WAILS_SERVER_PORT
// wins when set (the smoke harness sets it); otherwise the OS hands out a free loopback port so two
// instances never collide and nothing depends on 8080 being free (Burp holds it here).
func chromiumHostPort() int {
	if env := strings.TrimSpace(os.Getenv("WAILS_SERVER_PORT")); env != "" {
		if p, err := strconv.Atoi(env); err == nil && p > 0 && p < 65536 {
			return p
		}
	}
	if l, err := net.Listen("tcp", "127.0.0.1:0"); err == nil {
		p := l.Addr().(*net.TCPAddr).Port
		_ = l.Close()
		return p
	}
	return 19245
}

// chromiumProfileDir is the dedicated Chromium profile for the app window — separate from the
// user's normal browser profile, so the app never touches their cookies/session.
func chromiumProfileDir() string {
	base := os.Getenv("APPDATA")
	if base == "" {
		if d, err := os.UserConfigDir(); err == nil {
			base = d
		} else {
			base = os.TempDir()
		}
	}
	dir := filepath.Join(base, "dkproxy", "chromium-profile")
	_ = os.MkdirAll(dir, 0o700)
	return dir
}

// chromiumChoice picks the browser that hosts the app window and says where it came from. With the
// R79 P39 payload the bundled browser is Camoufox (browser_camoufox.go); a Chromium build is still
// used when it is the one that resolves:
//
//	"DKPROXY_CHROMIUM" — the explicit override
//	"bundled"          — dkproxy's own Chrome (embedded in the exe, or shipped in the
//	                     mac .app / the Linux .deb) — no system browser is needed any more
//	"system"           — a Chromium / Google Chrome installed on the machine
//
// Edge is NOT a candidate: this build uses Chromium, not the WebView2/msedge runtime.
func chromiumChoice() (string, string) {
	if p := strings.TrimSpace(os.Getenv("DKPROXY_CHROMIUM")); p != "" && isRegularFile(p) {
		return p, "DKPROXY_CHROMIUM"
	}
	if p, ok := bundledBrowser(); ok {
		return p, "bundled"
	}
	exists := func(p string) bool {
		if p == "" {
			return false
		}
		st, err := os.Stat(p)
		return err == nil && !st.IsDir()
	}
	var cands []string
	switch runtime.GOOS {
	case "windows":
		for _, dir := range []string{os.Getenv("ProgramFiles"), os.Getenv("ProgramFiles(x86)"), os.Getenv("LOCALAPPDATA")} {
			if dir == "" {
				continue
			}
			cands = append(cands,
				filepath.Join(dir, "Chromium", "Application", "chrome.exe"),
				filepath.Join(dir, "Google", "Chrome", "Application", "chrome.exe"),
			)
		}
	case "darwin":
		cands = append(cands,
			"/Applications/Chromium.app/Contents/MacOS/Chromium",
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		)
	default:
		for _, n := range []string{"chromium", "chromium-browser", "google-chrome", "google-chrome-stable"} {
			if p, err := exec.LookPath(n); err == nil {
				cands = append(cands, p)
			}
		}
	}
	for _, c := range cands {
		if exists(c) {
			return c, "system"
		}
	}
	return "", ""
}

// chromiumExecutable is chromiumChoice without the provenance label.
func chromiumExecutable() string {
	exe, _ := chromiumChoice()
	return exe
}

// chromiumAppArgs builds the Chromium command line: a chromeless app window on the embedded server,
// a private profile, no first-run chrome.
func chromiumAppArgs(url, profileDir string) []string {
	args := []string{
		"--app=" + url,
		"--user-data-dir=" + profileDir,
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-features=Translate",
		"--window-size=1600,1000",
	}
	// DKPROXY_CHROMIUM_EXTRA_ARGS appends browser switches (space separated). It exists so the app
	// window can be driven over CDP for verification (--remote-debugging-port=9222); unset in
	// normal use, so the shipped window exposes nothing.
	if extra := strings.Fields(os.Getenv("DKPROXY_CHROMIUM_EXTRA_ARGS")); len(extra) > 0 {
		args = append(args, extra...)
	}
	return args
}

// launchChromiumShell waits for the embedded server to answer, opens the Chromium app window, and
// quits the app when that window is closed (closing the app window ends the dkproxy process, the
// way closing the WebView2 window did).
func launchChromiumShell(app *application.App, url string) {
	client := &http.Client{Timeout: 800 * time.Millisecond}
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		if resp, err := client.Get(url); err == nil {
			_ = resp.Body.Close()
			if resp.StatusCode < 500 {
				break
			}
		}
		time.Sleep(150 * time.Millisecond)
	}
	resolveStart := time.Now()
	exe, src := chromiumChoice()
	if d := time.Since(resolveStart); d > 2*time.Second {
		// The embedded payload (Chrome, ~200 MB zipped) is unpacked on first use.
		writeChromiumHostLog(fmt.Sprintf("browser resolve took %s — first-run unpack of the embedded browser", d.Round(time.Second)))
	}
	if exe == "" {
		// No browser at all (no bundled payload in this build and no Chromium/Chrome installed):
		// fall back to the default browser so the app is still reachable, and record why.
		writeChromiumHostLog(fmt.Sprintf("no bundled browser and no Chromium/Chrome executable found; opening the default browser for %s", url))
		openSystemBrowser(url)
		return
	}
	var args []string
	if isCamoufoxExe(exe) {
		// R79 P39: the bundled browser is Camoufox (Firefox), so the app window is a Firefox window
		// with a profile whose userChrome.css collapses the toolbars (browser_camoufox.go).
		prof, perr := prepareCamoufoxAppProfile()
		if perr != nil {
			writeChromiumHostLog(fmt.Sprintf("could not prepare the Camoufox app profile: %v", perr))
			return
		}
		args = camoufoxArgs(prof, url)
	} else {
		args = chromiumAppArgs(url, chromiumProfileDir())
	}
	cmd := exec.Command(exe, args...)
	if err := cmd.Start(); err != nil {
		writeChromiumHostLog(fmt.Sprintf("failed to start %s (%s): %v", exe, src, err))
		return
	}
	writeChromiumHostLog(fmt.Sprintf("hosting the UI in %s [%s] (pid %d) at %s", exe, src, cmd.Process.Pid, url))
	_ = cmd.Wait()
	if isCamoufoxExe(exe) {
		// R79 P39: camoufox.exe is a launcher stub — it starts the real Firefox process (with its own
		// profile) and exits. Waiting on that process would quit the app while the window is open, so
		// wait for the Camoufox processes to be gone instead (the app lives as long as the window).
		waitCamoufoxExit()
	}
	app.Quit()
}

// waitCamoufoxExit blocks until no camoufox process is left (the user closed the app window).
func waitCamoufoxExit() {
	start := time.Now()
	seen, gone := false, 0
	for {
		time.Sleep(2 * time.Second)
		if camoufoxRunning() {
			seen, gone = true, 0
			continue
		}
		if !seen {
			// The stub may exit a moment before the real process shows up; give it a minute.
			if time.Since(start) > time.Minute {
				return
			}
			continue
		}
		gone++
		if gone >= 2 {
			return
		}
	}
}

// camoufoxRunning reports whether a camoufox process is alive on this host.
func camoufoxRunning() bool {
	switch runtime.GOOS {
	case "windows":
		out, err := exec.Command("tasklist", "/FI", "IMAGENAME eq camoufox.exe", "/FO", "CSV", "/NH").Output()
		if err != nil {
			return false
		}
		return strings.Contains(strings.ToLower(string(out)), "camoufox.exe")
	default:
		out, err := exec.Command("pgrep", "-x", "camoufox").Output()
		if err == nil && len(strings.TrimSpace(string(out))) > 0 {
			return true
		}
		b, err := exec.Command("pgrep", "-x", "camoufox-bin").Output()
		return err == nil && len(strings.TrimSpace(string(b))) > 0
	}
}

// writeChromiumHostLog appends one line to <appdata>/dkproxy/chromium-host.log — the exe is built
// with -H windowsgui (no console), so this is the only diagnostic trail.
func writeChromiumHostLog(line string) {
	base := os.Getenv("APPDATA")
	if base == "" {
		if d, err := os.UserConfigDir(); err == nil {
			base = d
		} else {
			return
		}
	}
	dir := filepath.Join(base, "dkproxy")
	_ = os.MkdirAll(dir, 0o700)
	f, err := os.OpenFile(filepath.Join(dir, "chromium-host.log"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = fmt.Fprintf(f, "%s %s\n", time.Now().Format(time.RFC3339), line)
}

// openSystemBrowser opens url in the OS default browser (fallback when no Chromium is installed).
func openSystemBrowser(url string) {
	switch runtime.GOOS {
	case "windows":
		_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	case "darwin":
		_ = exec.Command("open", url).Start()
	default:
		_ = exec.Command("xdg-open", url).Start()
	}
}
