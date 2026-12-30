package main

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
)

func TestRepeaterGroupSingleReusesConnection(t *testing.T) {
	var mu sync.Mutex
	var newConns, hits int
	var paths, bodies, addrs []string
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		hits++
		paths = append(paths, r.URL.Path)
		bodies = append(bodies, string(b))
		addrs = append(addrs, r.RemoteAddr)
		mu.Unlock()
		w.Header().Set("Content-Type", "text/plain")
		w.Header().Set("X-Server", "single")
		w.WriteHeader(200)
		fmt.Fprintf(w, "path=%s body=%s", r.URL.Path, string(b))
	})
	srv := httptest.NewUnstartedServer(handler)
	srv.Config.ConnState = func(c net.Conn, s http.ConnState) {
		if s == http.StateNew {
			mu.Lock()
			newConns++
			mu.Unlock()
		}
	}
	srv.Start()
	defer srv.Close()
	settings := defaultSettings()
	settings.MatchReplace = []MatchReplaceRule{{Enabled: true, Kind: "request_body", Mode: "literal", Pattern: "old", Replacement: "new"}}
	eng, store, _ := testEngine(t, settings)
	u, _ := url.Parse(srv.URL)
	port := originPort(srv.URL)
	reqs := []RepeaterRequest{
		{Scheme: "http", Host: u.Hostname(), Port: port, Method: "GET", Path: "/one", Headers: []Header{{Name: "X-Test", Value: "A"}}},
		{Scheme: "http", Host: u.Hostname(), Port: port, Method: "POST", Path: "/two", Headers: []Header{{Name: "Content-Type", Value: "text/plain"}}, BodyText: "body=old"},
		{Scheme: "http", Host: u.Hostname(), Port: port, Method: "GET", Path: "/three"},
	}
	flows, err := eng.SendRepeaterGroupSingle(reqs)
	if err != nil {
		t.Fatal(err)
	}
	if len(flows) != 3 {
		t.Fatalf("expected 3 flows, got %d", len(flows))
	}
	wantPaths := []string{"/one", "/two", "/three"}
	for i, f := range flows {
		if f.Status != 200 || f.Error != "" || !f.HasResponse || f.Source != "repeater" || f.Method != reqs[i].Method {
			t.Fatalf("flow %d wrong: %+v", i, f)
		}
		if !strings.Contains(f.Response.BodyText, "path="+wantPaths[i]) {
			t.Fatalf("flow %d response body wrong: %q", i, f.Response.BodyText)
		}
		if headerValue(f.Response.Headers, "X-Server") != "single" {
			t.Fatalf("flow %d response headers wrong: %+v", i, f.Response.Headers)
		}
	}
	if flows[1].Request.BodyText != "body=new" || flows[1].Response.BodyText != "path=/two body=body=new" {
		t.Fatalf("match & replace not applied in single-connection mode: req=%q resp=%q", flows[1].Request.BodyText, flows[1].Response.BodyText)
	}
	mu.Lock()
	defer mu.Unlock()
	if newConns != 1 {
		t.Fatalf("expected exactly 1 TCP connection for 3 requests, got %d", newConns)
	}
	if hits != 3 || strings.Join(paths, ",") != "/one,/two,/three" {
		t.Fatalf("origin saw wrong requests: hits=%d paths=%v", hits, paths)
	}
	if len(addrs) != 3 || addrs[0] != addrs[1] || addrs[1] != addrs[2] {
		t.Fatalf("requests did not share one client connection (remote addrs): %v", addrs)
	}
	if bodies[1] != "body=new" || bodies[2] != "" {
		t.Fatalf("origin bodies wrong: %v", bodies)
	}
	if _, total, _ := store.ListFlows(20, 0, ""); total != 3 {
		t.Fatalf("expected 3 persisted flows, got %d", total)
	}
	// Mixed targets are rejected before any dial.
	bad := []RepeaterRequest{reqs[0], {Scheme: "http", Host: u.Hostname(), Port: port + 1, Method: "GET", Path: "/x"}}
	if _, err := eng.SendRepeaterGroupSingle(bad); err == nil || !strings.Contains(err.Error(), "same scheme/host/port") {
		t.Fatalf("mixed targets should be rejected, got %v", err)
	}
	if _, err := eng.SendRepeaterGroupSingle(nil); err == nil {
		t.Fatal("empty group should be rejected")
	}
}

