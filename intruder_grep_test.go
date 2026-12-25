package main

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// TestIntruderGrepUpgrades covers R58: Burp-style Intruder grep options —
// Grep – Payloads (flag reflected payloads), case sensitivity (default insensitive), exclude
// response headers, multiple Grep – Extract rules, and the legacy single GrepExtract fallback.
func TestIntruderGrepUpgrades(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Query().Get("p")
		w.Header().Set("X-Marker", "hdr-needle")
		w.Header().Set("Content-Type", "text/plain")
		io.WriteString(w, fmt.Sprintf("echo=%s token=tok-%s code=777", p, strings.ToLower(p)))
	}))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	port := 0
	fmt.Sscanf(u.Port(), "%d", &port)
	req := IntruderRequest{Scheme: "http", Host: u.Hostname(), Port: port, Method: "GET", Path: "/g?p=~p~", Headers: []Header{{Name: "Host", Value: u.Host}}}
	set := PayloadSet{Type: "list", Values: []string{"alpha", "Beta"}}

	// 1) defaults: GrepMatch searches headers+body and is case-insensitive; GrepPayloads flags the
	//    reflected payload; multiple GrepExtractAll rules each contribute a capture.
	resp := eng.RunIntruder(IntruderAttack{Request: req, Options: IntruderOptions{
		AttackType: "sniper", PayloadSets: []PayloadSet{set}, Concurrency: 1, MaxRequests: 10,
		GrepMatch:      []string{"HDR-NEEDLE", "TOKEN=(tok-[a-z]+)"},
		GrepExtractAll: []string{"token=([a-z0-9-]+)", "code=(\\d+)"},
		GrepPayloads:   true,
	}})
	if resp.Error != "" || len(resp.Results) != 3 { // R79 P49: baseline + 2 payloads
		t.Fatalf("attack failed: err=%q results=%d", resp.Error, len(resp.Results))
	}
	pr0 := payloadResults(resp)
	r0, r1 := pr0[0], pr0[1]
	if len(r0.GrepMatch) != 2 || r0.GrepMatch[0] != "hdr-needle" || r0.GrepMatch[1] != "token=tok-alpha" {
		t.Fatalf("case-insensitive header+body matches wrong for alpha: %+v", r0.GrepMatch)
	}
	if len(r1.GrepMatch) != 2 || r1.GrepMatch[1] != "token=tok-beta" {
		t.Fatalf("matches wrong for Beta: %+v", r1.GrepMatch)
	}
	if len(r0.GrepExtract) != 2 || r0.GrepExtract[0] != "tok-alpha" || r0.GrepExtract[1] != "777" {
		t.Fatalf("multi extract wrong for alpha: %+v", r0.GrepExtract)
	}
	if len(r1.GrepExtract) != 2 || r1.GrepExtract[0] != "tok-beta" || r1.GrepExtract[1] != "777" {
		t.Fatalf("multi extract wrong for Beta: %+v", r1.GrepExtract)
	}
	if len(r0.GrepPayloads) != 1 || r0.GrepPayloads[0] != "alpha" {
		t.Fatalf("Grep payloads wrong for alpha: %+v", r0.GrepPayloads)
	}
	if len(r1.GrepPayloads) != 1 || r1.GrepPayloads[0] != "Beta" {
		t.Fatalf("Grep payloads wrong for Beta (case preserved): %+v", r1.GrepPayloads)
	}

	// 2) case sensitive: patterns whose case differs from the response text no longer match
	//    (default is case-insensitive); GrepPayloads still flags the payload reflected in echo=ALPHA.
	resp = eng.RunIntruder(IntruderAttack{Request: req, Options: IntruderOptions{
		AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"ALPHA"}}}, Concurrency: 1, MaxRequests: 10,
		GrepMatch: []string{"HDR-NEEDLE", "ECHO=alpha"}, GrepCaseSensitive: true, GrepPayloads: true,
	}})
	if resp.Error != "" || len(resp.Results) != 2 {
		t.Fatalf("case-sensitive attack failed: err=%q", resp.Error)
	}
	rc := payloadResults(resp)[0]
	if len(rc.GrepMatch) != 0 {
		t.Fatalf("case sensitive should not match patterns whose case differs from the text: %+v", rc.GrepMatch)
	}
	if len(rc.GrepPayloads) != 1 || rc.GrepPayloads[0] != "ALPHA" {
		t.Fatalf("payload ALPHA is reflected in echo=ALPHA, want [ALPHA], got %+v", rc.GrepPayloads)
	}

	// 3) exclude headers: a header-only needle is not found; body matches still work.
	resp = eng.RunIntruder(IntruderAttack{Request: req, Options: IntruderOptions{
		AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"plain"}}}, Concurrency: 1, MaxRequests: 10,
		GrepMatch: []string{"hdr-needle", "echo=plain"}, GrepExcludeHeaders: true,
	}})
	if resp.Error != "" || len(resp.Results) != 2 {
		t.Fatalf("exclude-headers attack failed: err=%q", resp.Error)
	}
	re := payloadResults(resp)[0]
	if len(re.GrepMatch) != 1 || re.GrepMatch[0] != "echo=plain" {
		t.Fatalf("exclude headers should only match the body: %+v", re.GrepMatch)
	}

	// 4) legacy single GrepExtract still works when GrepExtractAll is empty; old case-sensitive
	//    patterns keep working through the "as written" fallback.
	resp = eng.RunIntruder(IntruderAttack{Request: req, Options: IntruderOptions{
		AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"legacy"}}}, Concurrency: 1, MaxRequests: 10,
		GrepExtract: "code=(\\d+)", GrepMatch: []string{`(?-i)code=\d+`},
	}})
	if resp.Error != "" || len(resp.Results) != 2 {
		t.Fatalf("legacy attack failed: err=%q", resp.Error)
	}
	rl := payloadResults(resp)[0]
	if len(rl.GrepExtract) != 1 || rl.GrepExtract[0] != "777" {
		t.Fatalf("legacy GrepExtract fallback wrong: %+v", rl.GrepExtract)
	}
	if len(rl.GrepPayloads) != 0 {
		t.Fatalf("GrepPayloads should be empty when disabled: %+v", rl.GrepPayloads)
	}
}
