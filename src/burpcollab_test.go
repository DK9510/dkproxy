package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// R79 P17 — the Burp Collaborator payload id derivation, pinned against the vectors produced by the
// reference implementation of the protocol (fixed secret = bytes 0..31, fixed pads).
func TestBurpCollabPayloadVectors(t *testing.T) {
	secret := make([]byte, 32)
	for i := range secret {
		secret[i] = byte(i)
	}
	if got := base64.StdEncoding.EncodeToString(secret); got != "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=" {
		t.Fatalf("secret b64 wrong: %s", got)
	}
	key := burpCollabKeyHash(secret)
	if key != "unhzdwu2mz0o3nkrdbh203" {
		t.Fatalf("key hash wrong: %q", key)
	}
	cases := []struct {
		counter int64
		pad     string
		want    string
	}{
		{0, "ab", "abpuo1d4zor0gquj7towp3htakga4z"},
		{1, "z9", "z99jmqbtxdppefs85imlnsfi89e02p"},
		{255, "cd", "cdtwq3f61qt2iswl9vqyr5jvcmirnfc"},
	}
	for _, tc := range cases {
		if got := burpCollabPlaintext(key, tc.counter); strings.Count(got, key) != 1 || !strings.HasSuffix(got, "z") {
			t.Fatalf("plaintext shape wrong for counter %d: %q", tc.counter, got)
		}
		if got := burpCollabEncrypt(burpCollabPlaintext(key, tc.counter), tc.pad); got != tc.want {
			t.Fatalf("payload id for counter %d pad %q: got %q want %q", tc.counter, tc.pad, got, tc.want)
		}
	}
}

func TestBurpCollabMintState(t *testing.T) {
	c := newBurpCollabClient()
	c.secret = make([]byte, 32)
	for i := range c.secret {
		c.secret[i] = byte(i)
	}
	st := c.Mint(3)
	if len(st.Payloads) != 3 || st.Counter != 3 {
		t.Fatalf("mint wrong: %+v", st)
	}
	key := burpCollabKeyHash(c.secret)
	for i, p := range st.Payloads {
		if len(p.ID) != 30 || !strings.HasSuffix(p.Host, "."+burpCollabDefaultHost) || p.Host != p.ID+"."+burpCollabDefaultHost {
			t.Fatalf("payload %d wrong: %+v", i, p)
		}
		if p.URL != "http://"+p.Host+"/" {
			t.Fatalf("payload %d url wrong: %q", i, p.URL)
		}
		// the id is the encrypted plaintext for its counter with a random 2-char pad
		plain := burpCollabPlaintext(key, int64(i))
		if burpCollabEncrypt(plain, p.ID[:2]) != p.ID {
			t.Fatalf("payload %d id does not decode to the counter plaintext: %s", i, p.ID)
		}
	}
	if st.BIID != base64.StdEncoding.EncodeToString(c.secret) {
		t.Fatalf("biid wrong: %s", st.BIID)
	}
	// NewSession invalidates the old payloads
	fresh := c.NewSession()
	if len(fresh.Payloads) != 0 || fresh.Counter != 0 || fresh.BIID == st.BIID {
		t.Fatalf("new session should reset payloads/counter and change the secret: %+v", fresh)
	}
}

// Sample /burpresults payload captured from the public server (DNS + HTTP interactions).
const burpCollabSamplePoll = `{"responses":[
 {"protocol":"dns","opCode":"1","interactionString":"wpph8q89r8qz02zrifhgwxmumlsbg0","clientPart":"0y",
  "data":{"subDomain":"wpph8q89r8qz02zrifhgwxmumlsbg0.oastify.com","type":1,"rawRequest":"OFEAAAAB"},
  "time":"1797780331795","client":"172.71.197.97","clientPort":"21318"},
 {"protocol":"http","opCode":"1","interactionString":"wpph8q89r8qz02zrifhgwxmumlsbg0","clientPart":"0y",
  "data":{"request":"R0VUIC9wcm9iZTI/eD0xIEhUVFAvMS4xDQpIb3N0OiB3cHBoOHE4OXI4cXowMnpyaWZoZ3d4bXVtbHNiZzAub2FzdGlmeS5jb20NCg0K",
          "response":"SFRUUC8xLjEgMjAwIE9LDQpYLUNvbGxhYm9yYXRvci1WZXJzaW9uOiA0DQoNCm9r"},
  "time":"1797780332128","client":"117.223.149.107","clientPort":"51872"}]}`

