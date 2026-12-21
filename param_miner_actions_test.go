package main

import (
	"bytes"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"
)

// R79 P24c — the Param Miner actions. Each test stands up a fixture origin that models ONE cache /
// parser weakness exactly (and nothing else), so the action has to find precisely that and report
// nothing else.

func pmTestOriginPort(t *testing.T, raw string) (string, int) {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	port := 0
	fmt.Sscanf(u.Port(), "%d", &port)
	return u.Hostname(), port
}

func reqTo(t *testing.T, origin string, path string) RepeaterRequest {
	t.Helper()
	host, port := pmTestOriginPort(t, origin)
	return RepeaterRequest{Scheme: "http", Host: host, Port: port, Method: "GET", Path: path,
		Headers: []Header{{Name: "Host", Value: fmt.Sprintf("%s:%d", host, port)}, {Name: "User-Agent", Value: "dkproxy-test"}}}
}

// rawTCPOrigin is a minimal HTTP/1.1 origin that answers from the raw request text, so a test can
// model a front-end/back-end pair reacting to malformed header lines exactly.
func rawTCPOrigin(t *testing.T, respond func(reqText string) string) (string, func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_ = c.SetDeadline(time.Now().Add(3 * time.Second))
				buf := make([]byte, 0, 4096)
				tmp := make([]byte, 1024)
				for {
					n, rerr := c.Read(tmp)
					if n > 0 {
						buf = append(buf, tmp[:n]...)
						if bytes.Contains(buf, []byte("\r\n\r\n")) {
							break
						}
					}
					if rerr != nil {
						break
					}
				}
				_, _ = c.Write([]byte(respond(string(buf))))
			}(conn)
		}
	}()
	addr := ln.Addr().(*net.TCPAddr)
	return fmt.Sprintf("http://127.0.0.1:%d", addr.Port), func() { _ = ln.Close(); close(done) }
}

func TestParamMinerActionList(t *testing.T) {
	a := agentTestApp(t)
	defs := a.ParamMinerActions()
	if len(defs) != 11 {
		t.Fatalf("expected 11 actions, got %d", len(defs))
	}
	want := []string{"unkeyed-param", "fat-get", "input-transformation", "normalised-param", "normalised-path",
		"rails-param-cloaking", "port-dos", "header-smuggling", "server-side-injection", "scoped-ssrf-detect", "scoped-ssrf-exploit"}
	for i, w := range want {
		if defs[i].Slug != w {
			t.Fatalf("action %d = %q, want %q", i, defs[i].Slug, w)
		}
	}
	if _, err := a.ParamMineRequestAction(RepeaterRequest{Host: "x", Port: 80}, "nope"); err == nil {
		t.Fatal("unknown action must be refused")
	}
}

// unkeyed-param, query-string-unkeyed flavour: the fixture caches by path only.
func TestParamMinerActionUnkeyedQueryString(t *testing.T) {
	var mu sync.Mutex
	cache := map[string]string{}
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if body, ok := cache[r.URL.Path]; ok {
			fmt.Fprint(w, body)
			return
		}
		body := "echo " + r.URL.RequestURI()
		cache[r.URL.Path] = body
		fmt.Fprint(w, body)
	}))
	defer origin.Close()
	a := agentTestApp(t)
	req := reqTo(t, origin.URL, "/search?page=1")
	res, err := a.ParamMineRequestAction(req, "unkeyed-param")
	if err != nil {
		t.Fatal(err)
	}
	if res.Action != "unkeyed-param" || res.Skipped != "" {
		t.Fatalf("unexpected skip/action: %+v", res)
	}
	if len(res.Hits) != 1 {
		t.Fatalf("expected exactly one hit, got %+v", res.Hits)
	}
	h := res.Hits[0]
	if h.Kind != "unkeyed param" || h.Name != "page" || !strings.Contains(h.Title, "Query string unkeyed") {
		t.Fatalf("wrong hit: %+v", h)
	}
	if res.Issues != 1 {
		t.Fatalf("expected 1 issue, got %d", res.Issues)
	}
	if res.Tested < 7 {
		t.Fatalf("expected the poison + 5 repeats + victims, tested=%d", res.Tested)
	}
}

