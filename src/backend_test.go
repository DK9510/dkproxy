package main

import (
	"bytes"
	"compress/gzip"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testEngine(t *testing.T, settings Settings) (*ProxyEngine, *Store, *CertificateAuthority) {
	t.Helper()
	dir := t.TempDir()
	store, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	ca, err := EnsureCA(dir)
	if err != nil {
		t.Fatal(err)
	}
	eng := NewProxyEngine(store, ca, settings)
	if err := eng.Start("127.0.0.1", 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(eng.Stop)
	return eng, store, ca
}

func proxyClient(t *testing.T, addr string, caPEM []byte) *http.Client {
	t.Helper()
	u, err := url.Parse("http://" + addr)
	if err != nil {
		t.Fatal(err)
	}
	tr := &http.Transport{Proxy: http.ProxyURL(u)}
	if caPEM != nil {
		pool := x509.NewCertPool()
		pool.AppendCertsFromPEM(caPEM)
		tr.TLSClientConfig = &tls.Config{RootCAs: pool}
	}
	return &http.Client{Transport: tr, Timeout: 15 * time.Second}
}

func waitIntercept(t *testing.T, eng *ProxyEngine) PendingIntercept {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		list := eng.PendingIntercepts()
		if len(list) > 0 {
			return list[0]
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("timed out waiting for intercept")
	return PendingIntercept{}
}

func TestHTTPProxyCaptureAndRepeater(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		switch r.URL.Path {
		case "/redir":
			http.Redirect(w, r, "/final", http.StatusFound)
		case "/final":
			w.Header().Set("Content-Type", "text/plain")
			fmt.Fprint(w, "final-reached "+r.Method)
		default:
			w.Header().Set("Content-Type", "text/plain")
			fmt.Fprintf(w, "origin path=%s hdr=%s body=%s", r.URL.RequestURI(), r.Header.Get("X-Test"), string(body))
		}
	}))
	defer origin.Close()
	eng, store, _ := testEngine(t, defaultSettings())
	client := proxyClient(t, eng.Addr(), nil)
	resp, err := client.Get(origin.URL + "/hello?x=1")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(b) != "origin path=/hello?x=1 hdr= body=" {
		t.Fatalf("unexpected proxy response: %d %q", resp.StatusCode, string(b))
	}
	flows, total, err := store.ListFlows(10, 0, "")
	if err != nil || total != 1 {
		t.Fatalf("expected 1 flow, got total=%d err=%v", total, err)
	}
	f := flows[0]
	if f.Method != "GET" || f.Host != "127.0.0.1" || f.Path != "/hello?x=1" || f.Status != 200 || f.Source != "proxy" {
		t.Fatalf("unexpected flow: %+v", f)
	}
	if got := string(f.Response.Bytes()); !strings.Contains(got, "origin path=/hello?x=1") {
		t.Fatalf("response body not captured: %q", got)
	}

	// Repeater direct send (persisted, source=repeater)
	rf, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "POST", Path: "/rep", Headers: []Header{{"X-Test", "yes"}, {"Content-Type", "text/plain"}}, BodyText: "ping"})
	if err != nil {
		t.Fatal(err)
	}
	if rf.Status != 200 || rf.Source != "repeater" || !strings.Contains(string(rf.Response.Bytes()), "origin path=/rep hdr=yes body=ping") {
		t.Fatalf("unexpected repeater flow: %+v body=%q", rf, string(rf.Response.Bytes()))
	}
	// Repeater follow redirects
	rf2, _ := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "GET", Path: "/redir", FollowRedirects: true})
	if rf2.Status != 200 || !strings.Contains(string(rf2.Response.Bytes()), "final-reached GET") {
		t.Fatalf("redirect not followed: %+v %q", rf2, string(rf2.Response.Bytes()))
	}
	rf3, _ := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "GET", Path: "/redir", FollowRedirects: false})
	if rf3.Status != 302 {
		t.Fatalf("expected 302 without follow, got %d", rf3.Status)
	}
}

func originPort(raw string) int {
	u, _ := url.Parse(raw)
	var p int
	fmt.Sscanf(u.Port(), "%d", &p)
	return p
}

func TestInterceptEditResumeAndDrop(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "origin path=%s", r.URL.RequestURI())
	}))
	defer origin.Close()
	settings := defaultSettings()
	settings.InterceptRequests = true
	eng, store, _ := testEngine(t, settings)
	client := proxyClient(t, eng.Addr(), nil)

	// request is held; edit path then resume
	done := make(chan string, 1)
	go func() {
		resp, err := client.Get(origin.URL + "/original")
		if err != nil {
			done <- "ERR:" + err.Error()
			return
		}
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		done <- string(b)
	}()
	p := waitIntercept(t, eng)
	if p.Direction != "request" || p.Flow.Path != "/original" {
		t.Fatalf("unexpected pending intercept: %+v", p)
	}
	edited := p.Flow
	edited.Path = "/edited"
	if err := eng.ResolveIntercept(p.ID, "resume", edited); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-done:
		if !strings.Contains(got, "origin path=/edited") {
			t.Fatalf("edited path not applied: %q", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for edited response")
	}
	flows, _, _ := store.ListFlows(10, 0, "")
	if len(flows) != 1 || flows[0].Path != "/edited" || !flows[0].Edited {
		t.Fatalf("edited flow not recorded correctly: %+v", flows)
	}

	// drop
	done2 := make(chan int, 1)
	go func() {
		resp, err := client.Get(origin.URL + "/dropme")
		if err != nil {
			done2 <- -1
			return
		}
		resp.Body.Close()
		done2 <- resp.StatusCode
	}()
	p2 := waitIntercept(t, eng)
	if err := eng.ResolveIntercept(p2.ID, "drop", Flow{}); err != nil {
		t.Fatal(err)
	}
	if code := <-done2; code != 502 {
		t.Fatalf("expected 502 for dropped request, got %d", code)
	}
}