func TestRepeaterGroupSingleServerCloseAndDialError(t *testing.T) {
	var mu sync.Mutex
	var hits int
	var addrs []string
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		hits++
		addrs = append(addrs, r.RemoteAddr)
		mu.Unlock()
		if r.URL.Path == "/close" {
			w.Header().Set("Connection", "close")
		}
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprint(w, "ok "+r.URL.Path)
	})
	srv := httptest.NewUnstartedServer(handler)
	newConns := 0
	srv.Config.ConnState = func(c net.Conn, s http.ConnState) {
		if s == http.StateNew {
			mu.Lock()
			newConns++
			mu.Unlock()
		}
	}
	srv.Start()
	defer srv.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	u, _ := url.Parse(srv.URL)
	port := originPort(srv.URL)
	mk := func(path string) RepeaterRequest {
		return RepeaterRequest{Scheme: "http", Host: u.Hostname(), Port: port, Method: "GET", Path: path}
	}
	flows, err := eng.SendRepeaterGroupSingle([]RepeaterRequest{mk("/close"), mk("/after"), mk("/third")})
	if err != nil {
		t.Fatal(err)
	}
	if len(flows) != 3 {
		t.Fatalf("expected 3 flows (incl. not-sent errors), got %d", len(flows))
	}
	if flows[0].Status != 200 || flows[0].Error != "" {
		t.Fatalf("first flow should succeed: %+v", flows[0])
	}
	for i := 1; i < 3; i++ {
		if flows[i].Status != 502 || !strings.Contains(flows[i].Error, "connection closed by server after request 1") || !flows[i].HasResponse || !strings.Contains(flows[i].Response.BodyText, "dkproxy single connection") {
			t.Fatalf("flow %d should be marked not sent after server close: %+v", i, flows[i])
		}
	}
	mu.Lock()
	gotHits, gotConns := hits, newConns
	mu.Unlock()
	if gotHits != 1 || gotConns != 1 {
		t.Fatalf("server should see only /close over one connection: hits=%d conns=%d", gotHits, gotConns)
	}
	// Dial failure is a top-level error.
	srv.Close()
	_, err = eng.SendRepeaterGroupSingle([]RepeaterRequest{mk("/after")})
	if err == nil || !strings.Contains(err.Error(), "single connection dial failed") {
		t.Fatalf("dial to closed server should fail, got %v", err)
	}
}

func TestRepeaterGroupSingleTLS(t *testing.T) {
	var mu sync.Mutex
	var addrs []string
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		addrs = append(addrs, r.RemoteAddr)
		mu.Unlock()
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprint(w, "tls "+r.URL.Path)
	})
	srv := httptest.NewUnstartedServer(handler)
	newConns := 0
	srv.Config.ConnState = func(c net.Conn, s http.ConnState) {
		if s == http.StateNew {
			mu.Lock()
			newConns++
			mu.Unlock()
		}
	}
	srv.StartTLS()
	defer srv.Close()
	eng, _, _ := testEngine(t, defaultSettings()) // VerifyUpstream false -> self-signed accepted
	u, _ := url.Parse(srv.URL)
	port := originPort(srv.URL)
	reqs := []RepeaterRequest{
		{Scheme: "https", Host: u.Hostname(), Port: port, Method: "GET", Path: "/tls-one"},
		{Scheme: "https", Host: u.Hostname(), Port: port, Method: "GET", Path: "/tls-two"},
	}
	flows, err := eng.SendRepeaterGroupSingle(reqs)
	if err != nil {
		t.Fatal(err)
	}
	if len(flows) != 2 || flows[0].Status != 200 || flows[1].Status != 200 || !strings.Contains(flows[0].Response.BodyText, "tls /tls-one") || !strings.Contains(flows[1].Response.BodyText, "tls /tls-two") {
		t.Fatalf("TLS single-connection flows wrong: %+v", flows)
	}
	mu.Lock()
	defer mu.Unlock()
	if newConns != 1 || len(addrs) != 2 || addrs[0] != addrs[1] {
		t.Fatalf("TLS requests should share one connection: conns=%d addrs=%v", newConns, addrs)
	}
}

// R79 P7: a tab group's colour is persisted with the tab (Burp colours each group, picked in the
// Edit group dialog), and it survives a save/load round trip and a rename of the group.
func TestRepeaterTabGroupColorPersists(t *testing.T) {
	a := agentTestApp(t)
	store := a.store

	tab := RepeaterTab{Title: "1", Group: "Checkout", GroupColor: "#d6f5df"}
	is := RepeaterRequest{Scheme: "https", Host: "color.test", Port: 443, Method: "GET", Path: "/", Headers: []Header{{Name: "Host", Value: "color.test"}}}
	tab.Request = is
	if err := store.SaveRepeaterTab(&tab); err != nil {
		t.Fatal(err)
	}
	if tab.ID == 0 {
		t.Fatal("tab not saved")
	}
	list, err := store.ListRepeaterTabs()
	if err != nil {
		t.Fatal(err)
	}
	var got *RepeaterTab
	for i := range list {
		if list[i].ID == tab.ID {
			got = &list[i]
		}
	}
	if got == nil {
		t.Fatalf("saved tab missing: %+v", list)
	}
	if got.Group != "Checkout" || got.GroupColor != "#d6f5df" {
		t.Fatalf("group colour not persisted: group=%q color=%q", got.Group, got.GroupColor)
	}

	// Renaming the group and recolouring it updates the same row.
	got.Group = "Checkout flow"
	got.GroupColor = "#dbeafe"
	if err := store.SaveRepeaterTab(got); err != nil {
		t.Fatal(err)
	}
	list2, _ := store.ListRepeaterTabs()
	for _, x := range list2 {
		if x.ID == tab.ID {
			if x.Group != "Checkout flow" || x.GroupColor != "#dbeafe" {
				t.Fatalf("recolour not persisted: %+v", x)
			}
		}
	}

	// Removing the tab from the group clears both fields.
	for _, x := range list2 {
		if x.ID == tab.ID {
			x.Group = ""
			x.GroupColor = ""
			if err := store.SaveRepeaterTab(&x); err != nil {
				t.Fatal(err)
			}
		}
	}
	list3, _ := store.ListRepeaterTabs()
	for _, x := range list3 {
		if x.ID == tab.ID && (x.Group != "" || x.GroupColor != "") {
			t.Fatalf("ungrouping did not clear the group: %+v", x)
		}
	}
}