// unkeyed-param, blacklisted-param flavour: the fixture keys on every param EXCEPT `page`.
func TestParamMinerActionUnkeyedParamBlacklist(t *testing.T) {
	var mu sync.Mutex
	cache := map[string]string{}
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		q := r.URL.Query()
		q.Del("page")
		key := r.URL.Path + "?" + q.Encode()
		if body, ok := cache[key]; ok {
			fmt.Fprint(w, body)
			return
		}
		body := "echo " + r.URL.RequestURI()
		cache[key] = body
		fmt.Fprint(w, body)
	}))
	defer origin.Close()
	a := agentTestApp(t)
	res, err := a.ParamMineRequestAction(reqTo(t, origin.URL, "/search?page=1"), "unkeyed-param")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 1 || !strings.Contains(res.Hits[0].Title, "blacklist") {
		t.Fatalf("expected the blacklist flavour, got %+v", res.Hits)
	}
}

func TestParamMinerActionFatGet(t *testing.T) {
	var mu sync.Mutex
	cache := map[string]string{}
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		key := r.URL.Path + "?" + r.URL.RawQuery
		if r.Method == "GET" {
			body, _ := io.ReadAll(r.Body)
			if len(body) > 0 {
				// the backend parses the body of a GET and reflects it, and the cache stores it
				cache[key] = "fatget " + string(body)
				fmt.Fprint(w, "fatget "+string(body))
				return
			}
		}
		if b, ok := cache[key]; ok {
			fmt.Fprint(w, b)
			return
		}
		fmt.Fprint(w, "plain")
	}))
	defer origin.Close()
	a := agentTestApp(t)
	res, err := a.ParamMineRequestAction(reqTo(t, origin.URL, "/item?id=1"), "fat-get")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 1 || res.Hits[0].Kind != "fat GET" || !strings.Contains(res.Hits[0].Title, "Fat GET") {
		t.Fatalf("expected a fat GET hit, got %+v", res.Hits)
	}
	// a POST request is skipped, not faked
	post := reqTo(t, origin.URL, "/item")
	post.Method = "POST"
	skipped, err := a.ParamMineRequestAction(post, "fat-get")
	if err != nil {
		t.Fatal(err)
	}
	if skipped.Skipped == "" || skipped.Tested != 0 {
		t.Fatalf("POST must be skipped with a reason: %+v", skipped)
	}
}