func TestHTTPSMITMVerifiesWithCA(t *testing.T) {
	origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprintf(w, "secure origin path=%s", r.URL.RequestURI())
	}))
	defer origin.Close()
	eng, store, ca := testEngine(t, defaultSettings())

	// client trusts only the dkproxy CA for the MITM connection
	client := proxyClient(t, eng.Addr(), []byte(ca.CertPEM()))
	resp, err := client.Get(origin.URL + "/secure?q=1")
	if err != nil {
		t.Fatalf("HTTPS through MITM failed: %v", err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(b), "secure origin path=/secure?q=1") {
		t.Fatalf("unexpected MITM response: %d %q", resp.StatusCode, string(b))
	}
	flows, total, _ := store.ListFlows(10, 0, "")
	if total != 1 {
		t.Fatalf("expected 1 https flow, got %d", total)
	}
	f := flows[0]
	if f.Scheme != "https" || f.Host != "127.0.0.1" || f.Status != 200 || f.Method != "GET" || f.Path != "/secure?q=1" {
		t.Fatalf("unexpected https flow: %+v", f)
	}

	// Without trusting the CA, the client must reject the MITM certificate.
	badClient := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(mustURL("http://" + eng.Addr()))}, Timeout: 10 * time.Second}
	if _, err := badClient.Get(origin.URL + "/secure"); err == nil {
		t.Fatal("client without the dkproxy CA should reject MITM cert")
	}
}

func mustURL(raw string) *url.URL {
	u, _ := url.Parse(raw)
	return u
}

func TestCAAndLeafCertificate(t *testing.T) {
	dir := t.TempDir()
	ca, err := EnsureCA(dir)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(ca.CertPEM(), "BEGIN CERTIFICATE") {
		t.Fatal("CA PEM missing")
	}
	// reopen loads same CA
	ca2, err := EnsureCA(dir)
	if err != nil {
		t.Fatal(err)
	}
	if ca.CertPEM() != ca2.CertPEM() {
		t.Fatal("CA not persisted/reloaded identically")
	}
	leaf, err := ca.LeafTLS("example.test")
	if err != nil {
		t.Fatal(err)
	}
	if len(leaf.Certificate) < 2 {
		t.Fatalf("expected leaf+CA chain, got %d certs", len(leaf.Certificate))
	}
	x, err := x509.ParseCertificate(leaf.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	parent, _ := x509.ParseCertificate(ca.certDER)
	if err := x.VerifyHostname("example.test"); err != nil {
		t.Fatalf("leaf does not cover hostname: %v", err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(parent)
	if _, err := x.Verify(x509.VerifyOptions{Roots: roots, DNSName: "example.test"}); err != nil {
		t.Fatalf("leaf does not verify against CA: %v", err)
	}
}

func TestIntruderAttackTypes(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		fmt.Fprintf(w, "origin path=%s hdr=%s body=%s", r.URL.RequestURI(), r.Header.Get("X-Test"), string(body))
	}))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	port := originPort(origin.URL)
	baseReq := IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: port, Method: "POST", Path: "/int/~user~?id=~1~", Headers: []Header{{"X-Test", "~v~"}, {"Content-Type", "text/plain"}}, BodyText: "body=~b~"}
	opts := func(at string, sets ...PayloadSet) IntruderOptions {
		return IntruderOptions{AttackType: at, PayloadSets: sets, Concurrency: 4, MaxRequests: 1000, GrepMatch: []string{"hdr=[^ ]+"}, GrepExtract: "path=([^ ]+)"}
	}
	// Sniper: 4 positions * 2 payloads = 8
	resp := eng.RunIntruder(IntruderAttack{Request: baseReq, Options: opts("sniper", PayloadSet{Type: "list", Values: []string{"A", "B"}})})
	// R79 P49: every attack starts with the baseline request, so totals carry one extra row.
	if resp.Error != "" || resp.TotalRequests != 9 || len(resp.Results) != 9 || !resp.Results[0].Baseline {
		t.Fatalf("sniper wrong: err=%q total=%d results=%d", resp.Error, resp.TotalRequests, len(resp.Results))
	}
	if !strings.Contains(payloadResults(resp)[0].BodyPreview, "origin path=/int/A?id=1 hdr=v body=b") {
		t.Fatalf("sniper first result wrong: %q", payloadResults(resp)[0].BodyPreview)
	}
	if len(payloadResults(resp)[0].GrepMatch) == 0 || len(payloadResults(resp)[0].GrepExtract) == 0 {
		t.Fatalf("grep missing: %+v", payloadResults(resp)[0])
	}
	// Battering ram
	resp = eng.RunIntruder(IntruderAttack{Request: baseReq, Options: opts("battering_ram", PayloadSet{Type: "list", Values: []string{"Z"}})})
	if resp.TotalRequests != 2 || !strings.Contains(payloadResults(resp)[0].BodyPreview, "origin path=/int/Z?id=Z hdr=Z body=body=Z") {
		t.Fatalf("battering ram wrong: %+v", resp)
	}
	// Pitchfork
	resp = eng.RunIntruder(IntruderAttack{Request: baseReq, Options: opts("pitchfork", PayloadSet{Type: "list", Values: []string{"1", "2", "3"}}, PayloadSet{Type: "list", Values: []string{"x", "y"}})})
	if resp.TotalRequests != 3 {
		t.Fatalf("pitchfork expected 3 (baseline + 2), got %d (%s)", resp.TotalRequests, resp.Error)
	}
	if !strings.Contains(payloadResults(resp)[0].BodyPreview, "origin path=/int/1?id=x") || !strings.Contains(payloadResults(resp)[1].BodyPreview, "origin path=/int/2?id=y") {
		t.Fatalf("pitchfork results wrong: %+v", payloadResults(resp))
	}
	// Cluster bomb: 4 positions, 2 payload sets cycling -> 2^4 = 16 requests
	resp = eng.RunIntruder(IntruderAttack{Request: baseReq, Options: opts("cluster_bomb", PayloadSet{Type: "list", Values: []string{"1", "2"}}, PayloadSet{Type: "list", Values: []string{"x", "y"}})})
	if resp.TotalRequests != 17 {
		t.Fatalf("cluster bomb expected 17 (baseline + 16), got %d (%s)", resp.TotalRequests, resp.Error)
	}
	// processing: prefix
	o := opts("battering_ram", PayloadSet{Type: "list", Values: []string{"z"}})
	o.Processing = []ProcessingRule{{Kind: "prefix", Value: "p_"}}
	resp = eng.RunIntruder(IntruderAttack{Request: baseReq, Options: o})
	if !strings.Contains(payloadResults(resp)[0].BodyPreview, "origin path=/int/p_z?id=p_z hdr=p_z body=body=p_z") {
		t.Fatalf("processing not applied: %q", payloadResults(resp)[0].BodyPreview)
	}
	// error when no positions
	bad := baseReq
	bad.Path = "/plain"
	bad.Headers = []Header{}
	bad.BodyText = ""
	resp = eng.RunIntruder(IntruderAttack{Request: bad, Options: opts("sniper", PayloadSet{Type: "list", Values: []string{"a"}})})
	if resp.Error == "" || !strings.Contains(resp.Error, "no payload positions") {
		t.Fatalf("expected no-positions error, got %q", resp.Error)
	}
}

