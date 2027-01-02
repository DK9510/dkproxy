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

// CertificateAuthority is dkproxy's local MITM CA: a self-signed ECDSA CA generated on first use,
// with the key stored beside the certificate, issuing per-host leaf certificates on demand (cached
// in memory). The app uses ONE CA for the whole install (R79 P80, ca_global.go) so the certificate
// is imported once into the browser / Android device and works in every project; EnsureCA(dir)
// keeps the "CA in this folder" entry point for tests and for adopting legacy per-project CAs.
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
	return ensureCAInDir(filepath.Join(dir, "ca"))
}

// ensureCAInDir loads the CA stored in caDir, or generates one there when the files are missing,
// unreadable or do not belong together (a key from a different CA next to the certificate).
func ensureCAInDir(caDir string) (*CertificateAuthority, error) {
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
	cert, key, certPEM, keyPEM, der, err := generateCA()
	if err != nil {
		return nil, err
	}
	if err := writeFileAtomic(certPath, certPEM, 0o644); err != nil {
		return nil, err
	}
	if err := writeFileAtomic(keyPath, keyPEM, 0o600); err != nil {
		return nil, err
	}
	ca.cert, ca.key, ca.certPEM, ca.certDER = cert, key, certPEM, der
	return ca, nil
}

// generateCA builds a fresh self-signed ECDSA P-256 CA (10 years) and returns the parsed
// certificate, the key, the two PEM encodings and the DER bytes.
func generateCA() (*x509.Certificate, *ecdsa.PrivateKey, []byte, []byte, []byte, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return nil, nil, nil, nil, nil, err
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
		return nil, nil, nil, nil, nil, err
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	return cert, key,
		pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}),
		pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER}),
		der, nil
}

// writeFileAtomic writes data to path through a temp file in the same folder, so a half-written
// certificate or key is never visible to a reader.
func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, perm); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// Regenerate replaces the CA with a brand new key and certificate, in the same folder, and swaps
// them into memory: the running listener signs new leaf certificates with the new CA at once.
// Every browser, OS store or device that trusted the old CA has to import the new certificate —
// this is Burp's "Regenerate CA certificate" (R79 P80).
func (ca *CertificateAuthority) Regenerate() error {
	ca.mu.Lock()
	defer ca.mu.Unlock()
	cert, key, certPEM, keyPEM, der, err := generateCA()
	if err != nil {
		return err
	}
	certPath := filepath.Join(ca.dir, "dkproxy-ca.pem")
	keyPath := filepath.Join(ca.dir, "dkproxy-ca-key.pem")
	if err := writeFileAtomic(certPath, certPEM, 0o644); err != nil {
		return err
	}
	if err := writeFileAtomic(keyPath, keyPEM, 0o600); err != nil {
		return err
	}
	ca.cert, ca.key, ca.certPEM, ca.certDER = cert, key, certPEM, der
	ca.cache = map[string]*tls.Certificate{}
	ca.selfCache = map[string]*tls.Certificate{}
	return nil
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
	// A key that does not belong to this certificate (an interrupted regeneration, a hand-copied
	// file) would sign leaves nobody can verify: refuse it so the caller generates a fresh CA.
	if pub, ok := cert.PublicKey.(*ecdsa.PublicKey); !ok || !pub.Equal(&key.PublicKey) {
		return fmt.Errorf("CA key does not match the CA certificate")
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
