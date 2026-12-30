package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestClientCertHostMatch covers R68 host-pattern matching + normalisation.
func TestClientCertHostMatch(t *testing.T) {
	cases := []struct {
		pattern, host string
		want          bool
	}{
		{"*.mtls.example.com", "api.mtls.example.com", true},
		{"*.mtls.example.com", "a.b.mtls.example.com", true},
		{"*.mtls.example.com", "mtls.example.com", false},
		{"*.mtls.example.com", "evilmtls.example.com", false},
		{"api.example.com", "API.EXAMPLE.COM", true},
		{"api.example.com", "x.api.example.com", false},
		{"api-?.example.com", "api-1.example.com", true},
		{"api-?.example.com", "api-12.example.com", false},
		{"127.0.0.1", "127.0.0.1", true},
		{"*", "anything.test", true},
		{"", "x.test", false},
	}
	for _, c := range cases {
		if got := clientCertHostMatch(c.pattern, c.host); got != c.want {
			t.Fatalf("clientCertHostMatch(%q, %q) = %v, want %v", c.pattern, c.host, got, c.want)
		}
	}
	n := normalizeClientTLSCertRules([]ClientTLSCertRule{
		{Enabled: true, HostPattern: "  *.test ", CertPath: " c.pem ", KeyPath: " k.pem "},
		{Enabled: true, HostPattern: "", CertPath: "c.pem"},
		{Enabled: true, HostPattern: "x.test", CertPath: "  "},
	})
	if len(n) != 1 || n[0].HostPattern != "*.test" || n[0].CertPath != "c.pem" || n[0].KeyPath != "k.pem" {
		t.Fatalf("normalizeClientTLSCertRules wrong: %+v", n)
	}
	s := Settings{ClientTlsCerts: []ClientTLSCertRule{
		{Enabled: false, HostPattern: "*.example.com", CertPath: "a.pem"},
		{Enabled: true, HostPattern: "*.mtls.test", CertPath: "b.pem"},
	}}
	if r := clientCertRuleFor(s, "api.mtls.test", ""); r == nil || r.CertPath != "b.pem" {
		t.Fatalf("enabled wildcard rule should match: %+v", r)
	}
	if r := clientCertRuleFor(s, "api.example.com", ""); r != nil {
		t.Fatalf("disabled rule should not match: %+v", r)
	}
	if r := clientCertRuleFor(s, "10.0.0.1", "x.mtls.test"); r == nil {
		t.Fatalf("SNI should be matched when host is an IP: %+v", r)
	}
}

func makeMTLSPKI(t *testing.T) (pool *x509.CertPool, certPath, keyPath string) {
	t.Helper()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	caTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "dkproxy-test-ca"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		t.Fatal(err)
	}
	pool = x509.NewCertPool()
	pool.AddCert(caCert)

	clientKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	clientTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: "dkproxy-mtls-client"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
	}
	clientDER, err := x509.CreateCertificate(rand.Reader, clientTmpl, caCert, &clientKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(clientKey)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	certPath = filepath.Join(dir, "client.pem")
	keyPath = filepath.Join(dir, "client.key")
	if err := os.WriteFile(certPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: clientDER}), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0o600); err != nil {
		t.Fatal(err)
	}
	return pool, certPath, keyPath
}