func TestBurpCollabToInteraction(t *testing.T) {
	var parsed struct {
		Responses []burpCollabWireItem `json:"responses"`
	}
	if err := json.Unmarshal([]byte(burpCollabSamplePoll), &parsed); err != nil {
		t.Fatal(err)
	}
	if len(parsed.Responses) != 2 {
		t.Fatalf("parsed %d responses", len(parsed.Responses))
	}
	dns := burpCollabToInteraction(&parsed.Responses[0], "oastify.com")
	if dns.Protocol != "dns" || dns.Source != "burpcollab" || dns.Method != "DNS" || dns.Path != "A" {
		t.Fatalf("dns mapping wrong: %+v", dns)
	}
	if dns.Token != "wpph8q89r8qz02zrifhgwxmumlsbg0" || dns.Host != "wpph8q89r8qz02zrifhgwxmumlsbg0.oastify.com" {
		t.Fatalf("dns token/host wrong: %+v", dns)
	}
	if dns.RemoteAddr != "172.71.197.97" || dns.ReceivedAt != 1797780331795 {
		t.Fatalf("dns client/time wrong: %+v", dns)
	}
	if !strings.Contains(dns.RawText, "DNS query: wpph8q89r8qz02zrifhgwxmumlsbg0.oastify.com") {
		t.Fatalf("dns raw text wrong: %q", dns.RawText)
	}

	httpI := burpCollabToInteraction(&parsed.Responses[1], "oastify.com")
	if httpI.Protocol != "http" || httpI.Method != "GET" || httpI.Path != "/probe2" || httpI.Query != "x=1" {
		t.Fatalf("http mapping wrong: %+v", httpI)
	}
	if httpI.Host != "wpph8q89r8qz02zrifhgwxmumlsbg0.oastify.com" || httpI.RemoteAddr != "117.223.149.107" {
		t.Fatalf("http host/client wrong: %+v", httpI)
	}
	if !strings.HasPrefix(httpI.RawText, "GET /probe2?x=1 HTTP/1.1") || !strings.HasPrefix(httpI.ResponseText, "HTTP/1.1 200 OK") {
		t.Fatalf("http raw/response text wrong: %q / %q", httpI.RawText, httpI.ResponseText)
	}
	if len(httpI.Headers) == 0 {
		t.Fatalf("http headers not parsed")
	}
}

// Poll against a local stand-in for polling.oastify.com: two polls of the same body add the rows
// once (the server replays every interaction on each poll).
func TestBurpCollabPollDedupes(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/burpresults" {
			http.NotFound(w, r)
			return
		}
		if r.URL.Query().Get("biid") == "" {
			t.Errorf("poll without biid")
		}
		if r.Header.Get("Accept") != "application/json" {
			t.Errorf("Accept header wrong: %q", r.Header.Get("Accept"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(burpCollabSamplePoll))
	}))
	defer srv.Close()

	st, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	c := newBurpCollabClient()
	c.store = st
	c.ensureSecretLocked()
	c.domain = "oastify.com"
	c.pollHost = strings.TrimPrefix(srv.URL, "http://")
	c.pollScheme = "http"

	first := c.Poll(st)
	if first.Error != "" {
		t.Fatalf("poll error: %s", first.Error)
	}
	if first.New != 2 || first.Total != 2 {
		t.Fatalf("first poll: new=%d total=%d, want 2/2", first.New, first.Total)
	}
	second := c.Poll(st)
	if second.Error != "" || second.New != 0 || second.Total != 2 {
		t.Fatalf("second poll should add nothing: new=%d total=%d err=%q", second.New, second.Total, second.Error)
	}
	if calls != 2 {
		t.Fatalf("expected 2 polls, got %d", calls)
	}
	items, total, err := st.ListCollaboratorInteractions(50)
	if err != nil || total != 2 {
		t.Fatalf("stored interactions: total=%d err=%v", total, err)
	}
	byProto := map[string]CollaboratorInteraction{}
	for _, it := range items {
		byProto[it.Protocol] = it
	}
	h, ok := byProto["http"]
	if !ok {
		t.Fatalf("no http row stored: %+v", items)
	}
	if h.Source != "burpcollab" || h.Token == "" || !strings.Contains(h.ResponseText, "HTTP/1.1 200 OK") {
		t.Fatalf("stored http row wrong: %+v", h)
	}
	if _, ok := byProto["dns"]; !ok {
		t.Fatalf("no dns row stored")
	}
}

