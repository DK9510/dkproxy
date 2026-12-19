package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// TestCookieJarManager covers R63: the project cookie jar manager — list, edit/add, remove and
// clear the in-memory project cookie jar through the App bindings, verified end-to-end by sending
// jar-carrying Repeater requests to a local origin that reports the Cookie header it receives.
func TestCookieJarManager(t *testing.T) {
	eng, store, ca := testEngine(t, defaultSettings())
	app := &App{store: store, engine: eng, ca: ca}

	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/set":
			http.SetCookie(w, &http.Cookie{Name: "sid", Value: "abc123", Path: "/", HttpOnly: true})
			http.SetCookie(w, &http.Cookie{Name: "theme", Value: "dark", Path: "/"})
			fmt.Fprint(w, "set")
		case "/echo":
			fmt.Fprint(w, "cookie:"+r.Header.Get("Cookie"))
		default:
			fmt.Fprint(w, "ok")
		}
	}))
	defer origin.Close()
	ou, _ := url.Parse(origin.URL)
	host := ou.Hostname()
	port := 0
	fmt.Sscanf(ou.Port(), "%d", &port)

	send := func(path string, useJar bool) Flow {
		t.Helper()
		f, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: host, Port: port, Method: "GET", Path: path, UseCookieJar: useJar})
		if err != nil {
			t.Fatalf("SendRepeater(%s): %v", path, err)
		}
		return f
	}

	// 1) seed cookies through a jar-carrying request; they appear in the manager.
	if f := send("/set", true); f.Status != 200 {
		t.Fatalf("seed request failed: status=%d err=%q", f.Status, f.Error)
	}
	jar := app.GetCookieJar()
	got := map[string]CookieJarEntry{}
	for _, e := range jar.Entries {
		got[e.Name] = e
	}
	if len(jar.Entries) != 2 || got["sid"].Value != "abc123" || got["sid"].Domain != host || got["sid"].Path != "/" || !got["sid"].HttpOnly || got["sid"].Secure {
		t.Fatalf("seeded cookies wrong: %+v", jar.Entries)
	}
	if got["theme"].Value != "dark" || got["theme"].HttpOnly {
		t.Fatalf("theme cookie wrong: %+v", got["theme"])
	}
	if jar.URLCount == 0 {
		t.Fatalf("jar should track at least one URL")
	}

	// 2) echo receives both cookies.
	if b := string(send("/echo", true).Response.Bytes()); !strings.Contains(b, "sid=abc123") || !strings.Contains(b, "theme=dark") {
		t.Fatalf("echo should see seeded cookies: %q", b)
	}

	// 3) edit theme → light and add extra=xyz.
	if err := app.SaveCookieJarEntry(CookieJarRequest{Domain: host, Path: "/", Name: "theme", Value: "light"}); err != nil {
		t.Fatalf("edit cookie: %v", err)
	}
	if err := app.SaveCookieJarEntry(CookieJarRequest{Domain: host, Path: "/", Name: "extra", Value: "xyz", HttpOnly: true}); err != nil {
		t.Fatalf("add cookie: %v", err)
	}
	jar = app.GetCookieJar()
	got = map[string]CookieJarEntry{}
	for _, e := range jar.Entries {
		got[e.Name] = e
	}
	if len(jar.Entries) != 3 || got["theme"].Value != "light" || got["extra"].Value != "xyz" || !got["extra"].HttpOnly || got["sid"].Value != "abc123" {
		t.Fatalf("after edit/add jar wrong: %+v", jar.Entries)
	}
	b := string(send("/echo", true).Response.Bytes())
	if !strings.Contains(b, "theme=light") || !strings.Contains(b, "extra=xyz") || !strings.Contains(b, "sid=abc123") || strings.Contains(b, "theme=dark") {
		t.Fatalf("echo after edit/add wrong: %q", b)
	}

	// 4) delete theme → gone from manager and from the outgoing Cookie header.
	if err := app.DeleteCookieJarEntry(host, "/", "theme"); err != nil {
		t.Fatalf("delete cookie: %v", err)
	}
	jar = app.GetCookieJar()
	for _, e := range jar.Entries {
		if e.Name == "theme" {
			t.Fatalf("deleted cookie still listed: %+v", jar.Entries)
		}
	}
	b = string(send("/echo", true).Response.Bytes())
	if strings.Contains(b, "theme=") || !strings.Contains(b, "sid=abc123") || !strings.Contains(b, "extra=xyz") {
		t.Fatalf("echo after delete wrong: %q", b)
	}

	// 5) clear jar → empty manager and no cookies sent.
	if err := app.ClearCookieJar(); err != nil {
		t.Fatalf("clear jar: %v", err)
	}
	jar = app.GetCookieJar()
	if len(jar.Entries) != 0 {
		t.Fatalf("cleared jar should be empty: %+v", jar.Entries)
	}
	b = string(send("/echo", true).Response.Bytes())
	if b != "cookie:" {
		t.Fatalf("cleared jar should send no Cookie header: %q", b)
	}

	// 6) validation + no-project behaviour.
	if err := eng.SaveCookieJarEntry(CookieJarRequest{Domain: host, Name: ""}); err == nil || !strings.Contains(err.Error(), "name is required") {
		t.Fatalf("empty cookie name should error, got %v", err)
	}
	if err := eng.SaveCookieJarEntry(CookieJarRequest{Domain: "", Name: "x"}); err == nil || !strings.Contains(err.Error(), "domain is required") {
		t.Fatalf("empty cookie domain should error, got %v", err)
	}
	if err := eng.DeleteCookieJarEntry("", "/", "x"); err == nil {
		t.Fatalf("delete with empty domain should error")
	}
	empty := &App{}
	if st := empty.GetCookieJar(); len(st.Entries) != 0 {
		t.Fatalf("no-project GetCookieJar should be empty: %+v", st)
	}
	if err := empty.SaveCookieJarEntry(CookieJarRequest{Domain: "x.test", Name: "a", Value: "b"}); err == nil {
		t.Fatalf("no-project SaveCookieJarEntry should error")
	}
	if err := empty.ClearCookieJar(); err == nil {
		t.Fatalf("no-project ClearCookieJar should error")
	}
}
