package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func waitCollabCount(t *testing.T, store *Store, want int) []CollaboratorInteraction {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		items, total, err := store.ListCollaboratorInteractions(100)
		if err != nil {
			t.Fatalf("list interactions: %v", err)
		}
		if total >= want {
			return items
		}
		time.Sleep(15 * time.Millisecond)
	}
	_, total, _ := store.ListCollaboratorInteractions(100)
	t.Fatalf("timed out waiting for %d collaborator interactions, got %d", want, total)
	return nil
}

func TestCollaboratorListenerInteractions(t *testing.T) {
	_, store, _ := testEngine(t, defaultSettings())
	c := newCollaboratorListener(func(in *CollaboratorInteraction) error { return store.InsertCollaboratorInteraction(in) })
	defer c.Stop()
	st := c.Start("127.0.0.1", 0, "")
	if !st.Running || st.Error != "" || st.Port == 0 || st.ListenerAddr == "" {
		t.Fatalf("listener did not start: %+v", st)
	}
	if st.BaseURL != fmt.Sprintf("http://127.0.0.1:%d", st.Port) {
		t.Fatalf("default base URL wrong: %q (port %d)", st.BaseURL, st.Port)
	}
	if !strings.HasSuffix(st.ListenerAddr, fmt.Sprintf(":%d", st.Port)) {
		t.Fatalf("listener addr wrong: %q", st.ListenerAddr)
	}
	st = c.Mint(3)
	if st.Error != "" || len(st.Payloads) != 3 {
		t.Fatalf("mint failed: err=%q payloads=%d", st.Error, len(st.Payloads))
	}
	seen := map[string]bool{}
	for _, p := range st.Payloads {
		if len(p.Token) != 16 || seen[p.Token] {
			t.Fatalf("bad/duplicate token: %+v", p)
		}
		seen[p.Token] = true
		if p.URL != st.BaseURL+"/"+p.Token {
			t.Fatalf("payload URL wrong: %q (base %q token %q)", p.URL, st.BaseURL, p.Token)
		}
	}
	client := &http.Client{Timeout: 4 * time.Second}

	// 1) POST with path suffix + query + own header + form body.
	req, _ := http.NewRequest("POST", st.Payloads[0].URL+"/extra?a=1&b=two", strings.NewReader("alpha=beta&x=1"))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("X-Test", "hello-collab")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("POST callback failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(body) != "ok\n" {
		t.Fatalf("callback response wrong: %d %q", resp.StatusCode, string(body))
	}
	items := waitCollabCount(t, store, 1)
	m := items[0]
	if m.Token != st.Payloads[0].Token || m.Method != "POST" || m.Path != "/"+st.Payloads[0].Token+"/extra" || m.Query != "a=1&b=two" {
		t.Fatalf("recorded request wrong: %+v", m)
	}
	if m.Host != fmt.Sprintf("127.0.0.1:%d", st.Port) || !strings.Contains(m.RemoteAddr, "127.0.0.1") {
		t.Fatalf("host/remote wrong: host=%q remote=%q", m.Host, m.RemoteAddr)
	}
	if m.BodyText != "alpha=beta&x=1" || m.BodyBase64 != "" || m.BodyLen != 14 {
		t.Fatalf("text body wrong: text=%q b64=%q len=%d", m.BodyText, m.BodyBase64, m.BodyLen)
	}
	if m.ReceivedAt == 0 || m.ID == 0 {
		t.Fatalf("id/time missing: %+v", m)
	}
	hasTest, hasCT := false, false
	for _, h := range m.Headers {
		if strings.EqualFold(h.Name, "X-Test") && h.Value == "hello-collab" {
			hasTest = true
		}
		if strings.EqualFold(h.Name, "Content-Type") && strings.Contains(h.Value, "application/x-www-form-urlencoded") {
			hasCT = true
		}
	}
	if !hasTest || !hasCT {
		t.Fatalf("headers not captured correctly: %+v", m.Headers)
	}

	// 2) Binary body via a second payload.
	raw := []byte{0xff, 0x00, 0x01}
	req2, _ := http.NewRequest("POST", st.Payloads[1].URL, bytes.NewReader(raw))
	req2.Header.Set("Content-Type", "application/octet-stream")
	resp, err = client.Do(req2)
	if err != nil {
		t.Fatalf("binary callback failed: %v", err)
	}
	resp.Body.Close()
	items = waitCollabCount(t, store, 2)
	bin := items[0]
	if bin.Token != st.Payloads[1].Token || bin.BodyBase64 != base64.StdEncoding.EncodeToString(raw) || bin.BodyText != "" || bin.BodyLen != 3 {
		t.Fatalf("binary interaction wrong: %+v", bin)
	}
	if bin.Method != "POST" || bin.Path != "/"+st.Payloads[1].Token {
		t.Fatalf("binary path/method wrong: %+v", bin)
	}

	// 3) Token from ?token= when the path has no token.
	resp, err = client.Get(st.BaseURL + "/?token=" + st.Payloads[2].Token)
	if err != nil {
		t.Fatalf("query-token callback failed: %v", err)
	}
	resp.Body.Close()
	items = waitCollabCount(t, store, 3)
	q := items[0]
	if q.Token != st.Payloads[2].Token || q.Method != "GET" || q.Path != "/" || q.Query != "token="+st.Payloads[2].Token {
		t.Fatalf("query token interaction wrong: %+v", q)
	}
	// Newest first + total count.
	all, total, err := store.ListCollaboratorInteractions(100)
	if err != nil || total != 3 || len(all) != 3 || all[0].ID != q.ID {
		t.Fatalf("list order/total wrong: total=%d len=%d err=%v", total, len(all), err)
	}
	// Delete one and clear.
	if err := store.DeleteCollaboratorInteraction(bin.ID); err != nil {
		t.Fatal(err)
	}
	if _, total, _ = store.ListCollaboratorInteractions(100); total != 2 {
		t.Fatalf("delete interaction left total=%d", total)
	}
	if err := store.ClearCollaboratorInteractions(); err != nil {
		t.Fatal(err)
	}
	if _, total, _ = store.ListCollaboratorInteractions(100); total != 0 {
		t.Fatalf("clear left total=%d", total)
	}

	// Stop closes the listener; callbacks fail afterwards.
	stopped := c.Stop()
	if stopped.Running || stopped.Error != "" {
		t.Fatalf("stop state wrong: %+v", stopped)
	}
	short := &http.Client{Timeout: 700 * time.Millisecond}
	if _, err := short.Get(st.Payloads[0].URL); err == nil {
		t.Fatalf("callback should fail after Stop")
	}
}

