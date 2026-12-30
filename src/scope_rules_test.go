package main

import (
	"net/url"
	"os"
	"path/filepath"
	"testing"
)

// R79 P23 — Burp's advanced scope control: component rules (Protocol / Host or IP range / Port /
// File) decide scope when "Use advanced scope control" is on; the glob lists still apply when off.
func TestScopeRuleMatches(t *testing.T) {
	cases := []struct {
		name string
		rule ScopeRule
		url  string
		want bool
	}{
		{"blank matches everything", ScopeRule{Enabled: true}, "https://a.test/x", true},
		{"protocol https vs http", ScopeRule{Protocol: "https"}, "http://a.test/", false},
		{"protocol https", ScopeRule{Protocol: "https"}, "https://a.test/", true},
		{"host regex", ScopeRule{Host: `.*\.example\.com`}, "https://api.example.com/v1", true},
		{"host regex miss", ScopeRule{Host: `.*\.example\.com`}, "https://example.org/v1", false},
		{"host exact escaped", ScopeRule{Host: `api\.test`}, "https://api.test/", true},
		{"cidr in", ScopeRule{Host: "10.0.0.0/24"}, "http://10.0.0.7/", true},
		{"cidr out", ScopeRule{Host: "10.0.0.0/24"}, "http://10.0.1.7/", false},
		{"ip range in", ScopeRule{Host: "10.0.0.5-10.0.0.9"}, "http://10.0.0.7:8080/", true},
		{"ip range out", ScopeRule{Host: "10.0.0.5-10.0.0.9"}, "http://10.0.0.10/", false},
		{"port regex", ScopeRule{Port: "8080"}, "http://a.test:8080/", true},
		{"port default https 443", ScopeRule{Port: "443"}, "https://a.test/", true},
		{"port miss", ScopeRule{Port: "8080"}, "http://a.test/", false},
		{"file regex path", ScopeRule{File: "^/api/"}, "https://a.test/api/v1", true},
		{"file regex with query", ScopeRule{File: "admin"}, "https://a.test/x?y=admin", true},
		{"file regex miss", ScopeRule{File: "^/api/"}, "https://a.test/static/x", false},
		{"combined", ScopeRule{Protocol: "https", Host: `.*\.test`, Port: "443", File: "^/api/"}, "https://x.test/api/a", true},
		{"combined miss on file", ScopeRule{Protocol: "https", Host: `.*\.test`, Port: "443", File: "^/api/"}, "https://x.test/other", false},
	}
	for _, c := range cases {
		u, err := url.Parse(c.url)
		if err != nil {
			t.Fatalf("%s: bad url: %v", c.name, err)
		}
		if got := c.rule.matches(u); got != c.want {
			t.Errorf("%s: matches(%s) = %v, want %v", c.name, c.url, got, c.want)
		}
	}
}

func TestScopeAllowsAdvancedRules(t *testing.T) {
	s := defaultSettings()
	s.ScopeAdvanced = true
	s.ScopeIncludeRules = []ScopeRule{{Enabled: true, Protocol: "https", Host: `.*\.example\.com`}}
	s.ScopeExcludeRules = []ScopeRule{{Enabled: true, File: "^/logout"}}

	if !scopeAllows(s, "https://api.example.com/x") {
		t.Fatal("in-scope URL should be allowed by the include rule")
	}
	if scopeAllows(s, "http://api.example.com/x") {
		t.Fatal("http URL must not match a Protocol=HTTPS rule")
	}
	if scopeAllows(s, "https://other.test/x") {
		t.Fatal("host outside the include rule must be out of scope")
	}
	if scopeAllows(s, "https://api.example.com/logout") {
		t.Fatal("exclude rule must win over the include rule")
	}

	// disabled rows are ignored: with only a disabled include rule the glob lists stay in charge
	s.ScopeIncludeRules[0].Enabled = false
	s.ScopeExcludeRules = []ScopeRule{}
	s.ScopeInclude = []string{"https://*.example.com/*"}
	if !scopeAllows(s, "https://api.example.com/x") {
		t.Fatal("disabled rules must fall back to the glob list (which allows this URL)")
	}
	s.ScopeInclude = []string{"https://*.only.test/*"}
	if scopeAllows(s, "https://api.example.com/x") {
		t.Fatal("with advanced rules disabled the glob list decides and excludes this URL")
	}

	// advanced off → the rules are ignored entirely
	s.ScopeAdvanced = false
	s.ScopeIncludeRules = []ScopeRule{{Enabled: true, Host: `.*\.example\.com`}}
	if scopeAllows(s, "https://api.example.com/x") {
		t.Fatal("glob list decides when Use advanced scope control is off")
	}
	s.ScopeInclude = []string{"https://*.example.com/*"}
	if !scopeAllows(s, "https://api.example.com/x") {
		t.Fatal("glob list decides when Use advanced scope control is off")
	}
}

