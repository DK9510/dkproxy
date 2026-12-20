package main

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func rpSettingsOn() RepeaterSettings {
	return RepeaterSettings{UpdateContentLength: true, UnpackCompressed: true, ProcessCookiesInRedirects: true, NormalizeLineEndings: true, HTTP1ConnectionReuse: true, HTTP2ConnectionReuse: true}
}

func originHostPort(t *testing.T, rawURL string) (string, int) {
	t.Helper()
	u := strings.TrimPrefix(strings.TrimPrefix(rawURL, "http://"), "https://")
	host, portStr, err := net.SplitHostPort(u)
	if err != nil {
		t.Fatalf("split %q: %v", rawURL, err)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		t.Fatalf("port %q: %v", portStr, err)
	}
	return host, port
}

// TestRepeaterVerbatimContentLength pins Burp's "Update Content-Length" toggle: off sends the
// request's own Content-Length header verbatim over a raw HTTP/1.1 connection (the smuggling case
// Go's transport would rewrite), on derives it from the body.
func TestRepeaterVerbatimContentLength(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	heads := make(chan string, 2)
	go func() {
		for i := 0; i < 2; i++ {
			c, aerr := ln.Accept()
			if aerr != nil {
				return
			}
			br := bufio.NewReader(c)
			var head strings.Builder
			for {
				line, rerr := br.ReadString('\n')
				if rerr != nil {
					break
				}
				head.WriteString(line)
				if line == "\r\n" {
					break
				}
			}
			_ = c.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
			buf := make([]byte, 64)
			n, _ := br.Read(buf)
			head.WriteString(string(buf[:n]))
			heads <- head.String()
			_, _ = c.Write([]byte("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"))
			_ = c.Close()
		}
	}()
	eng, _, _ := testEngine(t, defaultSettings())
	host, port := originHostPort(t, "http://"+ln.Addr().String())

	off := rpSettingsOn()
	off.UpdateContentLength = false
	flow, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: host, Port: port, Method: "POST", Path: "/x",
		Headers: []Header{{Name: "Content-Length", Value: "999"}}, BodyText: "hello", Protocol: "http1.1", Settings: &off})
	if err != nil {
		t.Fatalf("verbatim send: %v", err)
	}
	if flow.Status != 200 || flow.Error != "" {
		t.Fatalf("verbatim send failed: status=%d err=%q", flow.Status, flow.Error)
	}
	verbatim := <-heads
	if !strings.Contains(verbatim, "Content-Length: 999") {
		t.Fatalf("Update Content-Length off did not send the header verbatim:\n%s", verbatim)
	}

	// Default (global) settings keep Content-Length derived from the body.
	if _, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: host, Port: port, Method: "POST", Path: "/x",
		Headers: []Header{{Name: "Content-Length", Value: "999"}}, BodyText: "hello", Protocol: "http1.1"}); err != nil {
		t.Fatalf("derived send: %v", err)
	}
	derived := <-heads
	if !strings.Contains(derived, "Content-Length: 5") {
		t.Fatalf("Update Content-Length on did not derive the body length:\n%s", derived)
	}
}

// TestRepeaterNormalizeLineEndings pins "Normalize HTTP/1 line endings": a body pasted with bare LF
// is sent as CRLF when on and left byte-for-byte when off.
func TestRepeaterNormalizeLineEndings(t *testing.T) {
	var got []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, _ = io.ReadAll(r.Body)
		w.WriteHeader(200)
	}))
	defer srv.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	host, port := originHostPort(t, srv.URL)

	body := "line1\nline2\n"
	req := RepeaterRequest{Scheme: "http", Host: host, Port: port, Method: "POST", Path: "/n", BodyText: body, Protocol: "http1.1"}
	if _, err := eng.SendRepeater(req); err != nil {
		t.Fatal(err)
	}
	if string(got) != "line1\r\nline2\r\n" {
		t.Fatalf("normalize on: want CRLF body, got %q", string(got))
	}
	off := rpSettingsOn()
	off.NormalizeLineEndings = false
	req.Settings = &off
	if _, err := eng.SendRepeater(req); err != nil {
		t.Fatal(err)
	}
	if string(got) != body {
		t.Fatalf("normalize off: want the bytes verbatim %q, got %q", body, string(got))
	}
}

