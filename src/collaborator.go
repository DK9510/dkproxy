package main

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Collaborator: a local HTTP callback / OAST-style listener (Open Suite parity P3). Any request
// received by the listener is recorded as an interaction against a token taken from the first
// path segment (or ?token=), persisted in the project database. This is an own, local HTTP-only
// implementation: no DNS/SMTP callbacks and no external collaborator service.

type CollaboratorPayload struct {
	Token string `json:"token"`
	URL   string `json:"url"`
}

type CollaboratorInteraction struct {
	ID         int64    `json:"id"`
	Protocol   string   `json:"protocol"` // http (local listener) | https | dns | smtp | ldap | … (Interactsh)
	Source     string   `json:"source"`   // local | interactsh
	Token      string   `json:"token"`
	Method     string   `json:"method"`
	Path       string   `json:"path"`
	Query      string   `json:"query"`
	Host       string   `json:"host"`
	RemoteAddr string   `json:"remoteAddr"`
	Headers    []Header `json:"headers"`
	BodyText   string   `json:"bodyText"`
	BodyBase64 string   `json:"bodyBase64"`
	BodyLen    int      `json:"bodyLen"`
	RawText    string   `json:"rawText,omitempty"` // full raw interaction detail (Interactsh rows)
	// R79 P17 — the response the Collaborator server sent back (HTTP rows) and the user's comment.
	ResponseText string `json:"responseText,omitempty"`
	Comment      string `json:"comment,omitempty"`
	ReceivedAt   int64  `json:"receivedAt"`
}

type CollaboratorState struct {
	Running      bool                  `json:"running"`
	Bind         string                `json:"bind"`
	Port         int                   `json:"port"`
	BaseURL      string                `json:"baseURL"`
	ListenerAddr string                `json:"listenerAddr"`
	Error        string                `json:"error"`
	Payloads     []CollaboratorPayload `json:"payloads"`
}

type CollaboratorInteractionsPage struct {
	Items []CollaboratorInteraction `json:"items"`
	Total int                       `json:"total"`
	Error string                    `json:"error"`
}

type collaboratorListener struct {
	mu            sync.Mutex
	srv           *http.Server
	ln            net.Listener
	running       bool
	bind          string
	port          int
	baseURL       string
	payloads      []CollaboratorPayload
	errMsg        string
	onInteraction func(*CollaboratorInteraction) error
}

func newCollaboratorListener(on func(*CollaboratorInteraction) error) *collaboratorListener {
	return &collaboratorListener{bind: "127.0.0.1", port: 8099, onInteraction: on, payloads: []CollaboratorPayload{}}
}

func (c *collaboratorListener) snapshotLocked() CollaboratorState {
	st := CollaboratorState{
		Running: c.running, Bind: c.bind, Port: c.port, BaseURL: c.baseURL, Error: c.errMsg,
		Payloads: append([]CollaboratorPayload{}, c.payloads...),
	}
	if c.payloads == nil {
		st.Payloads = []CollaboratorPayload{}
	}
	if c.running && c.ln != nil {
		st.ListenerAddr = c.ln.Addr().String()
	}
	return st
}

func (c *collaboratorListener) Snapshot() CollaboratorState {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.snapshotLocked()
}

func (c *collaboratorListener) stopLocked() {
	if c.srv != nil {
		_ = c.srv.Close()
	}
	if c.ln != nil {
		_ = c.ln.Close()
	}
	c.srv = nil
	c.ln = nil
	c.running = false
}

// Stop closes the listener. Generated payloads and recorded interactions are kept.
func (c *collaboratorListener) Stop() CollaboratorState {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.stopLocked()
	c.errMsg = ""
	return c.snapshotLocked()
}

func collabDefaultBase(bind string, port int) string {
	host := strings.TrimSpace(bind)
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, strconv.Itoa(port))
}