// normaliseFixture decode what a normalising server would: percent escapes, overlong UTF-8,
// unicode overflow (F4 90 80 8x) and circled alphanumerics.
func normaliseFixture(s string) string {
	// percent-decode
	var decoded []byte
	for i := 0; i < len(s); i++ {
		if s[i] == '%' && i+2 < len(s) {
			if v, err := hexByte(s[i+1], s[i+2]); err == nil {
				decoded = append(decoded, v)
				i += 2
				continue
			}
		}
		decoded = append(decoded, s[i])
	}
	if utf8.Valid(decoded) {
		// the bytes are already valid UTF-8 (escaped circled/alphanumeric characters)
		var sb strings.Builder
		for _, r := range string(decoded) {
			switch {
			case r >= 0x24B6 && r <= 0x24CF:
				sb.WriteRune('A' + (r - 0x24B6))
			case r >= 0x24D0 && r <= 0x24E9:
				sb.WriteRune('a' + (r - 0x24D0))
			case r >= 0x2460 && r <= 0x2468:
				sb.WriteRune('1' + (r - 0x2460))
			case r == 0x24EA:
				sb.WriteRune('0')
			default:
				sb.WriteRune(r)
			}
		}
		return sb.String()
	}
	// unicode overflow first (F4 90 80 8x)
	var out []rune
	for i := 0; i < len(decoded); {
		if i+3 < len(decoded) && decoded[i] == 0xF4 && decoded[i+1] == 0x90 && decoded[i+2] == 0x80 && decoded[i+3] >= 0x80 {
			out = append(out, rune(decoded[i+3]-0x80))
			i += 4
			continue
		}
		if decoded[i] < 0x80 {
			out = append(out, rune(decoded[i]))
			i++
			continue
		}
		// overlong 2-4 byte sequence: decode the payload bits
		if decoded[i] >= 0xC0 && decoded[i] < 0xF8 {
			n := 2
			switch {
			case decoded[i] < 0xE0:
				n = 2
			case decoded[i] < 0xF0:
				n = 3
			default:
				n = 4
			}
			if i+n <= len(decoded) {
				val := 0
				ok := true
				for k := 1; k < n; k++ {
					if decoded[i+k] < 0x80 || decoded[i+k] >= 0xC0 {
						ok = false
						break
					}
					val = (val << 6) | int(decoded[i+k]&0x3F)
				}
				if ok {
					out = append(out, rune(val))
					i += n
					continue
				}
			}
		}
		out = append(out, rune(decoded[i]))
		i++
	}
	// circled alphanumerics
	var sb strings.Builder
	for _, r := range out {
		switch {
		case r >= 0x24B6 && r <= 0x24CF:
			sb.WriteRune('A' + (r - 0x24B6))
		case r >= 0x24D0 && r <= 0x24E9:
			sb.WriteRune('a' + (r - 0x24D0))
		case r >= 0x2460 && r <= 0x2468:
			sb.WriteRune('1' + (r - 0x2460))
		case r == 0x24EA:
			sb.WriteRune('0')
		default:
			sb.WriteRune(r)
		}
	}
	return sb.String()
}

func hexByte(a, b byte) (byte, error) {
	hi, ok1 := hexVal(a)
	lo, ok2 := hexVal(b)
	if !ok1 || !ok2 {
		return 0, fmt.Errorf("bad hex")
	}
	return hi<<4 | lo, nil
}

func hexVal(c byte) (byte, bool) {
	switch {
	case c >= '0' && c <= '9':
		return c - '0', true
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10, true
	case c >= 'A' && c <= 'F':
		return c - 'A' + 10, true
	}
	return 0, false
}

func TestParamMinerActionInputTransformation(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// the fixture normalises the request URI and echoes the result — a server that decodes input
		fmt.Fprint(w, "value="+normaliseFixture(r.RequestURI))
	}))
	defer origin.Close()
	a := agentTestApp(t)
	res, err := a.ParamMineRequestAction(reqTo(t, origin.URL, "/t?q=1"), "input-transformation")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) == 0 {
		t.Fatalf("expected at least one normalisation hit, got %+v (skipped=%q)", res.Hits, res.Skipped)
	}
	kinds := map[string]bool{}
	for _, h := range res.Hits {
		kinds[h.Title] = true
	}
	for _, want := range []string{"Overlong-encoded parameter", "Unicode-overflow parameter", "Unicode-normalised parameter"} {
		if !kinds[want] {
			t.Fatalf("missing %q (hits: %v)", want, ppmTitles(res.Hits))
		}
	}
	// one probe per encoder is enough once a hit is confirmed (the loop stops at the first variant
	// that proves the normalisation), so only the reflection probe plus the hits are counted
	if res.Tested < 4 {
		t.Fatalf("expected the encoder variants to be sent, tested=%d", res.Tested)
	}
}

func ppmTitles(hits []ParamMineHit) []string {
	out := make([]string, 0, len(hits))
	for _, h := range hits {
		out = append(out, h.Title)
	}
	return out
}

// inputTransformation must NOT fire against a plain echo server (it echoes the raw payload, so the
// plain canary never appears).
func TestParamMinerActionInputTransformationPlainEcho(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "value="+r.URL.RequestURI())
	}))
	defer origin.Close()
	a := agentTestApp(t)
	res, err := a.ParamMineRequestAction(reqTo(t, origin.URL, "/t?q=1"), "input-transformation")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 0 {
		t.Fatalf("a plain echo server must not report normalisation: %+v", res.Hits)
	}
}

