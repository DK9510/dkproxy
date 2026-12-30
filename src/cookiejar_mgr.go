package main

// R63 — Sessions → Cookie jar manager (Burp: Sessions → Cookie jar → Open cookie jar).
// The project cookie jar is the in-memory jar shared by Repeater / Intruder "Use cookie jar".
// It is a small http.CookieJar implementation that keeps full cookie attributes (domain, path,
// secure, httponly, expiry) so the manager can list, add/edit, remove and clear cookies — Go's
// stdlib cookiejar.Jar only exposes names and values through Cookies(u).

import (
	"errors"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

type CookieJarEntry struct {
	Domain   string `json:"domain"`
	Path     string `json:"path"`
	Name     string `json:"name"`
	Value    string `json:"value"`
	Secure   bool   `json:"secure"`
	HttpOnly bool   `json:"httpOnly"`
	Expires  int64  `json:"expires"` // unix seconds; 0 = session cookie
	URL      string `json:"url"`     // representative URL derived from domain/path (informational)
}

type CookieJarRequest struct {
	Domain   string `json:"domain"`
	Path     string `json:"path"`
	Name     string `json:"name"`
	Value    string `json:"value"`
	Secure   bool   `json:"secure"`
	HttpOnly bool   `json:"httpOnly"`
	Expires  int64  `json:"expires"`
}

type CookieJarState struct {
	Entries  []CookieJarEntry `json:"entries"`
	URLCount int              `json:"urlCount"`
}

type jarEntry struct {
	Domain   string
	Path     string
	Name     string
	Value    string
	Secure   bool
	HttpOnly bool
	HostOnly bool
	Expires  time.Time // zero = session cookie
}

type projectCookieJar struct {
	mu      sync.Mutex
	entries map[string]*jarEntry
}

func newProjectCookieJar() *projectCookieJar {
	return &projectCookieJar{entries: map[string]*jarEntry{}}
}

func jarKey(domain, path, name string) string { return domain + "\x00" + path + "\x00" + name }

// cookieJarHost derives the URL host from a cookie domain (strip a leading dot / wildcard prefix).
func cookieJarHost(domain string) string {
	h := strings.TrimSpace(strings.ToLower(domain))
	h = strings.TrimPrefix(h, "*")
	h = strings.TrimPrefix(h, ".")
	return h
}

// jarDomainFor returns the stored domain + host-only flag for an incoming Set-Cookie.
func jarDomainFor(u *url.URL, cookie *http.Cookie) (string, bool) {
	host := strings.ToLower(u.Hostname())
	d := strings.TrimSpace(strings.ToLower(cookie.Domain))
	if d == "" {
		return host, true
	}
	d = strings.TrimPrefix(d, ".")
	if net.ParseIP(d) != nil {
		return d, true
	}
	return "." + d, false
}

func jarDomainMatches(host, cookieDomain string, hostOnly bool) bool {
	host = strings.ToLower(host)
	cookieDomain = strings.ToLower(cookieDomain)
	if hostOnly {
		return host == cookieDomain
	}
	d := strings.TrimPrefix(cookieDomain, ".")
	return host == d || strings.HasSuffix(host, "."+d)
}

// jarPathMatches implements RFC 6265 §5.1.4 path matching.
func jarPathMatches(reqPath, cookiePath string) bool {
	if cookiePath == "" {
		cookiePath = "/"
	}
	if reqPath == cookiePath {
		return true
	}
	if strings.HasPrefix(reqPath, cookiePath) {
		if strings.HasSuffix(cookiePath, "/") {
			return true
		}
		if len(reqPath) > len(cookiePath) && reqPath[len(cookiePath)] == '/' {
			return true
		}
	}
	return false
}

// Cookies returns the cookies to send for u (only Name/Value are populated, like net/http's jar).
func (j *projectCookieJar) Cookies(u *url.URL) []*http.Cookie {
	if u == nil {
		return nil
	}
	now := time.Now()
	host := u.Hostname()
	path := u.EscapedPath()
	if path == "" {
		path = "/"
	}
	https := u.Scheme == "https"
	j.mu.Lock()
	defer j.mu.Unlock()
	out := make([]*http.Cookie, 0, len(j.entries))
	for k, e := range j.entries {
		if !e.Expires.IsZero() && !e.Expires.After(now) {
			delete(j.entries, k)
			continue
		}
		if e.Secure && !https {
			continue
		}
		if !jarDomainMatches(host, e.Domain, e.HostOnly) || !jarPathMatches(path, e.Path) {
			continue
		}
		out = append(out, &http.Cookie{Name: e.Name, Value: e.Value})
	}
	return out
}

// SetCookies stores cookies received for u (or deletes them when MaxAge < 0 / already expired).
func (j *projectCookieJar) SetCookies(u *url.URL, cookies []*http.Cookie) {
	if u == nil {
		return
	}
	now := time.Now()
	j.mu.Lock()
	defer j.mu.Unlock()
	for _, c := range cookies {
		if c == nil || c.Name == "" {
			continue
		}
		domain, hostOnly := jarDomainFor(u, c)
		path := c.Path
		if path == "" || !strings.HasPrefix(path, "/") {
			path = "/"
		}
		key := jarKey(domain, path, c.Name)
		// Deletion: MaxAge < 0, or a non-zero Expires in the past.
		if c.MaxAge < 0 || (!c.Expires.IsZero() && !c.Expires.After(now)) {
			delete(j.entries, key)
			continue
		}
		e := &jarEntry{Domain: domain, Path: path, Name: c.Name, Value: c.Value, Secure: c.Secure, HttpOnly: c.HttpOnly, HostOnly: hostOnly}
		if c.MaxAge > 0 {
			e.Expires = now.Add(time.Duration(c.MaxAge) * time.Second)
		} else if !c.Expires.IsZero() {
			e.Expires = c.Expires
		}
		j.entries[key] = e
	}
}

func (j *projectCookieJar) state() CookieJarState {
	now := time.Now()
	j.mu.Lock()
	defer j.mu.Unlock()
	out := CookieJarState{Entries: []CookieJarEntry{}}
	for k, e := range j.entries {
		if !e.Expires.IsZero() && !e.Expires.After(now) {
			delete(j.entries, k)
			continue
		}
		ce := CookieJarEntry{Domain: e.Domain, Path: e.Path, Name: e.Name, Value: e.Value, Secure: e.Secure, HttpOnly: e.HttpOnly}
		if !e.Expires.IsZero() {
			ce.Expires = e.Expires.Unix()
		}
		host := strings.TrimPrefix(e.Domain, ".")
		scheme := "http"
		if e.Secure {
			scheme = "https"
		}
		ce.URL = scheme + "://" + host + e.Path
		out.Entries = append(out.Entries, ce)
	}
	sort.Slice(out.Entries, func(i, k int) bool {
		a, b := out.Entries[i], out.Entries[k]
		if a.Domain != b.Domain {
			return a.Domain < b.Domain
		}
		if a.Path != b.Path {
			return a.Path < b.Path
		}
		return a.Name < b.Name
	})
	out.URLCount = len(out.Entries)
	return out
}

// GetCookieJar lists every cookie currently held by the project jar.
func (p *ProxyEngine) GetCookieJar() CookieJarState {
	if p == nil || p.jar == nil {
		return CookieJarState{Entries: []CookieJarEntry{}}
	}
	return p.jar.state()
}

// SaveCookieJarEntry adds or edits a cookie in the project jar (same domain/path/name replaces).
func (p *ProxyEngine) SaveCookieJarEntry(req CookieJarRequest) error {
	name := strings.TrimSpace(req.Name)
	domain := strings.TrimSpace(req.Domain)
	path := strings.TrimSpace(req.Path)
	if name == "" {
		return errors.New("cookie name is required")
	}
	if domain == "" {
		return errors.New("cookie domain is required")
	}
	if path == "" {
		path = "/"
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	host := cookieJarHost(domain)
	if host == "" {
		return errors.New("cookie domain is invalid")
	}
	hostOnly := false
	storedDomain := "." + host
	if net.ParseIP(host) != nil {
		hostOnly = true
		storedDomain = host
	} else if !strings.HasPrefix(domain, ".") {
		// A plain hostname entered by the user is treated as a domain cookie so subdomains match.
		storedDomain = "." + host
	}
	if p.jar == nil {
		p.jar = newProjectCookieJar()
	}
	e := &jarEntry{Domain: storedDomain, Path: path, Name: name, Value: req.Value, Secure: req.Secure, HttpOnly: req.HttpOnly, HostOnly: hostOnly}
	if req.Expires > 0 {
		e.Expires = time.Unix(req.Expires, 0)
	}
	p.jar.mu.Lock()
	// If an existing entry with the same name/path exists under a differently-cased/plain domain,
	// remove it first so an edit never leaves a duplicate.
	for k, old := range p.jar.entries {
		if old.Name == name && old.Path == path && (old.Domain == storedDomain || old.Domain == host || old.Domain == domain || old.Domain == "."+host) {
			delete(p.jar.entries, k)
		}
	}
	p.jar.entries[jarKey(storedDomain, path, name)] = e
	p.jar.mu.Unlock()
	return nil
}

// DeleteCookieJarEntry removes one cookie (domain/path/name) from the project jar.
func (p *ProxyEngine) DeleteCookieJarEntry(domain, path, name string) error {
	name = strings.TrimSpace(name)
	domain = strings.TrimSpace(domain)
	path = strings.TrimSpace(path)
	if name == "" || domain == "" {
		return errors.New("cookie domain and name are required")
	}
	if path == "" {
		path = "/"
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	host := cookieJarHost(domain)
	if host == "" {
		return errors.New("cookie domain is invalid")
	}
	if p.jar == nil {
		return nil
	}
	want := map[string]bool{domain: true, "." + host: true, host: true, "." + domain: true}
	p.jar.mu.Lock()
	defer p.jar.mu.Unlock()
	for k, e := range p.jar.entries {
		if e.Name == name && e.Path == path && want[e.Domain] {
			delete(p.jar.entries, k)
		}
	}
	return nil
}

// ClearCookieJar empties the project jar.
func (p *ProxyEngine) ClearCookieJar() {
	if p.jar == nil {
		p.jar = newProjectCookieJar()
		return
	}
	p.jar.mu.Lock()
	p.jar.entries = map[string]*jarEntry{}
	p.jar.mu.Unlock()
}

// ---- Wails bindings ----

func (a *App) GetCookieJar() CookieJarState {
	_, engine, _, err := a.refs()
	if err != nil {
		return CookieJarState{Entries: []CookieJarEntry{}}
	}
	return engine.GetCookieJar()
}

func (a *App) SaveCookieJarEntry(req CookieJarRequest) error {
	_, engine, _, err := a.refs()
	if err != nil {
		return err
	}
	return engine.SaveCookieJarEntry(req)
}

func (a *App) DeleteCookieJarEntry(domain string, path string, name string) error {
	_, engine, _, err := a.refs()
	if err != nil {
		return err
	}
	return engine.DeleteCookieJarEntry(domain, path, name)
}

func (a *App) ClearCookieJar() error {
	_, engine, _, err := a.refs()
	if err != nil {
		return err
	}
	engine.ClearCookieJar()
	return nil
}
