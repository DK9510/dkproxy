package main

// R79 P44 — Mobile / APK testing setup (F-217 from the original plan: "Mobile testing workflow —
// device/emulator proxy config, LAN listener, CA install, pinning caveats").
//
// Burp ships mobile testing as documentation, not as a runtime agent; this is the same idea made
// concrete with the values of the running instance: the address a phone or emulator must be pointed
// at, whether the listener is even reachable from another machine, the CA certificate (path,
// fingerprint and the exact <hash>.0 file name Android wants for a system-store install), and the
// `adb` / `iptables` commands built from those values.

import (
	"crypto/md5"
	"crypto/sha256"
	"crypto/x509"
	"encoding/binary"
	"encoding/hex"
	"encoding/pem"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// ProxyNetworkInfo is everything the Settings → Proxy → Mobile / APK page prints.
type ProxyNetworkInfo struct {
	BindHost       string   `json:"bindHost"`       // settings.proxyHost (127.0.0.1 or 0.0.0.0)
	Port           int      `json:"port"`           // the port the listener is actually on
	Addr           string   `json:"addr"`           // host:port the listener is bound to
	LoopbackOnly   bool     `json:"loopbackOnly"`   // true = devices on the network cannot reach it
	LANAddrs       []string `json:"lanAddrs"`       // ip:port other devices can use (all-interfaces bind)
	EmulatorAddr   string   `json:"emulatorAddr"`   // 10.0.2.2:port — the Android emulator's alias for this host
	CACertPath     string   `json:"caCertPath"`     // <config dir>/dkproxy/ca/dkproxy-ca.pem
	CAFingerprint  string   `json:"caFingerprint"`  // SHA-256 of the DER certificate
	CADeviceFile   string   `json:"caDeviceFile"`   // <subject_hash_old>.0 — Android system-store file name
	DeviceCertPath string   `json:"deviceCertPath"` // <config dir>/dkproxy/ca/dkproxy-ca.crt (PEM copy for user install)
	InvisibleProxy bool     `json:"invisibleProxy"`
	RedirectHost   string   `json:"redirectHost"`
	RedirectPort   int      `json:"redirectPort"`
	ForceTLS       bool     `json:"forceTLS"`
}

// GetProxyNetworkInfo reports the live listener values for the mobile device setup page.
func (a *App) GetProxyNetworkInfo() ProxyNetworkInfo {
	_, engine, ca, err := a.refs()
	if err != nil {
		return ProxyNetworkInfo{LANAddrs: []string{}}
	}
	s := engine.Settings()
	port := s.ProxyPort
	if _, to, active := engine.PortFallback(); active {
		port = to
	}
	bind := s.ProxyHost
	if bind == "" {
		bind = "127.0.0.1"
	}
	info := ProxyNetworkInfo{
		BindHost:       bind,
		Port:           port,
		Addr:           fmt.Sprintf("%s:%d", bind, port),
		LoopbackOnly:   bind == "127.0.0.1" || bind == "localhost" || bind == "::1",
		LANAddrs:       agentLANAddrs(port),
		EmulatorAddr:   fmt.Sprintf("10.0.2.2:%d", port),
		CACertPath:     ca.CertPath(),
		DeviceCertPath: filepath.Join(ca.Dir(), "dkproxy-ca.crt"),
		InvisibleProxy: s.ProxyInvisible,
		RedirectHost:   s.ProxyRedirectHost,
		RedirectPort:   s.ProxyRedirectPort,
		ForceTLS:       s.ProxyForceTLS,
	}
	if info.LANAddrs == nil {
		info.LANAddrs = []string{}
	}
	if der := ca.CertDER(); len(der) > 0 {
		sum := sha256.Sum256(der)
		info.CAFingerprint = hex.EncodeToString(sum[:])
		if cert, cerr := x509.ParseCertificate(der); cerr == nil {
			info.CADeviceFile = subjectHashOld(cert) + ".0"
		}
	}
	return info
}

// WriteDeviceCACert writes the CA certificate as a PEM next to the private key under the name Android's
// "Install a certificate → CA certificate" flow expects for a user install (dkproxy-ca.crt) and
// returns its path. No dialog: the file lands in the install CA folder next to the private key
// (R79 P80 — one CA for every project; the key stays there untouched, as always).
func (a *App) WriteDeviceCACert() (string, error) {
	_, _, ca, err := a.refs()
	if err != nil {
		return "", err
	}
	dest := filepath.Join(ca.Dir(), "dkproxy-ca.crt")
	pemBytes := ca.CertDER()
	if len(pemBytes) == 0 {
		return "", fmt.Errorf("no CA certificate to write")
	}
	out := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: pemBytes})
	if len(out) == 0 {
		return "", fmt.Errorf("could not encode the CA certificate")
	}
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(dest, out, 0o644); err != nil {
		return "", err
	}
	return dest, nil
}

// subjectHashOld computes OpenSSL's `x509 -subject_hash_old`, which is the name Android's system CA
// store uses (<hash>.0 in /system/etc/security/cacerts): the first four bytes of the MD5 of the DER
// encoded subject, read as a little-endian uint32 and printed in hex. Matching it means the command
// block on the mobile page can print the exact file name the user has to push.
func subjectHashOld(cert *x509.Certificate) string {
	sum := md5.Sum(cert.RawSubject)
	v := binary.LittleEndian.Uint32(sum[:4])
	return fmt.Sprintf("%08x", v)
}