func TestParamMinerActionNormalisedParam(t *testing.T) {
	var mu sync.Mutex
	cache := map[string]string{}
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		// the fixture URL-decodes the query before keying
		decoded, _ := url.QueryUnescape(r.URL.RawQuery)
		key := r.URL.Path + "?" + decoded
		if b, ok := cache[key]; ok {
			fmt.Fprint(w, b)
			return
		}
		body := "echo " + r.URL.RequestURI()
		cache[key] = body
		fmt.Fprint(w, body)
	}))
	defer origin.Close()
	a := agentTestApp(t)
	res, err := a.ParamMineRequestAction(reqTo(t, origin.URL, "/n?q=1"), "normalised-param")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 1 || res.Hits[0].Title != "URL-decoded parameter" {
		t.Fatalf("expected the URL-decoded parameter hit, got %+v", res.Hits)
	}
}

func TestParamMinerActionNormalisedPath(t *testing.T) {
	var mu sync.Mutex
	cache := map[string]string{}
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		decodedPath, _ := url.PathUnescape(r.URL.RequestURI())
		key := decodedPath
		if b, ok := cache[key]; ok {
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, b)
			return
		}
		body := "path-content " + r.URL.RequestURI()
		cache[key] = body
		if strings.Contains(r.RequestURI, "%3f") || strings.Contains(r.RequestURI, "%3F") {
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, "not found")
			return
		}
		fmt.Fprint(w, "ok")
	}))
	defer origin.Close()
	a := agentTestApp(t)
	res, err := a.ParamMineRequestAction(reqTo(t, origin.URL, "/p?q=1"), "normalised-path")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 1 || !strings.Contains(res.Hits[0].Title, "URL-decoded path") {
		t.Fatalf("expected the URL-decoded path hit, got %+v (skipped=%q)", res.Hits, res.Skipped)
	}
}

func TestParamMinerActionRailsCloaking(t *testing.T) {
	var mu sync.Mutex
	cache := map[string]string{}
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		// Rack keys the cache on the first parameter's raw value up to "&"; the app itself parses
		// the smuggled second parameter and reflects it.
		key := r.URL.RequestURI()
		if i := strings.Index(key, "&"); i >= 0 {
			key = key[:i]
		}
		if b, ok := cache[key]; ok {
			fmt.Fprint(w, b)
			return
		}
		body := "echo " + r.URL.RequestURI()
		cache[key] = body
		fmt.Fprint(w, body)
	}))
	defer origin.Close()
	a := agentTestApp(t)
	res, err := a.ParamMineRequestAction(reqTo(t, origin.URL, "/docs?page=1"), "rails-param-cloaking")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 1 || !strings.Contains(res.Hits[0].Title, "Parameter Cloaking") {
		t.Fatalf("expected the Parameter Cloaking hit, got %+v (skipped=%q, tested=%d)", res.Hits, res.Skipped, res.Tested)
	}
}

func TestParamMinerActionPortDos(t *testing.T) {
	var mu sync.Mutex
	cache := map[string]string{}
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		key := r.URL.Path + "?" + r.URL.RawQuery
		if b, ok := cache[key]; ok {
			fmt.Fprint(w, b)
			return
		}
		body := "served for host " + r.Host
		cache[key] = body
		fmt.Fprint(w, body)
	}))
	defer origin.Close()
	a := agentTestApp(t)
	res, err := a.ParamMineRequestAction(reqTo(t, origin.URL, "/hpage?x=1"), "port-dos")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 1 || !strings.Contains(res.Hits[0].Title, "unkeyed port") {
		t.Fatalf("expected the unkeyed port hit, got %+v (skipped=%q, tested=%d)", res.Hits, res.Skipped, res.Tested)
	}
	if !strings.Contains(res.Hits[0].Name, ":41810") {
		t.Fatalf("hit should name the poisoned host: %+v", res.Hits[0])
	}
}

