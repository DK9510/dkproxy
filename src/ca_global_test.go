package main

// R79 P80 — one certificate authority for the whole dkproxy install: every project uses the same CA
// (<config dir>/dkproxy/ca), a legacy per-project CA is adopted on first run, and RegenerateCACert
// swaps in a fresh CA that the running listener signs with immediately.

import (
	"bytes"
	"crypto/x509"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInstallCAIsOneForEveryProject(t *testing.T) {
	isolateProjectConfig(t)
	// os.UserConfigDir(): %APPDATA% on Windows, $HOME/Library/Application Support on macOS,
	// $XDG_CONFIG_HOME on Linux — never hardcode $APPDATA here (macOS ignores it).
	cfgDir, err := os.UserConfigDir()
	if err != nil {
		t.Fatalf("UserConfigDir: %v", err)
	}
	if got, want := installCADir(), filepath.Join(cfgDir, "dkproxy", "ca"); got != want {
		t.Fatalf("installCADir() = %q, want %q", got, want)
	}
	p1, p2 := t.TempDir(), t.TempDir()
	ca1, err := ensureInstallCA(p1)
	if err != nil {
		t.Fatalf("ensureInstallCA(p1): %v", err)
	}
	ca2, err := ensureInstallCA(p2)
	if err != nil {
		t.Fatalf("ensureInstallCA(p2): %v", err)
	}
	if !bytes.Equal(ca1.CertDER(), ca2.CertDER()) {
		t.Fatal("two projects got different CA certificates")
	}
	if ca1.CertPath() != filepath.Join(installCADir(), "dkproxy-ca.pem") {
		t.Fatalf("CA path = %q", ca1.CertPath())
	}
	for _, p := range []string{p1, p2} {
		if _, err := os.Stat(filepath.Join(p, "ca")); err == nil {
			t.Fatalf("project %s should not get its own ca/ folder any more", p)
		}
	}
	// The two App bindings agree with it.
	app := &App{}
	if _, err := app.openProjectOpts(p1, openOpts{Trust: true, Register: false}); err != nil {
		t.Fatalf("openProjectOpts: %v", err)
	}
	t.Cleanup(func() { _ = app.CloseProject() })
	st := app.GetCAState()
	if !st.Global || st.CertPath != ca1.CertPath() || st.Fingerprint == "" {
		t.Fatalf("GetCAState: %+v", st)
	}
	if _, _, ca, err := app.refs(); err != nil || !bytes.Equal(ca.CertDER(), ca1.CertDER()) {
		t.Fatalf("the open project does not use the install CA: %v", err)
	}
}

func TestInstallCAAdoptsLegacyProjectCA(t *testing.T) {
	isolateProjectConfig(t)
	p := t.TempDir()
	legacy, err := EnsureCA(p) // the old <project>/ca CA
	if err != nil {
		t.Fatalf("EnsureCA: %v", err)
	}
	if _, err := os.Stat(caCertFile(legacy)); err != nil {
		t.Fatalf("legacy CA not written: %v", err)
	}
	ca, err := ensureInstallCA(p)
	if err != nil {
		t.Fatalf("ensureInstallCA: %v", err)
	}
	if !bytes.Equal(ca.CertDER(), legacy.CertDER()) {
		t.Fatal("first run did not adopt the project's existing CA — devices that trusted it would break")
	}
	st := caStateOf(ca)
	if st.AdoptedFrom != p {
		t.Fatalf("AdoptedFrom = %q, want %q", st.AdoptedFrom, p)
	}
	// A different project now gets the very same CA, and the legacy project folder is untouched.
	other, err := ensureInstallCA(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(other.CertDER(), legacy.CertDER()) {
		t.Fatal("second project did not reuse the adopted CA")
	}
	if _, err := os.Stat(caCertFile(legacy)); err != nil {
		t.Fatalf("legacy project CA should be left in place: %v", err)
	}
	// Adopting happens once: a later stray project CA cannot replace the install CA.
	p2 := t.TempDir()
	stray, err := EnsureCA(p2)
	if err != nil {
		t.Fatal(err)
	}
	again, err := ensureInstallCA(p2)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(again.CertDER(), stray.CertDER()) {
		t.Fatal("an install that already has a CA must not adopt another project's CA")
	}
}

func TestRegenerateCARotatesAndSignsWithTheNewCA(t *testing.T) {
	isolateProjectConfig(t)
	p := t.TempDir()
	app := &App{}
	if _, err := app.openProjectOpts(p, openOpts{Trust: true, Register: false}); err != nil {
		t.Fatalf("openProjectOpts: %v", err)
	}
	t.Cleanup(func() { _ = app.CloseProject() })
	before := app.GetCAState()
	if before.Fingerprint == "" {
		t.Fatalf("no fingerprint before regenerate: %+v", before)
	}
	_, _, ca, _ := app.refs()
	if _, err := ca.LeafTLS("regenerate.test"); err != nil {
		t.Fatalf("LeafTLS before: %v", err)
	}

	after, err := app.RegenerateCACert()
	if err != nil {
		t.Fatalf("RegenerateCACert: %v", err)
	}
	if after.Fingerprint == before.Fingerprint || after.Fingerprint == "" {
		t.Fatalf("regenerate did not change the CA: %s -> %s", before.Fingerprint, after.Fingerprint)
	}
	if after.CertPath != before.CertPath || after.Dir != before.Dir {
		t.Fatalf("regenerate moved the CA: %+v -> %+v", before, after)
	}
	if after.AdoptedFrom != "" {
		t.Fatalf("a regenerated CA is not an adopted one: %q", after.AdoptedFrom)
	}

	// On disk: the new certificate is there and loads back as the same CA.
	onDisk, err := ensureCAInDir(installCADir())
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if !bytes.Equal(onDisk.CertDER(), ca.CertDER()) {
		t.Fatal("regenerated CA was not persisted")
	}
	// The live listener signs new leaves with the new CA, and the cached old leaf is gone.
	cert, err := ca.LeafTLS("regenerate.test")
	if err != nil {
		t.Fatalf("LeafTLS after: %v", err)
	}
	leaf, err := x509.ParseCertificate(cert.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	root, err := x509.ParseCertificate(onDisk.CertDER())
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(root)
	if _, err := leaf.Verify(x509.VerifyOptions{DNSName: "regenerate.test", Roots: roots}); err != nil {
		t.Fatalf("leaf is not signed by the regenerated CA: %v", err)
	}
	// Another project opened afterwards uses the regenerated CA too.
	other, err := ensureInstallCA(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(other.CertDER(), ca.CertDER()) {
		t.Fatal("another project does not use the regenerated CA")
	}
}

func TestInstallCARefusesMismatchedKeyPair(t *testing.T) {
	isolateProjectConfig(t)
	dir := installCADir()
	ca1, err := ensureCAInDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	// Overwrite the certificate with a different CA's certificate: key and cert no longer match.
	other, err := ensureCAInDir(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	keyPEM, err := os.ReadFile(filepath.Join(dir, "dkproxy-ca-key.pem"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(caCertFile(ca1), []byte(other.CertPEM()), 0o644); err != nil {
		t.Fatal(err)
	}
	// The mismatched pair on disk itself is refused (this is what makes ensureCAInDir regenerate).
	probe := &CertificateAuthority{dir: dir}
	if err := probe.load([]byte(other.CertPEM()), keyPEM); err == nil || !strings.Contains(err.Error(), "does not match") {
		t.Fatalf("a mismatched key/cert pair should be refused, got %v", err)
	}
	reloaded, err := ensureCAInDir(dir)
	if err != nil {
		t.Fatalf("ensureCAInDir: %v", err)
	}
	if bytes.Equal(reloaded.CertDER(), other.CertDER()) {
		t.Fatal("a certificate with someone else's key must not be accepted")
	}
	if bytes.Equal(reloaded.CertDER(), ca1.CertDER()) {
		t.Fatal("the broken CA should have been replaced by a fresh one")
	}
}

func caCertFile(ca *CertificateAuthority) string {
	return filepath.Join(ca.Dir(), "dkproxy-ca.pem")
}
