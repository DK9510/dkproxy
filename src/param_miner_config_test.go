package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
)

// pm35Fixture is the origin the Attack-config tests run against: it only reacts to the query
// parameter `debug`, and records every request it sees (path + query + headers) so the tests can
// assert what the engine actually put on the wire.
type pm35Fixture struct {
	srv     *httptest.Server
	host    string
	port    int
	mu      sync.Mutex
	paths   []string
	headers []http.Header
}

func newPM35Fixture(t *testing.T) *pm35Fixture {
	t.Helper()
	fx := &pm35Fixture{}
	fx.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fx.mu.Lock()
		fx.paths = append(fx.paths, r.URL.RequestURI())
		fx.headers = append(fx.headers, r.Header.Clone())
		fx.mu.Unlock()
		w.Header().Set("Content-Type", "text/plain")
		if r.URL.Query().Get("debug") != "" {
			fmt.Fprint(w, "debug mode enabled: verbose trace output for development (longer body)")
			return
		}
		fmt.Fprint(w, "base")
	}))
	t.Cleanup(fx.srv.Close)
	u, _ := url.Parse(fx.srv.URL)
	fx.host = u.Hostname()
	fmt.Sscanf(u.Port(), "%d", &fx.port)
	return fx
}

func (fx *pm35Fixture) seen() ([]string, []http.Header) {
	fx.mu.Lock()
	defer fx.mu.Unlock()
	return append([]string(nil), fx.paths...), append([]http.Header(nil), fx.headers...)
}

func (fx *pm35Fixture) reset() {
	fx.mu.Lock()
	defer fx.mu.Unlock()
	fx.paths, fx.headers = nil, nil
}

// pm35SeedFlow stores one captured flow against the fixture so ParamMineFlow has something to mine.
func pm35SeedFlow(t *testing.T, a *App, fx *pm35Fixture, path string) Flow {
	t.Helper()
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: fx.host, Port: fx.port,
		Method: "GET", Path: path, Status: 200, URL: fmt.Sprintf("http://%s:%d%s", fx.host, fx.port, path)}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: fmt.Sprintf("%s:%d", fx.host, fx.port)}}, nil)
	f.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("base"))
	f.HasResponse, f.InScope = true, true
	if err := a.store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	return f
}

func pm35SetConfig(t *testing.T, a *App, mutate func(c *ParamMinerConfig)) ParamMinerConfig {
	t.Helper()
	cfg := a.ParamMinerConfig()
	mutate(&cfg)
	saved, err := a.SaveParamMinerConfig(cfg)
	if err != nil {
		t.Fatalf("SaveParamMinerConfig: %v", err)
	}
	return saved
}