func TestParamMinerActionHeaderSmuggling(t *testing.T) {
	// A front-end/back-end pair: the plain invalid Content-Length errors, the plain valid one is
	// fine, and exactly one mutation (nospace) reaches the backend with a third response and then
	// behaves like the valid header.
	origin, closeFn := rawTCPOrigin(t, func(req string) string {
		body := "ok"
		status := "200 OK"
		switch {
		case strings.Contains(req, "Content-Length: z"):
			status, body = "400 Bad Request", "bad"
		case strings.Contains(req, "Content-Length: 0"):
			status, body = "200 OK", "ok"
		case strings.Contains(req, "Content-Length:z"):
			status, body = "200 OK", "smuggled-line-accepted-by-the-backend (longer body)"
		case strings.Contains(req, "Content-Length:0"):
			status, body = "200 OK", "ok"
		default:
			status, body = "200 OK", "other-behaviour-with-a-different-length"
		}
		return fmt.Sprintf("HTTP/1.1 %s\r\nContent-Type: text/plain\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s", status, len(body), body)
	})
	defer closeFn()
	a := agentTestApp(t)
	res, err := a.ParamMineRequestAction(reqTo(t, origin, "/hs"), "header-smuggling")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 1 || res.Hits[0].Name != "nospace" {
		t.Fatalf("expected exactly the nospace mutation, got %+v (skipped=%q, tested=%d)", res.Hits, res.Skipped, res.Tested)
	}
	if res.Tested < 20 {
		t.Fatalf("expected the mutation set to be probed, tested=%d", res.Tested)
	}
}

func TestHeaderMutatorLine(t *testing.T) {
	if got := pmMutateHeaderLine("Content-Length: 0", "nospace"); got != "Content-Length:0" {
		t.Fatalf("nospace wrong: %q", got)
	}
	if got := pmMutateHeaderLine("Content-Length: 0", "underscore"); got != "Content_Length: 0" {
		t.Fatalf("underscore wrong: %q", got)
	}
	if got := pmMutateHeaderLine("Content-Length: 0", "linePrefixTab"); got != "\tContent-Length: 0" {
		t.Fatalf("linePrefixTab wrong: %q", got)
	}
	if got := pmMutateHeaderLine("Content-Length: 0", "colonPreSpace"); got != "Content-Length : 0" {
		t.Fatalf("colonPreSpace wrong: %q", got)
	}
	if got := pmMutateHeaderLine("Content-Length: 0", "mixedCase"); got != "cOnTeNt-lEnGtH: 0" && !strings.Contains(got, "cOnTeNt") {
		t.Fatalf("mixedCase wrong: %q", got)
	}
	if got := pmMutateHeaderLine("Content-Length: 0", "headerStartLF"); got != "Foo: Bar\nContent-Length: 0" {
		t.Fatalf("headerStartLF wrong: %q", got)
	}
	if len(pmHeaderMutations) != 36 {
		t.Fatalf("expected the 36 HeaderMutator mutations, got %d", len(pmHeaderMutations))
	}
}

func TestParamMinerActionServerSideInjection(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.RequestURI, "amp;") && !strings.Contains(r.RequestURI, "amx;") {
			time.Sleep(220 * time.Millisecond)
		}
		fmt.Fprint(w, "ok")
	}))
	defer origin.Close()
	a := agentTestApp(t)
	res, err := a.ParamMineRequestAction(reqTo(t, origin.URL, "/s?q=1"), "server-side-injection")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 1 || res.Hits[0].Name != "XML Entity-cb" || !strings.HasPrefix(res.Hits[0].Title, "Time:") {
		t.Fatalf("expected the XML entity timing hit, got %+v (skipped=%q, tested=%d)", res.Hits, res.Skipped, res.Tested)
	}
	if res.Tested < 40 {
		t.Fatalf("expected 5 pairs x 6 rounds x 2, tested=%d", res.Tested)
	}
}

