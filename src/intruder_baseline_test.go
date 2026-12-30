package main

// R79 P49 — Burp's Intruder baseline request: the first request of every attack is the request
// template itself, sent exactly as written (payload markers included, no payload substituted), so
// each payload request has a baseline response to compare against. Also pins that a payload which
// is only whitespace (a single space) survives the payload list as written.

import (
	"strconv"
	"testing"
)

// TestIntruderBaselineFirstRequestIsTemplate: results[0] is the baseline, sent before any payload,
// with the template's own bytes (markers included) and an empty payload list.
func TestIntruderBaselineFirstRequestIsTemplate(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	origin := newHostOptOrigin(t, "base")

	resp := eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: origin.host, Port: origin.port, Method: "GET",
			Path: "/base", Headers: []Header{{Name: "Host", Value: "~x~.vhost.test"}}},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a", "b"}}}},
	})
	if resp.Error != "" {
		t.Fatalf("attack failed: %s", resp.Error)
	}
	if len(resp.Results) != 3 {
		t.Fatalf("sniper with 1 position and 2 payloads should give baseline + 2 = 3 results, got %d", len(resp.Results))
	}
	if resp.TotalRequests != 3 {
		t.Fatalf("TotalRequests should count the baseline (3), got %d", resp.TotalRequests)
	}
	if !resp.Results[0].Baseline {
		t.Fatalf("results[0] should be the baseline: %+v", resp.Results[0])
	}
	if len(resp.Results[0].Payloads) != 0 {
		t.Fatalf("the baseline carries no payload, got %v", resp.Results[0].Payloads)
	}
	for _, r := range resp.Results[1:] {
		if r.Baseline {
			t.Fatalf("only the first result is the baseline: %+v", r)
		}
	}
	if got := resp.Results[1].Payloads; len(got) != 1 || got[0] != "a" {
		t.Fatalf("second result payload should be [a], got %v", got)
	}

	// the origin received the baseline first, with the template's markers literally in the request
	hosts := hostOptOriginHosts(origin)
	if len(hosts) != 3 {
		t.Fatalf("expected 3 requests at the origin, got %d: %v", len(hosts), hosts)
	}
	if hosts[0] != "~x~.vhost.test" {
		t.Fatalf("the baseline should carry the template's Host header verbatim (markers included), got %q", hosts[0])
	}
	if hosts[1] != "a.vhost.test" || hosts[2] != "b.vhost.test" {
		t.Fatalf("payload requests should substitute the marker, got %v", hosts[1:])
	}
	paths := hostOptOriginPaths(origin)
	if len(paths) != 3 || paths[0] != "/base" || paths[1] != "/base" || paths[2] != "/base" {
		t.Fatalf("every request should hit the same path: %v", paths)
	}
	if resp.Results[0].Status != 200 {
		t.Fatalf("the baseline request should get a response: %+v", resp.Results[0])
	}
}

// TestIntruderBaselineAppliesHostOptions: the target options still apply to the baseline request
// (Update Host header rewrites it to the target authority like any other request).
func TestIntruderBaselineAppliesHostOptions(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	origin := newHostOptOrigin(t, "baseopts")
	resp := eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: origin.host, Port: origin.port, Method: "GET",
			Path: "/b", Headers: []Header{{Name: "Host", Value: "~x~.vhost.test"}}},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10, UpdateHostHeader: true,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a"}}}},
	})
	if resp.Error != "" || len(resp.Results) != 2 {
		t.Fatalf("attack failed: err=%q results=%d", resp.Error, len(resp.Results))
	}
	hosts := hostOptOriginHosts(origin)
	want := origin.host + ":" + strconv.Itoa(origin.port)
	if len(hosts) != 2 || hosts[0] != want || hosts[1] != want {
		t.Fatalf("with Update Host header on the baseline Host header should be %q too, origin saw %v", want, hosts)
	}
}

