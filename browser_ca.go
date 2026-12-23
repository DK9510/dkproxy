package main

// dkproxy's CA inside dkproxy's own browser.
//
// The proxy MITMs TLS with the project's own CA (ca.go). Two mechanisms put that CA in front of
// the bundled Chrome, and both are scoped to the dkproxy CA only — the blanket
// --ignore-certificate-errors dkproxy used to pass is gone:
//
//   - Chrome's CACertificates policy: the CA certificate itself (base64 DER), per user —
//     HKCU\Software\Policies\Google\Chrome\CACertificates on Windows, the com.google.Chrome
//     defaults domain on macOS. Chrome reads it when it starts, so the page shows a real padlock.
//     Chrome on Linux reads policies only from /etc/opt/chrome/policies (root), so there the
//     next mechanism carries the load.
//   - --ignore-certificate-errors-spki-list=<sha256 of the CA public key>: Chrome then ignores
//     certificate errors for chains that include exactly this CA. Per launch, no saved state —
//     this is what makes HTTPS work on every platform even when the policy is unavailable.

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
)

// caPolicyValue is the string Chrome's CACertificates policy expects: base64 DER of the CA.
func caPolicyValue(caDER []byte) string { return base64.StdEncoding.EncodeToString(caDER) }

// caSPKIPin returns the base64 SHA-256 of the CA's SubjectPublicKeyInfo — the value for Chrome's
// --ignore-certificate-errors-spki-list switch.
func caSPKIPin(caDER []byte) (string, error) {
	cert, err := x509.ParseCertificate(caDER)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(cert.RawSubjectPublicKeyInfo)
	return base64.StdEncoding.EncodeToString(sum[:]), nil
}

// installChromeCATrust stores the dkproxy CA in the per-user Chrome policy so every Chrome on
// this machine treats dkproxy's leaf certificates as valid. It returns a short description of
// what was written (for the launch result and the logs).
func installChromeCATrust(caDER []byte) (string, error) {
	if len(caDER) == 0 {
		return "", errors.New("no CA certificate to install")
	}
	value := caPolicyValue(caDER)
	switch runtime.GOOS {
	case "windows":
		const key = `HKCU\Software\Policies\Google\Chrome\CACertificates`
		out, err := exec.Command("reg", "add", key, "/v", "1", "/t", "REG_SZ", "/d", value, "/f").CombinedOutput()
		if err != nil {
			if strings.Contains(string(out), "Access is denied") {
				// HKCU\Software\Policies grants the signed-in user read-only access (Administrators and
				// SYSTEM own it), so a Chrome policy cannot be written without elevation. The CA still
				// goes into this browser through the per-launch SPKI pin.
				return "", errors.New("Chrome policy needs administrator rights on Windows; the dkproxy CA is pinned for the bundled browser instead")
			}
			return "", fmt.Errorf("reg add %s failed: %v: %s", key, err, strings.TrimSpace(string(out)))
		}
		return `Chrome policy CACertificates (HKCU\Software\Policies\Google\Chrome)`, nil
	case "darwin":
		out, err := exec.Command("defaults", "write", "com.google.Chrome", "CACertificates", "-array", value).CombinedOutput()
		if err != nil {
			return "", fmt.Errorf("defaults write com.google.Chrome CACertificates failed: %v: %s", err, strings.TrimSpace(string(out)))
		}
		return "Chrome policy CACertificates (com.google.Chrome)", nil
	default:
		return "", errors.New("Chrome on Linux reads CA policy only from /etc/opt/chrome/policies (root); the CA is pinned per launch instead")
	}
}

// removeChromeCATrust deletes the per-user Chrome policy entry dkproxy wrote (`dkproxy --untrust-ca`).
func removeChromeCATrust() error {
	switch runtime.GOOS {
	case "windows":
		const key = `HKCU\Software\Policies\Google\Chrome\CACertificates`
		if out, err := exec.Command("reg", "delete", key, "/f").CombinedOutput(); err != nil {
			if strings.Contains(strings.ToLower(string(out)), "unable to find") {
				return nil
			}
			return fmt.Errorf("reg delete %s failed: %v: %s", key, err, strings.TrimSpace(string(out)))
		}
		return nil
	case "darwin":
		if out, err := exec.Command("defaults", "delete", "com.google.Chrome", "CACertificates").CombinedOutput(); err != nil {
			if strings.Contains(strings.ToLower(string(out)), "does not exist") {
				return nil
			}
			return fmt.Errorf("defaults delete com.google.Chrome CACertificates failed: %v: %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	default:
		return errors.New("nothing to remove on Linux: the CA is pinned per launch, not stored")
	}
}

// installChromeCATrustFn is the seam tests use to keep a unit test from touching the real
// per-user Chrome policy.
var installChromeCATrustFn = installChromeCATrust

// handleUntrustCAFlag implements `dkproxy --untrust-ca`: delete the per-user Chrome policy entry
// that "Open browser" writes, so Chrome goes back to not trusting dkproxy's CA.
func handleUntrustCAFlag(args []string) bool {
	want := false
	for _, a := range args[1:] {
		if a == "--untrust-ca" || a == "-untrust-ca" {
			want = true
		}
	}
	if !want {
		return false
	}
	if err := removeChromeCATrust(); err != nil {
		fmt.Fprintln(os.Stderr, "dkproxy:", err)
		os.Exit(1)
	}
	fmt.Println("dkproxy: removed the dkproxy CA from the Chrome CACertificates policy")
	os.Exit(0)
	return true
}
