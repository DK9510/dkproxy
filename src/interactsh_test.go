package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// ---- mock Interactsh server (implements /register, /poll, /deregister + the real crypto) ----

type mockInteractsh struct {
	t         *testing.T
	srv       *httptest.Server
	mu        sync.Mutex
	token     string
	legacy    bool // older servers: RSA-PKCS1v15 + AES-CFB instead of OAEP + AES-CTR
	pub       *rsa.PublicKey
	corr      string
	secret    string
	registers int
	deregs    int
	polls     int
	queue     []string
}

func newMockInteractsh(t *testing.T, token string, legacy bool) *mockInteractsh {
	t.Helper()
	m := &mockInteractsh{t: t, token: token, legacy: legacy}
	mux := http.NewServeMux()
	mux.HandleFunc("/register", m.handleRegister)
	mux.HandleFunc("/poll", m.handlePoll)
	mux.HandleFunc("/deregister", m.handleDeregister)
	m.srv = httptest.NewServer(mux)
	return m
}

func (m *mockInteractsh) URL() string { return m.srv.URL }
func (m *mockInteractsh) Close()      { m.srv.Close() }

func (m *mockInteractsh) authOK(r *http.Request) bool {
	return m.token == "" || r.Header.Get("Authorization") == m.token
}

func (m *mockInteractsh) handleRegister(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	if !m.authOK(r) {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	var req struct {
		PublicKey     string `json:"public-key"`
		SecretKey     string `json:"secret-key"`
		CorrelationID string `json:"correlation-id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}
	der, err := base64.StdEncoding.DecodeString(req.PublicKey)
	if err != nil {
		http.Error(w, "bad key encoding", http.StatusBadRequest)
		return
	}
	blk, _ := pem.Decode(der)
	if blk == nil {
		http.Error(w, "bad key pem", http.StatusBadRequest)
		return
	}
	pubAny, err := x509.ParsePKIXPublicKey(blk.Bytes)
	if err != nil {
		http.Error(w, "bad key", http.StatusBadRequest)
		return
	}
	pub, ok := pubAny.(*rsa.PublicKey)
	if !ok {
		http.Error(w, "not rsa", http.StatusBadRequest)
		return
	}
	if len(req.CorrelationID) != interactshCorrelationLen || "\n"+strings.ToLower(req.CorrelationID) != "\n"+req.CorrelationID {
		http.Error(w, "bad correlation id", http.StatusBadRequest)
		return
	}
	if req.SecretKey == "" {
		http.Error(w, "no secret", http.StatusBadRequest)
		return
	}
	m.mu.Lock()
	m.pub = pub
	m.corr = req.CorrelationID
	m.secret = req.SecretKey
	m.registers++
	m.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"message": "registration successful"})
}

func (m *mockInteractsh) handlePoll(w http.ResponseWriter, r *http.Request) {
	if !m.authOK(r) {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.polls++
	if r.URL.Query().Get("id") != m.corr || r.URL.Query().Get("secret") != m.secret {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "could not get interactions: invalid secret key passed for user"})
		return
	}
	items := m.queue
	m.queue = nil
	resp := map[string]any{"data": []string{}, "aes_key": "", "extra": []string{}, "tlddata": []string{}}
	if len(items) > 0 {
		key := make([]byte, 32)
		_, _ = rand.Read(key)
		data := make([]string, 0, len(items))
		for _, it := range items {
			data = append(data, m.encrypt(key, []byte(it)))
		}
		var encKey []byte
		var err error
		if m.legacy {
			encKey, err = rsa.EncryptPKCS1v15(rand.Reader, m.pub, key)
		} else {
			encKey, err = rsa.EncryptOAEP(sha256.New(), rand.Reader, m.pub, key, nil)
		}
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		resp["data"] = data
		resp["aes_key"] = base64.StdEncoding.EncodeToString(encKey)
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (m *mockInteractsh) encrypt(key, plain []byte) string {
	block, _ := aes.NewCipher(key)
	iv := make([]byte, aes.BlockSize)
	_, _ = rand.Read(iv)
	out := make([]byte, aes.BlockSize+len(plain))
	copy(out, iv)
	if m.legacy {
		cipher.NewCFBEncrypter(block, iv).XORKeyStream(out[aes.BlockSize:], plain)
	} else {
		cipher.NewCTR(block, iv).XORKeyStream(out[aes.BlockSize:], plain)
	}
	return base64.StdEncoding.EncodeToString(out)
}

func (m *mockInteractsh) handleDeregister(w http.ResponseWriter, r *http.Request) {
	var req struct {
		CorrelationID string `json:"correlation-id"`
		SecretKey     string `json:"secret-key"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	m.mu.Lock()
	m.deregs++
	m.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"message": "deregistration successful"})
}

