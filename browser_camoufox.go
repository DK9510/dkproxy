package main

// dkproxy's own browser is Camoufox — the Firefox fork behind camofox-browser
// (jo-inc/camofox-browser; the build comes from daijro/camoucat releases, pinned in
// scripts/fetch-camoufox.py). R79 P39 replaced the embedded Google Chrome with it.
//
// Camoufox is Firefox, so nothing here looks like the Chrome launch:
//
//   - the browser is started as `camoufox -profile <dir> -no-remote <url>`; a chromeless app window
//     is achieved with a profile userChrome.css that collapses the Firefox toolbars;
//   - the proxy is a profile pref (network.proxy.*), not a command-line switch;
//   - CA trust comes from the OS store: Camoufox sets security.enterprise_roots.enabled=true, so
//     installing dkproxy's CA in the current user's trust store is enough (Windows:
//     certutil -user -addstore Root; Camoufox's own enterprise-policy service is inactive, so
//     distribution/policies.json Certificates.Install does nothing — measured).

import (
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// errNoCA is returned when there is no CA certificate to hand to the browser.
var errNoCA = errors.New("no CA certificate")

// isCamoufoxExe reports whether path is a Camoufox (Firefox-based) executable, i.e. it needs the
// Firefox launch shape rather than the Chromium one.
func isCamoufoxExe(path string) bool {
	base := strings.ToLower(filepath.Base(strings.TrimSpace(path)))
	return strings.HasPrefix(base, "camoufox")
}

// camoufoxRelPaths lists, per OS, where the Camoufox executable sits inside an unpacked payload
// (the win payload has camoufox.exe at its root; the macOS one is an .app bundle).
func camoufoxRelPaths() []string {
	switch runtime.GOOS {
	case "windows":
		return []string{"camoufox.exe"}
	case "darwin":
		return []string{
			filepath.Join("Camoufox.app", "Contents", "MacOS", "camoufox"),
			filepath.Join("camoufox.app", "Contents", "MacOS", "camoufox"),
			"camoufox",
		}
	default:
		return []string{"camoufox", filepath.Join("camoufox", "camoufox")}
	}
}

// camoufoxAppProfileDir is the dedicated profile of the dkproxy app window (never the user's own
// browser profile).
func camoufoxAppProfileDir() string {
	base := strings.TrimSpace(os.Getenv("APPDATA"))
	if base == "" {
		if d, err := os.UserConfigDir(); err == nil && d != "" {
			base = d
		} else {
			base = os.TempDir()
		}
	}
	return filepath.Join(base, "dkproxy", "camoufox-app-profile")
}

// camoufoxProxyProfileDir is the dedicated profile of "Open browser" on Proxy > Intercept.
func camoufoxProxyProfileDir() string {
	if d, err := os.UserConfigDir(); err == nil && d != "" {
		return filepath.Join(d, "dkproxy", "camoufox-browser-profile")
	}
	return filepath.Join(".", "dkproxy-camoufox-profile")
}

// writeCamoufoxUserJS writes (or rewrites) user.js in a Camoufox profile. restoring non-false keeps
// dkproxy's prefs from being dropped on a second launch.
func writeCamoufoxUserJS(dir string, prefs [][2]string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	var b strings.Builder
	b.WriteString("// written by dkproxy — managed launcher prefs, edited on every launch\n")
	for _, kv := range prefs {
		fmt.Fprintf(&b, "user_pref(%q, %s);\n", kv[0], kv[1])
	}
	return os.WriteFile(filepath.Join(dir, "user.js"), []byte(b.String()), 0o600)
}

// camoufoxProxyPrefs builds the user.js prefs that route Camoufox through the dkproxy proxy and let
// it trust the CA installed in the OS store.
func camoufoxProxyPrefs(proxyAddr string) [][2]string {
	host, port := proxyHostPort(proxyAddr, "18080")
	return [][2]string{
		{"network.proxy.type", "1"},
		{"network.proxy.http", fmt.Sprintf("%q", host)},
		{"network.proxy.http_port", port},
		{"network.proxy.ssl", fmt.Sprintf("%q", host)},
		{"network.proxy.ssl_port", port},
		{"network.proxy.share_proxy_settings", "true"},
		{"network.proxy.no_proxies_on", `""`},
		{"network.proxy.allow_hijacking_localhost", "true"},
		{"security.enterprise_roots.enabled", "true"},
	}
}

// camoufoxAppPrefs are the app-window prefs: no first-run noise, and the userChrome.css toggle that
// lets the profile collapse the Firefox toolbars (the chromiumhost equivalent of Chrome's --app).
func camoufoxAppPrefs() [][2]string {
	return [][2]string{
		{"toolkit.legacyUserProfileCustomizations.stylesheets", "true"},
		{"browser.startup.homepage_override.mstone", `"ignore"`},
		{"browser.shell.checkDefaultBrowser", "false"},
		{"browser.aboutwelcome.enabled", "false"},
		{"browser.startup.page", "0"},
		{"datareporting.policy.dataSubmissionEnabled", "false"},
	}
}

// camoufoxAppUserChrome is the userChrome.css that turns the Firefox window into a bare app window:
// tab strip, navigation toolbar, bookmarks and menu bar collapse, leaving just the page.
const camoufoxAppUserChrome = `/* dkproxy app window — collapse the Firefox toolbars */
#TabsToolbar, #nav-bar, #PersonalToolbar, #toolbar-menubar { visibility: collapse !important; }
`

func writeCamoufoxUserChrome(dir string) error {
	chrome := filepath.Join(dir, "chrome")
	if err := os.MkdirAll(chrome, 0o700); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(chrome, "userChrome.css"), []byte(camoufoxAppUserChrome), 0o600)
}

