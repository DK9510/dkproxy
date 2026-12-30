package main

// Interactsh client — a lightweight, dependency-free implementation of the projectdiscovery
// Interactsh protocol (register / poll / deregister with RSA-OAEP + AES-256-CTR encrypted
// interactions). It lets the Collaborator catch HTTP(S)/DNS/SMTP/LDAP callbacks through a
// public or self-hosted Interactsh server: the user picks the server domain (oast.pro,
// oast.live, … or a custom URL), an optional auth token and a custom poll interval. Payloads
// and the registered session are app-memory only; every decrypted interaction is stored in the
// project's collaborator_interactions table with its protocol ("http", "https", "dns", "smtp",
// "ldap", …) and source ("interactsh") so the UI can render and filter them.

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	interactshDefaultDomain       = "oast.pro"
	interactshDefaultPollInterval = 5
	interactshMinPollInterval     = 1
	interactshMaxPollInterval     = 3600
	interactshCorrelationLen      = 20 // matches interactsh settings.CorrelationIdLengthDefault
	interactshNonceLen            = 13 // matches settings.CorrelationIdNonceLengthDefault
	interactshMaxPayloads         = 100
	interactshXIDAlphabet         = "0123456789abcdefghijklmnopqrstuv" // xid alphabet accepted by interactsh servers
	interactshNonceAlphabet       = "abcdefghijklmnopqrstuvwxyz0123456789"
)

type InteractshPayload struct {
	ID   string `json:"id"`   // payload label = correlationID + nonce (the subdomain label)
	Host string `json:"host"` // <id>.<domain> — raw host / DNS payload
	URL  string `json:"url"`  // http://<host> — URL payload
}

type InteractshState struct {
	Running       bool                `json:"running"`
	Domain        string              `json:"domain"`        // configured server domain or custom URL
	ServerURL     string              `json:"serverURL"`     // effective server base URL
	Host          string              `json:"host"`          // domain suffix used in payload hostnames
	Token         string              `json:"token"`         // saved auth token (empty when none)
	PollInterval  int                 `json:"pollInterval"`  // seconds between automatic polls (also used by client timer)
	CorrelationID string              `json:"correlationId"` // registered correlation id (20 chars)
	SecretKey     string              `json:"secretKey"`
	Payloads      []InteractshPayload `json:"payloads"`
	LastPollAt    int64               `json:"lastPollAt"`
	LastNew       int                 `json:"lastNew"`
	LastError     string              `json:"lastError"`
	Error         string              `json:"error"`
}

type InteractshPollResult struct {
	New   int             `json:"new"`
	Error string          `json:"error"`
	State InteractshState `json:"state"`
}

// interactshWireInteraction mirrors the JSON the Interactsh server encrypts into /poll data.
type interactshWireInteraction struct {
	Protocol      string              `json:"protocol"`
	UniqueID      string              `json:"unique-id"`
	FullID        string              `json:"full-id"`
	QType         string              `json:"q-type"`
	RawRequest    string              `json:"raw-request"`
	RawResponse   string              `json:"raw-response"`
	SMTPFrom      string              `json:"smtp-from"`
	RemoteAddress string              `json:"remote-address"`
	Timestamp     time.Time           `json:"timestamp"`
	AsnInfo       []map[string]string `json:"asninfo"`
}

type interactshPollResponse struct {
	Data    []string `json:"data"`
	Extra   []string `json:"extra"`
	AESKey  string   `json:"aes_key"`
	TLDData []string `json:"tlddata"`
	Error   string   `json:"error"`
	Message string   `json:"message"`
}

type interactshSession struct {
	mu           sync.Mutex
	running      bool
	domain       string
	serverURL    string
	host         string
	token        string
	pollInterval int
	correlation  string
	secretKey    string
	priv         *rsa.PrivateKey
	payloads     []InteractshPayload
	nonceSeq     int
	lastPollAt   int64
	lastNew      int
	lastError    string
	errMsg       string
	polling      bool
	httpc        *http.Client
}

