package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
)

// TestRepeaterRedirectModes covers R56: Burp-style Repeater redirect modes
// (never / onsite / inscope / always), legacy FollowRedirects fallback, manual-follow precondition
// (3xx returned unfollowed), redirect cookie processing, redirect loop cap and validation.
func TestRepeaterRedirectModes(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())

	var mu sync.Mutex
	var cookieEndSaw string
	// Server B (reached via the hostname "localhost" → off-site for a 127.0.0.1 target).
	srvB := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "offsite-landed")
	}))
	defer srvB.Close()
	uB, _ := url.Parse(srvB.URL)
	portB := uB.Port()

	mux := http.NewServeMux()
	mux.HandleFunc("/r/end", func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "landed") })
	mux.HandleFunc("/r/start", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/r/end", http.StatusFound) })
	mux.HandleFunc("/r/offsite", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://localhost:"+portB+"/other", http.StatusFound)
	})
	mux.HandleFunc("/r/cookie", func(w http.ResponseWriter, r *http.Request) {
		http.SetCookie(w, &http.Cookie{Name: "sid", Value: "abc123", Path: "/"})
		http.Redirect(w, r, "/r/cookie-end", http.StatusFound)
	})
	mux.HandleFunc("/r/cookie-end", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		cookieEndSaw = r.Header.Get("Cookie")
		mu.Unlock()
		fmt.Fprint(w, "cookie-end")
	})
	mux.HandleFunc("/r/loop", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/r/loop", http.StatusFound) })
	srvA := httptest.NewServer(mux)
	defer srvA.Close()
	uA, _ := url.Parse(srvA.URL)
	hostA, portA := uA.Hostname(), uA.Port()
	toPort := func(s string) int {
		n := 0
		fmt.Sscanf(s, "%d", &n)
		return n
	}

	send := func(path, mode string, follow bool, useJar bool) Flow {
		t.Helper()
		f, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: hostA, Port: toPort(portA), Method: "GET", Path: path, RedirectMode: mode, FollowRedirects: follow, UseCookieJar: useJar})
		if err != nil {
			t.Fatalf("SendRepeater(%s, mode=%q) error: %v", path, mode, err)
		}
		return f
	}
	body := func(f Flow) string { return string(f.Response.Bytes()) }
	loc := func(f Flow) string {
		for _, h := range f.Response.Headers {
			if strings.EqualFold(h.Name, "location") {
				return h.Value
			}
		}
		return ""
	}

	// 1) never: 302 returned unfollowed with Location (the Follow redirection precondition).
	f := send("/r/start", "never", false, false)
	if f.Status != 302 || !f.HasResponse || body(f) == "landed" || !strings.Contains(loc(f), "/r/end") {
		t.Fatalf("never mode should return the 302 unfollowed: status=%d body=%q loc=%q err=%q", f.Status, body(f), loc(f), f.Error)
	}
	// 2) always: follows to 200 "landed".
	f = send("/r/start", "always", false, false)
	if f.Error != "" || f.Status != 200 || body(f) != "landed" {
		t.Fatalf("always mode should follow to /r/end: status=%d body=%q err=%q", f.Status, body(f), f.Error)
	}
	// 3) legacy FollowRedirects=true with empty RedirectMode behaves as always.
	f = send("/r/start", "", true, false)
	if f.Status != 200 || body(f) != "landed" {
		t.Fatalf("legacy FollowRedirects=true should follow: status=%d body=%q err=%q", f.Status, body(f), f.Error)
	}
	// legacy FollowRedirects=false with empty mode = never.
	f = send("/r/start", "", false, false)
	if f.Status != 302 {
		t.Fatalf("legacy FollowRedirects=false should not follow: status=%d", f.Status)
	}
	// 4) onsite: same host → followed; different hostname (localhost) → not followed.
	f = send("/r/start", "onsite", false, false)
	if f.Status != 200 || body(f) != "landed" {
		t.Fatalf("onsite mode should follow same-host redirect: status=%d body=%q err=%q", f.Status, body(f), f.Error)
	}
	f = send("/r/offsite", "onsite", false, false)
	if f.Status != 302 || !strings.Contains(loc(f), "localhost:"+portB) {
		t.Fatalf("onsite mode should NOT follow an off-site (localhost) redirect: status=%d loc=%q err=%q", f.Status, loc(f), f.Error)
	}
	// 5) inscope: scope includes only localhost (off-site target) but not 127.0.0.1 → same-host redirect not followed.
	s := eng.Settings()
	s.ScopeInclude = []string{"http://localhost:" + portB + "/*"}
	eng.UpdateSettings(s)
	f = send("/r/start", "inscope", false, false)
	if f.Status != 302 {
		t.Fatalf("inscope mode should not follow a redirect whose destination is out of scope: status=%d loc=%q err=%q", f.Status, loc(f), f.Error)
	}
	// scope includes the off-site localhost target → /r/offsite is followed.
	f = send("/r/offsite", "inscope", false, false)
	if f.Status != 200 || body(f) != "offsite-landed" {
		t.Fatalf("inscope mode should follow a redirect whose destination is in scope: status=%d body=%q err=%q", f.Status, body(f), f.Error)
	}
	// add 127.0.0.1 to scope → /r/start now followed under inscope.
	s.ScopeInclude = []string{"http://localhost:" + portB + "/*", "http://127.0.0.1:" + portA + "/*"}
	eng.UpdateSettings(s)
	f = send("/r/start", "inscope", false, false)
	if f.Status != 200 || body(f) != "landed" {
		t.Fatalf("inscope mode should follow when destination is in scope: status=%d body=%q err=%q", f.Status, body(f), f.Error)
	}
	// 6) cookies set on a redirect response are processed on the followed hop even without the jar.
	mu.Lock()
	cookieEndSaw = ""
	mu.Unlock()
	f = send("/r/cookie", "always", false, false)
	if f.Status != 200 || body(f) != "cookie-end" {
		t.Fatalf("redirect chain with cookie should land on /r/cookie-end: status=%d body=%q err=%q", f.Status, body(f), f.Error)
	}
	mu.Lock()
	saw := cookieEndSaw
	mu.Unlock()
	if !strings.Contains(saw, "sid=abc123") {
		t.Fatalf("cookie set by the redirect response was not sent to the target hop: Cookie=%q", saw)
	}
	// 7) redirect loop is capped (10) with a clear error.
	f = send("/r/loop", "always", false, false)
	if f.Status != 502 || !strings.Contains(f.Error, "stopped after 10 redirects") {
		t.Fatalf("redirect loop should stop after 10 redirects: status=%d err=%q", f.Status, f.Error)
	}
	// 8) invalid mode rejected by the send entry points.
	if _, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: hostA, Port: toPort(portA), Method: "GET", Path: "/r/start", RedirectMode: "sideways"}); err == nil || !strings.Contains(err.Error(), "unsupported redirect mode") {
		t.Fatalf("invalid redirect mode should error, got %v", err)
	}
	if _, err := eng.SendRepeaterCancelable(RepeaterRequest{Scheme: "http", Host: hostA, Port: toPort(portA), Method: "GET", Path: "/r/start", RedirectMode: "sideways"}, "k"); err == nil || !strings.Contains(err.Error(), "unsupported redirect mode") {
		t.Fatalf("SendRepeaterCancelable invalid redirect mode should error, got %v", err)
	}
}

