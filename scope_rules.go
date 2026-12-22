package main

// R79 P23 — Burp's advanced scope control (Target → Scope).
//
// Burp's scope table holds rows of {Enabled, Protocol, Host / IP range, Port, File} where each
// component is a regular expression (blank = match anything) and the host may instead be an IP
// range ("10.0.0.1-10.0.0.9") or CIDR ("10.0.0.0/8"). Those rules are stored here; the older
// full-URL glob lists (scopeInclude / scopeExclude) stay in Settings and keep deciding scope while
// "Use advanced scope control" is off, so existing projects and the Settings → Scope textareas are
// unaffected.

import (
	"encoding/json"
	"net"
	"net/url"
	"regexp"
	"strings"
)

type ScopeRule struct {
	Enabled  bool   `json:"enabled"`
	Protocol string `json:"protocol"` // "" = Any, else http | https
	Host     string `json:"host"`     // regex, CIDR or "a.b.c.d-e.f.g.h"
	Port     string `json:"port"`     // regex
	File     string `json:"file"`     // regex over path + query
}

// AdvancedScopeAllows decides rawURL against the advanced include/exclude rule tables.
// decided=false means the advanced tables have no enabled include rule, so the caller falls back
// to the glob lists (an empty include list means "everything in scope", as before).
func advancedScopeAllows(s Settings, rawURL string) (allowed bool, decided bool) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u == nil || u.Host == "" {
		return false, false
	}
	for _, r := range s.ScopeExcludeRules {
		if r.Enabled && r.matches(u) {
			return false, true
		}
	}
	inc := 0
	for _, r := range s.ScopeIncludeRules {
		if !r.Enabled {
			continue
		}
		inc++
		if r.matches(u) {
			return true, true
		}
	}
	if inc == 0 {
		return false, false
	}
	return false, true
}

func (r ScopeRule) matches(u *url.URL) bool {
	proto := strings.ToLower(strings.TrimSpace(r.Protocol))
	if proto != "" && proto != "any" && proto != strings.ToLower(u.Scheme) {
		return false
	}
	if h := strings.TrimSpace(r.Host); h != "" {
		if !scopeHostMatches(h, u.Hostname()) {
			return false
		}
	}
	if p := strings.TrimSpace(r.Port); p != "" {
		port := u.Port()
		if port == "" {
			if strings.EqualFold(u.Scheme, "https") {
				port = "443"
			} else {
				port = "80"
			}
		}
		if !scopeRegexMatch(p, port) {
			return false
		}
	}
	if f := strings.TrimSpace(r.File); f != "" {
		path := u.EscapedPath()
		if path == "" {
			path = "/"
		}
		target := path
		if u.RawQuery != "" {
			target = path + "?" + u.RawQuery
		}
		if !scopeRegexMatch(f, target) && !scopeRegexMatch(f, path) {
			return false
		}
	}
	return true
}

// scopeHostMatches: CIDR or "first-last" IP range when the value is an address expression, else a
// case-insensitive regular expression over the hostname.
func scopeHostMatches(rule, host string) bool {
	if strings.Contains(rule, "/") {
		if _, ipnet, err := net.ParseCIDR(rule); err == nil {
			if ip := net.ParseIP(host); ip != nil {
				return ipnet.Contains(ip)
			}
			return false
		}
	}
	if i := strings.Index(rule, "-"); i > 0 {
		lo, hi := strings.TrimSpace(rule[:i]), strings.TrimSpace(rule[i+1:])
		lip, hip := net.ParseIP(lo), net.ParseIP(hi)
		if lip != nil && hip != nil {
			ip := net.ParseIP(host)
			if ip == nil || ip.To4() == nil || lip.To4() == nil || hip.To4() == nil {
				return false
			}
			v, l, h := ipToU32(ip), ipToU32(lip), ipToU32(hip)
			return v >= l && v <= h
		}
	}
	return scopeRegexMatch(rule, host)
}

func ipToU32(ip net.IP) uint32 {
	v := ip.To4()
	return uint32(v[0])<<24 | uint32(v[1])<<16 | uint32(v[2])<<8 | uint32(v[3])
}