func newInteractshSession() *interactshSession {
	return &interactshSession{
		domain: interactshDefaultDomain, token: "", pollInterval: interactshDefaultPollInterval,
		payloads: []InteractshPayload{}, httpc: &http.Client{Timeout: 20 * time.Second},
	}
}

// normalizeInteractshServer turns a configured domain (oast.pro) or full URL
// (https://oast.pro, http://127.0.0.1:8443) into the server base URL + payload domain suffix.
func normalizeInteractshServer(domain string) (serverURL, host string, err error) {
	d := strings.TrimSpace(domain)
	if d == "" {
		d = interactshDefaultDomain
	}
	raw := d
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, perr := url.Parse(raw)
	if perr != nil || u.Host == "" || u.Hostname() == "" {
		return "", "", fmt.Errorf("invalid server domain %q — use a domain like oast.pro or a full URL like https://oast.pro", domain)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", "", fmt.Errorf("invalid server URL scheme %q — use http:// or https://", u.Scheme)
	}
	base := scheme + "://" + u.Host + strings.TrimRight(u.Path, "/")
	return base, u.Hostname(), nil
}

func clampInteractshPollInterval(p int) int {
	if p <= 0 {
		return interactshDefaultPollInterval
	}
	if p < interactshMinPollInterval {
		return interactshMinPollInterval
	}
	if p > interactshMaxPollInterval {
		return interactshMaxPollInterval
	}
	return p
}

func randomFromAlphabet(n int, alphabet string) string {
	if n <= 0 {
		return ""
	}
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		// crypto/rand failure is catastrophic; fall back to a time-based filler (never expected).
		for i := range buf {
			buf[i] = byte(time.Now().UnixNano() >> (uint(i) % 8))
		}
	}
	out := make([]byte, n)
	for i, b := range buf {
		out[i] = alphabet[int(b)%len(alphabet)]
	}
	return string(out)
}

func newInteractshCorrelationID() string {
	return randomFromAlphabet(interactshCorrelationLen, interactshXIDAlphabet)
}

func newInteractshSecretKey() string {
	// UUIDv4-shaped secret (the server only requires a non-empty secret; the official client uses a uuid).
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func encodeInteractshPublicKey(pub *rsa.PublicKey) (string, error) {
	der, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return "", err
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "RSA PUBLIC KEY", Bytes: der})
	return base64.StdEncoding.EncodeToString(pemBytes), nil
}

func (s *interactshSession) stateLocked() InteractshState {
	st := InteractshState{
		Running: s.running, Domain: s.domain, Token: s.token, PollInterval: s.pollInterval,
		CorrelationID: s.correlation, SecretKey: s.secretKey, Payloads: append([]InteractshPayload{}, s.payloads...),
		LastPollAt: s.lastPollAt, LastNew: s.lastNew, LastError: s.lastError, Error: s.errMsg,
	}
	if st.Payloads == nil {
		st.Payloads = []InteractshPayload{}
	}
	st.ServerURL = s.serverURL
	st.Host = s.host
	if !s.running {
		// derive the effective endpoint from the saved config so the form can show it before connecting
		if u, h, err := normalizeInteractshServer(s.domain); err == nil {
			st.ServerURL, st.Host = u, h
		}
	}
	return st
}

// loadConfigLocked fills the saved configuration (per project) into the session. Only called
// when no session is running: a live registration keeps its own domain/token.
func (s *interactshSession) loadConfigLocked(store *Store) {
	if store == nil {
		return
	}
	domain := strings.TrimSpace(store.GetAgentMeta("interactsh.domain", ""))
	if domain == "" {
		domain = interactshDefaultDomain
	}
	poll := interactshDefaultPollInterval
	if raw := store.GetAgentMeta("interactsh.pollInterval", ""); raw != "" {
		if n, err := atoiSafe(raw); err == nil {
			poll = clampInteractshPollInterval(n)
		}
	}
	s.domain = domain
	s.token = store.GetAgentMeta("interactsh.token", "")
	s.pollInterval = poll
	if u, h, err := normalizeInteractshServer(domain); err == nil {
		s.serverURL, s.host = u, h
	}
}