func TestParamMinerActionScopedSSRF(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		switch {
		case strings.HasSuffix(host, ".invalid"):
			w.WriteHeader(http.StatusBadGateway)
			fmt.Fprint(w, "cannot resolve "+host)
		case host == "localhost" || strings.HasPrefix(host, "127.0.0.1"):
			fmt.Fprint(w, "internal admin panel — secret")
		case host == "169.254.169.254":
			fmt.Fprint(w, "ami-id\ninstance-id\n")
		default:
			fmt.Fprint(w, "baseline page")
		}
	}))
	defer origin.Close()
	a := agentTestApp(t)
	req := reqTo(t, origin.URL, "/proxy?url=1")
	det, err := a.ParamMineRequestAction(req, "scoped-ssrf-detect")
	if err != nil {
		t.Fatal(err)
	}
	if len(det.Hits) != 1 || !strings.Contains(det.Hits[0].Title, "Host header is used for routing") {
		t.Fatalf("expected the Host-routing detection hit, got %+v (skipped=%q)", det.Hits, det.Skipped)
	}
	exp, err := a.ParamMineRequestAction(req, "scoped-ssrf-exploit")
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, h := range exp.Hits {
		names[h.Name] = true
	}
	for _, want := range []string{"localhost", "127.0.0.1", "169.254.169.254"} {
		if !names[want] {
			t.Fatalf("expected %s to be reported, got %v (skipped=%q)", want, names, exp.Skipped)
		}
	}
	if exp.Issues < 3 {
		t.Fatalf("expected issues for the routed targets, got %d", exp.Issues)
	}
}

// A fixture that ignores the Host header must be reported as "nothing to SSRF here", not a hit.
func TestParamMinerActionScopedSSRFNotRouted(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "same page regardless of Host")
	}))
	defer origin.Close()
	a := agentTestApp(t)
	res, err := a.ParamMineRequestAction(reqTo(t, origin.URL, "/p"), "scoped-ssrf-detect")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 0 || res.Skipped == "" {
		t.Fatalf("expected no hit and a reason: hits=%+v skipped=%q", res.Hits, res.Skipped)
	}
}

// The probes are logged like every other Param Miner run (source param-miner + note), and the
// action is reachable from a stored flow too.
func TestParamMinerActionFlowEntryAndLogging(t *testing.T) {
	var mu sync.Mutex
	cache := map[string]string{}
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		key := r.URL.Path + "?" + r.URL.RawQuery
		if b, ok := cache[key]; ok {
			fmt.Fprint(w, b)
			return
		}
		body := "served for host " + r.Host
		cache[key] = body
		fmt.Fprint(w, body)
	}))
	defer origin.Close()
	a := agentTestApp(t)
	host, port := pmTestOriginPort(t, origin.URL)
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/hpage?x=1", Status: 200, URL: origin.URL + "/hpage?x=1"}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: fmt.Sprintf("%s:%d", host, port)}}, nil)
	f.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("served for host"))
	f.HasResponse = true
	if err := a.store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	res, err := a.ParamMineFlowAction(f.ID, "port-dos")
	if err != nil {
		t.Fatal(err)
	}
	if res.FlowID != f.ID || len(res.Hits) != 1 {
		t.Fatalf("flow-based action wrong: %+v", res.Hits)
	}
	if res.Issues != 1 {
		t.Fatalf("expected the issue, got %d", res.Issues)
	}
	logged, total, err := a.store.ListFlowsBySource("param-miner", 500, 0, "")
	if err != nil {
		t.Fatal(err)
	}
	if total < 7 {
		t.Fatalf("port-DoS probes must be logged: total=%d", total)
	}
	noted := 0
	for _, lf := range logged {
		if strings.HasPrefix(lf.Note, "Param Miner probe — port-DoS") {
			noted++
		}
	}
	if noted < 7 {
		t.Fatalf("probes must carry notes, noted=%d", noted)
	}
	issues, _, err := a.store.ListIssues(IssueFilter{})
	if err != nil {
		t.Fatal(err)
	}
	foundIssue := false
	for _, is := range issues {
		if is.CheckID == "param-miner-port-dos" && strings.Contains(is.Title, "unkeyed port") {
			foundIssue = true
		}
	}
	if !foundIssue {
		t.Fatalf("issue param-miner-port-dos missing: %+v", issues)
	}
}