// mobileSetupCommands returns the command snippets for the mobile page, built from the live values so
// the page never shows a placeholder. Kept in Go so the Go tests can assert them.
func mobileSetupCommands(info ProxyNetworkInfo, projectAddr, caPath, deviceFile string) []map[string]string {
	if projectAddr == "" {
		if len(info.LANAddrs) > 0 {
			projectAddr = info.LANAddrs[0]
		} else {
			projectAddr = info.Addr
		}
	}
	port := fmt.Sprintf("%d", info.Port)
	cmds := []map[string]string{
		{
			"title": "Point the device's Wi-Fi proxy at dkproxy (Android 5+, no root)",
			"note":  "Settings → Network & internet → Wi-Fi → (your network) → Modify → Proxy = Manual, host and port as below. The adb line does the same for every network.",
			"cmd":   fmt.Sprintf("adb shell settings put global http_proxy %s", projectAddr),
		},
		{
			"title": "Clear the device proxy again",
			"cmd":   "adb shell settings put global http_proxy :0",
		},
		{
			"title": "Android emulator on this machine",
			"note":  "10.0.2.2 is the emulator's alias for the host's loopback, so an emulator can use the loopback-only listener without exposing it to the network.",
			"cmd":   fmt.Sprintf("adb shell settings put global http_proxy %s", info.EmulatorAddr),
		},
		{
			"title": "Trust the CA as a user certificate (Android 7+, no root)",
			"note":  "Only apps whose network security config allows user CAs (and browsers) trust it. Push the .crt written below, then install it from Settings → Security → Encryption & credentials → Install a certificate → CA certificate.",
			"cmd":   fmt.Sprintf("adb push \"%s\" /sdcard/Download/dkproxy-ca.crt && adb shell am start -a com.android.settings.INSTALL_CERTIFICATE_SCREEN", deviceFileOr(deviceFile, caPath)),
		},
		{
			"title": "Trust the CA as a system certificate (rooted device / writable emulator)",
			"note":  fmt.Sprintf("Every app trusts it, including apps that ignore user CAs. The file name is OpenSSL's subject_hash_old + \".0\" — for the current CA that is %s.", info.CADeviceFile),
			"cmd": fmt.Sprintf("adb root && adb remount && adb push \"%s\" /system/etc/security/cacerts/%s && adb shell chmod 644 /system/etc/security/cacerts/%s && adb reboot",
				deviceFileOr(deviceFile, caPath), info.CADeviceFile, info.CADeviceFile),
		},
		{
			"title": "Apps that ignore the Wi-Fi proxy (OkHttp, Flutter, gRPC, Cronet, WebView in some apps)",
			"note":  "Point their traffic at the listener without any proxy configuration: enable \"Support invisible proxying\" on Tools → Proxy (the listener then accepts TLS straight on its port and routes by SNI, or by \"Redirect to host\"), and DNAT the device's 80/443 to this listener. Rooted device or `adb root` emulator.",
			"cmd": fmt.Sprintf("adb shell su -c 'iptables -t nat -A OUTPUT -p tcp --dport 80 -j DNAT --to-destination %s && iptables -t nat -A OUTPUT -p tcp --dport 443 -j DNAT --to-destination %s'",
				projectAddr, projectAddr),
		},
		{
			"title": "Certificate pinning",
			"note":  "Pinned apps reject the dkproxy CA by design. Options: a debug build of the app, Frida/objection to disable the pinning at runtime (android ssl unpinning), or ask the client for a test build. Nothing in the proxy can defeat pinning.",
			"cmd":   fmt.Sprintf("frida -U -f <package> -l frida-multiple-unpinning.js   # then browse through %s", projectAddr),
		},
		{
			"title": "Keep the listener reachable from the device",
			"note":  "A loopback listener (127.0.0.1) is only reachable from this machine — the emulator alias 10.0.2.2 and the adb reverse line below cover that. For a physical device on Wi-Fi, switch the listener to all interfaces (0.0.0.0) on Tools → Proxy; the page warns while it is loopback-only.",
			"cmd":   fmt.Sprintf("adb reverse tcp:%s tcp:%s", port, port),
		},
	}
	return cmds
}

func deviceFileOr(deviceFile, caPath string) string {
	if deviceFile != "" {
		return deviceFile
	}
	return caPath
}

// GetMobileSetup returns the mobile / APK setup page: live listener values plus the command blocks.
func (a *App) GetMobileSetup() map[string]any {
	info := a.GetProxyNetworkInfo()
	devicePath := ""
	if _, err := os.Stat(info.DeviceCertPath); err == nil {
		devicePath = info.DeviceCertPath
	}
	projectAddr := ""
	if len(info.LANAddrs) > 0 {
		projectAddr = info.LANAddrs[0]
	}
	return map[string]any{
		"info":     info,
		"commands": mobileSetupCommands(info, projectAddr, info.CACertPath, devicePath),
	}
}

// DescribeProxyListener is a one-line summary of the listener the device setup depends on, used in
// the page header and the Go tests.
func DescribeProxyListener(s Settings) string {
	extra := []string{}
	if s.ProxyRedirectHost != "" || s.ProxyRedirectPort > 0 {
		port := s.ProxyRedirectPort
		target := s.ProxyRedirectHost
		if target == "" {
			target = "(same host)"
		}
		if port > 0 {
			target = fmt.Sprintf("%s:%d", target, port)
		}
		extra = append(extra, "redirect → "+target)
	}
	if s.ProxyForceTLS {
		extra = append(extra, "force TLS")
	}
	if s.ProxyInvisible {
		extra = append(extra, "invisible proxying")
	}
	base := fmt.Sprintf("%s:%d", s.ProxyHost, s.ProxyPort)
	if len(extra) == 0 {
		return base
	}
	return base + " (" + strings.Join(extra, ", ") + ")"
}