// TestRepeaterUnpackCompressedResponses pins "Unpack compressed responses": on stores the decoded
// body and drops Content-Encoding, off keeps the compressed bytes.
func TestRepeaterUnpackCompressedResponses(t *testing.T) {
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	_, _ = zw.Write([]byte("hello unpacked world"))
	_ = zw.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Content-Type", "text/plain")
		w.Header().Set("Content-Length", strconv.Itoa(gz.Len()))
		w.WriteHeader(200)
		_, _ = w.Write(gz.Bytes())
	}))
	defer srv.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	host, port := originHostPort(t, srv.URL)

	req := RepeaterRequest{Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/gz", Protocol: "http1.1"}
	flow, err := eng.SendRepeater(req)
	if err != nil {
		t.Fatal(err)
	}
	if enc := headerValue(flow.Response.Headers, "Content-Encoding"); enc != "" {
		t.Fatalf("unpack on: Content-Encoding should be dropped, got %q", enc)
	}
	if flow.Response.BodyText != "hello unpacked world" {
		t.Fatalf("unpack on: body not decoded: %q", flow.Response.BodyText)
	}
	if cl := headerValue(flow.Response.Headers, "Content-Length"); cl != "20" {
		t.Fatalf("unpack on: Content-Length should describe the unpacked body, got %q", cl)
	}

	off := rpSettingsOn()
	off.UnpackCompressed = false
	req.Settings = &off
	flow, err = eng.SendRepeater(req)
	if err != nil {
		t.Fatal(err)
	}
	if enc := headerValue(flow.Response.Headers, "Content-Encoding"); enc != "gzip" {
		t.Fatalf("unpack off: Content-Encoding should stay, got %q", enc)
	}
	if flow.Response.BodyText == "hello unpacked world" {
		t.Fatal("unpack off: body should still be the compressed bytes")
	}
}

// TestRepeaterConnectionReuseToggle pins "Enable HTTP/1 connection reuse": on reuses one connection
// for two sends, off opens a fresh connection per request.
func TestRepeaterConnectionReuseToggle(t *testing.T) {
	count := func(reuse bool) int32 {
		var conns int32
		srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
		srv.Config.ConnState = func(_ net.Conn, st http.ConnState) {
			if st == http.StateNew {
				atomic.AddInt32(&conns, 1)
			}
		}
		srv.Start()
		defer srv.Close()
		eng, _, _ := testEngine(t, defaultSettings())
		host, port := originHostPort(t, srv.URL)
		req := RepeaterRequest{Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/ka", Protocol: "http1.1"}
		if !reuse {
			off := rpSettingsOn()
			off.HTTP1ConnectionReuse = false
			req.Settings = &off
		}
		for i := 0; i < 2; i++ {
			if _, err := eng.SendRepeater(req); err != nil {
				t.Fatalf("send %d: %v", i, err)
			}
		}
		return atomic.LoadInt32(&conns)
	}
	if n := count(true); n != 1 {
		t.Fatalf("reuse on: want 1 connection for 2 sends, got %d", n)
	}
	if n := count(false); n != 2 {
		t.Fatalf("reuse off: want 2 connections for 2 sends, got %d", n)
	}
}

// TestRepeaterTabSettingsOverride pins the precedence: a tab's own set wins, a tab without one
// inherits the global Repeater defaults (Settings → Tools → Repeater).
func TestRepeaterTabSettingsOverride(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	global := eng.repeaterTabSettings(RepeaterRequest{})
	if !global.UpdateContentLength || !global.UnpackCompressed || !global.NormalizeLineEndings || !global.HTTP1ConnectionReuse || !global.HTTP2ConnectionReuse || !global.ProcessCookiesInRedirects {
		t.Fatalf("global defaults should be Burp's all-on set: %+v", global)
	}
	own := rpSettingsOn()
	own.UpdateContentLength = false
	got := eng.repeaterTabSettings(RepeaterRequest{Settings: &own})
	if got.UpdateContentLength {
		t.Fatal("tab settings should override the global default")
	}
	if !got.UnpackCompressed {
		t.Fatal("untouched tab toggles must stay at the tab's own values")
	}

	// Global default flipped off (Settings → Tools → Repeater) applies to every tab without its own set.
	s := normalizeSettings(Settings{RepeaterUnpackCompressed: boolPtr(false)})
	eng2, _, _ := testEngine(t, s)
	if eng2.repeaterTabSettings(RepeaterRequest{}).UnpackCompressed {
		t.Fatal("global default off should reach a tab without its own settings")
	}
}

// TestRepeaterTabSettingsPersist pins that the per-tab settings survive a store round-trip
// (they live inside repeater_tabs.request_json).
func TestRepeaterTabSettingsPersist(t *testing.T) {
	s := newHistoryStore(t)
	own := rpSettingsOn()
	own.UpdateContentLength = false
	own.HTTP2ConnectionReuse = false
	tab := &RepeaterTab{Title: "1", Request: RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: 8080, Method: "GET", Path: "/a", Headers: []Header{}, Settings: &own}}
	if err := s.SaveRepeaterTab(tab); err != nil {
		t.Fatalf("SaveRepeaterTab: %v", err)
	}
	got, err := s.ListRepeaterTabs()
	if err != nil {
		t.Fatalf("ListRepeaterTabs: %v", err)
	}
	if len(got) != 1 || got[0].Request.Settings == nil {
		t.Fatalf("tab settings did not round-trip: %+v", got)
	}
	if got[0].Request.Settings.UpdateContentLength || got[0].Request.Settings.HTTP2ConnectionReuse || !got[0].Request.Settings.UnpackCompressed {
		t.Fatalf("tab settings changed on round-trip: %+v", *got[0].Request.Settings)
	}
}