// TestIntruderBaselineNotCountedAgainstMaxRequests: MaxRequests caps payload items, so a 2-payload
// attack with MaxRequests 2 still runs (baseline + 2).
func TestIntruderBaselineNotCountedAgainstMaxRequests(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	origin := newHostOptOrigin(t, "basecap")
	resp := eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: origin.host, Port: origin.port, Method: "GET", Path: "/c/~x~"},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 2,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a", "b"}}}},
	})
	if resp.Error != "" {
		t.Fatalf("MaxRequests 2 with 2 payloads should run (the baseline is not a payload), got error %q", resp.Error)
	}
	if len(resp.Results) != 3 || !resp.Results[0].Baseline {
		t.Fatalf("expected baseline + 2 payloads, got %d results", len(resp.Results))
	}
	// one payload more than the cap is still refused
	resp = eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: origin.host, Port: origin.port, Method: "GET", Path: "/c/~x~"},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 2,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a", "b", "c"}}}},
	})
	if resp.Error == "" {
		t.Fatalf("3 payloads above MaxRequests 2 should still be refused")
	}
}

// TestIntruderSpacePayloadKept: a payload that is a single space is a payload — kept as written and
// substituted into the request.
func TestIntruderSpacePayloadKept(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	origin := newHostOptOrigin(t, "space")
	resp := eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: origin.host, Port: origin.port, Method: "GET", Path: "/s/~x~/end"},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{" ", "a", "b"}}}},
	})
	if resp.Error != "" {
		t.Fatalf("attack failed: %s", resp.Error)
	}
	if len(resp.Results) != 4 {
		t.Fatalf("baseline + 3 payloads (space, a, b) = 4 results, got %d", len(resp.Results))
	}
	for i, want := range []string{" ", "a", "b"} {
		r := resp.Results[i+1]
		if len(r.Payloads) != 1 || r.Payloads[0] != want {
			t.Fatalf("result %d payload should be %q, got %v", i+1, want, r.Payloads)
		}
	}
	paths := hostOptOriginPaths(origin)
	if len(paths) != 4 {
		t.Fatalf("expected 4 requests, got %v", paths)
	}
	// the space payload was sent — the request target carries the encoded space (Go writes %20)
	if paths[1] != "/s/%20/end" && paths[1] != "/s/ /end" {
		t.Fatalf("the space payload should be substituted into the path, got %q", paths[1])
	}
	if paths[2] != "/s/a/end" || paths[3] != "/s/b/end" {
		t.Fatalf("payload paths wrong: %v", paths[2:])
	}

	// expandPayloadSet keeps whitespace-only values verbatim
	vals, err := expandPayloadSet(PayloadSet{Type: "list", Values: []string{" ", "\ta", " b "}})
	if err != nil || len(vals) != 3 || vals[0] != " " || vals[1] != "\ta" || vals[2] != " b " {
		t.Fatalf("list payloads must not be trimmed: %q err=%v", vals, err)
	}
}

// TestIntruderBaselineIsFirstForEveryAttackType: pitchfork and cluster bomb also start with the
// baseline request.
func TestIntruderBaselineIsFirstForEveryAttackType(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	origin := newHostOptOrigin(t, "types")
	for _, at := range []string{"sniper", "battering_ram", "pitchfork", "cluster_bomb"} {
		resp := eng.RunIntruder(IntruderAttack{
			Request: IntruderRequest{Scheme: "http", Host: origin.host, Port: origin.port, Method: "GET", Path: "/t/~x~/~y~"},
			Options: IntruderOptions{AttackType: at, Concurrency: 1, MaxRequests: 100,
				PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a"}}, {Type: "list", Values: []string{"b"}}}},
		})
		if resp.Error != "" {
			t.Fatalf("%s attack failed: %s", at, resp.Error)
		}
		if len(resp.Results) < 2 || !resp.Results[0].Baseline || resp.Results[1].Baseline {
			t.Fatalf("%s should start with exactly one baseline result, got %+v", at, resp.Results[:2])
		}
	}
}

// hostOptOriginPaths returns the request URIs the plain origin received, in order.
func hostOptOriginPaths(o *hostOptOrigin) []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]string{}, o.paths...)
}

// payloadResults returns the payload requests of an attack — everything except the baseline
// row (R79 P49: results[0] of every attack is always the baseline request).
func payloadResults(resp IntruderResponse) []IntruderResult {
	if len(resp.Results) > 0 && resp.Results[0].Baseline {
		return resp.Results[1:]
	}
	return resp.Results
}