func (s *interactshSession) saveConfigLocked(store *Store, domain, token string, poll int) {
	if store == nil {
		return
	}
	_ = store.SetAgentMeta("interactsh.domain", domain)
	_ = store.SetAgentMeta("interactsh.token", token)
	_ = store.SetAgentMeta("interactsh.pollInterval", fmt.Sprintf("%d", poll))
}

func (s *interactshSession) authHeader(req *http.Request) {
	if strings.TrimSpace(s.token) != "" {
		req.Header.Set("Authorization", strings.TrimSpace(s.token))
	}
	req.Header.Set("User-Agent", "dkproxy-interactsh-client/1.0")
}

func (s *interactshSession) register(serverURL, token string, priv *rsa.PrivateKey, corr, secret string) error {
	pubB64, err := encodeInteractshPublicKey(&priv.PublicKey)
	if err != nil {
		return fmt.Errorf("could not encode public key: %v", err)
	}
	body, _ := json.Marshal(map[string]string{
		"public-key": pubB64, "secret-key": secret, "correlation-id": corr,
	})
	req, err := http.NewRequest(http.MethodPost, serverURL+"/register", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", token)
	}
	req.Header.Set("User-Agent", "dkproxy-interactsh-client/1.0")
	resp, err := s.httpc.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode == http.StatusUnauthorized {
		return errors.New("invalid auth token for the Interactsh server")
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("server returned %d: %s", resp.StatusCode, interactshResponseError(raw))
	}
	var out struct {
		Message string `json:"message"`
		Error   string `json:"error"`
	}
	if len(bytes.TrimSpace(raw)) > 0 && json.Unmarshal(raw, &out) == nil {
		if out.Error != "" {
			return errors.New(out.Error)
		}
		if out.Message != "" && !strings.Contains(strings.ToLower(out.Message), "registration successful") {
			return fmt.Errorf("unexpected registration response: %s", out.Message)
		}
	}
	return nil
}

func interactshResponseError(raw []byte) string {
	var out struct {
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	if json.Unmarshal(raw, &out) == nil {
		if out.Error != "" {
			return out.Error
		}
		if out.Message != "" {
			return out.Message
		}
	}
	s := strings.TrimSpace(string(raw))
	if len(s) > 200 {
		s = s[:200]
	}
	if s == "" {
		return "empty response"
	}
	return s
}

func (s *interactshSession) deregister(serverURL, token, corr, secret string) {
	if serverURL == "" || corr == "" {
		return
	}
	body, _ := json.Marshal(map[string]string{"correlation-id": corr, "secret-key": secret})
	req, err := http.NewRequest(http.MethodPost, serverURL+"/deregister", bytes.NewReader(body))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", token)
	}
	req.Header.Set("User-Agent", "dkproxy-interactsh-client/1.0")
	c := &http.Client{Timeout: 4 * time.Second}
	resp, err := c.Do(req)
	if err == nil {
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
	}
}

// Start registers a new Interactsh session with the chosen server domain. It persists the
// configuration (domain, token, poll interval) for the project even when registration fails.
func (s *interactshSession) Start(store *Store, domain, token string, pollInterval int) InteractshState {
	s.mu.Lock()
	defer s.mu.Unlock()

	domain = strings.TrimSpace(domain)
	if domain == "" {
		domain = interactshDefaultDomain
	}
	token = strings.TrimSpace(token)
	pollInterval = clampInteractshPollInterval(pollInterval)
	s.domain, s.token, s.pollInterval = domain, token, pollInterval
	s.errMsg, s.lastError = "", ""
	if u, h, err := normalizeInteractshServer(domain); err == nil {
		s.serverURL, s.host = u, h
	} else {
		s.errMsg = err.Error()
		return s.stateLocked()
	}

	s.saveConfigLocked(store, domain, token, pollInterval)

	// Reconnecting: deregister the previous correlation id first (best effort).
	if s.running && s.correlation != "" {
		s.deregister(s.serverURL, s.token, s.correlation, s.secretKey)
	}
	s.running = false
	s.payloads = []InteractshPayload{}
	s.correlation, s.secretKey, s.priv = "", "", nil
	s.lastPollAt, s.lastNew = 0, 0

	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		s.errMsg = "could not generate RSA key: " + err.Error()
		return s.stateLocked()
	}
	corr := newInteractshCorrelationID()
	secret := newInteractshSecretKey()
	serverURL := s.serverURL
	regErr := s.register(serverURL, token, priv, corr, secret)
	if regErr != nil && strings.HasPrefix(strings.ToLower(serverURL), "https://") {
		// Like the official client: if https fails, retry registration over http once.
		alt := "http://" + strings.TrimPrefix(serverURL, "https://")
		if err2 := s.register(alt, token, priv, corr, secret); err2 == nil {
			serverURL = alt
			regErr = nil
		}
	}
	if regErr != nil {
		s.errMsg = fmt.Sprintf("could not connect to the Interactsh server at %s: %v", s.serverURL, regErr)
		return s.stateLocked()
	}
	s.serverURL = serverURL
	s.correlation, s.secretKey, s.priv = corr, secret, priv
	s.running = true
	s.payloads = []InteractshPayload{}
	s.errMsg = ""
	return s.stateLocked()
}

