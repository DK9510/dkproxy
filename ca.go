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
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// CertificateAuthority is dkproxy's local MITM CA. It generates a self-signed ECDSA CA on first
// use in <project>/ca/, stores the key beside the certificate, and issues per-host leaf certs
// on demand (cached in memory). Users install the exported CA certificate in the test browser.
type CertificateAuthority struct {
	mu      sync.Mutex
	dir     string
	cert    *x509.Certificate
	key     *ecdsa.PrivateKey
	certPEM []byte
	certDER []byte
	cache   map[string]*tls.Certificate
	// selfCache holds the self-signed leaves used by the listener's "Use a self-signed certificate"
	// mode (R79 P45, Burp's Edit proxy listener → Certificate tab).
	selfCache map[string]*tls.Certificate
}

func EnsureCA(dir string) (*CertificateAuthority, error) {
	caDir := filepath.Join(dir, "ca")
	if err := os.MkdirAll(caDir, 0o700); err != nil {
		return nil, err
	}
	certPath := filepath.Join(caDir, "dkproxy-ca.pem")
	keyPath := filepath.Join(caDir, "dkproxy-ca-key.pem")
	ca := &CertificateAuthority{dir: caDir, cache: map[string]*tls.Certificate{}}
	certPEM, errC := os.ReadFile(certPath)
	keyPEM, errK := os.ReadFile(keyPath)
	if errC == nil && errK == nil {
		if err := ca.load(certPEM, keyPEM); err == nil {
			return ca, nil
		}
	}
	// generate a fresh CA
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return nil, err
	}
	now := time.Now()
	tmpl := &x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: "dkproxy CA (local)", Organization: []string{"dkproxy"}, OrganizationalUnit: []string{"Local interception CA"}},
		NotBefore:             now.Add(-1 * time.Hour),
		NotAfter:              now.AddDate(10, 0, 0),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign | x509.KeyUsageDigitalSignature,
		BasicConstraintsValid: true,
		IsCA:                  true,
		MaxPathLen:            0,
		MaxPathLenZero:        true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return nil, err
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, err
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, err
	}
	certPEM = pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM = pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})
	if err := os.WriteFile(certPath, certPEM, 0o644); err != nil {
		return nil, err
	}
	if err := os.WriteFile(keyPath, keyPEM, 0o600); err != nil {
		return nil, err
	}
	ca.cert, ca.key, ca.certPEM, ca.certDER = cert, key, certPEM, der
	return ca, nil
}

func (ca *CertificateAuthority) load(certPEM, keyPEM []byte) error {
	cb, _ := pem.Decode(certPEM)
	if cb == nil {
		return fmt.Errorf("invalid CA certificate PEM")
	}
	cert, err := x509.ParseCertificate(cb.Bytes)
	if err != nil {
		return err
	}
	kb, _ := pem.Decode(keyPEM)
	if kb == nil {
		return fmt.Errorf("invalid CA key PEM")
	}
	var key *ecdsa.PrivateKey
	if k, err := x509.ParsePKCS8PrivateKey(kb.Bytes); err == nil {
		if ek, ok := k.(*ecdsa.PrivateKey); ok {
			key = ek
		}
	}
	if key == nil {
		if k, err := x509.ParseECPrivateKey(kb.Bytes); err == nil {
			key = k
		}
	}
	if key == nil {
		return fmt.Errorf("unsupported CA key format")
	}
	ca.cert, ca.key, ca.certPEM, ca.certDER = cert, key, certPEM, cb.Bytes
	return nil
}

func (ca *CertificateAuthority) Dir() string      { return ca.dir }
func (ca *CertificateAuthority) CertPath() string { return filepath.Join(ca.dir, "dkproxy-ca.pem") }
func (ca *CertificateAuthority) CertPEM() string  { return string(ca.certPEM) }
func (ca *CertificateAuthority) CertDER() []byte  { return ca.certDER }

// SelfSignedLeaf returns a cached self-signed tls.Certificate for host (Burp: "Use a self-signed
// certificate"). It is NOT signed by the dkproxy CA, so a client that trusts the CA still rejects it
// and every browser shows a TLS warning — which is the point of the option.
func (ca *CertificateAuthority) SelfSignedLeaf(host string) (*tls.Certificate, error) {
	host = strings.TrimSpace(strings.Trim(host, "[]"))
	if host == "" {
		host = "localhost"
	}
	key := strings.ToLower(host)
	ca.mu.Lock()
	defer ca.mu.Unlock()
	if c, ok := ca.selfCache[key]; ok {
		return c, nil
	}
	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return nil, err
	}
	now := time.Now()
	tmpl := &x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: host, Organization: []string{"dkproxy"}},
		NotBefore:             now.Add(-1 * time.Hour),
		NotAfter:              now.AddDate(1, 0, 0),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
	}
	if ip := net.ParseIP(host); ip != nil {
		tmpl.IPAddresses = []net.IP{ip}
	} else {
		tmpl.DNSNames = []string{host}
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &leafKey.PublicKey, leafKey)
	if err != nil {
		return nil, err
	}
	cert := &tls.Certificate{Certificate: [][]byte{der}, PrivateKey: leafKey}
	if ca.selfCache == nil {
		ca.selfCache = map[string]*tls.Certificate{}
	}
	ca.selfCache[key] = cert
	return cert, nil
}

// LeafTLS returns a cached tls.Certificate for host, signed by the CA.
func (ca *CertificateAuthority) LeafTLS(host string) (*tls.Certificate, error) {
	host = strings.TrimSpace(strings.Trim(host, "[]"))
	if host == "" {
		host = "localhost"
	}
	key := strings.ToLower(host)
	ca.mu.Lock()
	defer ca.mu.Unlock()
	if c, ok := ca.cache[key]; ok {
		return c, nil
	}
	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return nil, err
	}
	now := time.Now()
	tmpl := &x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: host, Organization: []string{"dkproxy"}},
		NotBefore:             now.Add(-1 * time.Hour),
		NotAfter:              now.AddDate(1, 0, 0),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
	}
	if ip := net.ParseIP(host); ip != nil {
		tmpl.IPAddresses = []net.IP{ip}
	} else {
		tmpl.DNSNames = []string{host}
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, ca.cert, &leafKey.PublicKey, ca.key)
	if err != nil {
		return nil, err
	}
	cert := &tls.Certificate{Certificate: [][]byte{der, ca.certDER}, PrivateKey: leafKey}
	ca.cache[key] = cert
	return cert, nil
}
