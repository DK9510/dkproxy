package main

// "Open browser" for Proxy > Intercept: launch a Chromium-based browser (Edge, Chrome,
// Chromium, …) with a dedicated profile directory, routed through the dkproxy proxy. The
// user's normal browser profile is never touched. If no Chromium-based browser is installed,
// fall back to the system default browser (which only uses dkproxy if the OS/browser proxy is
// configured for it).

import (
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

const proxyBrowserStartURL = "http://example.com/"

type ProxyBrowserLaunch struct {
	OK       bool   `json:"ok"`
	Started  bool   `json:"started"`
	Fallback bool   `json:"fallback"`
	Browser  string `json:"browser"`
	Exe      string `json:"exe"`
	URL      string `json:"url"`
	Proxy    string `json:"proxy"`
	Profile  string `json:"profile"`
	Error    string `json:"error"`
	// CA says where dkproxy put its CA for this browser ("" when it could not be installed) and
	// CANote explains a skip, e.g. Chrome on Linux only honours /etc/opt/chrome/policies.
	CA     string `json:"ca"`
	CANote string `json:"caNote"`
}

type browserCandidate struct {
	Name string
	Path string
}

func proxyBrowserProfileDir() string {
	if d, err := os.UserConfigDir(); err == nil && d != "" {
		return filepath.Join(d, "dkproxy", "browser-profile")
	}
	return filepath.Join(".", "dkproxy-browser-profile")
}

// proxyBrowserArgs builds the Chromium command line for a dedicated, proxy-routed profile.
// caSPKI is the base64 SHA-256 of the dkproxy CA's public key: Chrome then ignores certificate
// errors for chains that contain exactly that CA (browser_ca.go) instead of every certificate.
func proxyBrowserArgs(proxyAddr, url, profileDir, caSPKI string) []string {
	proxyAddr = strings.TrimSpace(proxyAddr)
	if proxyAddr == "" {
		proxyAddr = "127.0.0.1:18080"
	}
	url = strings.TrimSpace(url)
	if url == "" {
		url = proxyBrowserStartURL
	}
	if strings.TrimSpace(profileDir) == "" {
		profileDir = proxyBrowserProfileDir()
	}
	certFlag := "--ignore-certificate-errors"
	if pin := strings.TrimSpace(caSPKI); pin != "" {
		certFlag = "--ignore-certificate-errors-spki-list=" + pin
	}
	return []string{
		"--proxy-server=http://" + proxyAddr,
		"--proxy-bypass-list=<-loopback>",
		"--user-data-dir=" + profileDir,
		certFlag,
		"--no-first-run",
		"--no-default-browser-check",
		"--new-window",
		url,
	}
}

// proxyBrowserCandidates lists browsers for "Open browser" (proxy-routed), in preference order:
// dkproxy's own bundled Chrome first — the shipped packages carry it, so the proxy browser never
// depends on what is installed — then the Chromium-based browsers of the system.
func proxyBrowserCandidates() []browserCandidate {
	var out []browserCandidate
	// R79 P39: the proxy browser is Chrome — the dkproxy CA is pinned for it on the command line
	// (--ignore-certificate-errors-spki-list), so nothing is installed into the OS or a policy.
	if exe, ok := bundledChrome(); ok {
		out = append(out, browserCandidate{bundledChromeName(), exe})
	}
	switch runtime.GOOS {
	case "windows":
		pf := os.Getenv("ProgramFiles")
		pf86 := os.Getenv("ProgramFiles(x86)")
		local := os.Getenv("LOCALAPPDATA")
		join := func(dir string, parts ...string) string {
			if dir == "" {
				return ""
			}
			return filepath.Join(append([]string{dir}, parts...)...)
		}
		sys := []browserCandidate{
			{"Microsoft Edge", join(pf86, "Microsoft", "Edge", "Application", "msedge.exe")},
			{"Microsoft Edge", join(pf, "Microsoft", "Edge", "Application", "msedge.exe")},
			{"Google Chrome", join(pf, "Google", "Chrome", "Application", "chrome.exe")},
			{"Google Chrome", join(pf86, "Google", "Chrome", "Application", "chrome.exe")},
			{"Google Chrome", join(local, "Google", "Chrome", "Application", "chrome.exe")},
		}
		for _, c := range sys {
			if c.Path != "" {
				out = append(out, c)
			}
		}
		return out
	case "darwin":
		return append(out, []browserCandidate{
			{"Google Chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"},
			{"Microsoft Edge", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"},
			{"Chromium", "/Applications/Chromium.app/Contents/MacOS/Chromium"},
			{"Brave", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"},
		}...)
	default:
		for _, n := range []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"} {
			if p, err := exec.LookPath(n); err == nil {
				out = append(out, browserCandidate{n, p})
			}
		}
		return out
	}
}

// findBrowserIn returns the first existing regular file among the candidates.
func findBrowserIn(cands []browserCandidate) (browserCandidate, bool) {
	for _, c := range cands {
		if st, err := os.Stat(c.Path); err == nil && !st.IsDir() {
			return c, true
		}
	}
	return browserCandidate{}, false
}

func openSystemURL(url string) error {
	switch runtime.GOOS {
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	case "darwin":
		return exec.Command("open", url).Start()
	default:
		return exec.Command("xdg-open", url).Start()
	}
}

// OpenExternalURL opens an http(s) URL in the system default browser (request/response context menu).
func (a *App) OpenExternalURL(rawURL string) error {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New("only http:// and https:// URLs can be opened in the browser")
	}
	return openSystemURL(u.String())
}

// OpenProxyBrowser starts a Chromium-based browser through the dkproxy proxy, using a
// dedicated profile directory (compare Open Suite / Burp "Open browser" on Proxy > Intercept).
func (a *App) OpenProxyBrowser() ProxyBrowserLaunch {
	res := ProxyBrowserLaunch{URL: proxyBrowserStartURL}
	proxyAddr := ""
	if a.engine != nil {
		proxyAddr = a.engine.Addr()
	}
	if strings.TrimSpace(proxyAddr) == "" {
		res.Error = "the proxy is not running — start a project first"
		return res
	}
	res.Proxy = proxyAddr
	res.Profile = proxyBrowserProfileDir()
	_ = os.MkdirAll(res.Profile, 0o700)

	cand, haveBrowser := findBrowserIn(proxyBrowserCandidates())
	var caDER []byte
	if a.ca != nil {
		caDER = a.ca.CertDER()
	}
	camoufox := haveBrowser && isCamoufoxExe(cand.Path)

	// R79 P39: the CA reaches the browser as a CA-scoped SPKI pin on the command line
	// (--ignore-certificate-errors-spki-list) — per launch, nothing written to the OS trust store or
	// to a browser policy. A Camoufox proxy browser has no such switch, so it reports the gap.
	var caPin string
	if len(caDER) > 0 {
		if pin, err := caSPKIPin(caDER); err == nil {
			caPin = pin
		}
		if camoufox {
			if _, err := installCamoufoxCATrustFn(caDER); err != nil {
				res.CANote = err.Error()
			}
		}
	}

	if haveBrowser {
		var args []string
		if camoufox {
			prof, perr := prepareCamoufoxProxyProfile(proxyAddr)
			if perr != nil {
				res.Error = "could not prepare the Camoufox proxy profile: " + perr.Error()
				return res
			}
			res.Profile = prof
			args = camoufoxArgs(prof, proxyBrowserStartURL)
		} else {
			args = proxyBrowserArgs(proxyAddr, proxyBrowserStartURL, res.Profile, caPin)
		}
		cmd := exec.Command(cand.Path, args...)
		if err := cmd.Start(); err != nil {
			res.Error = "could not start " + cand.Name + ": " + err.Error()
			return res
		}
		res.OK = true
		res.Started = true
		res.Browser = cand.Name
		res.Exe = cand.Path
		return res
	}
	// No Chromium-based browser: open the system default browser instead.
	if err := openSystemURL(proxyBrowserStartURL); err != nil {
		res.Error = "no Chromium-based browser found and the system browser could not be opened: " + err.Error()
		return res
	}
	res.OK = true
	res.Started = true
	res.Fallback = true
	res.Browser = "system default browser"
	return res
}

// openBrowserError is kept for callers that only need a plain error.
func openBrowserError(res ProxyBrowserLaunch) error {
	if res.OK {
		return nil
	}
	if res.Error == "" {
		return errors.New("could not open a browser")
	}
	return errors.New(res.Error)
}