func TestScopeGlobToRule(t *testing.T) {
	r := scopeGlobToRule("https://*.example.com/*")
	if r.Protocol != "https" || r.Host != `[^/]*\.example\.com` || r.File != "/[^/]*" {
		t.Fatalf("glob conversion wrong: %+v", r)
	}
	if u, _ := url.Parse("https://api.example.com/a/b"); !r.matches(u) {
		t.Fatal("converted rule should match the glob's URL")
	}
	if u, _ := url.Parse("http://api.example.com/a"); r.matches(u) {
		t.Fatal("converted rule must keep the scheme")
	}
	r2 := scopeGlobToRule("https://api.test:8443/v1/*")
	if r2.Port != "8443" || r2.Host != `api\.test` || r2.File != `/v1/[^/]*` {
		t.Fatalf("port/glob conversion wrong: %+v", r2)
	}
}

func TestScopeGlobSeedsAndLoadScopeRules(t *testing.T) {
	a := agentTestApp(t)
	s := a.GetSettings()
	s.ScopeInclude = []string{"https://*.example.com/*"}
	s.ScopeExclude = []string{"https://*.example.com/logout*"}
	if _, err := a.SaveSettings(s); err != nil {
		t.Fatal(err)
	}
	seed := a.ScopeGlobSeeds()
	if len(seed.Include) != 1 || seed.Include[0].Host != `[^/]*\.example\.com` || seed.Include[0].Protocol != "https" {
		t.Fatalf("include seed wrong: %+v", seed.Include)
	}
	if len(seed.Exclude) != 1 || seed.Exclude[0].File == "" {
		t.Fatalf("exclude seed wrong: %+v", seed.Exclude)
	}

	dir := t.TempDir()
	path := filepath.Join(dir, "scope.txt")
	content := "# scope rules\nhttps://api.example.com/v1/\nhttp\t10.0.0.0/24\t\t\n\thosts?\t80\text\nbad line\n"
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	res, err := a.LoadScopeRules(path)
	if err != nil {
		t.Fatalf("LoadScopeRules: %v", err)
	}
	if len(res.Rules) != 3 {
		t.Fatalf("expected 3 rules (comment, blank and the bad line skipped), got %d: %+v", len(res.Rules), res.Rules)
	}
	if res.Rules[0].Protocol != "https" || res.Rules[0].Host != `api\.example\.com` || res.Rules[0].File == "" {
		t.Fatalf("URL rule wrong: %+v", res.Rules[0])
	}
	if res.Rules[1].Protocol != "http" || res.Rules[1].Host != "10.0.0.0/24" {
		t.Fatalf("tab rule wrong: %+v", res.Rules[1])
	}
	if res.Rules[2].Host != "hosts?" || res.Rules[2].Port != "80" || res.Rules[2].File != "ext" {
		t.Fatalf("tab rule 2 wrong: %+v", res.Rules[2])
	}
	if _, err := a.LoadScopeRules(""); err == nil {
		t.Fatal("empty path should error")
	}
	// settings save round-trips the advanced fields
	s = a.GetSettings()
	s.ScopeAdvanced = true
	s.ScopeIncludeRules = []ScopeRule{{Enabled: true, Protocol: "https", Host: `.*\.test`}}
	s.ScopeExcludeRules = []ScopeRule{{Enabled: false, File: "^/x"}}
	got, err := a.SaveSettings(s)
	if err != nil {
		t.Fatal(err)
	}
	if !got.ScopeAdvanced || len(got.ScopeIncludeRules) != 1 || got.ScopeIncludeRules[0].Host != `.*\.test` || len(got.ScopeExcludeRules) != 1 || got.ScopeExcludeRules[0].Enabled {
		t.Fatalf("advanced scope fields did not persist: %+v", got)
	}
}