func TestStoreProjectPersistence(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := EnsureCA(dir); err != nil {
		t.Fatal(err)
	}
	f := Flow{Source: "proxy", Scheme: "https", Host: "example.test", Port: 443, Method: "GET", Path: "/x", Status: 200, HasResponse: true,
		Request:  messageFromBytes([]Header{{"X-Test", "1"}}, []byte("req")),
		Response: messageFromBytes([]Header{{"Content-Type", "text/plain"}}, []byte("hello"))}
	if err := store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	if f.ID == 0 {
		t.Fatal("flow id not assigned")
	}
	if err := store.SaveRepeaterTab(&RepeaterTab{Title: "tab1", Group: "G1", Request: RepeaterRequest{Scheme: "http", Host: "example.test", Port: 80, Method: "GET", Path: "/a"}}); err != nil {
		t.Fatal(err)
	}
	if err := store.SetSetting("settings", mustJSON(defaultSettings())); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	// reopen the same project directory
	store2, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store2.Close()
	got, err := store2.GetFlow(f.ID)
	if err != nil || got.Host != "example.test" || string(got.Response.Bytes()) != "hello" || string(got.Request.Bytes()) != "req" {
		t.Fatalf("flow not restored: %+v err=%v", got, err)
	}
	tabs, err := store2.ListRepeaterTabs()
	if err != nil || len(tabs) != 1 || tabs[0].Title != "tab1" || tabs[0].Request.Path != "/a" || tabs[0].Group != "G1" {
		t.Fatalf("tabs not restored: %+v err=%v", tabs, err)
	}
	raw, ok, err := store2.GetSetting("settings")
	if err != nil || !ok || !strings.Contains(raw, "proxyHost") {
		t.Fatalf("settings not restored: ok=%v err=%v raw=%q", ok, err, raw)
	}
	// verify on-disk project files exist
	if _, err := os.Stat(filepath.Join(dir, "dkproxy.db")); err != nil {
		t.Fatalf("project db missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "ca", "dkproxy-ca.pem")); err != nil {
		t.Fatalf("project CA missing: %v", err)
	}
}

func TestIntruderJSONBindingShape(t *testing.T) {
	// ensure the JS-facing structs marshal with the documented camelCase names
	b, _ := json.Marshal(IntruderResponse{TotalRequests: 1, AttackType: "sniper", Results: []IntruderResult{{Index: 0}}})
	if !strings.Contains(string(b), `"totalRequests":1`) || !strings.Contains(string(b), `"attackType":"sniper"`) {
		t.Fatalf("unexpected JSON: %s", b)
	}
}

func TestRepeaterInMemoryCookieJar(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/set" {
			http.SetCookie(w, &http.Cookie{Name: "sid", Value: "abc123", Path: "/"})
			fmt.Fprint(w, "cookie set")
			return
		}
		fmt.Fprint(w, "cookie="+r.Header.Get("Cookie"))
	}))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	port := originPort(origin.URL)
	base := RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: port, Method: "GET", UseCookieJar: true}
	r1 := base
	r1.Path = "/set"
	if f, _ := eng.SendRepeater(r1); f.Status != 200 {
		t.Fatalf("set request failed: %+v", f)
	}
	r2 := base
	r2.Path = "/check"
	f, _ := eng.SendRepeater(r2)
	if !strings.Contains(string(f.Response.Bytes()), "cookie=sid=abc123") {
		t.Fatalf("cookie jar did not resend cookie: %q", string(f.Response.Bytes()))
	}
	// without the jar flag the cookie must not be sent
	r3 := base
	r3.Path = "/check"
	r3.UseCookieJar = false
	f3, _ := eng.SendRepeater(r3)
	if strings.Contains(string(f3.Response.Bytes()), "sid=abc123") {
		t.Fatalf("cookie leaked without cookie jar enabled: %q", string(f3.Response.Bytes()))
	}
}

