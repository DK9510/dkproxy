package main

// R79 P17 — Burp Collaborator client (public server protocol).
//
// The wire format follows Burp Suite 2026.12's own collaborator client, read from its decompiled
// classes (burp.Zmca / Zvyl / Zie / Zkbn / Zfqy / Zar4, net.portswigger.Zl_ / Zln / Ztk / Z_x):
//
//   secret  32 random bytes, base64 → the poll key ("biid") sent to the server
//   key     base36(SHA1(secret)) first 20 chars, with a check char appended to each 10-char half
//   payload plaintext = key + "1" + "g" + fmt("%x", counter) + "y" + "z", masked with a 2-char
//           random pad:  out[i] = alphabet[(idx(plain[i]) + idx(state[i%2])) % 36], state updates
//   id      pad + check(pad) + masked
//   payload id + "." + server domain (oastify.com) — "include server location" off gives just the id
//   poll    GET https://polling.oastify.com/burpresults?biid=<urlencoded base64 secret>
//           → {"responses":[{protocol, interactionString, time, client, clientPort, data{…}}]}
//
// The interactions are stored as CollaboratorInteraction rows with source "burpcollab" so the UI
// shows them in the same table as the local listener and Interactsh rows.

import (
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	burpCollabAlphabet     = "abcdefghijklmnopqrstuvwxyz0123456789"
	burpCollabDefaultHost  = "oastify.com"         // payload domain (Burp's public Collaborator server)
	burpCollabDefaultPoll  = "polling.oastify.com" // where the poll API lives
	burpCollabDefaultPollS = 5                     // seconds between automatic polls
	burpCollabMaxPayloads  = 200
	burpCollabSource       = "burpcollab"
	burpCollabUserAgent    = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) dkproxy-collaborator-client/1.0"
)

// BurpCollabPayload is one generated Collaborator payload.
type BurpCollabPayload struct {
	ID        string `json:"id"`   // the interaction id (what the server reports as interactionString)
	Host      string `json:"host"` // <id>.<domain>
	URL       string `json:"url"`  // http://<host>/
	CreatedAt int64  `json:"createdAt"`
}

type BurpCollabState struct {
	Domain       string              `json:"domain"`
	PollHost     string              `json:"pollHost"`
	PollInterval int                 `json:"pollInterval"`
	BIID         string              `json:"biid"` // base64 session secret — the poll key
	Counter      int64               `json:"counter"`
	Payloads     []BurpCollabPayload `json:"payloads"`
	LastPollAt   int64               `json:"lastPollAt"`
	LastNew      int                 `json:"lastNew"`
	LastError    string              `json:"lastError"`
	Error        string              `json:"error"`
}

type BurpCollabPollResult struct {
	New   int             `json:"new"`
	Total int             `json:"total"`
	Error string          `json:"error"`
	State BurpCollabState `json:"state"`
}

type burpCollabClient struct {
	mu           sync.Mutex
	secret       []byte
	counter      int64
	domain       string
	pollHost     string
	pollInterval int
	payloads     []BurpCollabPayload
	lastPollAt   int64
	lastNew      int
	lastErr      string
	errMsg       string
	store        *Store
	hc           *http.Client
	pollScheme   string // "https" unless a test points the client at a local http server
}

func newBurpCollabClient() *burpCollabClient {
	return &burpCollabClient{
		domain: burpCollabDefaultHost, pollHost: burpCollabDefaultPoll, pollInterval: burpCollabDefaultPollS,
		hc: &http.Client{Timeout: 20 * time.Second},
	}
}

// ---- pure protocol helpers (unit-tested against the vectors in burpcollab_test.go) ----------

func burpCollabChecksum(s string) byte {
	sum := 0
	for i := 0; i < len(s); i++ {
		sum += int(s[i])
	}
	return burpCollabAlphabet[sum%len(burpCollabAlphabet)]
}

