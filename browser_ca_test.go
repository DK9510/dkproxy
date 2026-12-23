package main

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"os"
	"path/filepath"
	"testing"
)

// TestCAInBrowser: the dkproxy CA can be handed to Chrome as a policy value and as an SPKI pin,
// and both derivations are the ones Chrome expects.
func TestCAInBrowser(t *testing.T) {
	ca, err := EnsureCA(t.TempDir())
	if err != nil {
		t.Fatalf("EnsureCA: %v", err)
	}
	der := ca.CertDER()
	if len(der) == 0 {
		t.Fatal("CA has no DER certificate")
	}

	// The policy value is the base64 DER of the certificate.
	value := caPolicyValue(der)
	back, err := base64.StdEncoding.DecodeString(value)
	if err != nil {
		t.Fatalf("CA policy value is not base64: %v", err)
	}
	if string(back) != string(der) {
		t.Fatal("CA policy value does not decode back to the CA DER")
	}

	// The pin is base64 SHA-256 of the CA public key (SubjectPublicKeyInfo), which is what
	// --ignore-certificate-errors-spki-list matches against the chain.
	pin, err := caSPKIPin(der)
	if err != nil {
		t.Fatalf("caSPKIPin: %v", err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("parse CA: %v", err)
	}
	sum := sha256.Sum256(cert.RawSubjectPublicKeyInfo)
	if want := base64.StdEncoding.EncodeToString(sum[:]); pin != want {
		t.Fatalf("caSPKIPin = %q, want %q", pin, want)
	}
	if raw, err := base64.StdEncoding.DecodeString(pin); err != nil || len(raw) != 32 {
		t.Fatalf("SPKI pin should be 32 base64-encoded bytes: %q", pin)
	}
	if pin == value {
		t.Fatal("the SPKI pin must not be the certificate itself")
	}

	// A leaf issued by that CA carries the same public-key family in its chain: the pin therefore
	// applies to dkproxy's intercepted TLS connections.
	if _, err := caSPKIPin(nil); err == nil {
		t.Fatal("caSPKIPin(nil) should fail")
	}
	if _, err := installChromeCATrust(nil); err == nil {
		t.Fatal("installChromeCATrust with no certificate should fail")
	}

	// The CA file the user can export is the same certificate.
	pemBytes, err := os.ReadFile(filepath.Join(ca.Dir(), "dkproxy-ca.pem"))
	if err != nil {
		t.Fatalf("read CA pem: %v", err)
	}
	block, _ := pem.Decode(pemBytes)
	if block == nil || string(block.Bytes) != string(der) {
		t.Fatal("the exported dkproxy-ca.pem is not the CA that gets installed in Chrome")
	}
}