func TestLoggingToggleAndSourceFilter(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "ok "+r.URL.Path)
	}))
	defer origin.Close()
	eng, store, _ := testEngine(t, defaultSettings())
	port := originPort(origin.URL)
	client := proxyClient(t, eng.Addr(), nil)
	// one proxy flow
	if resp, err := client.Get(origin.URL + "/proxy-flow"); err != nil {
		t.Fatal(err)
	} else {
		resp.Body.Close()
	}
	// one Repeater flow
	if _, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: port, Method: "GET", Path: "/repeater-flow"}); err != nil {
		t.Fatal(err)
	}
	proxyFlows, ptotal, err := store.ListFlowsBySource("proxy", 100, 0, "")
	if err != nil || ptotal != 1 || len(proxyFlows) != 1 || proxyFlows[0].Source != "proxy" || proxyFlows[0].Path != "/proxy-flow" {
		t.Fatalf("proxy source filter wrong: total=%d flows=%+v err=%v", ptotal, proxyFlows, err)
	}
	repFlows, rtotal, err := store.ListFlowsBySource("repeater", 100, 0, "")
	if err != nil || rtotal != 1 || len(repFlows) != 1 || repFlows[0].Path != "/repeater-flow" {
		t.Fatalf("repeater source filter wrong: total=%d flows=%+v err=%v", rtotal, repFlows, err)
	}
	_, allTotal, _ := store.ListFlows(100, 0, "")
	if allTotal != 2 {
		t.Fatalf("expected 2 total flows, got %d", allTotal)
	}
	// Turn logging off: neither proxy nor Repeater traffic should be added.
	s := eng.Settings()
	s.LoggingEnabled = false
	eng.UpdateSettings(s)
	if resp, err := client.Get(origin.URL + "/proxy-not-logged"); err != nil {
		t.Fatal(err)
	} else {
		resp.Body.Close()
	}
	if _, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: port, Method: "GET", Path: "/repeater-not-logged"}); err != nil {
		t.Fatal(err)
	}
	_, afterOff, _ := store.ListFlows(100, 0, "")
	if afterOff != 2 {
		t.Fatalf("logging off should not persist flows, total=%d", afterOff)
	}
	// Turn back on -> new flow is captured again
	s.LoggingEnabled = true
	eng.UpdateSettings(s)
	if resp, err := client.Get(origin.URL + "/logged-again"); err != nil {
		t.Fatal(err)
	} else {
		resp.Body.Close()
	}
	_, afterOn, _ := store.ListFlows(100, 0, "")
	if afterOn != 3 {
		t.Fatalf("logging on should persist flows, total=%d", afterOn)
	}
}