func (m *mockInteractsh) queueWire(wire interactshWireInteraction) {
	b, _ := json.Marshal(wire)
	m.mu.Lock()
	m.queue = append(m.queue, string(b))
	m.mu.Unlock()
}

func (m *mockInteractsh) counts() (registers, polls, deregs int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.registers, m.polls, m.deregs
}

func testHeaderExists(hs []Header, name, value string) bool {
	for _, h := range hs {
		if strings.EqualFold(h.Name, name) && h.Value == value {
			return true
		}
	}
	return false
}

// ---- tests ----

func TestInteractshNormalizeAndDefaults(t *testing.T) {
	cases := []struct{ in, url, host string }{
		{"", "https://oast.pro", "oast.pro"},
		{"oast.pro", "https://oast.pro", "oast.pro"},
		{"https://oast.live/", "https://oast.live", "oast.live"},
		{"http://127.0.0.1:8443", "http://127.0.0.1:8443", "127.0.0.1"},
		{"custom.example:8443", "https://custom.example:8443", "custom.example"},
	}
	for _, c := range cases {
		u, h, err := normalizeInteractshServer(c.in)
		if err != nil || u != c.url || h != c.host {
			t.Fatalf("normalize(%q) = %q,%q,%v (want %q,%q)", c.in, u, h, err, c.url, c.host)
		}
	}
	for _, bad := range []string{"ftp://x", "http://", "https://:0"} {
		if _, _, err := normalizeInteractshServer(bad); err == nil {
			t.Fatalf("normalize(%q) should fail", bad)
		}
	}
	if clampInteractshPollInterval(0) != interactshDefaultPollInterval || clampInteractshPollInterval(99999) != interactshMaxPollInterval || clampInteractshPollInterval(7) != 7 {
		t.Fatalf("poll interval clamp wrong")
	}

	a := agentTestApp(t)
	st := a.GetInteractshState()
	if st.Running || st.Domain != "oast.pro" || st.PollInterval != 5 || st.Token != "" || st.ServerURL != "https://oast.pro" {
		t.Fatalf("default interactsh state wrong: %+v", st)
	}
	st = a.SaveInteractshConfig("oast.live", "tok-1", 9)
	if st.Running || st.Domain != "oast.live" || st.PollInterval != 9 || st.Token != "tok-1" || st.ServerURL != "https://oast.live" {
		t.Fatalf("saved config wrong: %+v", st)
	}
	if got := a.GetInteractshState(); got.Domain != "oast.live" || got.PollInterval != 9 || got.Token != "tok-1" {
		t.Fatalf("config not persisted: %+v", got)
	}
	// invalid custom URL is reported but does not crash
	if bad := a.SaveInteractshConfig("ftp://nope", "", 5); bad.Error == "" {
		t.Fatalf("invalid server URL should error: %+v", bad)
	}
	// poll/mint before connect
	if res := a.PollInteractsh(); res.Error == "" || !strings.Contains(res.Error, "not connected") {
		t.Fatalf("poll before connect should error, got %+v", res)
	}
	if st = a.MintInteractshPayloads(2); st.Error == "" || len(st.Payloads) != 0 {
		t.Fatalf("mint before connect should error, got %+v", st)
	}
}

