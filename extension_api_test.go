package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// R79 P25 — the Extender APIs. A JavaScript library entry of kind "script" gets initialize(api)
// and real onRequest / onResponse / scanCheck / uiTab hooks.

const testExtBody = `
api.log("loaded " + api.version);
api.onRequest(function (request) {
  var h = {};
  Object.keys(request.headers || {}).forEach(function (k) { h[k] = request.headers[k]; });
  h["x-dkproxy-ext"] = "test-ext";
  return { headers: h };
});
api.onResponse(function (request, response) {
  if (response.status >= 500) {
    api.issue("Test extension: server error", "medium", "status " + response.status + " on " + request.path);
  }
});
api.scanCheck(function (request, response) {
  if (String(response.headers["server"] || "").indexOf("Apache/2.2") === 0) {
    api.issue("Test extension: old Apache", "low", "server " + response.headers["server"]);
  }
});
api.uiTab("My tab", function () { return "<b id=\"ext-demo\">hello from the hook</b>"; });
`

// testStore makes a throwaway project store.
func testStore(t *testing.T) *Store {
	t.Helper()
	store, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	return store
}

func saveTestScript(t *testing.T, store *Store, name, body string, enabled bool) ExtensionItem {
	t.Helper()
	it := ExtensionItem{Name: name, Kind: "script", Language: "javascript", Body: body, Enabled: enabled}
	if err := store.InsertExtension(&it); err != nil {
		t.Fatal(err)
	}
	return it
}

func TestExtensionRuntimeLoadsAndRegistersHooks(t *testing.T) {
	store := testStore(t)
	rt := NewExtRuntime(store)
	it := saveTestScript(t, store, "Test ext", testExtBody, true)
	rt.Reload()
	loaded := rt.Loaded()
	if len(loaded) != 1 {
		t.Fatalf("expected 1 loaded extension, got %d (%+v)", len(loaded), loaded)
	}
	ex := loaded[0]
	if ex.ID != it.ID || ex.LoadError != "" {
		t.Fatalf("load wrong: %+v", ex)
	}
	for _, want := range []string{"onRequest", "onResponse", "scanCheck", "uiTab"} {
		found := false
		for _, h := range ex.Hooks {
			if h == want {
				found = true
			}
		}
		if !found {
			t.Fatalf("hook %q missing from %v", want, ex.Hooks)
		}
	}
	if len(ex.Output) == 0 || !strings.HasPrefix(ex.Output[0], "loaded dkproxy/") {
		t.Fatalf("api.log output missing: %v", ex.Output)
	}
	tabs := rt.Tabs()
	if len(tabs) != 1 || tabs[0].Title != "My tab" || !strings.Contains(tabs[0].HTML, "hello from the hook") || tabs[0].Extension != "Test ext" {
		t.Fatalf("uiTab wrong: %+v", tabs)
	}
	st := rt.HookStatuses()
	for _, h := range []string{"onRequest", "onResponse", "scanCheck", "uiTab"} {
		if !strings.HasPrefix(st[h], "available") || !strings.Contains(st[h], "1 registered") {
			t.Fatalf("hook status %q wrong: %q", h, st[h])
		}
	}
	if !rt.HasHooks() {
		t.Fatal("runtime should report active hooks")
	}

	// disabling the entry stops the hooks
	if err := store.SetExtensionEnabled(it.ID, false); err != nil {
		t.Fatal(err)
	}
	rt.Reload()
	if rt.HasHooks() || len(rt.Loaded()) != 0 {
		t.Fatalf("disabled extension must not load: %+v", rt.Loaded())
	}
}

