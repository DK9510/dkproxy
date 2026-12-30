package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// R79 P51 — Burp's "Project → Collaborator" page: the private-server switch, the server location,
// "Poll over unencrypted HTTP" and "Run health check".

func TestCollabServerConfigDefaultsToPublicServer(t *testing.T) {
	app := agentTestApp(t)
	defer app.store.Close()
	cfg := app.GetCollabServerConfig()
	if cfg.UsePrivate || cfg.Domain != "oastify.com" || cfg.PollHost != "polling.oastify.com" || cfg.PollScheme != "https" {
		t.Fatalf("default collaborator config wrong: %+v", cfg)
	}
	if cfg.PollOverHTTP {
		t.Fatalf("poll over unencrypted HTTP must start off: %+v", cfg)
	}
}

func TestCollabPrivateServerLocationDerivesDomainAndPoll(t *testing.T) {
	app := agentTestApp(t)
	defer app.store.Close()

	cfg, err := app.SaveCollabServerConfig(CollabServerConfig{UsePrivate: true, ServerLocation: " X9.to. ", PollOverHTTP: true, PollInterval: 7})
	if err != nil {
		t.Fatalf("SaveCollabServerConfig: %v", err)
	}
	if !cfg.UsePrivate || cfg.ServerLocation != "x9.to" || cfg.Domain != "x9.to" {
		t.Fatalf("private server location not applied: %+v", cfg)
	}
	if cfg.PollHost != "polling.x9.to" || cfg.PollScheme != "http" || cfg.PollInterval != 7 {
		t.Fatalf("derived poll settings wrong: %+v", cfg)
	}

	// persisted per project: a fresh client on the same store reads it back
	c := newBurpCollabClient()
	c.AttachStore(app.store)
	reloaded := c.ServerConfig()
	if !reloaded.UsePrivate || reloaded.ServerLocation != "x9.to" || reloaded.PollHost != "polling.x9.to" || !reloaded.PollOverHTTP || reloaded.PollInterval != 7 {
		t.Fatalf("collaborator config did not persist: %+v", reloaded)
	}
	// payloads use the private server location
	host := ""
	for _, p := range c.Mint(1).Payloads {
		host = p.Host
	}
	if !strings.HasSuffix(host, ".x9.to") {
		t.Fatalf("payload host = %q, want a .x9.to host", host)
	}
	// the state carries the options to the Collaborator tab
	st := app.GetBurpCollabState()
	if !st.UsePrivate || st.ServerLocation != "x9.to" || !st.PollOverHTTP {
		t.Fatalf("BurpCollabState missing the private-server options: %+v", st)
	}

	// back to the public server: its domain and poll host, not the old location
	back, err := app.SaveCollabServerConfig(CollabServerConfig{UsePrivate: false, ServerLocation: "x9.to", PollOverHTTP: false, PollInterval: 5})
	if err != nil {
		t.Fatalf("SaveCollabServerConfig(public): %v", err)
	}
	if back.UsePrivate || back.Domain != "oastify.com" || back.PollHost != "polling.oastify.com" || back.PollScheme != "https" {
		t.Fatalf("switching back to the public server did not reset domain/poll: %+v", back)
	}

	// a location must be a bare hostname
	for _, bad := range []string{"https://x9.to/poll", "x9.to:8080", "x9", "  "} {
		if _, err := app.SaveCollabServerConfig(CollabServerConfig{UsePrivate: true, ServerLocation: bad}); err == nil {
			t.Fatalf("location %q should be refused", bad)
		}
	}
	if got := app.GetCollabServerConfig(); got.UsePrivate || got.Domain != "oastify.com" {
		t.Fatalf("a refused location must not change the config: %+v", got)
	}
}

func TestCollabHealthCheck(t *testing.T) {
	app := agentTestApp(t)
	defer app.store.Close()
	c := app.burpCollabClient()
	c.store = app.store

	// a private Collaborator server that answers the poll API
	jsonSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/burpresults") || r.URL.Query().Get("biid") == "" {
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"responses":[]}`))
	}))
	defer jsonSrv.Close()
	c.mu.Lock()
	c.pollHost = strings.TrimPrefix(jsonSrv.URL, "http://")
	c.pollScheme = "http"
	c.mu.Unlock()
	h := c.HealthCheck()
	if !h.OK || h.HTTPStatus != 200 || !strings.Contains(h.Message, "answered the poll API") {
		t.Fatalf("health check on a working server: %+v", h)
	}
	if !strings.HasPrefix(h.PollURL, "http://"+strings.TrimPrefix(jsonSrv.URL, "http://")+"/burpresults?biid=") {
		t.Fatalf("health check did not report the poll URL it used: %s", h.PollURL)
	}
	if h.CheckedAt == 0 || h.Server != strings.TrimPrefix(jsonSrv.URL, "http://") {
		t.Fatalf("health check result incomplete: %+v", h)
	}

	// the classic wrong location: the web site answers with HTML
	htmlSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte("<!doctype html><html><title>Collaborator</title></html>"))
	}))
	defer htmlSrv.Close()
	c.mu.Lock()
	c.pollHost = strings.TrimPrefix(htmlSrv.URL, "http://")
	c.mu.Unlock()
	h = c.HealthCheck()
	if h.OK || !strings.Contains(h.Message, "HTML page") {
		t.Fatalf("an HTML answer must be reported as a wrong location: %+v", h)
	}

	// an error status
	badSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(502)
	}))
	defer badSrv.Close()
	c.mu.Lock()
	c.pollHost = strings.TrimPrefix(badSrv.URL, "http://")
	c.mu.Unlock()
	if h = c.HealthCheck(); h.OK || h.HTTPStatus != 502 || !strings.Contains(h.Message, "HTTP 502") {
		t.Fatalf("a 502 must be reported: %+v", h)
	}

	// an unreachable server
	c.mu.Lock()
	c.pollHost = "127.0.0.1:1"
	c.mu.Unlock()
	if h = c.HealthCheck(); h.OK || !strings.Contains(h.Message, "could not connect") {
		t.Fatalf("an unreachable server must be reported: %+v", h)
	}
}

// TestCollabPollUsesUnencryptedHTTPOption — "Poll over unencrypted HTTP" changes the scheme the poll
// request is sent with, and the private location is what gets polled.
func TestCollabPollUsesUnencryptedHTTPOption(t *testing.T) {
	app := agentTestApp(t)
	defer app.store.Close()
	var gotScheme, gotHost, gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotHost, gotPath = r.Host, r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"responses":[]}`))
	}))
	defer srv.Close()
	hostPort := strings.TrimPrefix(srv.URL, "http://")

	c := app.burpCollabClient()
	c.store = app.store
	c.mu.Lock()
	c.pollHost = hostPort
	c.pollScheme = ""
	c.pollOverHTTP = true
	c.mu.Unlock()
	c.mu.Lock()
	gotScheme = c.schemeLocked()
	c.mu.Unlock()
	if gotScheme != "http" {
		t.Fatalf("schemeLocked with poll-over-HTTP on = %q, want http", gotScheme)
	}
	res := c.Poll(app.store)
	if res.Error != "" {
		t.Fatalf("poll failed: %s", res.Error)
	}
	if gotHost != hostPort || gotPath != "/burpresults" {
		t.Fatalf("poll went to %s%s, want %s/burpresults", gotHost, gotPath, hostPort)
	}
}