// TestClientCertMTLSThroughUpstream covers R68 end-to-end: an HTTPS origin requiring a client
// certificate rejects requests without a matching rule and accepts them with the PEM rule loaded.
func TestClientCertMTLSThroughUpstream(t *testing.T) {
	pool, certPath, keyPath := makeMTLSPKI(t)
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cn := ""
		if r.TLS != nil && len(r.TLS.PeerCertificates) > 0 {
			cn = r.TLS.PeerCertificates[0].Subject.CommonName
		}
		fmt.Fprintf(w, "mtls-ok cn=%s", cn)
	}))
	srv.TLS = &tls.Config{ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: pool}
	srv.StartTLS()
	defer srv.Close()
	ta := srv.Listener.Addr().(*net.TCPAddr)

	eng, _, _ := testEngine(t, defaultSettings())
	req := RepeaterRequest{Scheme: "https", Host: "127.0.0.1", Port: ta.Port, Method: "GET", Path: "/mtls"}

	// 1. no rule → the server rejects the TLS handshake (no client certificate)
	before := eng.Settings()
	if len(before.ClientTlsCerts) != 0 {
		t.Fatalf("default settings should have no client cert rules")
	}
	f1, err := eng.SendRepeater(req)
	if err != nil {
		t.Fatalf("SendRepeater (no rule): %v", err)
	}
	if f1.Status == 200 && strings.Contains(string(f1.Response.Bytes()), "mtls-ok") {
		t.Fatalf("server requiring mTLS should reject a request without a client certificate: %+v", f1)
	}

	// 2. matching rule → handshake presents the client certificate, origin reports its CN
	s := eng.Settings()
	s.ClientTlsCerts = []ClientTLSCertRule{{Enabled: true, HostPattern: "127.0.0.1", CertPath: certPath, KeyPath: keyPath}}
	eng.UpdateSettings(s)
	f2, err := eng.SendRepeater(req)
	if err != nil {
		t.Fatalf("SendRepeater (with rule): %v", err)
	}
	body := string(f2.Response.Bytes())
	if f2.Status != 200 || !strings.Contains(body, "mtls-ok cn=dkproxy-mtls-client") {
		t.Fatalf("mTLS request with client cert should succeed; status=%d err=%q body=%q", f2.Status, f2.Error, body)
	}

	// 3. non-matching host pattern → not used → rejected again
	s = eng.Settings()
	s.ClientTlsCerts = []ClientTLSCertRule{{Enabled: true, HostPattern: "*.other.test", CertPath: certPath, KeyPath: keyPath}}
	eng.UpdateSettings(s)
	f3, err := eng.SendRepeater(req)
	if err != nil {
		t.Fatalf("SendRepeater (non-matching rule): %v", err)
	}
	if f3.Status == 200 && strings.Contains(string(f3.Response.Bytes()), "mtls-ok") {
		t.Fatalf("non-matching host pattern should not present the client certificate")
	}

	// 4. disabled rule → not used
	s = eng.Settings()
	s.ClientTlsCerts = []ClientTLSCertRule{{Enabled: false, HostPattern: "127.0.0.1", CertPath: certPath, KeyPath: keyPath}}
	eng.UpdateSettings(s)
	f4, _ := eng.SendRepeater(req)
	if f4.Status == 200 && strings.Contains(string(f4.Response.Bytes()), "mtls-ok") {
		t.Fatalf("disabled client cert rule should not present the certificate")
	}

	// 5. combined PEM file (key path blank = same file as cert)
	dir := filepath.Dir(certPath)
	combined := filepath.Join(dir, "combined.pem")
	certBytes, _ := os.ReadFile(certPath)
	keyBytes, _ := os.ReadFile(keyPath)
	if err := os.WriteFile(combined, append(certBytes, keyBytes...), 0o600); err != nil {
		t.Fatal(err)
	}
	s = eng.Settings()
	s.ClientTlsCerts = []ClientTLSCertRule{{Enabled: true, HostPattern: "127.0.0.1", CertPath: combined}}
	eng.UpdateSettings(s)
	f5, _ := eng.SendRepeater(req)
	if f5.Status != 200 || !strings.Contains(string(f5.Response.Bytes()), "mtls-ok cn=dkproxy-mtls-client") {
		t.Fatalf("combined PEM cert+key should work; status=%d err=%q", f5.Status, f5.Error)
	}

	// 6. missing certificate file → falls back to no client cert (request rejected, no panic)
	s = eng.Settings()
	s.ClientTlsCerts = []ClientTLSCertRule{{Enabled: true, HostPattern: "127.0.0.1", CertPath: filepath.Join(dir, "missing.pem"), KeyPath: filepath.Join(dir, "missing.key")}}
	eng.UpdateSettings(s)
	f6, err := eng.SendRepeater(req)
	if err != nil {
		t.Fatalf("SendRepeater (missing cert): %v", err)
	}
	if f6.Status == 200 && strings.Contains(string(f6.Response.Bytes()), "mtls-ok") {
		t.Fatalf("missing client cert file should not let mTLS succeed")
	}
}