func TestOrganizerAndTaskPersistence(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	flow := Flow{Source: "proxy", Scheme: "https", Host: "organizer.test", Port: 443, Method: "POST", Path: "/saved", Status: 200, HasResponse: true,
		Request:  messageFromBytes([]Header{{Name: "X-Test", Value: "1"}}, []byte("req-body")),
		Response: messageFromBytes([]Header{{Name: "Content-Type", Value: "application/json"}}, []byte(`{"ok":true}`))}
	if err := store.InsertFlow(&flow); err != nil {
		t.Fatal(err)
	}
	item := OrganizerItem{FlowID: flow.ID, Collection: "Test", Status: "New", Note: "follow up", Highlight: "orange", Flow: flow}
	if err := store.SaveOrganizerItem(&item); err != nil {
		t.Fatal(err)
	}
	if item.ID == 0 {
		t.Fatal("organizer item id not assigned")
	}
	item.Status = "In progress"
	item.Note = "follow up later"
	if err := store.SaveOrganizerItem(&item); err != nil {
		t.Fatal(err)
	}
	items, err := store.ListOrganizerItems("Test", "", "")
	if err != nil || len(items) != 1 || items[0].Status != "In progress" || items[0].Note != "follow up later" || items[0].Highlight != "orange" || items[0].Flow.Host != "organizer.test" || string(items[0].Flow.Response.Bytes()) != `{"ok":true}` {
		t.Fatalf("organizer list wrong: %+v err=%v", items, err)
	}
	byStatus, _ := store.ListOrganizerItems("Test", "Done", "")
	if len(byStatus) != 0 {
		t.Fatalf("status filter wrong: %+v", byStatus)
	}
	byQuery, _ := store.ListOrganizerItems("", "", "follow up later")
	if len(byQuery) != 1 {
		t.Fatalf("query filter wrong: %+v", byQuery)
	}
	cols, err := store.OrganizerCollections()
	if err != nil || len(cols) < 2 || cols[0] != "Inbox" || cols[1] != "Test" {
		t.Fatalf("collections wrong: %v err=%v", cols, err)
	}
	task := Task{Kind: "intruder", Title: "sniper attack", Status: "finished", Detail: "4 requests"}
	if err := store.SaveTask(&task); err != nil {
		t.Fatal(err)
	}
	if task.ID == 0 {
		t.Fatal("task id not assigned")
	}
	// close and reopen the project: both organizer items and tasks must persist
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store2, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store2.Close()
	items2, _ := store2.ListOrganizerItems("Test", "", "")
	if len(items2) != 1 || items2[0].Note != "follow up later" || items2[0].Flow.ID != flow.ID {
		t.Fatalf("organizer item not restored: %+v", items2)
	}
	tasks, err := store2.ListTasks(10)
	if err != nil || len(tasks) != 1 || tasks[0].Kind != "intruder" || tasks[0].Title != "sniper attack" || tasks[0].Detail != "4 requests" || tasks[0].Status != "finished" {
		t.Fatalf("tasks not restored: %+v err=%v", tasks, err)
	}
	if err := store2.DeleteOrganizerItem(item.ID); err != nil {
		t.Fatal(err)
	}
	if err := store2.DeleteTask(task.ID); err != nil {
		t.Fatal(err)
	}
	if items3, _ := store2.ListOrganizerItems("", "", ""); len(items3) != 0 {
		t.Fatalf("organizer delete failed: %+v", items3)
	}
	if tasks3, _ := store2.ListTasks(10); len(tasks3) != 0 {
		t.Fatalf("task delete failed: %+v", tasks3)
	}
}

func TestMatchReplaceProxyAndRepeater(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "text/plain")
		w.Header().Set("X-Origin", "orig")
		fmt.Fprintf(w, "orig-response method=%s path=%s hdr=%s body=%s", r.Method, r.URL.RequestURI(), r.Header.Get("X-Test"), string(body))
	}))
	defer origin.Close()
	settings := defaultSettings()
	settings.MatchReplaceInScopeOnly = false
	settings.MatchReplace = []MatchReplaceRule{
		{ID: "r1", Enabled: true, Kind: "request_first_line", Mode: "regex", Pattern: `^POST /orig`, Replacement: `PATCH /changed`, Comment: "rewrite start line"},
		{ID: "r2", Enabled: true, Kind: "request_header", Mode: "regex", Pattern: `^X-Test: old$`, Replacement: `X-Test: new`, Comment: "header regex"},
		{ID: "r3", Enabled: true, Kind: "request_body", Mode: "literal", Pattern: "foo=123", Replacement: "foo=bar", Comment: "body literal"},
		{ID: "r4", Enabled: true, Kind: "response_first_line", Mode: "regex", Pattern: `^HTTP/1\.1 200 OK$`, Replacement: `HTTP/1.1 201 Created`, Comment: "status rewrite"},
		{ID: "r5", Enabled: true, Kind: "response_header", Mode: "literal", Pattern: "X-Origin: orig", Replacement: "X-Origin: rewritten", Comment: "response header literal"},
		{ID: "r6", Enabled: true, Kind: "response_body", Mode: "literal", Pattern: "orig-response", Replacement: "rewritten-response", Comment: "response body literal"},
		{ID: "r7", Enabled: false, Kind: "request_header", Mode: "literal", Pattern: "X-Test: new", Replacement: "X-Test: should-not-apply", Comment: "disabled rule must be ignored"},
	}
	eng, store, _ := testEngine(t, settings)
	client := proxyClient(t, eng.Addr(), nil)
	req, _ := http.NewRequest("POST", origin.URL+"/orig?x=1", strings.NewReader("foo=123"))
	req.Header.Set("X-Test", "old")
	req.Header.Set("Content-Type", "text/plain")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 201 {
		t.Fatalf("response_first_line rule not applied: status=%d", resp.StatusCode)
	}
	if resp.Header.Get("X-Origin") != "rewritten" {
		t.Fatalf("response_header rule not applied: %q", resp.Header.Get("X-Origin"))
	}
	wantBody := "rewritten-response method=PATCH path=/changed?x=1 hdr=new body=foo=bar"
	if string(body) != wantBody {
		t.Fatalf("response body mismatch:\n got: %q\nwant: %q", string(body), wantBody)
	}
	flows, total, _ := store.ListFlowsBySource("proxy", 10, 0, "")
	if total != 1 {
		t.Fatalf("expected 1 flow, got %d", total)
	}
	f := flows[0]
	if f.Method != "PATCH" || f.Path != "/changed?x=1" || f.Status != 201 || f.URL != origin.URL+"/changed?x=1" {
		t.Fatalf("flow fields not updated by rules: %+v", f)
	}
	if got := f.Request.Header("X-Test"); got != "new" {
		t.Fatalf("captured request header not rewritten: %q", got)
	}
	if got := string(f.Request.Bytes()); got != "foo=bar" {
		t.Fatalf("captured request body not rewritten: %q", got)
	}
	if got := string(f.Response.Bytes()); got != wantBody {
		t.Fatalf("captured response body not rewritten: %q", got)
	}
	if got := f.Response.Header("X-Origin"); got != "rewritten" {
		t.Fatalf("captured response header not rewritten: %q", got)
	}

	// Repeater shares the same rule pipeline.
	rf, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "POST", Path: "/orig?x=2", Headers: []Header{{Name: "X-Test", Value: "old"}, {Name: "Content-Type", Value: "text/plain"}}, BodyText: "foo=123"})
	if err != nil {
		t.Fatal(err)
	}
	if rf.Method != "PATCH" || rf.Path != "/changed?x=2" || rf.Status != 201 || !strings.Contains(string(rf.Response.Bytes()), "rewritten-response method=PATCH path=/changed?x=2 hdr=new body=foo=bar") {
		t.Fatalf("Repeater did not apply rules: %+v body=%q", rf, string(rf.Response.Bytes()))
	}

	// In-scope-only: host is out of scope -> rules must NOT apply (both proxy and Repeater).
	scoped := settings
	scoped.MatchReplaceInScopeOnly = true
	scoped.ScopeInclude = []string{"http://only-other-host.invalid/*"}
	eng.UpdateSettings(scoped)
	req2, _ := http.NewRequest("POST", origin.URL+"/orig?x=3", strings.NewReader("foo=123"))
	req2.Header.Set("X-Test", "old")
	resp2, err := client.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	body2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if resp2.StatusCode != 200 || resp2.Header.Get("X-Origin") != "orig" || !strings.HasPrefix(string(body2), "orig-response method=POST path=/orig?x=3 hdr=old body=foo=123") {
		t.Fatalf("in-scope-only rules applied to out-of-scope flow: status=%d hdr=%q body=%q", resp2.StatusCode, resp2.Header.Get("X-Origin"), string(body2))
	}
	rf2, _ := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "POST", Path: "/orig?x=4", Headers: []Header{{Name: "X-Test", Value: "old"}, {Name: "Content-Type", Value: "text/plain"}}, BodyText: "foo=123"})
	if rf2.Method != "POST" || rf2.Path != "/orig?x=4" || rf2.Status != 200 || !strings.Contains(string(rf2.Response.Bytes()), "orig-response method=POST") {
		t.Fatalf("in-scope-only rules applied to out-of-scope Repeater request: %+v", rf2)
	}
}