func burpCollabBase36(n *big.Int) string {
	if n.Sign() == 0 {
		return "a"
	}
	base := big.NewInt(int64(len(burpCollabAlphabet)))
	zero := big.NewInt(0)
	rem := new(big.Int)
	var out []byte
	for n.Cmp(zero) > 0 {
		n.DivMod(n, base, rem)
		out = append(out, burpCollabAlphabet[rem.Int64()])
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return string(out)
}

// burpCollabKeyHash = 22-char key derived from the session secret (Burp's Zl_.Zb).
func burpCollabKeyHash(secret []byte) string {
	d := sha1.Sum(secret)
	enc := burpCollabBase36(new(big.Int).SetBytes(d[:]))
	for len(enc) < 20 {
		enc = "a" + enc
	}
	key := enc[:20]
	left, right := key[:10], key[10:20]
	return left + string(burpCollabChecksum(left)) + right + string(burpCollabChecksum(right))
}

// burpCollabEncrypt masks the plaintext with a 2-char pad (Burp's Ztk.ZL + Zln.ZP).
func burpCollabEncrypt(plain, pad string) string {
	if len(pad) != 2 {
		return ""
	}
	state := [2]byte{pad[0], pad[1]}
	out := make([]byte, 0, len(plain))
	for i := 0; i < len(plain); i++ {
		ai := strings.IndexByte(burpCollabAlphabet, plain[i])
		bi := strings.IndexByte(burpCollabAlphabet, state[i%2])
		if ai < 0 || bi < 0 {
			return ""
		}
		c := burpCollabAlphabet[(ai+bi)%len(burpCollabAlphabet)]
		out = append(out, c)
		state[i%2] = c
	}
	return pad + string(burpCollabChecksum(pad)) + string(out)
}

// burpCollabPlaintext is the string Burp masks into a payload id: 22-char key, "1g", the hex
// counter + "y" (client part), "z".
func burpCollabPlaintext(keyHash string, counter int64) string {
	return keyHash + "1" + "g" + strconv.FormatInt(counter, 16) + "y" + "z"
}

func burpCollabRandomPad() string {
	b := make([]byte, 2)
	_, _ = rand.Read(b)
	return string([]byte{burpCollabAlphabet[int(b[0])%len(burpCollabAlphabet)], burpCollabAlphabet[int(b[1])%len(burpCollabAlphabet)]})
}

// ---- client state ---------------------------------------------------------------------------

func (c *burpCollabClient) ensureSecretLocked() {
	if len(c.secret) == 32 {
		return
	}
	if c.store != nil {
		if raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(c.store.GetAgentMeta("burpcollab.biid", ""))); err == nil && len(raw) == 32 {
			c.secret = raw
			if n, err := strconv.ParseInt(c.store.GetAgentMeta("burpcollab.counter", "0"), 10, 64); err == nil && n > 0 {
				c.counter = n
			}
		}
	}
	if len(c.secret) != 32 {
		sec := make([]byte, 32)
		_, _ = rand.Read(sec)
		c.secret = sec
		c.counter = 0
		c.persistSecretLocked()
	}
}

func (c *burpCollabClient) persistSecretLocked() {
	if c.store == nil {
		return
	}
	_ = c.store.SetAgentMeta("burpcollab.biid", base64.StdEncoding.EncodeToString(c.secret))
	_ = c.store.SetAgentMeta("burpcollab.counter", strconv.FormatInt(c.counter, 10))
}

func (c *burpCollabClient) loadConfigLocked() {
	if c.store == nil {
		return
	}
	if v := strings.TrimSpace(c.store.GetAgentMeta("burpcollab.domain", "")); v != "" {
		c.domain = v
	}
	if v := strings.TrimSpace(c.store.GetAgentMeta("burpcollab.pollHost", "")); v != "" {
		c.pollHost = v
	}
	if v, err := strconv.Atoi(c.store.GetAgentMeta("burpcollab.pollInterval", "")); err == nil && v >= 1 && v <= 3600 {
		c.pollInterval = v
	}
}