func TestInteractshClientFlow(t *testing.T) {
	a := agentTestApp(t)
	store := a.store
	mock := newMockInteractsh(t, "tok-123", false)
	defer mock.Close()

	// wrong token → registration refused, state reports the error
	st := a.StartInteractsh(mock.URL(), "wrong-token", 2)
	if st.Running || st.Error == "" || !strings.Contains(strings.ToLower(st.Error), "token") {
		t.Fatalf("bad token should fail registration: %+v", st)
	}

	st = a.StartInteractsh(mock.URL(), "tok-123", 2)
	if st.Error != "" || !st.Running {
		t.Fatalf("interactsh start failed: %+v", st)
	}
	if len(st.CorrelationID) != interactshCorrelationLen || st.CorrelationID != strings.ToLower(st.CorrelationID) {
		t.Fatalf("correlation id wrong: %q", st.CorrelationID)
	}
	if st.SecretKey == "" || st.PollInterval != 2 || !strings.HasPrefix(st.ServerURL, "http://127.0.0.1:") || st.Host != "127.0.0.1" {
		t.Fatalf("running state wrong: %+v", st)
	}
	mock.mu.Lock()
	if mock.corr != st.CorrelationID || mock.secret != st.SecretKey {
		t.Fatalf("mock registration mismatch: %q/%q vs %q/%q", mock.corr, mock.secret, st.CorrelationID, st.SecretKey)
	}
	mock.mu.Unlock()
	if reg, _, _ := mock.counts(); reg != 1 { // only the successful (token-valid) registration reaches the store
		t.Fatalf("register count = %d", reg)
	}

	// payloads: label = correlationID + nonce; host = label.domain; url = http://host
	st = a.MintInteractshPayloads(2)
	if st.Error != "" || len(st.Payloads) != 2 {
		t.Fatalf("mint failed: %+v", st)
	}
	for i, pl := range st.Payloads {
		if !strings.HasPrefix(pl.ID, st.CorrelationID) || len(pl.ID) != interactshCorrelationLen+interactshNonceLen {
			t.Fatalf("payload %d id wrong: %q", i, pl.ID)
		}
		if pl.Host != pl.ID+"."+st.Host || pl.URL != "http://"+pl.Host {
			t.Fatalf("payload %d host/url wrong: %+v", i, pl)
		}
	}
	label0, label1 := st.Payloads[0].ID, st.Payloads[1].ID
	ts := time.Now().Add(-5 * time.Second).Truncate(time.Millisecond)

	// queue one interaction per protocol: http, https, dns, smtp, ldap
	mock.queueWire(interactshWireInteraction{
		Protocol: "http", UniqueID: st.CorrelationID, FullID: label0,
		RawRequest:    "GET /oob/http?x=1 HTTP/1.1\r\nHost: " + label0 + ".127.0.0.1\r\nX-Test: http-hit\r\nUser-Agent: smoke\r\n\r\nbody=http",
		RawResponse:   "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\nok",
		RemoteAddress: "203.0.113.10:44444", Timestamp: ts,
	})
	mock.queueWire(interactshWireInteraction{
		Protocol: "https", UniqueID: st.CorrelationID, FullID: label0,
		RawRequest:  "POST /oob/https HTTP/1.1\r\nHost: " + label0 + ".127.0.0.1\r\nContent-Length: 8\r\n\r\nhttpsbody",
		RawResponse: "HTTP/1.1 200 OK\r\n\r\nok", RemoteAddress: "203.0.113.10:44445", Timestamp: ts.Add(time.Second),
	})
	mock.queueWire(interactshWireInteraction{
		Protocol: "dns", UniqueID: st.CorrelationID, FullID: label1 + ".127.0.0.1", QType: "A",
		RawRequest:  ";; opcode: QUERY\n;; QUESTION SECTION:\n;" + label1 + ".127.0.0.1.\tIN\t A\n",
		RawResponse: ";; ANSWER SECTION:\n", RemoteAddress: "203.0.113.11", Timestamp: ts.Add(2 * time.Second),
	})
	mock.queueWire(interactshWireInteraction{
		Protocol: "smtp", UniqueID: st.CorrelationID, FullID: label1 + ".127.0.0.1", SMTPFrom: "attacker@example.com",
		RawRequest:  "EHLO attacker\r\nMAIL FROM:<attacker@example.com>\r\nRCPT TO:<x@" + label1 + ".127.0.0.1>\r\nDATA\r\nsubject: hi\r\n\r\nhello",
		RawResponse: "220 ok", RemoteAddress: "203.0.113.12:2525", Timestamp: ts.Add(3 * time.Second),
	})
	mock.queueWire(interactshWireInteraction{
		Protocol: "ldap", UniqueID: st.CorrelationID, FullID: label1 + ".127.0.0.1",
		RawRequest:    "ldap search base=dc=example,dc=com filter=(uid=" + label1 + ")",
		RemoteAddress: "203.0.113.13:1389", Timestamp: ts.Add(4 * time.Second),
	})

	res := a.PollInteractsh()
	if res.Error != "" || res.New != 5 {
		t.Fatalf("poll wrong: %+v", res)
	}
	if !res.State.Running || res.State.LastNew != 5 || res.State.LastPollAt == 0 {
		t.Fatalf("poll state wrong: %+v", res.State)
	}
	items, total, err := store.ListCollaboratorInteractions(100)
	if err != nil || total != 5 {
		t.Fatalf("stored interactions total=%d err=%v", total, err)
	}
	byProto := map[string]CollaboratorInteraction{}
	for _, it := range items {
		byProto[it.Protocol] = it
		if it.Source != "interactsh" {
			t.Fatalf("interaction source = %q", it.Source)
		}
		if it.RawText == "" || !strings.Contains(it.RawText, "protocol: "+it.Protocol) {
			t.Fatalf("raw text missing for %s: %q", it.Protocol, it.RawText)
		}
	}
	h := byProto["http"]
	if h.Method != "GET" || h.Path != "/oob/http" || h.Query != "x=1" || h.BodyText != "body=http" || h.BodyLen != 9 || h.RemoteAddr != "203.0.113.10:44444" || !testHeaderExists(h.Headers, "X-Test", "http-hit") || h.Token != label0 {
		t.Fatalf("http mapping wrong: %+v", h)
	}
	if h.ReceivedAt != ts.UnixMilli() {
		t.Fatalf("http timestamp wrong: %d vs %d", h.ReceivedAt, ts.UnixMilli())
	}
	if !strings.Contains(h.RawText, "raw-request") || !strings.Contains(h.RawText, "raw-response") {
		t.Fatalf("http raw text missing request/response: %q", h.RawText)
	}
	hs := byProto["https"]
	if hs.Method != "POST" || hs.Path != "/oob/https" || hs.BodyText != "httpsbody" || hs.BodyLen != 9 {
		t.Fatalf("https mapping wrong: %+v", hs)
	}
	d := byProto["dns"]
	if d.Method != "DNS" || d.Path != "A" || d.BodyLen == 0 || d.Host != label1+".127.0.0.1" || d.Token != label1 {
		t.Fatalf("dns mapping wrong: %+v", d)
	}
	if !strings.Contains(d.RawText, "q-type: A") || !strings.Contains(d.RawText, "QUESTION SECTION") {
		t.Fatalf("dns raw text wrong: %q", d.RawText)
	}
	s := byProto["smtp"]
	if s.Method != "SMTP" || s.Path != "attacker@example.com" || !strings.Contains(s.RawText, "smtp-from: attacker@example.com") || !strings.Contains(s.RawText, "subject: hi") {
		t.Fatalf("smtp mapping wrong: %+v", s)
	}
	l := byProto["ldap"]
	if l.Method != "LDAP" || !strings.Contains(l.RawText, "ldap search") || l.RemoteAddr != "203.0.113.13:1389" {
		t.Fatalf("ldap mapping wrong: %+v", l)
	}

	// empty poll → no new rows, no error
	res = a.PollInteractsh()
	if res.Error != "" || res.New != 0 || res.State.LastNew != 0 {
		t.Fatalf("empty poll wrong: %+v", res)
	}

	// replays are deduplicated (same raw detail text → skipped); a fresh http hit is stored
	mock.queueWire(interactshWireInteraction{
		Protocol: "http", UniqueID: st.CorrelationID, FullID: label0,
		RawRequest:    "GET /oob/http?x=1 HTTP/1.1\r\nHost: " + label0 + ".127.0.0.1\r\nX-Test: http-hit\r\nUser-Agent: smoke\r\n\r\nbody=http",
		RawResponse:   "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\nok",
		RemoteAddress: "203.0.113.10:44444", Timestamp: ts,
	})
	res = a.PollInteractsh()
	if res.Error != "" || res.New != 0 {
		t.Fatalf("replayed interaction should be deduplicated: %+v", res)
	}
	mock.queueWire(interactshWireInteraction{
		Protocol: "http", UniqueID: st.CorrelationID, FullID: label1,
		RawRequest:    "GET /oob/http2 HTTP/1.1\r\nHost: " + label1 + ".127.0.0.1\r\n\r\n",
		RemoteAddress: "203.0.113.10:44446", Timestamp: ts.Add(10 * time.Second),
	})
	res = a.PollInteractsh()
	if res.Error != "" || res.New != 1 {
		t.Fatalf("fresh interaction should be stored: %+v", res)
	}
	if _, total, _ = store.ListCollaboratorInteractions(100); total != 6 {
		t.Fatalf("total after dedupe/new = %d", total)
	}

	// polling is serialised and last error is cleared
	if st2 := a.GetInteractshState(); !st2.Running || st2.LastNew != 1 || st2.PollInterval != 2 || st2.CorrelationID != st.CorrelationID || len(st2.Payloads) != 2 {
		t.Fatalf("state after polls wrong: %+v", st2)
	}

	// Stop: deregisters, clears payloads, keeps config
	st = a.StopInteractsh()
	if st.Running || len(st.Payloads) != 0 || st.Error != "" {
		t.Fatalf("stop state wrong: %+v", st)
	}
	if _, _, deregs := mock.counts(); deregs != 1 {
		t.Fatalf("deregister count = %d", deregs)
	}
	if st.Domain != mock.URL() || st.Token != "tok-123" || st.PollInterval != 2 {
		t.Fatalf("saved config after stop wrong: %+v", st)
	}
	if got := a.GetInteractshState(); got.Running || got.Domain != mock.URL() || got.PollInterval != 2 || got.Token != "tok-123" {
		t.Fatalf("config after stop not persisted: %+v", got)
	}
	if res := a.PollInteractsh(); res.Error == "" {
		t.Fatalf("poll after stop should error: %+v", res)
	}
}