func TestIntruderPayloadGenerators(t *testing.T) {
	cases := []struct {
		name string
		spec PayloadSet
		want []string
	}{
		{"case upper", PayloadSet{Type: "case_modification", Values: []string{"ab", "Cd"}, CaseMode: "upper"}, []string{"AB", "CD"}},
		{"case invert", PayloadSet{Type: "case_modification", Values: []string{"ab", "Cd"}, CaseMode: "invert"}, []string{"AB", "cD"}},
		{"case capitalize", PayloadSet{Type: "case_modification", Values: []string{"hello world"}, CaseMode: "capitalize"}, []string{"Hello World"}},
		{"frobber", PayloadSet{Type: "character_frobber", Values: []string{"ab"}, Charset: "x"}, []string{"xb", "ax"}},
		{"blocks", PayloadSet{Type: "character_blocks", Charset: "ab", MinLen: 1, MaxLen: 2}, []string{"a", "aa", "b", "bb"}},
		{"dates yyyyMMdd", PayloadSet{Type: "dates", FromDate: "2026-01-01", ToDate: "2026-01-03", Step: 1, DateFormat: "yyyyMMdd"}, []string{"20260101", "20260102", "20260103"}},
		{"dates unix", PayloadSet{Type: "dates", FromDate: "2026-01-01", ToDate: "2026-01-02", Step: 1, DateFormat: "unix"}, []string{"1767225600", "1767312000"}},
		{"brute forcer", PayloadSet{Type: "brute_forcer", Charset: "ab", MinLen: 1, MaxLen: 2}, []string{"a", "b", "aa", "ab", "ba", "bb"}},
		{"null payloads", PayloadSet{Type: "null_payloads", Count: 3}, []string{"", "", ""}},
	}
	for _, tc := range cases {
		got, err := expandPayloadSet(tc.spec)
		if err != nil {
			t.Fatalf("%s: unexpected error: %v", tc.name, err)
		}
		if strings.Join(got, "|") != strings.Join(tc.want, "|") {
			t.Fatalf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "character_frobber"}); err == nil {
		t.Fatal("character_frobber without base values should error")
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "dates", FromDate: "2026-01-05", ToDate: "2026-01-01"}); err == nil {
		t.Fatal("dates with inverted range should error")
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "not_a_generator"}); err == nil {
		t.Fatal("unknown payload type should error")
	}
	// End-to-end: brute_forcer set via RunIntruder produces expected results.
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "gen ok "+r.URL.Path) }))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	resp := eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "GET", Path: "/~p~"},
		Options: IntruderOptions{AttackType: "battering_ram", PayloadSets: []PayloadSet{{Type: "brute_forcer", Charset: "ab", MinLen: 1, MaxLen: 2}}, Concurrency: 4, MaxRequests: 100, FollowRedirects: true},
	})
	if resp.Error != "" || resp.TotalRequests != 7 || len(resp.Results) != 7 || payloadResults(resp)[5].Status != 200 || !strings.Contains(payloadResults(resp)[5].BodyPreview, "gen ok /bb") {
		t.Fatalf("generator RunIntruder unexpected: %+v", resp)
	}
}

