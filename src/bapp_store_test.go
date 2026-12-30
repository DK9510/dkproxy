package main

import (
	"strings"
	"testing"

	"github.com/dop251/goja"
)

// R79 P62 — the BApp Store ports (bapp/*.js). Every port is a real Extender-API extension; these
// tests prove the header metadata, that the file compiles and registers the hooks it declares, and
// — per port — that a fixture response produces (or does not produce) the right issues.

// bappTestFlow builds a captured flow for a port test.
func bappTestFlow(scheme, host, path, mime, reqBody, respBody string, reqHeaders, respHeaders []Header) Flow {
	u := scheme + "://" + host + path
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: scheme, Host: host, Port: 443, Method: "GET",
		Path: path, Status: 200, Mime: mime, URL: u, HasResponse: true}
	if scheme == "http" {
		f.Port = 80
	}
	rh := append([]Header{{Name: "Host", Value: host}}, reqHeaders...)
	f.Request = messageFromBytes(rh, []byte(reqBody))
	sh := append([]Header{{Name: "Content-Type", Value: mime}}, respHeaders...)
	f.Response = messageFromBytes(sh, []byte(respBody))
	return f
}

// installBappPort copies one embedded port into a throwaway store, loads the runtime and runs a
// passive scan over the given flows. It fails the test when the port does not load.
func installBappPort(t *testing.T, id string, flows ...Flow) ([]Issue, ExtensionLoaded) {
	t.Helper()
	meta, ok := bappPortByID(id)
	if !ok {
		t.Fatalf("no bapp port %q in the catalogue", id)
	}
	store := testStore(t)
	rt := NewExtRuntime(store)
	body, err := bappPortFS.ReadFile(bappPortDir + "/" + meta.File)
	if err != nil {
		t.Fatal(err)
	}
	it := ExtensionItem{Name: meta.Name, Kind: "script", Language: "javascript", Description: meta.Description, Body: string(body), Enabled: true}
	if err := store.InsertExtension(&it); err != nil {
		t.Fatal(err)
	}
	rt.Reload()
	loaded := rt.Loaded()
	if len(loaded) != 1 {
		t.Fatalf("%s: expected one loaded extension, got %d", id, len(loaded))
	}
	if loaded[0].LoadError != "" {
		t.Fatalf("%s: load error: %s", id, loaded[0].LoadError)
	}
	for i := range flows {
		if err := store.InsertFlow(&flows[i]); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := scanPassive(store, flows, "bapp "+id, rt); err != nil {
		t.Fatal(err)
	}
	all, _, err := store.ListIssues(IssueFilter{})
	if err != nil {
		t.Fatal(err)
	}
	// the passive scan also runs dkproxy's built-in checks; only the extension's own issues belong
	// to this assertion (checkId "ext-<slug>", kind "extension")
	issues := []Issue{}
	for _, is := range all {
		if is.Kind == "extension" || strings.HasPrefix(is.CheckID, "ext-") {
			issues = append(issues, is)
		}
	}
	loaded = rt.Loaded()
	if len(loaded[0].Errors) > 0 {
		t.Fatalf("%s: hook errors: %v", id, loaded[0].Errors)
	}
	return issues, loaded[0]
}

func findIssue(issues []Issue, titleContains string) *Issue {
	for i := range issues {
		if strings.Contains(issues[i].Title, titleContains) {
			return &issues[i]
		}
	}
	return nil
}

func requireIssue(t *testing.T, issues []Issue, titleContains, evidenceContains string) *Issue {
	t.Helper()
	is := findIssue(issues, titleContains)
	if is == nil {
		titles := []string{}
		for _, x := range issues {
			titles = append(titles, x.Title)
		}
		t.Fatalf("no issue matching %q; got %v", titleContains, titles)
	}
	if evidenceContains != "" && !strings.Contains(is.Evidence, evidenceContains) {
		t.Fatalf("issue %q evidence missing %q:\n%s", is.Title, evidenceContains, is.Evidence)
	}
	return is
}

// ---------------------------------------------------------------- catalogue + load

func TestBappPortHeaders(t *testing.T) {
	metas := bappPortMetas()
	if len(metas) < 11 {
		t.Fatalf("expected the BApp ports in the embed dir, got %d", len(metas))
	}
	seen := map[string]bool{}
	for _, m := range metas {
		if m.ID == "" || m.Name == "" || m.Description == "" || m.Author == "" || m.Version == "" {
			t.Errorf("%s: incomplete header: %+v", m.File, m)
		}
		if m.Source == "" {
			t.Errorf("%s: header needs //@source (the upstream repo it was ported from)", m.File)
		}
		if m.Hooks == "" {
			t.Errorf("%s: header needs //@hooks (what the port registers)", m.File)
		}
		if seen[m.ID] {
			t.Errorf("duplicate store id %q", m.ID)
		}
		seen[m.ID] = true
		if !strings.HasPrefix(m.ID, "bapp-") {
			t.Errorf("%s: store id %q should start with bapp-", m.File, m.ID)
		}
	}
}

func TestBappPortsCompileAndRegisterDeclaredHooks(t *testing.T) {
	for _, m := range bappPortMetas() {
		body, err := bappPortFS.ReadFile(bappPortDir + "/" + m.File)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := goja.Compile(m.Name, string(body), true); err != nil {
			t.Errorf("%s: does not compile: %v", m.File, err)
			continue
		}
		store := testStore(t)
		rt := NewExtRuntime(store)
		it := ExtensionItem{Name: m.Name, Kind: "script", Language: "javascript", Body: string(body), Enabled: true}
		if err := store.InsertExtension(&it); err != nil {
			t.Fatal(err)
		}
		rt.Reload()
		loaded := rt.Loaded()
		if len(loaded) != 1 || loaded[0].LoadError != "" {
			t.Fatalf("%s: load failed: %+v", m.File, loaded)
		}
		got := map[string]bool{}
		for _, h := range loaded[0].Hooks {
			got[h] = true
		}
		for _, want := range strings.Split(m.Hooks, ",") {
			want = strings.TrimSpace(want)
			if want != "" && !got[want] {
				t.Errorf("%s: header declares %q but the loaded extension registered %v", m.File, want, loaded[0].Hooks)
			}
		}
		if len(loaded[0].Hooks) == 0 {
			t.Errorf("%s: registered no hooks", m.File)
		}
	}
}

func TestBappPortsAreInTheStoreCatalogue(t *testing.T) {
	cat := extensionStoreCatalog()
	byID := map[string]ExtensionStoreItem{}
	for _, it := range cat {
		byID[it.ID] = it
	}
	for _, m := range bappPortMetas() {
		it, ok := byID[m.ID]
		if !ok {
			t.Fatalf("store catalogue is missing %s", m.ID)
		}
		if it.Kind != "script" || it.Language != "javascript" {
			t.Errorf("%s: store entry should be a javascript script, got %s/%s", m.ID, it.Kind, it.Language)
		}
		if !strings.HasPrefix(it.Body, "//@id: ") {
			t.Errorf("%s: store body should be the .js file verbatim", m.ID)
		}
		if it.Name != m.Name {
			t.Errorf("%s: store name %q != header name %q", m.ID, it.Name, m.Name)
		}
	}
	if len(cat) < len(bappPortMetas())+8 {
		t.Fatalf("catalogue lost the built-in templates: %d entries", len(cat))
	}
}

// ---------------------------------------------------------------- JS Miner

const jsMinerFixture = `(function(){
  var apiKey = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
  fetch('https://api.example.test/.get("/api/v1/orders")');
  $.post('/api/v1/login', {});
  var store = "https://shop-assets.s3.amazonaws.com/v2/app.js";
  var cdn = "https://cdn1.example.test/lib.js";
  //# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIndlYi9hcHAuanMiLCJ3ZWIvdXRpbC5qcyJdLCJmaWxlIjoiYXBwLmpzIn0=
})();
var m = "/node_modules/lodash/index.js";`

func TestBappJsMiner(t *testing.T) {
	f := bappTestFlow("https", "example.test", "/static/app.js", "application/javascript", "",
		jsMinerFixture, nil, nil)
	issues, loaded := installBappPort(t, "bapp-js-miner", f)
	if loaded.Calls["scanCheck"] != 1 {
		t.Fatalf("scanCheck should run once, got %v", loaded.Calls)
	}
	requireIssue(t, issues, "[JS Miner] API Endpoints (GET)", "/api/v1/orders")
	requireIssue(t, issues, "[JS Miner] API Endpoints (POST)", "/api/v1/login")
	// upstream's CLOUD_URLS_REGEX is ([\w]+[.]){1,10}<host> and \w excludes "-", so the match starts
	// after the hyphen — kept as upstream behaves
	requireIssue(t, issues, "[JS Miner] Cloud Resources", "assets.s3.amazonaws.com")
	requireIssue(t, issues, "[JS Miner] Secrets / Credentials", "apiKey")
	requireIssue(t, issues, "[JS Miner] Subdomains", "cdn1.example.test")
	requireIssue(t, issues, "[JS Miner] Inline Source Maps", "web/app.js")
	requireIssue(t, issues, "[JS Miner] Dependencies", "lodash (from /node_modules/ path)")
	sec := requireIssue(t, issues, "[JS Miner] Secrets / Credentials", "")
	if sec.Severity != "medium" {
		t.Errorf("high-entropy secrets issue should be medium, got %q", sec.Severity)
	}
}

func TestBappJsMinerIgnoresNonJSResponses(t *testing.T) {
	f := bappTestFlow("https", "example.test", "/index.html", "text/html", "",
		`<html><script src="/static/app.js"></script><a href="https://cdn1.example.test/x">x</a></html>`,
		nil, nil)
	issues, _ := installBappPort(t, "bapp-js-miner", f)
	if len(issues) != 0 {
		t.Fatalf("an HTML response should not be scanned by JS Miner: %+v", issues)
	}
}

// ---------------------------------------------------------------- generated ports

func TestBappSensitiveDiscoverer(t *testing.T) {
	body := `{"aws_access_key":"AKIAIOSFODNN7EXAMPLE","note":"hello"}`
	f := bappTestFlow("https", "app.example.test", "/api/creds", "application/json", "", body, nil, nil)
	issues, _ := installBappPort(t, "bapp-sensitive-discoverer", f)
	is := requireIssue(t, issues, "Sensitive data: AWS Access Key ID", "AKIAIOSFODNN7EXAMPLE")
	if is.Severity != "medium" {
		t.Errorf("token pack rules should be medium, got %q", is.Severity)
	}
}

func TestBappErrorMessages(t *testing.T) {
	body := `<html><body>HTTP Status 500 - java.lang.NullPointerException<br>at com.example.Foo.bar(Foo.java:42)</body></html>`
	f := bappTestFlow("https", "app.example.test", "/boom", "text/html", "", body, nil, nil)
	issues, _ := installBappPort(t, "bapp-error-message-checks", f)
	is := requireIssue(t, issues, "Detailed Error Messages Revealed", ".java:42")
	if is.Kind != "extension" {
		t.Errorf("issue should be an extension issue: %+v", is)
	}
}

func TestBappSoftwareVersionReporter(t *testing.T) {
	f := bappTestFlow("https", "app.example.test", "/", "text/html", "", "<html>ok</html>",
		nil, []Header{{Name: "Server", Value: "Apache/2.4.49 (Unix)"}})
	issues, _ := installBappPort(t, "bapp-software-version-reporter", f)
	requireIssue(t, issues, "Software Version Numbers Revealed", "Apache 2.4.49")
}

func TestBappHighlighterExtractor(t *testing.T) {
	body := `{"swagger":"2.0","info":{"title":"demo"}}`
	f := bappTestFlow("https", "app.example.test", "/v2/api-docs", "application/json", "", body, nil, nil)
	issues, _ := installBappPort(t, "bapp-highlighter-extractor", f)
	requireIssue(t, issues, "Swagger UI", "Fingerprint")
}

func TestBappRetireJs(t *testing.T) {
	body := "/*! jQuery v1.12.4 | (c) jQuery Foundation | jquery.org/license */\n!function(a,b){}(window);"
	f := bappTestFlow("https", "app.example.test", "/static/js/jquery-1.12.4.min.js", "application/javascript", "", body, nil, nil)
	issues, _ := installBappPort(t, "bapp-retire-js", f)
	is := requireIssue(t, issues, "Retire.js: jquery 1.12.4", "CVE-")
	if is.Severity == "info" {
		t.Errorf("a vulnerable jquery should not be info-only: %+v", is)
	}
}

func TestBappRetireJsCleanVersion(t *testing.T) {
	body := "/*! jQuery v3.7.1 | (c) OpenJS Foundation */"
	f := bappTestFlow("https", "app.example.test", "/static/js/jquery-3.7.1.min.js", "application/javascript", "", body, nil, nil)
	issues, _ := installBappPort(t, "bapp-retire-js", f)
	if len(issues) != 0 {
		t.Fatalf("jquery 3.7.1 has no advisory in the repository, got %+v", issues)
	}
}

// ---------------------------------------------------------------- hand-written ports

// a real HS256 token: {"alg":"HS256","typ":"JWT"} . {"sub":"42","exp":1900000000} . sig
const jwtHs256 = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI0MiIsImV4cCI6MTkwMDAwMDAwMH0.abc123sig"
const jwtNone = "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiI0MiIsImV4cCI6MTkwMDAwMDAwMH0."

func TestBappJsonWebTokens(t *testing.T) {
	f := bappTestFlow("https", "api.example.test", "/me", "application/json", "", "{}",
		[]Header{{Name: "Authorization", Value: "Bearer " + jwtHs256}}, nil)
	issues, _ := installBappPort(t, "bapp-json-web-tokens", f)
	is := requireIssue(t, issues, "JSON Web Tokens: JWT in header authorization", "alg HS256")
	if !strings.Contains(is.Evidence, "sub=42") {
		t.Errorf("decoded claims missing from evidence: %s", is.Evidence)
	}
}

func TestBappJwtEditorNone(t *testing.T) {
	f := bappTestFlow("https", "api.example.test", "/me", "application/json", "", "{}",
		[]Header{{Name: "Authorization", Value: "Bearer " + jwtNone}}, nil)
	issues, _ := installBappPort(t, "bapp-jwt-editor", f)
	is := requireIssue(t, issues, "JWT Editor: unsigned token (alg none)", "alg: none")
	if is.Severity != "high" {
		t.Errorf("alg=none should be high, got %q", is.Severity)
	}
}

func TestBappJsLinkFinder(t *testing.T) {
	body := `var a = "/api/v1/login"; var b = "https://cdn.example.test/static/app.js"; var c = "config.json";`
	f := bappTestFlow("https", "app.example.test", "/static/app.js", "application/javascript", "", body, nil, nil)
	issues, _ := installBappPort(t, "bapp-js-link-finder", f)
	requireIssue(t, issues, "Linkfinder Analysed JS files", "/api/v1/login")
}

func TestBappJsLinkFinderSkipsJquery(t *testing.T) {
	f := bappTestFlow("https", "app.example.test", "/static/jquery-3.7.1.min.js", "application/javascript", "",
		`var a = "/api/v1/login";`, nil, nil)
	issues, _ := installBappPort(t, "bapp-js-link-finder", f)
	if len(issues) != 0 {
		t.Fatalf("jquery URLs are on the upstream exclusion list: %+v", issues)
	}
}

func TestBappHackvertorConvertsOnRequest(t *testing.T) {
	meta, ok := bappPortByID("bapp-hackvertor")
	if !ok {
		t.Fatal("no bapp-hackvertor port")
	}
	store := testStore(t)
	rt := NewExtRuntime(store)
	body, err := bappPortFS.ReadFile(bappPortDir + "/" + meta.File)
	if err != nil {
		t.Fatal(err)
	}
	it := ExtensionItem{Name: meta.Name, Kind: "script", Language: "javascript", Body: string(body), Enabled: true}
	if err := store.InsertExtension(&it); err != nil {
		t.Fatal(err)
	}
	rt.Reload()
	if le := rt.Loaded(); len(le) != 1 || le[0].LoadError != "" {
		t.Fatalf("load failed: %+v", le)
	}
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "https", Host: "app.example.test", Port: 443,
		Method: "POST", Path: "/api/login", URL: "https://app.example.test/api/login"}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: "app.example.test"}, {Name: "Content-Type", Value: "application/json"}},
		[]byte(`{"u":"<@base64>hello</@base64>","n":"<@rotN(13)>uryyb</@rotN>","x":"<@substring(1,4)>abcdef</@substring>"}`))
	changed := rt.OnRequest(&f)
	if changed != 1 {
		t.Fatalf("expected one extension to rewrite the request, got %d", changed)
	}
	got := f.Request.BodyText
	wantParts := []string{`"aGVsbG8="`, `"hello"`, `"bcd"`}
	for _, w := range wantParts {
		if !strings.Contains(got, w) {
			t.Errorf("body after conversion missing %s: %s", w, got)
		}
	}
	if !f.Edited {
		t.Error("flow should be marked Edited")
	}
	// an unsupported tag must leave the body exactly as it was
	f2 := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "https", Host: "app.example.test", Port: 443,
		Method: "POST", Path: "/api/login", URL: "https://app.example.test/api/login"}
	raw := `{"h":"<@md5>abc</@md5>"}`
	f2.Request = messageFromBytes([]Header{{Name: "Host", Value: "app.example.test"}}, []byte(raw))
	if n := rt.OnRequest(&f2); n != 0 || f2.Request.BodyText != raw {
		t.Fatalf("an unported tag must leave the body untouched (changed=%d body=%q)", n, f2.Request.BodyText)
	}
}

func TestBappCsrfScanner(t *testing.T) {
	html := `<html><body>
<form method="post" action="/account/email">
  <input name="email" value="a@b.test"><input type="submit">
</form>
<form method="post" action="/account/password">
  <input name="password"><input name="csrf_token" value="0123456789abcdef0123">
</form></body></html>`
	f := bappTestFlow("https", "app.example.test", "/account", "text/html", "", html, nil, nil)
	issues, _ := installBappPort(t, "bapp-csrf-scanner", f)
	requireIssue(t, issues, "Form does not contain an anti-CSRF token", "/account/email")
	requireIssue(t, issues, "Anti-CSRF token detected in form", "/account/password")
}