// Stop closes the Interactsh session (best-effort deregister) and clears its payloads. The
// saved configuration stays for the next connect.
func (s *interactshSession) Stop(store *Store) InteractshState {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.running && s.correlation != "" {
		s.deregister(s.serverURL, s.token, s.correlation, s.secretKey)
	}
	s.running = false
	s.correlation, s.secretKey, s.priv = "", "", nil
	s.payloads = []InteractshPayload{}
	s.lastPollAt, s.lastNew, s.lastError, s.errMsg = 0, 0, "", ""
	if store != nil {
		s.loadConfigLocked(store)
	}
	return s.stateLocked()
}

// SaveConfig persists the domain/token/poll interval without connecting. When no session is
// running it also updates the session's effective server URL/host.
func (s *interactshSession) SaveConfig(store *Store, domain, token string, pollInterval int) InteractshState {
	s.mu.Lock()
	defer s.mu.Unlock()
	domain = strings.TrimSpace(domain)
	if domain == "" {
		domain = interactshDefaultDomain
	}
	token = strings.TrimSpace(token)
	pollInterval = clampInteractshPollInterval(pollInterval)
	if u, h, err := normalizeInteractshServer(domain); err == nil {
		if !s.running {
			s.domain, s.serverURL, s.host = domain, u, h
			s.errMsg = ""
		}
	} else if !s.running {
		s.errMsg = err.Error()
	}
	if !s.running {
		s.token, s.pollInterval = token, pollInterval
	}
	// an active session keeps its registration; persist the form values for the next connect
	s.saveConfigLocked(store, domain, token, pollInterval)
	return s.stateLocked()
}

// Mint generates count unique Interactsh payloads under the current registration:
// host = <correlationID><nonce>.<domain>, url = http://<host>.
func (s *interactshSession) Mint(count int) InteractshState {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.running || s.correlation == "" {
		s.errMsg = "Connect to an Interactsh server before generating payloads"
		return s.stateLocked()
	}
	if count <= 0 {
		count = 1
	}
	if count > 20 {
		count = 20
	}
	seen := make(map[string]bool, len(s.payloads))
	for _, p := range s.payloads {
		seen[p.ID] = true
	}
	added := 0
	for attempts := 0; added < count && attempts < count*12; attempts++ {
		label := s.correlation + randomFromAlphabet(interactshNonceLen, interactshNonceAlphabet)
		if seen[label] {
			continue
		}
		seen[label] = true
		host := label + "." + s.host
		s.payloads = append(s.payloads, InteractshPayload{ID: label, Host: host, URL: "http://" + host})
		added++
	}
	if len(s.payloads) > interactshMaxPayloads {
		s.payloads = s.payloads[len(s.payloads)-interactshMaxPayloads:]
	}
	if added < count {
		s.errMsg = fmt.Sprintf("could only generate %d of %d unique payloads", added, count)
	} else {
		s.errMsg = ""
	}
	return s.stateLocked()
}