func TestCollaboratorMintAndStartErrors(t *testing.T) {
	c := newCollaboratorListener(nil)
	defer c.Stop()
	if st := c.Mint(2); st.Error == "" || !strings.Contains(st.Error, "Start the listener") {
		t.Fatalf("mint-before-start error wrong: %+v", st)
	}
	if st := c.Start("127.0.0.1", 70000, ""); st.Running || !strings.Contains(st.Error, "invalid port") {
		t.Fatalf("invalid port error wrong: %+v", st)
	}
	if st := c.Start("127.0.0.1", 0, "ftp://bad.example"); st.Running || !strings.Contains(st.Error, "Base URL") {
		t.Fatalf("bad base URL error wrong: %+v", st)
	}
	// Custom base URL (as used behind a tunnel / port forward).
	st := c.Start("127.0.0.1", 0, "http://tunnel.example/")
	if !st.Running || st.Error != "" || st.BaseURL != "http://tunnel.example" {
		t.Fatalf("start with custom base wrong: %+v", st)
	}
	st = c.Mint(2)
	if len(st.Payloads) != 2 || !strings.HasPrefix(st.Payloads[0].URL, "http://tunnel.example/") {
		t.Fatalf("custom-base payload wrong: %+v", st.Payloads)
	}
	// Mint caps at 20 per call and tokens stay unique.
	st = c.Mint(100)
	if len(st.Payloads) != 22 {
		t.Fatalf("mint cap wrong: got %d payloads (expected 22)", len(st.Payloads))
	}
	uniq := map[string]bool{}
	for _, p := range st.Payloads {
		if len(p.Token) != 16 || uniq[p.Token] {
			t.Fatalf("token invalid/duplicate: %+v", p)
		}
		uniq[p.Token] = true
	}
	// A second listener on the same port reports a bind error instead of crashing.
	c2 := newCollaboratorListener(nil)
	defer c2.Stop()
	conflict := c2.Start("127.0.0.1", st.Port, "")
	if conflict.Running || conflict.Error == "" || !strings.Contains(conflict.Error, "could not listen") {
		t.Fatalf("port conflict error wrong: %+v", conflict)
	}
	// Restarting the first listener on its own port clears old payloads and succeeds.
	restarted := c.Start("127.0.0.1", st.Port, "")
	if !restarted.Running || restarted.Error != "" || len(restarted.Payloads) != 0 {
		t.Fatalf("restart wrong: %+v", restarted)
	}
	c.Stop()
	if st := c.Mint(1); st.Error == "" || !strings.Contains(st.Error, "Start the listener") {
		t.Fatalf("mint-after-stop error wrong: %+v", st)
	}
}
