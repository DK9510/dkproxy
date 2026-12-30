package main

// R68 — Client TLS certificates / mTLS (Burp: Settings → Network → TLS → Client TLS certificates).
// Rules map a destination host pattern (wildcard or exact, case-insensitive) to a PEM client
// certificate + private key. When an HTTPS upstream connection targets a matching host the
// selected transport presents the certificate during the TLS handshake, so servers requiring
// mutual TLS accept the request. Rules without a matching host are untouched (normal MITM).
// PKCS#12 / PKCS#11 stores are not supported — export the certificate and key as PEM files.

import (
	"crypto/tls"
	"fmt"
	"net/http"
	"regexp"
	"strings"
)

// ClientTLSCertRule is one client-certificate (mTLS) rule.
type ClientTLSCertRule struct {
	Enabled     bool   `json:"enabled"`
	HostPattern string `json:"hostPattern"` // exact host or wildcard, e.g. "*.mtls.example.com"
	CertPath    string `json:"certPath"`    // PEM certificate (may include the chain)
	KeyPath     string `json:"keyPath"`     // PEM private key (blank = combined PEM in CertPath)
}

func normalizeClientTLSCertRules(rules []ClientTLSCertRule) []ClientTLSCertRule {
	out := make([]ClientTLSCertRule, 0, len(rules))
	for _, r := range rules {
		r.HostPattern = strings.TrimSpace(r.HostPattern)
		r.CertPath = strings.TrimSpace(r.CertPath)
		r.KeyPath = strings.TrimSpace(r.KeyPath)
		if r.HostPattern == "" || r.CertPath == "" {
			continue
		}
		out = append(out, r)
	}
	return out
}

// clientCertHostMatch matches host against a case-insensitive host pattern where '*' matches any
// run of characters and '?' one character (e.g. "*.example.com", "api-?.example.com", or an exact
// hostname).
func clientCertHostMatch(pattern, host string) bool {
	pattern = strings.ToLower(strings.TrimSpace(pattern))
	host = strings.ToLower(strings.TrimSpace(host))
	if pattern == "" || host == "" {
		return false
	}
	if pattern == "*" {
		return true
	}
	var b strings.Builder
	b.WriteString("^")
	for _, r := range pattern {
		switch r {
		case '*':
			b.WriteString(".*")
		case '?':
			b.WriteString(".")
		default:
			b.WriteString(regexp.QuoteMeta(string(r)))
		}
	}
	b.WriteString("$")
	re, err := regexp.Compile(b.String())
	if err != nil {
		return pattern == host
	}
	return re.MatchString(host)
}

// clientCertRuleFor returns the first enabled rule matching the destination host (or TLS SNI).
func clientCertRuleFor(settings Settings, host, sni string) *ClientTLSCertRule {
	for i := range settings.ClientTlsCerts {
		r := &settings.ClientTlsCerts[i]
		if !r.Enabled || r.CertPath == "" || r.HostPattern == "" {
			continue
		}
		if clientCertHostMatch(r.HostPattern, host) || (sni != "" && clientCertHostMatch(r.HostPattern, sni)) {
			return r
		}
	}
	return nil
}

// loadClientTLSCert loads a PEM certificate + private key (blank key path = same file as cert).
func loadClientTLSCert(rule *ClientTLSCertRule) (*tls.Certificate, error) {
	if rule == nil {
		return nil, fmt.Errorf("no client certificate rule")
	}
	certPath := strings.TrimSpace(rule.CertPath)
	keyPath := strings.TrimSpace(rule.KeyPath)
	if keyPath == "" {
		keyPath = certPath
	}
	c, err := tls.LoadX509KeyPair(certPath, keyPath)
	if err != nil {
		return nil, fmt.Errorf("client certificate %q: %w", certPath, err)
	}
	return &c, nil
}

// clientCertTransport clones base for one destination when an mTLS rule matches; the clone's
// TLS config carries the client certificate (and an explicit ServerName so SNI/hostname match the
// destination). Returns nil when no rule applies or the certificate cannot be loaded.
func (p *ProxyEngine) clientCertTransport(base *http.Transport, host, sni string, settings Settings) *http.Transport {
	rule := clientCertRuleFor(settings, host, sni)
	if rule == nil {
		return nil
	}
	cert, err := loadClientTLSCert(rule)
	if err != nil {
		p.logEvent("client TLS certificate for %s: %v", host, err)
		return nil
	}
	if base == nil || base.TLSClientConfig == nil {
		return nil
	}
	tr := base.Clone()
	cfg := base.TLSClientConfig.Clone()
	cfg.Certificates = []tls.Certificate{*cert}
	if cfg.ServerName == "" {
		if sni != "" {
			cfg.ServerName = sni
		} else {
			cfg.ServerName = host
		}
	}
	tr.TLSClientConfig = cfg
	p.attachFingerprintDialer(tr) // R79 P27: the clone needs the fingerprint dialer too
	return tr
}