// aesCTRDecrypt decrypts IV||ciphertext (AES-256-CTR), the current interactsh server format.
func aesCTRDecrypt(key, cipherText []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	if len(cipherText) < aes.BlockSize {
		return nil, errors.New("ciphertext block size is too small")
	}
	iv := cipherText[:aes.BlockSize]
	ct := cipherText[aes.BlockSize:]
	out := make([]byte, len(ct))
	cipher.NewCTR(block, iv).XORKeyStream(out, ct)
	return out, nil
}

// aesCFBDecrypt handles older interactsh servers that used AES-256-CFB with the IV prefix.
func aesCFBDecrypt(key, cipherText []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	if len(cipherText) < aes.BlockSize {
		return nil, errors.New("ciphertext block size is too small")
	}
	iv := cipherText[:aes.BlockSize]
	ct := cipherText[aes.BlockSize:]
	out := make([]byte, len(ct))
	cipher.NewCFBDecrypter(block, iv).XORKeyStream(out, ct)
	return out, nil
}

// decryptPoll decrypts every data entry of /poll. Current servers: RSA-OAEP-SHA256 wrapped
// AES-256 key + AES-CTR; older servers used RSA-PKCS1v15 + AES-CFB — both are tried so the
// client keeps working against either. Extra / tlddata entries are plaintext JSON.
func decryptInteractshPoll(resp *interactshPollResponse, priv *rsa.PrivateKey) ([]interactshWireInteraction, error) {
	out := []interactshWireInteraction{}
	if resp == nil {
		return out, nil
	}
	if len(resp.Data) > 0 {
		encKey, err := base64.StdEncoding.DecodeString(resp.AESKey)
		if err != nil || len(encKey) == 0 {
			return out, errors.New("poll response is missing a valid aes_key")
		}
		key, err := rsa.DecryptOAEP(sha256.New(), rand.Reader, priv, encKey, nil)
		if err != nil {
			key, err = rsa.DecryptPKCS1v15(rand.Reader, priv, encKey)
			if err != nil {
				return out, errors.New("could not decrypt the poll AES key")
			}
		}
		for _, data := range resp.Data {
			ct, err := base64.StdEncoding.DecodeString(strings.TrimSpace(data))
			if err != nil {
				continue
			}
			plain, err := aesCTRDecrypt(key, ct)
			if err != nil || !json.Valid(bytes.TrimSpace(plain)) {
				if alt, aerr := aesCFBDecrypt(key, ct); aerr == nil && json.Valid(bytes.TrimSpace(alt)) {
					plain = alt
				} else if err != nil {
					continue
				}
			}
			plain = bytes.TrimSpace(plain)
			var wi interactshWireInteraction
			if json.Unmarshal(plain, &wi) != nil {
				// Some servers batch several interactions into one encrypted JSON array.
				var arr []interactshWireInteraction
				if json.Unmarshal(plain, &arr) == nil {
					out = append(out, arr...)
				}
				continue
			}
			out = append(out, wi)
		}
	}
	for _, plain := range append(append([]string{}, resp.Extra...), resp.TLDData...) {
		plain = strings.TrimSpace(plain)
		if plain == "" {
			continue
		}
		var wi interactshWireInteraction
		if json.Unmarshal([]byte(plain), &wi) == nil {
			out = append(out, wi)
		} else {
			var arr []interactshWireInteraction
			if json.Unmarshal([]byte(plain), &arr) == nil {
				out = append(out, arr...)
			}
		}
	}
	return out, nil
}

// Poll fetches interactions from the server, decrypts them and stores them in the project DB
// (deduplicated). Returns the number of new rows, an error message (if any) and the state.
func (s *interactshSession) Poll(store *Store) InteractshPollResult {
	s.mu.Lock()
	if !s.running || s.correlation == "" {
		st := s.stateLocked()
		s.mu.Unlock()
		return InteractshPollResult{Error: "Interactsh client is not connected — connect to a server first", State: st}
	}
	if s.polling {
		st := s.stateLocked()
		s.mu.Unlock()
		return InteractshPollResult{State: st}
	}
	s.polling = true
	serverURL, token, corr, secret, priv := s.serverURL, s.token, s.correlation, s.secretKey, s.priv
	s.mu.Unlock()

	newCount, pollErr := 0, ""
	st := s.doPoll(store, serverURL, token, corr, secret, priv, &newCount, &pollErr)

	s.mu.Lock()
	s.polling = false
	s.lastPollAt = nowMs()
	if pollErr != "" {
		s.lastError = pollErr
	} else {
		s.lastError = ""
	}
	s.lastNew = newCount
	if pollErr != "" {
		s.errMsg = ""
	}
	st = s.stateLocked()
	s.mu.Unlock()
	return InteractshPollResult{New: newCount, Error: pollErr, State: st}
}