func (c *burpCollabClient) stateLocked() BurpCollabState {
	st := BurpCollabState{
		Domain: c.domain, PollHost: c.pollHost, PollInterval: c.pollInterval, Counter: c.counter,
		Payloads: append([]BurpCollabPayload{}, c.payloads...), LastPollAt: c.lastPollAt, LastNew: c.lastNew,
		LastError: c.lastErr, Error: c.errMsg,
	}
	if len(c.secret) == 32 {
		st.BIID = base64.StdEncoding.EncodeToString(c.secret)
	}
	if st.Payloads == nil {
		st.Payloads = []BurpCollabPayload{}
	}
	return st
}

// AttachStore binds the project database (config, secret, poll cursor persist per project).
func (c *burpCollabClient) AttachStore(store *Store) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.store = store
	c.domain, c.pollHost, c.pollInterval = burpCollabDefaultHost, burpCollabDefaultPoll, burpCollabDefaultPollS
	c.loadConfigLocked()
}

func (c *burpCollabClient) Snapshot() BurpCollabState {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ensureSecretLocked()
	return c.stateLocked()
}

// SaveConfig stores the server location / polling host / poll interval.
func (c *burpCollabClient) SaveConfig(domain, pollHost string, pollInterval int) BurpCollabState {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ensureSecretLocked()
	domain = strings.Trim(strings.ToLower(strings.TrimSpace(domain)), ".")
	pollHost = strings.Trim(strings.ToLower(strings.TrimSpace(pollHost)), ".")
	if domain == "" {
		domain = burpCollabDefaultHost
	}
	if pollHost == "" {
		pollHost = "polling." + domain
	}
	if pollInterval <= 0 {
		pollInterval = burpCollabDefaultPollS
	}
	if pollInterval > 3600 {
		pollInterval = 3600
	}
	c.domain, c.pollHost, c.pollInterval = domain, pollHost, pollInterval
	if c.store != nil {
		_ = c.store.SetAgentMeta("burpcollab.domain", domain)
		_ = c.store.SetAgentMeta("burpcollab.pollHost", pollHost)
		_ = c.store.SetAgentMeta("burpcollab.pollInterval", strconv.Itoa(pollInterval))
	}
	c.errMsg = ""
	return c.stateLocked()
}

// NewSession discards the current secret and payloads — payloads minted before are no longer
// pollable (the server keys interactions by the secret), so the list is cleared too.
func (c *burpCollabClient) NewSession() BurpCollabState {
	c.mu.Lock()
	defer c.mu.Unlock()
	sec := make([]byte, 32)
	_, _ = rand.Read(sec)
	c.secret = sec
	c.counter = 0
	c.payloads = []BurpCollabPayload{}
	c.lastNew = 0
	c.lastErr = ""
	c.errMsg = ""
	c.persistSecretLocked()
	return c.stateLocked()
}

// Mint generates count payloads for the current session and keeps them in the payload list.
func (c *burpCollabClient) Mint(count int) BurpCollabState {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ensureSecretLocked()
	if count <= 0 {
		count = 1
	}
	if count > 20 {
		count = 20
	}
	key := burpCollabKeyHash(c.secret)
	for i := 0; i < count; i++ {
		plain := burpCollabPlaintext(key, c.counter)
		id := burpCollabEncrypt(plain, burpCollabRandomPad())
		c.counter++
		host := id + "." + c.domain
		c.payloads = append(c.payloads, BurpCollabPayload{ID: id, Host: host, URL: "http://" + host + "/", CreatedAt: nowMs()})
	}
	if len(c.payloads) > burpCollabMaxPayloads {
		c.payloads = c.payloads[len(c.payloads)-burpCollabMaxPayloads:]
	}
	c.persistSecretLocked()
	c.errMsg = ""
	return c.stateLocked()
}

// ---- polling --------------------------------------------------------------------------------

type burpCollabWireItem struct {
	Protocol          string          `json:"protocol"`
	OpCode            string          `json:"opCode"`
	InteractionString string          `json:"interactionString"`
	ClientPart        string          `json:"clientPart"`
	Data              json.RawMessage `json:"data"`
	Time              json.RawMessage `json:"time"`
	Client            string          `json:"client"`
	ClientPort        string          `json:"clientPort"`
}

