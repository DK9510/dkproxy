package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// R79 P63 — the second-tier Extender APIs: api.sendRequest (outbound HTTP through the engine, recorded
// as Logger traffic with source "extension"), api.history / api.flow, api.editorTab (message-editor
// tabs), api.contextMenu (flow row context-menu items) and api.getSetting / setSetting.

func TestExtensionSendRequestGoesThroughTheEngine(t *testing.T) {
	var sawPath, sawHdr string
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sawPath = r.URL.Path
		sawHdr = r.Header.Get("X-Probe")
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"ok":true}`)
	}))
	defer origin.Close()
	host, port := pmTestOriginPort(t, origin.URL)

	eng, store, _ := testEngine(t, defaultSettings())
	rt := NewExtRuntime(store)
	rt.SetSender(func(spec ExtSendSpec) ExtSendResult { return eng.sendExtensionRequest(spec) })
	eng.SetExtensions(rt)
	body := fmt.Sprintf(`
api.scanCheck(function (request, response) {
  var r = api.sendRequest({ url: "http://%s:%d/api/probe", headers: { "X-Probe": "ext" } });
  api.log("send status=" + r.status + " body=" + r.body + " err=" + (r.error || "none"));
  api.issue("probe sent " + r.status, "info", "body " + r.body);
  var h = api.history({ limit: 5, source: "extension" });
  api.log("history=" + h.length + " url=" + (h.length ? h[0].url : ""));
});
`, host, port)
	saveTestScript(t, store, "Probe ext", body, true)
	rt.Reload()
	if le := rt.Loaded(); len(le) != 1 || le[0].LoadError != "" {
		t.Fatalf("load failed: %+v", le)
	}

	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: "app.example.test", Port: 80, Method: "GET",
		Path: "/x", Status: 200, URL: "http://app.example.test/x", HasResponse: true}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: "app.example.test"}}, nil)
	f.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("hi"))
	if err := store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	if _, err := scanPassive(store, []Flow{f}, "ext send", rt); err != nil {
		t.Fatal(err)
	}
	if sawPath != "/api/probe" || sawHdr != "ext" {
		t.Fatalf("the extension's request did not reach the origin: path=%q hdr=%q", sawPath, sawHdr)
	}
	loaded := rt.Loaded()[0]
	out := strings.Join(loaded.Output, "\n")
	if !strings.Contains(out, `send status=200 body={"ok":true}`) {
		t.Fatalf("sendRequest result wrong: %s", out)
	}
	if !strings.Contains(out, "history=1 url="+fmt.Sprintf("http://%s:%d/api/probe", host, port)) {
		t.Fatalf("api.history did not see the send: %s", out)
	}
	if loaded.Calls["sendRequest"] != 1 {
		t.Fatalf("sendRequest counter: %v", loaded.Calls)
	}
	flows, _, err := store.ListFlowsBySource("extension", 10, 0, "")
	if err != nil || len(flows) != 1 {
		t.Fatalf("the send must be recorded as Logger traffic with source extension: %+v %v", flows, err)
	}
	if flows[0].Status != 200 || !strings.Contains(flows[0].Note, "api.sendRequest") {
		t.Fatalf("extension flow wrong: status=%d note=%q", flows[0].Status, flows[0].Note)
	}
	issues, _, _ := store.ListIssues(IssueFilter{})
	found := false
	for _, is := range issues {
		if is.Title == "probe sent 200" {
			found = true
		}
	}
	if !found {
		t.Fatalf("the scanCheck issue is missing: %+v", issues)
	}
}

func TestExtensionSendRequestRefusesBadURL(t *testing.T) {
	store := testStore(t)
	rt := NewExtRuntime(store)
	saveTestScript(t, store, "Bad url ext", `
api.scanCheck(function (request, response) {
  var a = api.sendRequest({ url: "file:///etc/passwd" });
  var b = api.sendRequest({ method: "GET" });
  api.log("a=" + (a.error || "no-error"));
  api.log("b=" + (b.error || "no-error"));
});`, true)
	rt.Reload()
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: "app.example.test", Port: 80, Method: "GET",
		Path: "/x", Status: 200, URL: "http://app.example.test/x", HasResponse: true}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: "app.example.test"}}, nil)
	f.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("hi"))
	if err := store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	if _, err := scanPassive(store, []Flow{f}, "ext bad url", rt); err != nil {
		t.Fatal(err)
	}
	out := strings.Join(rt.Loaded()[0].Output, "\n")
	if !strings.Contains(out, "a=sendRequest only sends http:// and https:// URLs") {
		t.Fatalf("non-http URL should be refused: %s", out)
	}
	if !strings.Contains(out, "b=sendRequest needs a url") {
		t.Fatalf("a spec without a url should be refused: %s", out)
	}
}

func TestExtensionEditorTabContextMenuAndSettings(t *testing.T) {
	store := testStore(t)
	rt := NewExtRuntime(store)
	saveTestScript(t, store, "Extras ext", `
api.editorTab("Line counter", function (msg) {
  return "<div id=\"ext-editor-tab\">" + msg.kind + " lines=" + String(msg.raw).split("\n").length + " first=" + String(msg.raw).split("\n")[0] + "</div>";
});
api.contextMenu("Count response bytes", function (flow) {
  return "flow #" + flow.id + " " + flow.method + " " + flow.path + " body=" + String(flow.response.body).length;
});
api.setSetting("greeting", "hello");
api.log("setting=" + api.getSetting("greeting"));
`, true)
	rt.Reload()
	loaded := rt.Loaded()[0]
	if loaded.LoadError != "" {
		t.Fatalf("load error: %s", loaded.LoadError)
	}
	tabs := rt.EditorTabs()
	if len(tabs) != 1 || tabs[0].Title != "Line counter" || tabs[0].Extension != "Extras ext" {
		t.Fatalf("editor tabs: %+v", tabs)
	}
	html, errMsg := rt.RunEditorTab(tabs[0].ID, "request", "GET /x HTTP/1.1\r\nHost: a\r\n\r\nbody")
	if errMsg != "" || !strings.Contains(html, `id="ext-editor-tab"`) || !strings.Contains(html, "request lines=4 first=GET /x HTTP/1.1") {
		t.Fatalf("editor tab html=%q err=%q", html, errMsg)
	}
	items := rt.MenuItems()
	if len(items) != 1 || items[0].Label != "Count response bytes" {
		t.Fatalf("menu items: %+v", items)
	}
	f := Flow{ID: 7, Method: "GET", Path: "/p", URL: "http://a/p", HasResponse: true}
	f.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("12345"))
	msg, menuErr, _ := rt.RunMenuAction(items[0].ID, f)
	if menuErr != "" || msg != "flow #7 GET /p body=5" {
		t.Fatalf("menu action msg=%q err=%q", msg, menuErr)
	}
	if !strings.Contains(strings.Join(loaded.Output, "\n"), "setting=hello") {
		t.Fatalf("setting round trip failed: %v", loaded.Output)
	}
	if got := store.GetAgentMeta("ext.setting.extras-ext.greeting", ""); got != "hello" {
		t.Fatalf("setting not persisted: %q", got)
	}
	// the loaded hooks list names the new capabilities so the UI can show them
	hooks := rt.Loaded()[0].Hooks
	joined := strings.Join(hooks, ",")
	if !strings.Contains(joined, "editorTab") || !strings.Contains(joined, "contextMenu") {
		t.Fatalf("hooks list should name editorTab and contextMenu: %v", hooks)
	}
}