func (s *interactshSession) doPoll(store *Store, serverURL, token, corr, secret string, priv *rsa.PrivateKey, newCount *int, pollErr *string) InteractshState {
	errStr := ""
	defer func() {
		*pollErr = errStr
	}()
	if priv == nil {
		errStr = "Interactsh session has no encryption key — reconnect"
		return s.stateLocked()
	}
	u := serverURL + "/poll?id=" + url.QueryEscape(corr) + "&secret=" + url.QueryEscape(secret)
	req, err := http.NewRequest(http.MethodGet, u, nil)
	if err != nil {
		errStr = err.Error()
		return s.stateLocked()
	}
	if strings.TrimSpace(token) != "" {
		req.Header.Set("Authorization", strings.TrimSpace(token))
	}
	req.Header.Set("User-Agent", "dkproxy-interactsh-client/1.0")
	resp, err := s.httpc.Do(req)
	if err != nil {
		errStr = "poll request failed: " + err.Error()
		return s.stateLocked()
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if resp.StatusCode == http.StatusUnauthorized {
		errStr = "invalid auth token for the Interactsh server"
		return s.stateLocked()
	}
	if resp.StatusCode != http.StatusOK {
		msg := interactshResponseError(raw)
		if strings.Contains(strings.ToLower(msg), "correlation") && strings.Contains(strings.ToLower(msg), "not found") {
			errStr = "Interactsh server no longer knows this correlation ID (session expired) — reconnect"
		} else {
			errStr = fmt.Sprintf("poll failed (%d): %s", resp.StatusCode, msg)
		}
		return s.stateLocked()
	}
	var pr interactshPollResponse
	if err := json.Unmarshal(raw, &pr); err != nil {
		errStr = "could not decode the poll response: " + err.Error()
		return s.stateLocked()
	}
	wire, derr := decryptInteractshPoll(&pr, priv)
	if derr != nil {
		errStr = derr.Error()
		return s.stateLocked()
	}
	for i := range wire {
		ci := interactshToCollaborator(&wire[i])
		if ci == nil {
			continue
		}
		inserted, ierr := store.InsertInteractshInteraction(ci)
		if ierr != nil {
			errStr = "could not store interaction: " + ierr.Error()
			continue
		}
		if inserted {
			*newCount++
		}
	}
	return s.stateLocked()
}

// interactshShortID derives a payload label-looking short id from an interaction's full id
// (HTTP: the label itself; DNS: first label of the hostname; SMTP: local part of the address).
func interactshShortID(fullID, uniqueID string) string {
	s := strings.TrimSuffix(strings.TrimSpace(fullID), ".")
	if s == "" {
		s = strings.TrimSuffix(strings.TrimSpace(uniqueID), ".")
	}
	if i := strings.LastIndex(s, "@"); i >= 0 {
		s = s[:i]
	}
	if i := strings.Index(s, "."); i > 0 {
		s = s[:i]
	}
	if len(s) > 80 {
		s = s[:80]
	}
	return s
}

// parseRawHTTPRequest splits an interactsh raw-request into method/target/headers/body.
func parseRawHTTPRequest(raw string) (method, path, query string, headers []Header, body string) {
	headers = []Header{}
	norm := strings.ReplaceAll(raw, "\r\n", "\n")
	line, rest, _ := strings.Cut(norm, "\n")
	parts := strings.Fields(strings.TrimSpace(line))
	if len(parts) >= 2 {
		method = strings.ToUpper(parts[0])
		target := parts[1]
		if strings.HasPrefix(target, "http://") || strings.HasPrefix(target, "https://") {
			if u, err := url.Parse(target); err == nil {
				path, query = u.Path, u.RawQuery
			}
		} else if i := strings.Index(target, "?"); i >= 0 {
			path, query = target[:i], target[i+1:]
		} else {
			path = target
		}
	}
	headPart := rest
	if i := strings.Index(rest, "\n\n"); i >= 0 {
		headPart, body = rest[:i], rest[i+2:]
	}
	for _, hl := range strings.Split(headPart, "\n") {
		hl = strings.TrimRight(hl, "\r")
		if strings.TrimSpace(hl) == "" {
			continue
		}
		if k, v, ok := strings.Cut(hl, ":"); ok {
			headers = append(headers, Header{Name: strings.TrimSpace(k), Value: strings.TrimSpace(v)})
		}
	}
	return method, path, query, headers, body
}

func interactshRawText(in *interactshWireInteraction, proto string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "protocol: %s\n", proto)
	if in.UniqueID != "" {
		fmt.Fprintf(&b, "unique-id: %s\n", in.UniqueID)
	}
	if in.FullID != "" {
		fmt.Fprintf(&b, "full-id: %s\n", in.FullID)
	}
	if in.QType != "" {
		fmt.Fprintf(&b, "q-type: %s\n", in.QType)
	}
	if in.SMTPFrom != "" {
		fmt.Fprintf(&b, "smtp-from: %s\n", in.SMTPFrom)
	}
	if in.RemoteAddress != "" {
		fmt.Fprintf(&b, "remote-address: %s\n", in.RemoteAddress)
	}
	ts := in.Timestamp
	if ts.IsZero() {
		ts = time.Now()
	}
	fmt.Fprintf(&b, "timestamp: %s\n", ts.UTC().Format(time.RFC3339))
	if len(in.AsnInfo) > 0 {
		if j, err := json.Marshal(in.AsnInfo); err == nil {
			fmt.Fprintf(&b, "asninfo: %s\n", string(j))
		}
	}
	if strings.TrimSpace(in.RawRequest) != "" {
		fmt.Fprintf(&b, "\n--- raw-request ---\n%s\n", strings.TrimRight(strings.ReplaceAll(in.RawRequest, "\r\n", "\n"), "\n"))
	}
	if strings.TrimSpace(in.RawResponse) != "" {
		fmt.Fprintf(&b, "\n--- raw-response ---\n%s\n", strings.TrimRight(strings.ReplaceAll(in.RawResponse, "\r\n", "\n"), "\n"))
	}
	return strings.TrimRight(b.String(), "\n")
}