func TestInteractshLegacyCryptoAndPollErrors(t *testing.T) {
	a := agentTestApp(t)
	mock := newMockInteractsh(t, "", true) // older servers: RSA-PKCS1v15 + AES-CFB, no auth token
	defer mock.Close()

	st := a.StartInteractsh(mock.URL(), "", 1)
	if st.Error != "" || !st.Running {
		t.Fatalf("legacy start failed: %+v", st)
	}
	st = a.MintInteractshPayloads(1)
	if st.Error != "" || len(st.Payloads) != 1 {
		t.Fatalf("mint failed: %+v", st)
	}
	mock.queueWire(interactshWireInteraction{
		Protocol: "dns", UniqueID: st.CorrelationID, FullID: st.Payloads[0].ID + ".127.0.0.1", QType: "AAAA",
		RawRequest:    ";; QUESTION SECTION:\n;" + st.Payloads[0].ID + ".127.0.0.1.\tIN\t AAAA\n",
		RemoteAddress: "203.0.113.20", Timestamp: time.Now().Truncate(time.Millisecond),
	})
	res := a.PollInteractsh()
	if res.Error != "" || res.New != 1 {
		t.Fatalf("legacy crypto poll failed: %+v", res)
	}
	items, _, _ := a.store.ListCollaboratorInteractions(10)
	if len(items) != 1 || items[0].Protocol != "dns" || items[0].Path != "AAAA" {
		t.Fatalf("legacy interaction mapping wrong: %+v", items)
	}
	// token required by server → error surfaced in state.LastError (not a crash)
	if res := a.PollInteractsh(); res.Error != "" {
		t.Fatalf("legacy empty poll error: %+v", res)
	}
	a.StopInteractsh()
}