func TestCollabTabsStoreAndPayloads(t *testing.T) {
	st, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	a := &App{store: st}

	t1 := a.CreateCollabTab("")
	t2 := a.CreateCollabTab("")
	if t1.Name != "1" || t2.Name != "2" {
		t.Fatalf("auto tab names wrong: %q %q", t1.Name, t2.Name)
	}
	// closing a tab frees its number for the next one
	if err := a.CloseCollabTab(t1.ID); err != nil {
		t.Fatal(err)
	}
	t3 := a.CreateCollabTab("")
	if t3.Name != "1" {
		t.Fatalf("closed tab number should be reused: %q", t3.Name)
	}

	// Burp Collaborator payloads are generated offline and stored on the tab
	gen := a.GenerateCollabTabPayloads(t2.ID, "burpcollab", 2)
	if gen.Error != "" || len(gen.Added) != 2 || gen.Tab.ID != t2.ID {
		t.Fatalf("burpcollab generation failed: %+v", gen)
	}
	for _, p := range gen.Added {
		if p.Provider != "burpcollab" || !strings.HasSuffix(p.Host, ".oastify.com") || len(p.ID) != 30 {
			t.Fatalf("generated payload wrong: %+v", p)
		}
	}
	gen2 := a.GenerateCollabTabPayloads(t2.ID, "interactsh", 1)
	if gen2.Error == "" || !strings.Contains(gen2.Error, "Interactsh") {
		t.Fatalf("interactsh generation without a connection should report an error: %+v", gen2)
	}
	gen3 := a.GenerateCollabTabPayloads(t2.ID, "nope", 1)
	if gen3.Error == "" {
		t.Fatalf("unknown provider should error")
	}

	tabs := a.ListCollabTabs()
	if len(tabs) != 2 {
		t.Fatalf("expected 2 tabs, got %d", len(tabs))
	}
	for _, tb := range tabs {
		if tb.ID == t2.ID && len(tb.Payloads) != 2 {
			t.Fatalf("tab 2 should hold its 2 payloads: %+v", tb)
		}
	}
}

func TestCollaboratorCommentColumn(t *testing.T) {
	st, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	it := &CollaboratorInteraction{Protocol: "http", Source: "burpcollab", Token: "tok1", Method: "GET", Path: "/x", RawText: "GET /x HTTP/1.1", ReceivedAt: 1700000000000}
	if err := st.InsertCollaboratorInteraction(it); err != nil {
		t.Fatal(err)
	}
	if err := st.SetCollaboratorInteractionComment(it.ID, "the admin bot hit it"); err != nil {
		t.Fatal(err)
	}
	items, _, err := st.ListCollaboratorInteractions(10)
	if err != nil || len(items) != 1 {
		t.Fatalf("list: %v %v", items, err)
	}
	if items[0].Comment != "the admin bot hit it" || items[0].ResponseText == "\x00" {
		t.Fatalf("comment not stored: %+v", items[0])
	}
}