// interactshToCollaborator maps an Interactsh interaction onto the Collaborator interaction
// model so both sources render in the same table: HTTP(S) requests are parsed into
// method/path/query/headers/body; DNS/SMTP/LDAP carry their protocol-specific bits in
// method/path/query and the full detail in rawText.
func interactshToCollaborator(in *interactshWireInteraction) *CollaboratorInteraction {
	if in == nil {
		return nil
	}
	proto := strings.ToLower(strings.TrimSpace(in.Protocol))
	if proto == "" {
		proto = "http"
	}
	fullID := strings.TrimSuffix(strings.TrimSpace(in.FullID), ".")
	uniqueID := strings.TrimSuffix(strings.TrimSpace(in.UniqueID), ".")
	ci := &CollaboratorInteraction{
		Protocol: proto, Source: "interactsh",
		Token:  interactshShortID(fullID, uniqueID),
		Host:   fullID,
		Method: strings.ToUpper(proto), Path: "", Query: "",
		RemoteAddr: strings.TrimSpace(in.RemoteAddress),
		Headers:    []Header{},
		RawText:    interactshRawText(in, proto),
		ReceivedAt: nowMs(),
	}
	if !in.Timestamp.IsZero() {
		ci.ReceivedAt = in.Timestamp.UnixMilli()
	}
	if fullID == "" {
		ci.Host = uniqueID
	}
	switch proto {
	case "http", "https":
		method, path, query, headers, body := parseRawHTTPRequest(in.RawRequest)
		if method != "" {
			ci.Method = method
		}
		ci.Path, ci.Query, ci.Headers = path, query, headers
		if ci.Host == "" {
			for _, h := range headers {
				if strings.EqualFold(h.Name, "Host") {
					ci.Host = h.Value
					break
				}
			}
		}
		if ci.Host == "" {
			ci.Host = uniqueID
		}
		if ci.Method == strings.ToUpper(proto) && path == "" && strings.TrimSpace(in.RawRequest) == "" {
			// no parseable raw request: keep protocol name as method and leave path empty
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
		ci.Path = strings.TrimSpace(in.QType)
		if ci.Path == "" {
			ci.Path = "query"
		}
		ci.Query = ""
		ci.BodyLen = len(in.RawRequest)
	case "smtp":
		ci.Method = "SMTP"
		ci.Path = strings.TrimSpace(in.SMTPFrom)
		if ci.Path == "" {
			ci.Path = fullID
		}
		ci.BodyLen = len(in.RawRequest)
		if in.RawRequest != "" {
			if utf8.ValidString(in.RawRequest) {
				ci.BodyText = strings.TrimSpace(in.RawRequest)
			} else {
				ci.BodyBase64 = base64.StdEncoding.EncodeToString([]byte(in.RawRequest))
			}
		}
	case "ldap":
		ci.Method = "LDAP"
		ci.Path = ""
		ci.BodyLen = len(in.RawRequest)
		if in.RawRequest != "" && utf8.ValidString(in.RawRequest) {
			ci.BodyText = strings.TrimSpace(in.RawRequest)
		}
	default:
		ci.Method = strings.ToUpper(proto)
		ci.BodyLen = len(in.RawRequest)
	}
	if ci.BodyText == "" && ci.BodyBase64 == "" && in.RawRequest != "" {
		// non-HTTP protocols without a dedicated body mapping: expose raw request text as the body
		if proto != "http" && proto != "https" {
			if utf8.ValidString(in.RawRequest) {
				ci.BodyText = strings.TrimSpace(in.RawRequest)
			}
		}
	}
	return ci
}

// ---- App bindings ----

func (a *App) interactshSession() *interactshSession {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.interactsh == nil {
		a.interactsh = newInteractshSession()
	}
	return a.interactsh
}

// GetInteractshState returns the Interactsh client session state plus the project's saved
// configuration (domain, token, poll interval).
func (a *App) GetInteractshState() InteractshState {
	sess := a.interactshSession()
	store := a.agentStore()
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if !sess.running {
		sess.loadConfigLocked(store)
	}
	return sess.stateLocked()
}

// StartInteractsh registers a new session with the chosen server domain and stores the config.
func (a *App) StartInteractsh(domain string, token string, pollInterval int) InteractshState {
	sess := a.interactshSession()
	return sess.Start(a.agentStore(), domain, token, pollInterval)
}

// StopInteractsh deregisters and clears the session (saved config is kept).
func (a *App) StopInteractsh() InteractshState {
	sess := a.interactshSession()
	return sess.Stop(a.agentStore())
}

// SaveInteractshConfig persists the chosen server domain, token and poll interval without connecting.
func (a *App) SaveInteractshConfig(domain string, token string, pollInterval int) InteractshState {
	sess := a.interactshSession()
	return sess.SaveConfig(a.agentStore(), domain, token, pollInterval)
}

// MintInteractshPayloads generates count new unique payload hosts/URLs for the session.
func (a *App) MintInteractshPayloads(count int) InteractshState {
	sess := a.interactshSession()
	return sess.Mint(count)
}

// PollInteractsh polls the server once, decrypts new interactions and stores them in the project.
func (a *App) PollInteractsh() InteractshPollResult {
	sess := a.interactshSession()
	store := a.agentStore()
	if store == nil {
		st := sess.SnapshotState()
		return InteractshPollResult{Error: "no project is open", State: st}
	}
	return sess.Poll(store)
}

// SnapshotState returns a locked copy of the session state (no config reload).
func (s *interactshSession) SnapshotState() InteractshState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stateLocked()
}
