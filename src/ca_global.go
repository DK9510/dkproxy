package main

// R79 P80 — one certificate authority for the whole dkproxy install.
//
// Before this round every project generated its own CA under <project>/ca/, so a browser or an
// Android device that trusted project A's CA rejected project B's (and the "install the certificate"
// step was repeated per project). The CA now lives beside settings.json / agents.db:
//
//	<os.UserConfigDir()>/dkproxy/ca/dkproxy-ca.pem + dkproxy-ca-key.pem
//	  Windows  %APPDATA%\dkproxy\ca\
//	  macOS    ~/Library/Application Support/dkproxy/ca/
//	  Linux    $XDG_CONFIG_HOME/dkproxy/ca/
//
// Every project's proxy engine, the embedded browser, the mobile/APK page and the exported
// certificate therefore hand out the same certificate, exactly like one Burp CA. RegenerateCACert
// replaces it in place (same folder, new key + cert) — the old certificate has to be re-imported
// everywhere it was trusted. A legacy per-project CA is adopted on first run so an install that
// already trusted a project CA keeps working.

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// installCADir is the CA folder shared by every project of this dkproxy install.
func installCADir() string {
	if d, err := os.UserConfigDir(); err == nil && d != "" {
		return filepath.Join(d, "dkproxy", "ca")
	}
	return filepath.Join(".", "dkproxy-ca")
}

// ensureInstallCA returns the install-wide CA, adopting a legacy <project>/ca CA the first time (so
// a browser or phone that already trusts that certificate keeps trusting it).
func ensureInstallCA(projectDir string) (*CertificateAuthority, error) {
	dir := installCADir()
	if migrated, err := migrateLegacyCA(projectDir, dir); err == nil && migrated {
		log.Printf("ca: adopted the project CA from %s as the install-wide CA — %s", projectDir, dir)
	} else if err != nil {
		log.Printf("ca: could not adopt the project CA from %s: %v", projectDir, err)
	}
	return ensureCAInDir(dir)
}

// migrateLegacyCA copies a legacy per-project CA (<project>/ca) into the install CA folder when that
// folder has no CA yet, and records where it came from. It never touches the project folder.
func migrateLegacyCA(projectDir, dir string) (bool, error) {
	certDst := filepath.Join(dir, "dkproxy-ca.pem")
	keyDst := filepath.Join(dir, "dkproxy-ca-key.pem")
	if pathExists(certDst) && pathExists(keyDst) {
		return false, nil // this install already has its CA
	}
	src := filepath.Join(projectDir, "ca")
	certPEM, errC := os.ReadFile(filepath.Join(src, "dkproxy-ca.pem"))
	keyPEM, errK := os.ReadFile(filepath.Join(src, "dkproxy-ca-key.pem"))
	if errC != nil || errK != nil {
		return false, nil // no legacy CA in this project
	}
	probe := &CertificateAuthority{dir: src}
	if err := probe.load(certPEM, keyPEM); err != nil {
		return false, nil // unreadable or mismatched pair: do not adopt it
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return false, err
	}
	if err := writeFileAtomic(certDst, certPEM, 0o644); err != nil {
		return false, err
	}
	if err := writeFileAtomic(keyDst, keyPEM, 0o600); err != nil {
		return false, err
	}
	_ = writeFileAtomic(filepath.Join(dir, "adopted.txt"), []byte(projectDir), 0o600)
	return true, nil
}

func pathExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// CAState is the install-wide CA as the UI shows it.
type CAState struct {
	Global      bool   `json:"global"`      // always true: one CA for every project
	Dir         string `json:"dir"`         // <config dir>/dkproxy/ca
	CertPath    string `json:"certPath"`    // …/dkproxy-ca.pem
	Fingerprint string `json:"fingerprint"` // SHA-256 of the DER certificate, lowercase hex
	Subject     string `json:"subject"`     // CN=dkproxy CA (local), …
	NotBefore   string `json:"notBefore"`   // RFC3339
	NotAfter    string `json:"notAfter"`    // RFC3339
	AdoptedFrom string `json:"adoptedFrom"` // project folder whose CA was adopted, "" if freshly made
}

// caStateOf reads the display fields out of a CA object.
func caStateOf(ca *CertificateAuthority) CAState {
	st := CAState{Global: true, Dir: ca.Dir(), CertPath: ca.CertPath()}
	if der := ca.CertDER(); len(der) > 0 {
		sum := sha256.Sum256(der)
		st.Fingerprint = hex.EncodeToString(sum[:])
		if cert, err := x509.ParseCertificate(der); err == nil {
			st.Subject = cert.Subject.String()
			st.NotBefore = cert.NotBefore.UTC().Format(time.RFC3339)
			st.NotAfter = cert.NotAfter.UTC().Format(time.RFC3339)
		}
	}
	if b, err := os.ReadFile(filepath.Join(ca.Dir(), "adopted.txt")); err == nil {
		st.AdoptedFrom = string(b)
	}
	return st
}

// caRegenMu serialises regeneration across the whole process: two clicks (or a click while a
// project is opening) must not write two different CAs into the same folder.
var caRegenMu sync.Mutex

// GetCAState reports the install-wide CA for the Settings → Certificate authority page.
func (a *App) GetCAState() CAState {
	_, _, ca, err := a.refs()
	if err != nil {
		return CAState{}
	}
	return caStateOf(ca)
}

// RegenerateCACert replaces the install-wide CA with a new key + certificate and returns the new
// state. The running proxy signs new leaf certificates with it immediately; anything that trusted
// the previous certificate (browser profile, Android user/system store, OS profile) must import
// the new one — the UI says so before it asks for confirmation.
func (a *App) RegenerateCACert() (CAState, error) {
	_, _, ca, err := a.refs()
	if err != nil {
		return CAState{}, err
	}
	caRegenMu.Lock()
	defer caRegenMu.Unlock()
	old := caStateOf(ca).Fingerprint
	if err := ca.Regenerate(); err != nil {
		return CAState{}, err
	}
	_ = os.Remove(filepath.Join(ca.Dir(), "adopted.txt")) // it is no longer an adopted CA
	st := caStateOf(ca)
	log.Printf("ca: regenerated the install-wide CA — sha256 %s -> %s (%s)", old, st.Fingerprint, st.CertPath)
	return st, nil
}