// R79 P35 — a confirmed hit records BOTH request/response pairs on the issue: Request 1/Response 1
// without the parameter (the baseline) and Request 2/Response 2 with it, so the issue detail can
// show both sides of the difference (Burp's issue viewer).
func TestParamMinerIssueCarriesBothMessages(t *testing.T) {
	fx := newPM35Fixture(t)
	a := agentTestApp(t)
	f := pm35SeedFlow(t, a, fx, "/mine")
	pm35SetConfig(t, a, func(c *ParamMinerConfig) {
		c.UseBasicWordlist = false
		c.UseCustomWordlist = true
		c.CustomWordlistPath = writeTempWordlist(t, []string{"debug"})
	})

	res, err := a.ParamMineFlow(f.ID, "params")
	if err != nil {
		t.Fatalf("ParamMineFlow: %v", err)
	}
	if len(res.Hits) != 1 || res.Hits[0].Name != "debug" || !res.Hits[0].Confirmed {
		t.Fatalf("expected one confirmed `debug` hit: %+v", res.Hits)
	}
	if res.Hits[0].ProbeValue == "" || !strings.Contains(res.Hits[0].Evidence, "baseline") {
		t.Fatalf("hit should carry the probe value and the baseline/probe evidence: %+v", res.Hits[0])
	}

	issues, _, err := a.store.ListIssues(IssueFilter{})
	if err != nil || len(issues) != 1 {
		t.Fatalf("expected exactly one issue, got %d (err=%v)", len(issues), err)
	}
	msgs, err := a.GetIssueMessages(issues[0].ID)
	if err != nil {
		t.Fatalf("GetIssueMessages: %v", err)
	}
	if len(msgs) != 2 {
		t.Fatalf("an issue must carry both pairs (without and with the parameter), got %d: %+v", len(msgs), msgs)
	}
	base, probe := msgs[0], msgs[1]
	if base.Label != "Request 1" || probe.Label != "Request 2" || base.Ordinal != 0 || probe.Ordinal != 1 {
		t.Fatalf("pair labels/order wrong: %q/%q %d/%d", base.Label, probe.Label, base.Ordinal, probe.Ordinal)
	}
	if !strings.Contains(base.Caption, "Without parameter") || !strings.Contains(probe.Caption, "With parameter: debug=") {
		t.Fatalf("captions wrong: %q / %q", base.Caption, probe.Caption)
	}
	// the baseline request must NOT carry the parameter; the probe request must
	if strings.Contains(base.Request, "debug=") {
		t.Fatalf("the baseline request must not carry the hidden parameter:\n%s", base.Request)
	}
	if !strings.Contains(probe.Request, "debug=") || !strings.Contains(probe.Request, res.Hits[0].ProbeValue) {
		t.Fatalf("the probe request must carry debug=<value>:\n%s", probe.Request)
	}
	if !strings.HasPrefix(base.Request, "GET /mine") || !strings.Contains(base.Request, " HTTP/1.1") || !strings.Contains(base.Request, "Host: ") {
		t.Fatalf("the recorded request is not a raw HTTP request:\n%s", base.Request)
	}
	// the responses must be the two different bodies the origin sent
	if !strings.Contains(base.Response, "base") || strings.Contains(base.Response, "debug mode enabled") {
		t.Fatalf("the baseline response should be the plain body:\n%s", base.Response)
	}
	if !strings.Contains(probe.Response, "debug mode enabled") || !strings.HasPrefix(probe.Response, "HTTP/1.1 200") {
		t.Fatalf("the probe response should be the debug body with a status line:\n%s", probe.Response)
	}
	// deleting the issue takes its pairs with it
	if err := a.DeleteIssue(issues[0].ID); err != nil {
		t.Fatal(err)
	}
	if left, _ := a.GetIssueMessages(issues[0].ID); len(left) != 0 {
		t.Fatalf("deleting the issue must delete its messages, %d left", len(left))
	}
}