func jsonStringOrNumber(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return ""
	}
	if s[0] == '"' {
		var v string
		if json.Unmarshal(raw, &v) == nil {
			return v
		}
	}
	return strings.Trim(s, `"`)
}

var burpCollabDNSNames = map[string]string{"1": "A", "2": "NS", "5": "CNAME", "12": "PTR", "15": "MX", "16": "TXT", "28": "AAAA"}

// burpCollabToInteraction turns one "responses" entry into a CollaboratorInteraction row.
func burpCollabToInteraction(it *burpCollabWireItem, domain string) *CollaboratorInteraction {
	if it == nil {
		return nil
	}
	proto := strings.ToLower(strings.TrimSpace(it.Protocol))
	if proto == "" {
		proto = "http"
	}
	ci := &CollaboratorInteraction{
		Protocol: proto, Source: burpCollabSource, Token: strings.TrimSpace(it.InteractionString),
		RemoteAddr: strings.TrimSpace(it.Client), Headers: []Header{},
	}
	if ms, err := strconv.ParseInt(strings.TrimSpace(jsonStringOrNumber(it.Time)), 10, 64); err == nil && ms > 0 {
		ci.ReceivedAt = ms
	} else {
		ci.ReceivedAt = nowMs()
	}
	if domain != "" && ci.Token != "" {
		ci.Host = ci.Token + "." + domain
	}
	var data map[string]json.RawMessage
	_ = json.Unmarshal(it.Data, &data)
	getStr := func(k string) string { return jsonStringOrNumber(data[k]) }

	switch proto {
	case "http", "https":
		reqText := ""
		if b, err := base64.StdEncoding.DecodeString(getStr("request")); err == nil {
			reqText = string(b)
		}
		respText := ""
		if b, err := base64.StdEncoding.DecodeString(getStr("response")); err == nil {
			respText = string(b)
		}
		ci.RawText = reqText
		ci.ResponseText = respText
		method, path, query, headers, body := parseRawHTTPRequest(reqText)
		ci.Method, ci.Path, ci.Query, ci.Headers = method, path, query, headers
		for _, h := range headers {
			if strings.EqualFold(h.Name, "Host") {
				ci.Host = h.Value
				break
			}
		}
		if body != "" {
			if utf8.ValidString(body) {
				ci.BodyText = body
			} else {
				ci.BodyBase64 = base64.StdEncoding.EncodeToString([]byte(body))
			}
			ci.BodyLen = len(body)
		}
	case "dns":
		ci.Method = "DNS"
		ci.Host = getStr("subDomain")
		if ci.Host == "" {
			ci.Host = getStr("subdomain")
		}
		ci.Path = burpCollabDNSNames[getStr("type")]
		if ci.Path == "" && getStr("type") != "" {
			ci.Path = "TYPE" + getStr("type")
		}
		if ci.Path == "" {
			ci.Path = "query"
		}
		raw := getStr("rawRequest")
		ci.BodyLen = len(raw)
		ci.RawText = fmt.Sprintf("DNS query: %s\nType: %s\nServer time: %s\nRemote: %s:%s", ci.Host, ci.Path,
			jsonStringOrNumber(it.Time), ci.RemoteAddr, it.ClientPort)
		if raw != "" {
			ci.RawText += "\nRaw DNS query (base64): " + raw
		}
	default:
		ci.Method = strings.ToUpper(proto)
		ci.Path = getStr("subDomain")
		if b, _ := json.Marshal(it.Data); len(b) > 0 {
			ci.RawText = string(b)
			ci.BodyLen = len(b)
		}
	}
	ci.BodyText = strings.TrimSpace(ci.BodyText)
	return ci
}

