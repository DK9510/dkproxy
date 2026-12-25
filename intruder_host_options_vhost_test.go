package main

// R79 P48 fix — the two target options must behave in both directions, which is what vhost
// enumeration needs:
//
//	"Update Host header to match target" OFF → the request's own Host header is sent verbatim
//	                                            (a vhost, or a ~payload~ vhost position), dial
//	                                            target unchanged;
//	                                            ON → the Host header becomes the target authority.
//	"Set SNI to match the Host header"    OFF → the TLS SNI follows the target (the dial host);
//	                                            ON → the TLS SNI follows the request's Host header.

import (
	"fmt"
	"testing"
)

// TestIntruderVhostEnumerationHostPayloadWithOptionOff is the vhost-enumeration case: the target is
// the origin, the Host header carries the payload, and with "Update Host header to match target"
// off each request arrives with its own Host header.
func TestIntruderVhostEnumerationHostPayloadWithOptionOff(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	host, port, _, hosts := tlsOrigin(t, "vhost")

	resp := eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "https", Host: host, Port: port, Method: "GET", Path: "/vhost",
			Headers: []Header{{Name: "Host", Value: "~x~.vhost.test"}}},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{"one", "two"}}}},
	})
	if resp.Error != "" || len(resp.Results) != 3 { // R79 P49: baseline + 2 payloads
		t.Fatalf("attack failed: err=%q results=%d", resp.Error, len(resp.Results))
	}
	for i, r := range resp.Results {
		if r.Error != "" || r.Status != 200 {
			t.Fatalf("result %d failed: %+v", i, r)
		}
	}
	got := hosts()
	// the baseline carries the template's Host header as written (marker included)
	if len(got) != 3 || got[0] != "~x~.vhost.test" || got[1] != "one.vhost.test" || got[2] != "two.vhost.test" {
		t.Fatalf("with the option off the Host payload should reach the origin verbatim, saw %v", got)
	}

	// the same template with the option on: every request's Host header is the target authority
	resp = eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "https", Host: host, Port: port, Method: "GET", Path: "/vhost",
			Headers: []Header{{Name: "Host", Value: "~x~.vhost.test"}}},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10, UpdateHostHeader: true,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{"one", "two"}}}},
	})
	if resp.Error != "" || len(resp.Results) != 3 {
		t.Fatalf("attack (option on) failed: err=%q results=%d", resp.Error, len(resp.Results))
	}
	want := fmt.Sprintf("%s:%d", host, port)
	got = hosts()
	if len(got) != 6 || got[3] != want || got[4] != want || got[5] != want {
		t.Fatalf("with the option on the Host header should be %q, origin saw %v", want, got[3:])
	}
}

// TestIntruderSNIFollowsTargetWhenOptionOff: with a hostname target, the option off sends the target
// host as SNI and the option on sends the request's Host header as SNI. The Host header itself is
// unchanged either way.
func TestIntruderSNIFollowsTargetWhenOptionOff(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	_, port, snis, hosts := tlsOrigin(t, "sni-target")

	attack := func(sniOpt bool) []string {
		t.Helper()
		mark := len(snis())
		resp := eng.RunIntruder(IntruderAttack{
			Request: IntruderRequest{Scheme: "https", Host: "localhost", Port: port, Method: "GET", Path: "/sni/~p~",
				Headers: []Header{{Name: "Host", Value: "vhost.test"}}},
			Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10, SNIHostHeader: sniOpt,
				PayloadSets: []PayloadSet{{Type: "list", Values: []string{"p"}}}},
		})
		if resp.Error != "" || len(resp.Results) != 2 { // R79 P49: baseline + 1 payload
			t.Fatalf("attack (sniOpt=%v) failed: err=%q results=%d", sniOpt, resp.Error, len(resp.Results))
		}
		if payloadResults(resp)[0].Error != "" || payloadResults(resp)[0].Status != 200 {
			t.Fatalf("attack (sniOpt=%v) result failed: %+v", sniOpt, payloadResults(resp)[0])
		}
		// A handshake only happens on a new connection, so return the ones this attack added.
		return snis()[mark:]
	}

	off := attack(false)
	on := attack(true)

	if len(off) < 1 {
		t.Fatalf("expected a handshake for the option-off attack, saw %v", snis())
	}
	for _, s := range off {
		if s != "localhost" {
			t.Fatalf("with the option off the SNI should match the target host (localhost), got %v", off)
		}
	}
	if len(on) < 1 {
		t.Fatalf("expected a handshake for the option-on attack, saw %v", snis())
	}
	for _, s := range on {
		if s != "vhost.test" {
			t.Fatalf("with the option on the SNI should match the Host header (vhost.test), got %v", on)
		}
	}
	h := hosts()
	if len(h) != 4 || h[0] != "vhost.test" || h[1] != "vhost.test" || h[2] != "vhost.test" || h[3] != "vhost.test" {
		t.Fatalf("the Host header should be sent unchanged in both cases, origin saw %v", h)
	}
}