// writeTempWordlist writes a one-name-per-line wordlist into the test's temp dir.
func writeTempWordlist(t *testing.T, names []string) string {
	t.Helper()
	dir := t.TempDir()
	path := dir + string('/') + "words.txt"
	if err := os.WriteFile(path, []byte(strings.Join(names, "\n")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

// R79 P35 — the Attack config's scanning filters decide whether a request is probed at all, and the
// result says why it was skipped.
func TestParamMinerConfigFiltersSkipRun(t *testing.T) {
	fx := newPM35Fixture(t)
	a := agentTestApp(t)
	f := pm35SeedFlow(t, a, fx, "/filtered")

	// a URL filter that does not match the target URL skips the run
	pm35SetConfig(t, a, func(c *ParamMinerConfig) { c.Filter = "^/nope$" })
	res, err := a.ParamMineFlow(f.ID, "params")
	if err != nil {
		t.Fatal(err)
	}
	if res.Tested != 0 || len(res.Hits) != 0 || !strings.Contains(res.Skipped, "filter") {
		t.Fatalf("non-matching filter should skip the run: tested=%d skipped=%q", res.Tested, res.Skipped)
	}

	// a matching filter runs
	pm35SetConfig(t, a, func(c *ParamMinerConfig) { c.Filter = "/filtered" })
	res, _ = a.ParamMineFlow(f.ID, "params")
	if res.Skipped != "" || res.Tested == 0 {
		t.Fatalf("a matching filter should run: tested=%d skipped=%q", res.Tested, res.Skipped)
	}

	// mimetype-filter / resp-filter test the baseline response
	pm35SetConfig(t, a, func(c *ParamMinerConfig) { c.MimeTypeFilter = "text/html"; c.Filter = "" })
	res, _ = a.ParamMineFlow(f.ID, "params")
	if res.Tested != 0 || !strings.Contains(res.Skipped, "mimetype-filter") {
		t.Fatalf("mimetype-filter should skip a text/plain baseline: tested=%d skipped=%q", res.Tested, res.Skipped)
	}
	pm35SetConfig(t, a, func(c *ParamMinerConfig) { c.MimeTypeFilter = ""; c.RespFilter = "^debug" })
	res, _ = a.ParamMineFlow(f.ID, "params")
	if res.Tested != 0 || !strings.Contains(res.Skipped, "resp-filter") {
		t.Fatalf("resp-filter should skip a baseline whose body does not match: tested=%d skipped=%q", res.Tested, res.Skipped)
	}

	// filter HTTP only affects https targets (this fixture is http, so it still runs)
	pm35SetConfig(t, a, func(c *ParamMinerConfig) { c.RespFilter = ""; c.FilterHTTP = true })
	res, _ = a.ParamMineFlow(f.ID, "params")
	if res.Skipped != "" {
		t.Fatalf("filter HTTP must not skip an http target: %q", res.Skipped)
	}
}

// R79 P35 — max param length drops long candidates, and the wordlist switches decide which sources
// feed the candidate list.
func TestParamMinerConfigWordlistOptions(t *testing.T) {
	fx := newPM35Fixture(t)
	a := agentTestApp(t)
	f := pm35SeedFlow(t, a, fx, "/words")

	// basic list + max length 3: `debug` (5 chars) can never be probed
	pm35SetConfig(t, a, func(c *ParamMinerConfig) {
		c.UseBasicWordlist, c.UseBonusWordlist = true, false
		c.MaxParamLength = 3
	})
	res, _ := a.ParamMineFlow(f.ID, "params")
	if len(res.Hits) != 0 {
		t.Fatalf("max param length 3 must not probe `debug`: %+v", res.Hits)
	}
	if res.Tested == 0 {
		t.Fatal("short candidates should still be probed")
	}

	// a custom wordlist alone: exactly one candidate
	pm35SetConfig(t, a, func(c *ParamMinerConfig) {
		c.UseBasicWordlist, c.UseBonusWordlist = false, false
		c.UseCustomWordlist = true
		c.CustomWordlistPath = writeTempWordlist(t, []string{"# comment", "debug", "debug", ""})
		c.MaxParamLength = 32
	})
	res, _ = a.ParamMineFlow(f.ID, "params")
	if res.Tested != 1 || len(res.Hits) != 1 || res.Hits[0].Name != "debug" {
		t.Fatalf("custom wordlist run wrong: tested=%d hits=%+v", res.Tested, res.Hits)
	}

	// an unreadable custom wordlist is reported, not silently turned into an empty run
	pm35SetConfig(t, a, func(c *ParamMinerConfig) { c.CustomWordlistPath = "/definitely/not/here.txt" })
	res, _ = a.ParamMineFlow(f.ID, "params")
	if res.Tested != 0 || !strings.Contains(res.Skipped, "custom wordlist could not be read") {
		t.Fatalf("unreadable custom wordlist should skip with a reason: %q", res.Skipped)
	}

	// skip boring words: a name already in the request is never probed
	fa := pm35SeedFlow(t, a, fx, "/words?debug=already")
	pm35SetConfig(t, a, func(c *ParamMinerConfig) {
		c.UseCustomWordlist, c.UseCustomWordlist = false, false
		c.UseCustomWordlist = false
		c.UseBasicWordlist, c.UseBonusWordlist = true, false
		c.SkipBoringWords = true
	})
	res, _ = a.ParamMineFlow(fa.ID, "params")
	for _, h := range res.Hits {
		if h.Name == "debug" {
			t.Fatalf("skip boring words: `debug` is already in the request and must not be reported: %+v", h)
		}
	}
}

// R79 P35 — the cachebuster group really adds cachebusters to every request of the run (baseline
// included), and the canary/force-canary options decide the probe value.
func TestParamMinerConfigCachebustersAndCanary(t *testing.T) {
	fx := newPM35Fixture(t)
	a := agentTestApp(t)
	f := pm35SeedFlow(t, a, fx, "/cb")

	pm35SetConfig(t, a, func(c *ParamMinerConfig) {
		c.UseBasicWordlist, c.UseBonusWordlist = false, false
		c.UseCustomWordlist = true
		c.CustomWordlistPath = writeTempWordlist(t, []string{"debug"})
		c.Canary = "cbcanary"
		c.IncludeQueryParamCB = true
		c.IncludeOriginCB = true
		c.IncludeViaCB = false
		c.IncludePathCB = false
		c.MiscHeaderCB = false
		c.CustomHeaderCB = "X-My-Buster"
	})
	fx.reset()
	res, err := a.ParamMineFlow(f.ID, "params")
	if err != nil {
		t.Fatalf("ParamMineFlow: %v", err)
	}
	if len(res.Hits) != 1 {
		t.Fatalf("the probe behind the cachebuster must still find debug: %+v", res.Hits)
	}
	paths, hdrs := fx.seen()
	if len(paths) == 0 {
		t.Fatal("the origin saw no requests")
	}
	for _, p := range paths {
		if !strings.Contains(p, "cb=cbcanary") {
			t.Fatalf("include query-param in cachebusters: request missing cb=cbcanary: %s", p)
		}
	}
	for i, h := range hdrs {
		if h.Get("Origin") != "https://cbcanary.invalid" {
			t.Fatalf("include origin in cachebusters: request %d Origin=%q", i, h.Get("Origin"))
		}
		if h.Get("X-My-Buster") != "cbcanary" {
			t.Fatalf("custom header cachebuster missing: %q", h.Get("X-My-Buster"))
		}
		if h.Get("Via") != "" {
			t.Fatalf("include via is off, yet Via=%q", h.Get("Via"))
		}
	}
	// the probe carried the canary as its value seed
	if !strings.Contains(res.Hits[0].ProbeValue, "cbcanary") {
		t.Fatalf("probe value should be seeded from the canary: %q", res.Hits[0].ProbeValue)
	}

	// force canary: the exact value is sent
	pm35SetConfig(t, a, func(c *ParamMinerConfig) {
		c.IncludeQueryParamCB, c.IncludeOriginCB, c.CustomHeaderCB = false, false, ""
		c.ForceCanary = "f0rced"
	})
	res, _ = a.ParamMineFlow(f.ID, "params")
	if len(res.Hits) != 1 || res.Hits[0].ProbeValue != "f0rced" {
		t.Fatalf("force canary should send the exact value: %+v", res.Hits)
	}
	paths, _ = fx.seen()
	if !strings.Contains(paths[len(paths)-1], "debug=f0rced") && !strings.Contains(strings.Join(paths, " "), "debug=f0rced") {
		t.Fatalf("force canary value never reached the origin: %v", paths)
	}
}

// R79 P35 — confirmations, baseline size and the host bookkeeping options all change what the
// engine does, measured at the origin.
func TestParamMinerConfigConfirmationsAndHosts(t *testing.T) {
	fx := newPM35Fixture(t)
	a := agentTestApp(t)
	f := pm35SeedFlow(t, a, fx, "/conf")

	pm35SetConfig(t, a, func(c *ParamMinerConfig) {
		c.UseBasicWordlist, c.UseBonusWordlist = false, false
		c.UseCustomWordlist = true
		c.CustomWordlistPath = writeTempWordlist(t, []string{"debug"})
		c.BaselineSize = 2
		c.Confirmations = 3
		c.ThreadPoolSize = 1
		c.QuantitativeKeys = []string{} // the time key would add QuantConfirmations baseline samples
	})

	fx.reset()
	res, err := a.ParamMineFlow(f.ID, "params")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 1 || !res.Hits[0].Confirmed {
		t.Fatalf("expected one confirmed hit: %+v", res.Hits)
	}
	paths, _ := fx.seen()
	// baseline 2 + probe 1 + confirmations 3 = 6 requests
	if len(paths) != 6 {
		t.Fatalf("expected 2 baseline + 1 probe + 3 confirmations = 6 requests, origin saw %d", len(paths))
	}

	// Confirmations = 1 costs 2 fewer requests
	pm35SetConfig(t, a, func(c *ParamMinerConfig) { c.Confirmations = 1 })
	fx.reset()
	if _, err := a.ParamMineFlow(f.ID, "params"); err != nil {
		t.Fatal(err)
	}
	paths, _ = fx.seen()
	if len(paths) != 4 {
		t.Fatalf("confirmations=1 should send 2 baseline + 1 probe + 1 confirmation = 4, saw %d", len(paths))
	}

	// the quantitative time key adds its own baseline samples (measured at the origin)
	pm35SetConfig(t, a, func(c *ParamMinerConfig) { c.QuantitativeKeys = []string{"time"}; c.QuantConfirmations = 7 })
	fx.reset()
	if _, err := a.ParamMineFlow(f.ID, "params"); err != nil {
		t.Fatal(err)
	}
	paths, _ = fx.seen()
	if len(paths) != 2+7+1+1 {
		t.Fatalf("time key should add 7 timing samples (2 baseline + 7 + 1 probe + 1 confirmation = 11), saw %d", len(paths))
	}
	pm35SetConfig(t, a, func(c *ParamMinerConfig) { c.QuantitativeKeys = []string{} })
	fx.reset()
	if _, err := a.ParamMineFlow(f.ID, "params"); err != nil {
		t.Fatal(err)
	}

	// skip vulnerable hosts: this host now has a Param Miner issue, so the next run is skipped
	pm35SetConfig(t, a, func(c *ParamMinerConfig) { c.SkipVulnerableHosts = true })
	res, _ = a.ParamMineFlow(f.ID, "params")
	if res.Tested != 0 || !strings.Contains(res.Skipped, "skip vulnerable hosts") {
		t.Fatalf("skip vulnerable hosts should skip a host that already has an issue: %q", res.Skipped)
	}

	// skip flagged hosts only skips when the issue is marked Confirmed
	pm35SetConfig(t, a, func(c *ParamMinerConfig) { c.SkipVulnerableHosts = false; c.SkipFlaggedHosts = true })
	res, _ = a.ParamMineFlow(f.ID, "params")
	if res.Skipped != "" {
		t.Fatalf("an un-triaged issue is not 'flagged', so the run should not be skipped: %q", res.Skipped)
	}
	issues, _, _ := a.store.ListIssues(IssueFilter{})
	for _, is := range issues {
		if is.Family == "Param Miner" {
			_ = a.store.UpdateIssueStatus(is.ID, "Confirmed")
		}
	}
	res, _ = a.ParamMineFlow(f.ID, "params")
	if res.Tested != 0 || !strings.Contains(res.Skipped, "skip flagged hosts") {
		t.Fatalf("skip flagged hosts should skip after the issue was marked Confirmed: %q", res.Skipped)
	}

	// max one per host: the run stops after the first confirmed hit
	pm35SetConfig(t, a, func(c *ParamMinerConfig) {
		c.SkipFlaggedHosts = false
		c.UseCustomWordlist = true
		c.CustomWordlistPath = writeTempWordlist(t, []string{"debug", "other", "more"})
		c.MaxOnePerHost = true
		c.MaxOnePerHostStatus = false
		c.ThreadPoolSize = 1
	})
	pm35ClearParamMinerIssues(t, a)
	res, _ = a.ParamMineFlow(f.ID, "params")
	if res.Tested != 1 || len(res.Hits) != 1 {
		t.Fatalf("max one per host should stop after the first hit: tested=%d hits=%+v", res.Tested, res.Hits)
	}
}

func pm35ClearParamMinerIssues(t *testing.T, a *App) {
	t.Helper()
	issues, _, _ := a.store.ListIssues(IssueFilter{})
	for _, is := range issues {
		if is.Family == "Param Miner" {
			if err := a.DeleteIssue(is.ID); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// R79 P35 — the Attack config round-trips through SaveParamMinerConfig, clamping silly numbers, and
// the "name in issue" switch changes the issue title.
func TestParamMinerConfigSaveAndTitle(t *testing.T) {
	a := agentTestApp(t)
	cfg := a.ParamMinerConfig()
	if cfg.Confirmations != 5 || cfg.ThreadPoolSize != 8 || cfg.MaxParamLength != 32 || cfg.BaselineSize != 4 ||
		!cfg.RequireConsistent || !cfg.IncludeQueryParamCB || !cfg.IncludeViaCB || !cfg.ResponseBody ||
		!cfg.UseBasicWordlist || !cfg.LowercaseHeaders || !cfg.TryCachePoison {
		t.Fatalf("default attack config does not match Burp's defaults: %+v", cfg)
	}
	cfg.ThreadPoolSize, cfg.Confirmations, cfg.BaselineSize, cfg.MaxParamLength = 500, 999, 99, 9999
	cfg.Canary = ""
	saved, err := a.SaveParamMinerConfig(cfg)
	if err != nil {
		t.Fatalf("SaveParamMinerConfig: %v", err)
	}
	if saved.ThreadPoolSize != 64 || saved.Confirmations != 50 || saved.BaselineSize != 20 || saved.MaxParamLength != 256 {
		t.Fatalf("clamps wrong: %+v", saved)
	}
	if saved.Canary == "" {
		t.Fatal("an empty canary must normalize to the default seed")
	}
	if got := a.ParamMinerConfig(); got.ThreadPoolSize != 64 || got.Canary == "" {
		t.Fatalf("the saved config did not come back: %+v", got)
	}

	// a config where the user turned everything off must stay off (not be reset to defaults)
	off := ParamMinerConfig{ThreadPoolSize: 8, Confirmations: 5, BaselineSize: 4, MaxParamLength: 32,
		RotationInterval: 999, RotationIncrement: 4, QuantileFactor: 2, QuantConfirmations: 50,
		QuantitativeKeys: []string{"time"}}
	saved, err = a.SaveParamMinerConfig(off)
	if err != nil {
		t.Fatal(err)
	}
	if saved.ResponseBody || saved.ResponseHeaders || saved.RequestDiff || saved.UseBasicWordlist || saved.UseKey {
		t.Fatalf("an all-off config must not be rewritten to the defaults: %+v", saved)
	}

	// name in issue off → the title carries no parameter name
	fx := newPM35Fixture(t)
	f := pm35SeedFlow(t, a, fx, "/title")
	pm35SetConfig(t, a, func(c *ParamMinerConfig) {
		*c = ParamMinerConfig{ThreadPoolSize: 8, Confirmations: 1, BaselineSize: 1, MaxParamLength: 32,
			RotationInterval: 999, RotationIncrement: 4, QuantileFactor: 2, QuantConfirmations: 50,
			ResponseBody: true, UseBasicWordlist: false, UseCustomWordlist: true,
			CustomWordlistPath: writeTempWordlist(t, []string{"debug"}), NameInIssue: false}
	})
	res, err := a.ParamMineFlow(f.ID, "params")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 1 {
		t.Fatalf("expected the debug hit: %+v", res.Hits)
	}
	issues, _, _ := a.store.ListIssues(IssueFilter{})
	var title string
	for _, is := range issues {
		if is.Family == "Param Miner" {
			title = is.Title
		}
	}
	if strings.Contains(title, "debug") || !strings.Contains(title, "hidden param found") {
		t.Fatalf("name in issue off should keep the parameter name out of the title, got %q", title)
	}
}