// Poll asks the Collaborator server for every interaction recorded for this session and stores the
// ones not seen yet. The server returns the full list on each poll, so inserts are de-duplicated
// by (token, received_at, raw_text).
func (c *burpCollabClient) Poll(store *Store) BurpCollabPollResult {
	c.mu.Lock()
	c.store = store
	c.ensureSecretLocked()
	secret := c.secret
	pollHost, domain := c.pollHost, c.domain
	c.mu.Unlock()

	res := BurpCollabPollResult{State: c.Snapshot()}
	if pollHost == "" {
		pollHost = burpCollabDefaultPoll
	}
	biid := base64.StdEncoding.EncodeToString(secret)
	scheme := "https"
	c.mu.Lock()
	if c.pollScheme != "" {
		scheme = c.pollScheme
	}
	c.mu.Unlock()
	endpoint := scheme + "://" + pollHost + "/burpresults?biid=" + url.QueryEscape(biid)
	req, err := http.NewRequest("GET", endpoint, nil)
	if err != nil {
		c.setPollError(&res, err.Error())
		return res
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", burpCollabUserAgent)
	req.Header.Set("Connection", "close")
	resp, err := c.hc.Do(req)
	if err != nil {
		c.setPollError(&res, "collaborator server unreachable: "+err.Error())
		return res
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		c.setPollError(&res, fmt.Sprintf("collaborator server returned HTTP %d", resp.StatusCode))
		return res
	}
	var parsed struct {
		Responses []burpCollabWireItem `json:"responses"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		c.setPollError(&res, "could not parse the collaborator response: "+err.Error())
		return res
	}

	added := 0
	for i := range parsed.Responses {
		ci := burpCollabToInteraction(&parsed.Responses[i], domain)
		if ci == nil {
			continue
		}
		if store != nil {
			ok, err := store.InsertBurpCollabInteraction(ci)
			if err != nil {
				c.setPollError(&res, err.Error())
				return res
			}
			if ok {
				added++
			}
		} else {
			added++
		}
	}

	c.mu.Lock()
	c.lastPollAt = nowMs()
	c.lastNew = added
	c.lastErr = ""
	c.mu.Unlock()
	res.New = added
	res.Total = len(parsed.Responses)
	res.State = c.Snapshot()
	return res
}

func (c *burpCollabClient) setPollError(res *BurpCollabPollResult, msg string) {
	c.mu.Lock()
	c.lastErr = msg
	c.lastPollAt = nowMs()
	c.mu.Unlock()
	res.Error = msg
	res.State = c.Snapshot()
}

// ---- App bindings ---------------------------------------------------------------------------

func (a *App) burpCollabClient() *burpCollabClient {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.burpcollab == nil {
		a.burpcollab = newBurpCollabClient()
	}
	if store := a.store; store != nil {
		a.burpcollab.store = store
	}
	return a.burpcollab
}

// GetBurpCollabState returns the Burp Collaborator server settings and generated payloads.
func (a *App) GetBurpCollabState() BurpCollabState {
	c := a.burpCollabClient()
	c.mu.Lock()
	c.loadConfigLocked()
	c.mu.Unlock()
	return c.Snapshot()
}

// SaveBurpCollabConfig stores the server location, polling host and poll interval.
func (a *App) SaveBurpCollabConfig(domain string, pollHost string, pollInterval int) BurpCollabState {
	c := a.burpCollabClient()
	if st, err := a.collaboratorStore(); err == nil {
		c.mu.Lock()
		c.store = st
		c.mu.Unlock()
	}
	return c.SaveConfig(domain, pollHost, pollInterval)
}

// NewBurpCollabSession replaces the session secret (a new "biid"): earlier payloads stop polling.
func (a *App) NewBurpCollabSession() BurpCollabState {
	return a.burpCollabClient().NewSession()
}

// PollBurpCollab polls the Collaborator server for interactions of this session.
func (a *App) PollBurpCollab() BurpCollabPollResult {
	st, err := a.collaboratorStore()
	if err != nil {
		res := BurpCollabPollResult{Error: err.Error()}
		res.State = a.burpCollabClient().Snapshot()
		return res
	}
	return a.burpCollabClient().Poll(st)
}

// MintBurpCollabPayloads generates count Burp Collaborator payloads in the session.
func (a *App) MintBurpCollabPayloads(count int) BurpCollabState {
	return a.burpCollabClient().Mint(count)
}