// Start binds the HTTP listener. bind defaults to 127.0.0.1; port 0 asks the OS for a free port
// (useful for tests); baseURL is the URL prefix placed in payloads (can point at a tunnel or port
// forward, default http://<bind>:<actual port>). Successful start clears previously minted
// payloads because their base URL may no longer match.
func (c *collaboratorListener) Start(bind string, port int, baseURL string) CollaboratorState {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.stopLocked()
	c.errMsg = ""
	bind = strings.TrimSpace(bind)
	if bind == "" {
		bind = "127.0.0.1"
	}
	c.bind = bind
	if port < 0 || port > 65535 {
		c.errMsg = fmt.Sprintf("invalid port %d (use 1..65535, or 0 for a free port)", port)
		return c.snapshotLocked()
	}
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL != "" {
		low := strings.ToLower(baseURL)
		if !strings.HasPrefix(low, "http://") && !strings.HasPrefix(low, "https://") {
			c.errMsg = "Base URL must start with http:// or https://"
			return c.snapshotLocked()
		}
	}
	ln, err := net.Listen("tcp", net.JoinHostPort(bind, strconv.Itoa(port)))
	if err != nil {
		c.errMsg = fmt.Sprintf("could not listen on %s: %v", net.JoinHostPort(bind, strconv.Itoa(port)), err)
		return c.snapshotLocked()
	}
	actualPort := port
	if ta, ok := ln.Addr().(*net.TCPAddr); ok {
		actualPort = ta.Port
	}
	if baseURL == "" {
		baseURL = collabDefaultBase(bind, actualPort)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/", c.handle)
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	c.srv = srv
	c.ln = ln
	c.running = true
	c.port = actualPort
	c.baseURL = baseURL
	c.payloads = []CollaboratorPayload{}
	go func() {
		_ = srv.Serve(ln)
	}()
	return c.snapshotLocked()
}

// Mint generates unique payload tokens (hex nonces) and payload URLs under the current base URL.
func (c *collaboratorListener) Mint(count int) CollaboratorState {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.running || c.baseURL == "" {
		c.errMsg = "Start the listener before generating payloads"
		return c.snapshotLocked()
	}
	if count <= 0 {
		count = 1
	}
	if count > 20 {
		count = 20
	}
	seen := make(map[string]bool, len(c.payloads))
	for _, p := range c.payloads {
		seen[p.Token] = true
	}
	added := 0
	for attempts := 0; added < count && attempts < count*12; attempts++ {
		b := make([]byte, 8)
		if _, err := rand.Read(b); err != nil {
			c.errMsg = "could not generate tokens: " + err.Error()
			return c.snapshotLocked()
		}
		tok := hex.EncodeToString(b)
		if seen[tok] {
			continue
		}
		seen[tok] = true
		c.payloads = append(c.payloads, CollaboratorPayload{Token: tok, URL: c.baseURL + "/" + tok})
		added++
	}
	if len(c.payloads) > 100 {
		c.payloads = c.payloads[len(c.payloads)-100:]
	}
	if added < count {
		c.errMsg = fmt.Sprintf("could only generate %d of %d unique payloads", added, count)
	} else {
		c.errMsg = ""
	}
	return c.snapshotLocked()
}

func collabTokenFromRequest(r *http.Request) string {
	p := strings.Trim(r.URL.Path, "/")
	if p != "" {
		seg := p
		if i := strings.Index(seg, "/"); i >= 0 {
			seg = seg[:i]
		}
		if seg != "" {
			if len(seg) > 80 {
				seg = seg[:80]
			}
			return seg
		}
	}
	if t := strings.TrimSpace(r.URL.Query().Get("token")); t != "" {
		if len(t) > 80 {
			t = t[:80]
		}
		return t
	}
	return "-"
}

func (c *collaboratorListener) handle(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	_ = r.Body.Close()
	inter := &CollaboratorInteraction{
		Token: collabTokenFromRequest(r), Method: r.Method, Path: r.URL.Path, Query: r.URL.RawQuery,
		Host: r.Host, RemoteAddr: r.RemoteAddr, ReceivedAt: nowMs(), BodyLen: len(body), Headers: []Header{},
	}
	keys := make([]string, 0, len(r.Header))
	for k := range r.Header {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		for _, v := range r.Header[k] {
			inter.Headers = append(inter.Headers, Header{Name: k, Value: v})
		}
	}
	if utf8.Valid(body) {
		inter.BodyText = string(body)
	} else {
		inter.BodyBase64 = base64.StdEncoding.EncodeToString(body)
	}
	if c.onInteraction != nil {
		if err := c.onInteraction(inter); err != nil {
			http.Error(w, "could not record interaction", http.StatusInternalServerError)
			return
		}
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, "ok\n")
}

// ---- App bindings ----

func (a *App) collaboratorListener() *collaboratorListener {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.collab == nil {
		a.collab = newCollaboratorListener(func(in *CollaboratorInteraction) error {
			a.mu.RLock()
			st := a.store
			a.mu.RUnlock()
			if st == nil {
				return errors.New("no project is open")
			}
			return st.InsertCollaboratorInteraction(in)
		})
	}
	return a.collab
}

func (a *App) collaboratorStore() (*Store, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if a.store == nil {
		return nil, errors.New("no project is open")
	}
	return a.store, nil
}

// StartCollaborator starts (or restarts) the local callback listener.
func (a *App) StartCollaborator(bindHost string, port int, baseURL string) CollaboratorState {
	return a.collaboratorListener().Start(bindHost, port, baseURL)
}

// StopCollaborator closes the callback listener.
func (a *App) StopCollaborator() CollaboratorState {
	return a.collaboratorListener().Stop()
}

// GetCollaboratorState returns listener status, base URL and minted payloads.
func (a *App) GetCollaboratorState() CollaboratorState {
	return a.collaboratorListener().Snapshot()
}

// MintCollaboratorPayloads generates count new unique payload URLs (listener must be running).
func (a *App) MintCollaboratorPayloads(count int) CollaboratorState {
	return a.collaboratorListener().Mint(count)
}

// GetCollaboratorInteractions lists recorded callbacks newest-first (limit defaults to 200).
func (a *App) GetCollaboratorInteractions(limit int) CollaboratorInteractionsPage {
	page := CollaboratorInteractionsPage{Items: []CollaboratorInteraction{}}
	st, err := a.collaboratorStore()
	if err != nil {
		page.Error = err.Error()
		return page
	}
	items, total, err := st.ListCollaboratorInteractions(limit)
	if err != nil {
		page.Error = err.Error()
		return page
	}
	if items == nil {
		items = []CollaboratorInteraction{}
	}
	page.Items = items
	page.Total = total
	return page
}

// ClearCollaboratorInteractions removes all recorded callbacks for the current project.
func (a *App) ClearCollaboratorInteractions() error {
	st, err := a.collaboratorStore()
	if err != nil {
		return err
	}
	return st.ClearCollaboratorInteractions()
}

// DeleteCollaboratorInteraction removes one recorded callback.
func (a *App) DeleteCollaboratorInteraction(id int64) error {
	st, err := a.collaboratorStore()
	if err != nil {
		return err
	}
	return st.DeleteCollaboratorInteraction(id)
}

// Shutdown stops the callback listener and closes the project (a temporary project's folder is
// removed on the way out) when the app exits.
func (a *App) Shutdown() {
	a.mu.RLock()
	c := a.collab
	a.mu.RUnlock()
	if c != nil {
		c.Stop()
	}
	_ = a.CloseProject()
}