func TestIntruderConfigAndPoolPersistence(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	cfg := IntruderAttackConfig{
		Name:    "login-sniper",
		Request: IntruderRequest{Scheme: "https", Host: "example.test", Port: 443, Method: "POST", Path: "/login?u=~user~", Headers: []Header{{Name: "Content-Type", Value: "application/json"}}, BodyText: `{"pass":"~pass~"}`},
		Options: IntruderOptions{AttackType: "pitchfork", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a", "b"}}, {Type: "case_modification", Values: []string{"x"}, CaseMode: "upper"}}, Processing: []ProcessingRule{{Kind: "prefix", Value: "p_"}}, Concurrency: 4, MaxRequests: 50, GrepMatch: []string{"ok"}, GrepExtract: "token=([a-z]+)", FollowRedirects: true, Retries: 2, RetryDelayMs: 100, ResourcePoolID: 0},
	}
	if err := store.SaveIntruderAttack(&cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.ID == 0 {
		t.Fatal("attack config id not assigned")
	}
	pool := ResourcePool{Name: "polite", MaxConcurrent: 3, DelayMs: 250, RandomDelayMs: 100, ThrottleCodes: "429,503"}
	if err := store.SaveResourcePool(&pool); err != nil {
		t.Fatal(err)
	}
	if pool.ID == 0 {
		t.Fatal("pool id not assigned")
	}
	// simulate process restart
	store.Close()
	store2, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store2.Close()
	cfgs, err := store2.ListIntruderAttacks()
	if err != nil || len(cfgs) != 1 || cfgs[0].Name != "login-sniper" || cfgs[0].Options.AttackType != "pitchfork" || len(cfgs[0].Options.PayloadSets) != 2 || cfgs[0].Options.PayloadSets[1].CaseMode != "upper" || cfgs[0].Request.BodyText != `{"pass":"~pass~"}` || !cfgs[0].Options.FollowRedirects || cfgs[0].Options.Retries != 2 || len(cfgs[0].Options.GrepMatch) != 1 {
		t.Fatalf("attack config not restored: %+v err=%v", cfgs, err)
	}
	pools, err := store2.ListResourcePools()
	if err != nil || len(pools) != 1 || pools[0].Name != "polite" || pools[0].MaxConcurrent != 3 || pools[0].DelayMs != 250 || pools[0].RandomDelayMs != 100 || pools[0].ThrottleCodes != "429,503" {
		t.Fatalf("resource pool not restored: %+v err=%v", pools, err)
	}
	gotPool, err := store2.GetResourcePool(pool.ID)
	if err != nil || gotPool.Name != "polite" {
		t.Fatalf("GetResourcePool failed: %+v err=%v", gotPool, err)
	}
	// RunIntruder with pool selection + redirect following still works
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/r" {
			http.Redirect(w, r, "/final", http.StatusFound)
			return
		}
		fmt.Fprint(w, "final ok")
	}))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	resp := eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "GET", Path: "/r?p=~x~"},
		Options: IntruderOptions{AttackType: "battering_ram", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"1", "2"}}}, ResourcePoolID: pool.ID, MaxRequests: 50, FollowRedirects: true},
	})
	if resp.Error != "" || len(resp.Results) != 3 || payloadResults(resp)[0].Status != 200 || !strings.Contains(payloadResults(resp)[0].BodyPreview, "final ok") {
		t.Fatalf("pool/redirect RunIntruder unexpected: %+v", resp)
	}
	// save an update by id, then delete
	cfg.Name = "login-sniper-v2"
	if err := store2.SaveIntruderAttack(&cfg); err != nil {
		t.Fatal(err)
	}
	if cfgs2, _ := store2.ListIntruderAttacks(); len(cfgs2) != 1 || cfgs2[0].Name != "login-sniper-v2" {
		t.Fatalf("attack config update failed: %+v", cfgs2)
	}
	if err := store2.DeleteIntruderAttack(cfg.ID); err != nil {
		t.Fatal(err)
	}
	if err := store2.DeleteResourcePool(pool.ID); err != nil {
		t.Fatal(err)
	}
	if cfgs3, _ := store2.ListIntruderAttacks(); len(cfgs3) != 0 {
		t.Fatalf("attack delete failed: %+v", cfgs3)
	}
	if pools3, _ := store2.ListResourcePools(); len(pools3) != 0 {
		t.Fatalf("pool delete failed: %+v", pools3)
	}
}