func TestExtensionOnRequestRewritesProxyRequest(t *testing.T) {
	var sawExtHeader, sawHost string
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sawExtHeader = r.Header.Get("X-Dkproxy-Ext")
		sawHost = r.Host
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprint(w, "ok")
	}))
	defer origin.Close()
	host, port := pmTestOriginPort(t, origin.URL)

	eng, store, _ := testEngine(t, defaultSettings())
	rt := NewExtRuntime(store)
	saveTestScript(t, store, "Test ext", testExtBody, true)
	rt.Reload()
	eng.SetExtensions(rt)

	flow, status, _, _, _, _ := eng.forward(&proxyRequest{Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/hello?x=1",
		Headers: []Header{{Name: "Host", Value: fmt.Sprintf("%s:%d", host, port)}}})
	if status != 200 {
		t.Fatalf("proxy forward failed: %d %s", status, flow.Error)
	}
	if sawExtHeader != "test-ext" {
		t.Fatalf("the onRequest hook did not reach the wire: origin saw X-Dkproxy-Ext=%q", sawExtHeader)
	}
	if !flow.Edited {
		t.Fatalf("a rewritten request must be marked Edited")
	}
	if !strings.Contains(strings.ToLower(headersToString(flow.Request.Headers)), "x-dkproxy-ext") {
		t.Fatalf("stored flow should carry the header the hook added: %v", flow.Request.Headers)
	}
	_ = sawHost
	calls := rt.Loaded()[0].Calls
	if calls["onRequest"] != 1 || calls["onRequest.changed"] != 1 {
		t.Fatalf("hook call counters wrong: %v", calls)
	}
}

func headersToString(hs []Header) string {
	parts := make([]string, 0, len(hs))
	for _, h := range hs {
		parts = append(parts, h.Name+": "+h.Value)
	}
	return strings.Join(parts, "\r\n")
}

func TestExtensionOnResponseReportsIssuesOnce(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		fmt.Fprint(w, "boom")
	}))
	defer origin.Close()
	host, port := pmTestOriginPort(t, origin.URL)

	eng, store, _ := testEngine(t, defaultSettings())
	rt := NewExtRuntime(store)
	saveTestScript(t, store, "Test ext", testExtBody, true)
	rt.Reload()
	eng.SetExtensions(rt)

	for i := 0; i < 2; i++ {
		flow, status, _, _, _, _ := eng.forward(&proxyRequest{Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/boom",
			Headers: []Header{{Name: "Host", Value: fmt.Sprintf("%s:%d", host, port)}}})
		if status != 500 {
			t.Fatalf("expected the origin's 500, got %d (%s)", status, flow.Error)
		}
	}
	issues, _, err := store.ListIssues(IssueFilter{})
	if err != nil {
		t.Fatal(err)
	}
	found := 0
	for _, is := range issues {
		if is.Title == "Test extension: server error" {
			found++
			if is.Severity != "medium" || is.Kind != "extension" || is.Family != "Test ext" || !strings.HasPrefix(is.CheckID, "ext-") {
				t.Fatalf("issue shape wrong: %+v", is)
			}
			if !strings.Contains(is.Evidence, "status 500") {
				t.Fatalf("issue evidence wrong: %q", is.Evidence)
			}
			if is.URL == "" || is.FlowID == 0 {
				t.Fatalf("issue not tied to the flow: %+v", is)
			}
		}
	}
	if found != 1 {
		t.Fatalf("the issue must be reported once (fingerprint deduped), got %d", found)
	}
	calls := rt.Loaded()[0].Calls
	if calls["onResponse"] != 2 {
		t.Fatalf("onResponse should run for both flows: %v", calls)
	}
}

func TestExtensionScanCheckInsidePassiveScan(t *testing.T) {
	store := testStore(t)
	rt := NewExtRuntime(store)
	saveTestScript(t, store, "Test ext", testExtBody, true)
	rt.Reload()

	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: "apache.test", Port: 80, Method: "GET", Path: "/", Status: 200, URL: "http://apache.test/"}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: "apache.test"}}, nil)
	f.Response = messageFromBytes([]Header{{Name: "Server", Value: "Apache/2.2.15 (Unix)"}, {Name: "Content-Type", Value: "text/html"}}, []byte("<html>hi</html>"))
	f.HasResponse = true
	if err := store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	out, err := scanPassive(store, []Flow{f}, "extension scanCheck", rt)
	if err != nil {
		t.Fatal(err)
	}
	if out.NewIssues == 0 {
		t.Fatalf("scanCheck hook reported nothing: %+v", out)
	}
	issues, _, err := store.ListIssues(IssueFilter{})
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, is := range issues {
		if is.Title == "Test extension: old Apache" && is.Severity == "low" && strings.Contains(is.Evidence, "Apache/2.2.15") {
			found = true
		}
	}
	if !found {
		t.Fatalf("scanCheck issue missing: %+v", issues)
	}
	if rt.Loaded()[0].Calls["scanCheck"] != 1 {
		t.Fatalf("scanCheck should have run once: %v", rt.Loaded()[0].Calls)
	}
	// without the runtime the same scan finds nothing from the extension
	rt2 := NewExtRuntime(store)
	out2, err := scanPassive(store, []Flow{f}, "no runtime", rt2)
	if err != nil {
		t.Fatal(err)
	}
	if out2.NewIssues != 0 {
		t.Fatalf("no extension runtime → no extension issues, got %d", out2.NewIssues)
	}
}