// TestNormalizeRedirectModeSettings checks the settings normalisation of RepeaterRedirectMode
// (aliases, legacy boolean fallback, mirror to RepeaterFollowRedirects).
func TestNormalizeRedirectModeSettings(t *testing.T) {
	for in, want := range map[string]string{"never": "never", "on-site": "onsite", "In-Scope": "inscope", "ALWAYS": "always", "true": "always", "": ""} {
		if got := normalizeRedirectMode(in); got != want {
			t.Fatalf("normalizeRedirectMode(%q) = %q, want %q", in, got, want)
		}
	}
	got := normalizeSettings(Settings{RepeaterRedirectMode: "on-site"})
	if got.RepeaterRedirectMode != "onsite" || got.RepeaterFollowRedirects {
		t.Fatalf("on-site normalisation wrong: %+v", got)
	}
	got = normalizeSettings(Settings{RepeaterFollowRedirects: true})
	if got.RepeaterRedirectMode != "always" || !got.RepeaterFollowRedirects {
		t.Fatalf("legacy follow=true should derive always: %+v", got)
	}
	got = normalizeSettings(Settings{})
	if got.RepeaterRedirectMode != "never" || got.RepeaterFollowRedirects {
		t.Fatalf("empty should default never: %+v", got)
	}
	got = normalizeSettings(Settings{RepeaterRedirectMode: "always"})
	if !got.RepeaterFollowRedirects {
		t.Fatalf("always should mirror RepeaterFollowRedirects=true: %+v", got)
	}
}