// prepareCamoufoxAppProfile writes the app-window profile prefs + userChrome.css and returns the
// directory.
func prepareCamoufoxAppProfile() (string, error) {
	dir := camoufoxAppProfileDir()
	if err := writeCamoufoxUserJS(dir, camoufoxAppPrefs()); err != nil {
		return "", err
	}
	if err := writeCamoufoxUserChrome(dir); err != nil {
		return "", err
	}
	return dir, nil
}

// prepareCamoufoxProxyProfile writes the proxy profile prefs and returns the directory.
func prepareCamoufoxProxyProfile(proxyAddr string) (string, error) {
	dir := camoufoxProxyProfileDir()
	if err := writeCamoufoxUserJS(dir, camoufoxProxyPrefs(proxyAddr)); err != nil {
		return "", err
	}
	return dir, nil
}

// camoufoxArgs is the Camoufox command line: a dedicated profile, no remote instance dance, and
// the URL to open.
func camoufoxArgs(profileDir, url string) []string {
	return []string{"-profile", profileDir, "-no-remote", strings.TrimSpace(url)}
}

// proxyHostPort splits "host:port" (defaulting the port when the address carries none).
func proxyHostPort(addr, defaultPort string) (string, string) {
	addr = strings.TrimSpace(addr)
	if addr == "" {
		return "127.0.0.1", defaultPort
	}
	if h, p, err := net.SplitHostPort(addr); err == nil {
		if h == "" {
			h = "127.0.0.1"
		}
		if p == "" {
			p = defaultPort
		}
		return h, p
	}
	return addr, defaultPort
}

// camoufoxCAThumbprint is the SHA-1 thumbprint (lowercase hex) Windows certutil uses to find the
// certificate again when it is removed.
func camoufoxCAThumbprint(caDER []byte) string {
	sum := sha1.Sum(caDER)
	return hex.EncodeToString(sum[:])
}

// installCamoufoxCATrust is where the dkproxy CA would go into Camoufox itself.
//
// It is deliberately NOT implemented via the OS trust store: dkproxy must not add a CA to the
// machine's/system user's certificate store (that is not "in the browser"). Camoufox is Firefox, so
// the only browser-scoped anchor is the profile's own NSS database (cert9.db) — the store Firefox's
// about:preferences -> Certificates -> Authorities -> Import writes to. Camoufox ships nss3.dll but
// no NSS command-line tools, its enterprise-policy service is inactive (about:policies reports
// "The Enterprise Policies service is inactive", so distribution/policies.json Certificates.Install
// does nothing — measured), and Firefox has no Chromium-style
// --ignore-certificate-errors-spki-list switch. Writing cert9.db needs an NSS tool (certutil) or an
// NSS-API helper; until then the CA is not trusted by Camoufox and HTTPS interception in the
// Camoufox proxy browser hits the "Warning: Potential Security Risk Ahead" interstitial.
func installCamoufoxCATrust(caDER []byte) (string, error) {
	if len(caDER) == 0 {
		return "", errNoCA
	}
	return "", errors.New("Camoufox needs the dkproxy CA in its profile NSS database (cert9.db); " +
		"the OS trust store is not used and NSS certutil is not bundled yet")
}

// installCamoufoxCATrustFn is the test seam for installCamoufoxCATrust (keeps unit tests from
// touching the real trust store).
var installCamoufoxCATrustFn = installCamoufoxCATrust