func TestDecoderOperations(t *testing.T) {
	if len(DecoderOperations()) < 20 {
		t.Fatalf("expected decoder operation list, got %d", len(DecoderOperations()))
	}
	check := func(op, in, want string) {
		t.Helper()
		r := ApplyDecoder(op, in)
		if r.Error != "" {
			t.Fatalf("%s(%q): unexpected error: %s", op, in, r.Error)
		}
		if r.Output != want {
			t.Fatalf("%s(%q) = %q, want %q", op, in, r.Output, want)
		}
	}
	check("base64_encode", "hello", "aGVsbG8=")
	check("base64_decode", "aGVsbG8=", "hello")
	check("url_encode", "a b&c", "a%20b%26c")
	check("url_decode", "a%20b%26c", "a b&c")
	check("hex_encode", "hi", "6869")
	check("hex_decode", "68 69", "hi")
	check("sha256", "abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
	check("upper", "aBc", "ABC")
	check("lower", "aBc", "abc")
	check("reverse", "abc", "cba")
	if r := ApplyDecoder("html_encode", `<a href="x">'&`); r.Error != "" || ApplyDecoder("html_decode", r.Output).Output != `<a href="x">'&` {
		t.Fatalf("html roundtrip failed: %+v", r)
	}
	// base64url roundtrip
	u := ApplyDecoder("base64url_encode", "a+b/c?")
	if u.Error != "" || ApplyDecoder("base64url_decode", u.Output).Output != "a+b/c?" {
		t.Fatalf("base64url roundtrip failed: %+v", u)
	}
	// gzip decode of known gzip bytes
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	_, _ = zw.Write([]byte("hello gzip"))
	_ = zw.Close()
	if r := ApplyDecoder("gzip_decode", gz.String()); r.Error != "" || r.Output != "hello gzip" {
		t.Fatalf("gzip_decode failed: %+v", r)
	}
	// gzip encode returns base64 binary output
	ge := ApplyDecoder("gzip_encode", "hello gzip")
	if ge.Error != "" || !ge.Binary {
		t.Fatalf("gzip_encode should return binary/base64: %+v", ge)
	}
	if raw, err := base64.StdEncoding.DecodeString(ge.Output); err != nil || ApplyDecoder("gzip_decode", string(raw)).Output != "hello gzip" {
		t.Fatalf("gzip_encode output not decodable: %v", err)
	}
	// JWT decode
	b64 := func(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }
	token := b64(`{"alg":"none","typ":"JWT"}`) + "." + b64(`{"sub":"123","name":"Ada"}`) + ".sig"
	jr := ApplyDecoder("jwt_decode", token)
	if jr.Error != "" || !strings.Contains(jr.Output, `"sub": "123"`) || !strings.Contains(jr.Output, "not verified") {
		t.Fatalf("jwt_decode failed: %+v", jr)
	}
	if r := ApplyDecoder("json_pretty", `{"a":1}`); r.Error != "" || !strings.Contains(r.Output, "\n  \"a\": 1") {
		t.Fatalf("json_pretty failed: %+v", r)
	}
	if r := ApplyDecoder("base64_decode", "!!!not-base64!!!"); r.Error == "" {
		t.Fatalf("invalid base64 should error: %+v", r)
	}
	if r := ApplyDecoder("does_not_exist", "x"); r.Error == "" {
		t.Fatalf("unknown op should error")
	}
	if hints := DecoderHint("aGVsbG8="); len(hints) == 0 {
		t.Fatalf("expected base64 hint")
	}
}

func TestComparerModes(t *testing.T) {
	d := CompareText("a\nb\nc", "a\nx\nc", "lines")
	if d.Error != "" || d.Added != 1 || d.Removed != 1 || d.Differences != 2 || d.LeftLen != 5 || d.RightLen != 5 {
		t.Fatalf("lines diff wrong: %+v", d)
	}
	var delB, insX, eqA bool
	for _, l := range d.Lines {
		if l.Tag == "delete" && l.Value == "b" {
			delB = true
		}
		if l.Tag == "insert" && l.Value == "x" {
			insX = true
		}
		if l.Tag == "equal" && l.Value == "a" {
			eqA = true
		}
	}
	if !delB || !insX || !eqA {
		t.Fatalf("lines diff content wrong: %+v", d.Lines)
	}
	w := CompareText("hello brave world", "hello new world", "words")
	if w.Error != "" || w.Added != 1 || w.Removed != 1 || w.Differences != 2 {
		t.Fatalf("words diff wrong: %+v", w)
	}
	// semantic: formatting-only JSON difference is ignored after pretty-normalisation
	sem := CompareText(`{"a":1,"b":[2,3]}`, "{\n  \"a\": 1,\n  \"b\": [2, 3]\n}", "semantic")
	if sem.Error != "" || !sem.Normalized || sem.Differences != 0 {
		t.Fatalf("semantic formatting diff should be zero: %+v", sem)
	}
	semDiff := CompareText(`{"a":1}`, `{"a":2}`, "semantic")
	if semDiff.Error != "" || !semDiff.Normalized || semDiff.Differences == 0 {
		t.Fatalf("semantic value diff should be detected: %+v", semDiff)
	}
	semFallback := CompareText("plain a", "plain b", "semantic")
	if semFallback.Normalized || semFallback.Note == "" || semFallback.Differences == 0 {
		t.Fatalf("semantic fallback wrong: %+v", semFallback)
	}
	hexd := CompareHex("abcdef", "abXdef")
	if hexd.FirstDifference != 2 || hexd.DifferingBytes != 1 || len(hexd.Ranges) != 1 || hexd.Ranges[0].Offset != 2 || hexd.Ranges[0].Left != "63" || hexd.Ranges[0].Right != "58" {
		t.Fatalf("hex diff wrong: %+v", hexd)
	}
	same := CompareHex("abc", "abc")
	if same.FirstDifference != -1 || same.DifferingBytes != 0 || len(same.Ranges) != 0 {
		t.Fatalf("hex identical diff wrong: %+v", same)
	}
	// larger insertion/deletion
	big := CompareText("1\n2\n3\n4", "1\n2\nX\n3\n4", "lines")
	if big.Added != 1 || big.Removed != 0 || big.Unchanged != 4 {
		t.Fatalf("insertion diff wrong: %+v", big)
	}
}