func TestExtensionErrorsAreIsolated(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "still works")
	}))
	defer origin.Close()
	host, port := pmTestOriginPort(t, origin.URL)

	eng, store, _ := testEngine(t, defaultSettings())
	rt := NewExtRuntime(store)
	rt.caps.TimeoutMs = 150 // keep the runaway test fast
	// one extension throws, one spins forever
	saveTestScript(t, store, "Throwing ext", `api.onRequest(function () { throw new Error("boom"); });`, true)
	saveTestScript(t, store, "Looping ext", `api.onRequest(function () { while (true) {} });`, true)
	rt.Reload()
	eng.SetExtensions(rt)

	start := time.Now()
	flow, status, _, body, _, _ := eng.forward(&proxyRequest{Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/ok",
		Headers: []Header{{Name: "Host", Value: fmt.Sprintf("%s:%d", host, port)}}})
	if status != 200 || !strings.Contains(string(body), "still works") {
		t.Fatalf("a broken extension must not break the proxy: %d %s %q", status, flow.Error, string(body))
	}
	if time.Since(start) > 5*time.Second {
		t.Fatalf("the runaway hook was not interrupted in time: %s", time.Since(start))
	}
	loaded := rt.Loaded()
	if len(loaded) != 2 {
		t.Fatalf("both extensions should be loaded: %+v", loaded)
	}
	errs := 0
	for _, ex := range loaded {
		errs += len(ex.Errors)
	}
	if errs == 0 {
		t.Fatalf("hook failures must be recorded: %+v", loaded)
	}
	sawTimeout := false
	for _, ex := range loaded {
		for _, msg := range ex.Errors {
			if strings.Contains(msg, "timed out") {
				sawTimeout = true
			}
		}
	}
	if !sawTimeout {
		t.Fatalf("the runaway hook should be recorded as timed out: %+v", loaded)
	}
}

func TestExtensionSnapshotAndSyntaxValidation(t *testing.T) {
	eng, store, ca := testEngine(t, defaultSettings())
	a := &App{store: store, engine: eng, ca: ca}
	a.ext = NewExtRuntime(store)
	eng.SetExtensions(a.ext)

	// a syntax error is refused at save time (kind script + javascript)
	st := a.SaveExtension(ExtensionItem{Name: "Broken", Kind: "script", Language: "javascript", Body: "function ("})
	if st.Error == "" || !strings.Contains(st.Error, "extension script") {
		t.Fatalf("a broken JS extension must be refused at save time: %+v", st.Error)
	}
	st = a.SaveExtension(ExtensionItem{Name: "Test ext", Kind: "script", Language: "javascript", Body: testExtBody})
	if st.Error != "" {
		t.Fatalf("saving a valid extension failed: %s", st.Error)
	}
	if len(st.Loaded) != 1 || st.Loaded[0].Name != "Test ext" {
		t.Fatalf("snapshot should carry the loaded extension: %+v", st.Loaded)
	}
	if len(st.Tabs) != 1 || st.Tabs[0].Title != "My tab" {
		t.Fatalf("snapshot should carry the uiTab: %+v", st.Tabs)
	}
	for _, h := range st.Hooks {
		if h.Status == "planned" {
			t.Fatalf("hook %q still claims to be planned", h.Name)
		}
		if h.Name == "onRequest" && !strings.Contains(h.Status, "available") {
			t.Fatalf("onRequest status wrong: %q", h.Status)
		}
	}
	if len(a.ExtensionTabs()) != 1 {
		t.Fatalf("ExtensionTabs() binding empty")
	}
	// reload keeps working after a delete
	st = a.DeleteExtension(st.Loaded[0].ID)
	if len(st.Loaded) != 0 {
		t.Fatalf("deleted extension should be unloaded: %+v", st.Loaded)
	}
}