// scopeRegexMatch is a case-insensitive regular expression match; an invalid pattern never matches
// (the dialog validates before saving, this is the safety net).
func scopeRegexMatch(pattern, s string) bool {
	re, err := regexp.Compile("(?i)" + pattern)
	if err != nil {
		return false
	}
	return re.MatchString(s)
}

// scopeRuleValid reports whether a dialog entry can be saved: the regex fields must compile. It
// returns the field name of the first invalid pattern, or "".
func scopeRuleValid(r ScopeRule) string {
	for name, pat := range map[string]string{"port": r.Port, "file": r.File} {
		if strings.TrimSpace(pat) == "" {
			continue
		}
		if _, err := regexp.Compile("(?i)" + pat); err != nil {
			return name
		}
	}
	if h := strings.TrimSpace(r.Host); h != "" {
		if strings.Contains(h, "/") {
			if _, _, err := net.ParseCIDR(h); err == nil {
				return ""
			}
		}
		if i := strings.Index(h, "-"); i > 0 {
			if net.ParseIP(strings.TrimSpace(h[:i])) != nil && net.ParseIP(strings.TrimSpace(h[i+1:])) != nil {
				return ""
			}
		}
		if _, err := regexp.Compile("(?i)" + h); err != nil {
			return "host"
		}
	}
	return ""
}

// scopeGlobToRule converts one legacy full-URL glob ("https://*.example.com/*") into a component
// rule so the advanced table can be seeded from the glob list without losing scope. Anything that
// does not parse as a URL-shaped glob becomes a File regex over the whole URL.
func scopeGlobToRule(glob string) ScopeRule {
	g := strings.TrimSpace(glob)
	if g == "" {
		return ScopeRule{}
	}
	r := ScopeRule{Enabled: true}
	rest := g
	if i := strings.Index(rest, "://"); i > 0 {
		scheme := rest[:i]
		if strings.EqualFold(scheme, "http") || strings.EqualFold(scheme, "https") || strings.EqualFold(scheme, "*") {
			if strings.EqualFold(scheme, "*") {
				r.Protocol = ""
			} else {
				r.Protocol = strings.ToLower(scheme)
			}
			rest = rest[i+3:]
		}
	}
	host, path := rest, ""
	if i := strings.IndexAny(rest, "/?"); i >= 0 {
		host, path = rest[:i], rest[i:]
	}
	if i := strings.Index(host, "@"); i >= 0 {
		host = host[i+1:]
	}
	if i := strings.Index(host, ":"); i >= 0 {
		r.Port = regexp.QuoteMeta(host[i+1:])
		host = host[:i]
	}
	if host != "" {
		r.Host = globToRegex(host)
	}
	if path != "" {
		r.File = globToRegex(path)
	}
	return r
}

func globToRegex(g string) string {
	var b strings.Builder
	for i := 0; i < len(g); i++ {
		ch := g[i]
		switch ch {
		case '*':
			b.WriteString("[^/]*")
		case '?':
			b.WriteString("[^/]")
		default:
			b.WriteString(regexp.QuoteMeta(string(ch)))
		}
	}
	return b.String()
}

// R79 P33 — scopeFieldsChanged reports whether two settings differ in anything that decides scope.
// SaveSettings uses it to recompute the stored in_scope flag of every captured flow, because that
// flag used to be frozen at capture time: setting a scope later left every flow that is now out of
// scope still marked in scope, so Proxy history's "Show only in-scope items" showed them anyway.
func scopeFieldsChanged(a, b Settings) bool {
	ja, _ := json.Marshal([]any{a.ScopeAdvanced, a.ScopeInclude, a.ScopeExclude, a.ScopeIncludeRules, a.ScopeExcludeRules})
	jb, _ := json.Marshal([]any{b.ScopeAdvanced, b.ScopeInclude, b.ScopeExclude, b.ScopeIncludeRules, b.ScopeExcludeRules})
	return string(ja) != string(jb)
}

// ScopeAllowsURL is scopeAllows exposed for callers outside proxy.go (App.SaveSettings and tests).
func ScopeAllowsURL(s Settings, rawURL string) bool { return scopeAllows(s, rawURL) }
