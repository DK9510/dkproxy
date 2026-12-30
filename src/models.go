package main

import (
	"encoding/base64"
	"fmt"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

// ---- shared data model (JSON tags are the Wails/JS contract) ----

type Header struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type Message struct {
	Headers    []Header `json:"headers"`
	BodyText   string   `json:"bodyText"`
	BodyBase64 string   `json:"bodyBase64"`
	BodyLen    int      `json:"bodyLen"`
}

func messageFromBytes(headers []Header, body []byte) Message {
	if headers == nil {
		headers = []Header{}
	}
	text := ""
	if utf8.Valid(body) {
		text = string(body)
	}
	return Message{
		Headers:    headers,
		BodyText:   text,
		BodyBase64: base64.StdEncoding.EncodeToString(body),
		BodyLen:    len(body),
	}
}

func (m Message) Bytes() []byte {
	if m.BodyText != "" || m.BodyBase64 == "" {
		return []byte(m.BodyText)
	}
	b, err := base64.StdEncoding.DecodeString(m.BodyBase64)
	if err != nil {
		return []byte(m.BodyText)
	}
	return b
}

func (m Message) Header(name string) string {
	for _, h := range m.Headers {
		if strings.EqualFold(h.Name, name) {
			return h.Value
		}
	}
	return ""
}

func (m *Message) SetHeader(name, value string) {
	for i := range m.Headers {
		if strings.EqualFold(m.Headers[i].Name, name) {
			m.Headers[i].Value = value
			return
		}
	}
	m.Headers = append(m.Headers, Header{Name: name, Value: value})
}

func (m *Message) RemoveHeader(name string) {
	out := m.Headers[:0]
	for _, h := range m.Headers {
		if !strings.EqualFold(h.Name, name) {
			out = append(out, h)
		}
	}
	m.Headers = out
}

type Flow struct {
	ID         int64  `json:"id"`
	Source     string `json:"source"` // proxy | repeater | intruder
	StartedAt  int64  `json:"startedAt"`
	DurationMs int64  `json:"durationMs"`
	Scheme     string `json:"scheme"`
	Host       string `json:"host"`
	Port       int    `json:"port"`
	// R79 H1b: the remote IP the response actually came from (Burp's IP column in HTTP history and
	// Logger). Captured per send from the upstream connection; empty when never connected.
	IP          string `json:"ip,omitempty"`
	Method      string `json:"method"`
	Path        string `json:"path"`
	HTTPVersion string `json:"httpVersion"`
	Status      int    `json:"status"`
	Mime        string `json:"mime"`
	URL         string `json:"url"`
	Note        string `json:"note"`
	// R78 C5: per-message notes (Burp's Notes tab inside the message editor). Flow.Note stays the
	// whole-flow note shown in the history table.
	RequestNote  string  `json:"requestNote,omitempty"`
	ResponseNote string  `json:"responseNote,omitempty"`
	Highlight    string  `json:"highlight"`
	InScope      bool    `json:"inScope"`
	Edited       bool    `json:"edited"`
	Error        string  `json:"error"`
	Canceled     bool    `json:"canceled"`
	Request      Message `json:"request"`
	Response     Message `json:"response"`
	HasResponse  bool    `json:"hasResponse"`
	// Intercepted is true when this flow (request or response) was held for editing by the
	// Intercept tab — used by conditional interception rules ("Was intercepted", R66).
	Intercepted bool `json:"intercepted,omitempty"`
	// Streaming marks a response that was relayed to the client chunk-by-chunk (R78 B1). StreamID
	// is the key for GetStream() while the stream is live; the full body is still stored on the
	// flow once it completes, so history stays complete.
	Streaming bool  `json:"streaming,omitempty"`
	StreamID  int64 `json:"streamId,omitempty"`
	// R78 B3: follow-redirection metadata (in memory only — not a stored column).
	FinalURL   string `json:"finalUrl,omitempty"`
	Redirected bool   `json:"redirected,omitempty"`
	// R79 P12 — Burp's Intruder results columns: when the response headers arrived and when the
	// whole body was read (both ms from the send) plus whether the send hit the request timeout.
	ResponseReceivedMs  int64 `json:"responseReceivedMs,omitempty"`
	ResponseCompletedMs int64 `json:"responseCompletedMs,omitempty"`
	TimedOut            bool  `json:"timedOut,omitempty"`
}

func (f *Flow) ensureURL() {
	if f.URL != "" {
		return
	}
	defaultPort := (f.Scheme == "http" && f.Port == 80) || (f.Scheme == "https" && f.Port == 443)
	host := f.Host
	if !defaultPort {
		host = fmt.Sprintf("%s:%d", f.Host, f.Port)
	}
	p := f.Path
	if p == "" {
		p = "/"
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	f.URL = fmt.Sprintf("%s://%s%s", f.Scheme, host, p)
}

type PendingIntercept struct {
	ID        int64  `json:"id"`
	FlowID    int64  `json:"flowId"`
	Direction string `json:"direction"` // request | response
	Flow      Flow   `json:"flow"`
}

type MatchReplaceRule struct {
	ID      string `json:"id"`
	Enabled bool   `json:"enabled"`
	// R79 P61 — Burp's rule dialog: Settings mode (regex | literal) or Script mode (a JS body that
	// receives `text` and returns the modified text, run by Goja on the Go side).
	Mode        string `json:"mode"`           // regex | literal | script
	Kind        string `json:"kind"`           // request_header | request_body | response_header | response_body | request_first_line | response_first_line | ws_*
	Name        string `json:"name,omitempty"` // Burp's Name column
	Pattern     string `json:"pattern"`
	Replacement string `json:"replacement"`
	Comment     string `json:"comment"`
	// Script is the JavaScript body used when Mode == "script"; Pattern/Replacement are unused then.
	Script string `json:"script,omitempty"`
	// ParamFilter (R78 C4) is an optional regex on the parameter name: a parameter rule (request or
	// response, query / form / multipart part) only touches parameters whose decoded name matches.
	// Empty means every parameter. An invalid expression skips the rule rather than matching all.
	ParamFilter string `json:"paramFilter,omitempty"`
}

// LoggerFilterPreset is a named Logger view filter saved in project settings (HTTP tool/method/
// query/hide-non-GET or WebSocket direction/mode).
type LoggerFilterPreset struct {
	Name        string `json:"name"`
	Mode        string `json:"mode"` // http | ws
	Tool        string `json:"tool"`
	Method      string `json:"method"`
	Query       string `json:"query"`
	HideNonGet  bool   `json:"hideNonGet"`
	WsDirection string `json:"wsDirection"`
}

// StreamingRule forces or suppresses streaming (SSE) handling for matching requests (R78 B1).
// Mode: "" or "auto" = stream only when the response Content-Type is text/event-stream,
// "force" = always stream the response body, "deny" = never stream (buffer as usual).
type StreamingRule struct {
	Enabled     bool   `json:"enabled"`
	HostPattern string `json:"hostPattern"` // exact host, or *wildcard* / prefix* / *suffix
	PathPattern string `json:"pathPattern"`
	Mode        string `json:"mode"`
	Description string `json:"description"`
}

// StreamChunk is one piece of a live streamed response body, as relayed to the client.
type StreamChunk struct {
	Seq  int    `json:"seq"`
	Data string `json:"data"`
	AtMs int64  `json:"atMs"`
}

// StreamState is the live view of one streamed response (R78 B1). The UI polls GetStream(id,
// fromSeq) to append chunks while Done is false.
type StreamState struct {
	ID        int64         `json:"id"`
	FlowID    int64         `json:"flowId"`
	Method    string        `json:"method"`
	URL       string        `json:"url"`
	Status    int           `json:"status"`
	Mime      string        `json:"mime"`
	StartedAt int64         `json:"startedAt"`
	Done      bool          `json:"done"`
	Err       string        `json:"err,omitempty"`
	Bytes     int64         `json:"bytes"`
	ChunkSeq  int           `json:"chunkSeq"` // seq of the last chunk included in Chunks
	Chunks    []StreamChunk `json:"chunks"`
}

type Settings struct {
	ProxyHost string `json:"proxyHost"`
	ProxyPort int    `json:"proxyPort"`

	// R79 P44 — Burp's "Edit proxy listener → Request handling" options, for the proxy listener:
	//   Redirect to host / port — every request the listener receives is sent to this host/port
	//                             instead of its own destination (0 / empty = not set).
	//   Force use of TLS        — connect to the target with TLS even when the request is plain HTTP.
	//   Support invisible proxying — accept clients that do not speak the proxy protocol: non-absolute
	//                             request URIs (Host header target), TLS straight to the listener port
	//                             (SNI), and CONNECT tunnels that turn out not to be TLS (relayed raw).
	ProxyRedirectHost string `json:"proxyRedirectHost"`
	ProxyRedirectPort int    `json:"proxyRedirectPort"`
	ProxyForceTLS     bool   `json:"proxyForceTLS"`
	ProxyInvisible    bool   `json:"proxyInvisible"`

	// R79 P45 — Burp's "Edit proxy listener" dialog tabs (Binding is proxyHost/proxyPort, Request
	// handling is the four options above), for the single dkproxy listener:
	//   Certificate    — the server certificate presented to TLS clients:
	//                    "per-host" (default) Generate CA-signed per-host certificates
	//                    "self-signed"        Use a self-signed certificate
	//                    "fixed"              CA-signed certificate with a specific hostname (ProxyListenerCertHostname)
	//                    "custom"             a PEM certificate + private key (Burp uses a PKCS#12 .p12)
	//   TLS protocols  — "use the default protocols" (TLS 1.2-1.3) or a custom set in
	//                    ProxyListenerProtocols ("1.0","1.1","1.2","1.3").
	//   HTTP           — allow clients to use HTTP/2 on the listener (h2 via ALPN).
	ProxyListenerCertMode     string   `json:"proxyListenerCertMode"`
	ProxyListenerCertHostname string   `json:"proxyListenerCertHostname"`
	ProxyListenerCertFile     string   `json:"proxyListenerCertFile"`
	ProxyListenerKeyFile      string   `json:"proxyListenerKeyFile"`
	ProxyListenerTLSCustom    bool     `json:"proxyListenerTLSCustom"`
	ProxyListenerProtocols    []string `json:"proxyListenerProtocols"`
	ProxyListenerHTTP2        *bool    `json:"proxyListenerHTTP2"` // nil = on (Burp's default)
	InterceptRequests         bool     `json:"interceptRequests"`
	InterceptResponses        bool     `json:"interceptResponses"`
	InterceptInScopeOnly      bool     `json:"interceptInScopeOnly"`
	InterceptWSClientToServer bool     `json:"interceptWsClientToServer"`
	InterceptWSServerToClient bool     `json:"interceptWsServerToClient"`

	// Conditional interception rules (Settings → Proxy → Request / Response interception rules, R66).
	// Empty list = no rule filter (master switches + "only in-scope" behave as before). When at
	// least one rule is enabled, a message is held only if the ordered AND/OR expression is true.
	InterceptRequestRules  []InterceptRule `json:"interceptRequestRules"`
	InterceptResponseRules []InterceptRule `json:"interceptResponseRules"`

	// TLS pass-through (Settings → Proxy → TLS pass through, R67). Matching CONNECT targets are
	// tunneled raw (no MITM / decryption). AutoOnFail adds a host:port rule after a client TLS
	// handshake failure so the retry passes through.
	TlsPassThroughRules      []TlsPassThroughRule `json:"tlsPassThroughRules"`
	TlsPassThroughAutoOnFail bool                 `json:"tlsPassThroughAutoOnFail"`

	// Client TLS certificates (mTLS, Settings → Network → TLS → Client TLS certificates, R68).
	// Rules map a destination host pattern (wildcard) to a PEM client certificate + private key.
	ClientTlsCerts []ClientTLSCertRule `json:"clientTlsCerts"`

	// Automatic backup (Settings → Project → Automatic backup, R72): 0 = off, else minutes (1..1440).
	AutoBackupMinutes int `json:"autoBackupMinutes"`

	// Burp's other Automatic backup options (R79 P43):
	//   Include in-scope items only         - the snapshot keeps in-scope flows (plus the issues, organizer
	//                                         items and extension runs hanging off them) and drops out-of-scope traffic.
	//   Show progress dialog during backups - the UI shows a modal while a backup runs.
	//   Delete backup file on clean shutdown - the automatic backup file is removed when dkproxy exits
	//                                         normally (Burp's default on); an abnormal exit leaves it on disk.
	AutoBackupInScopeOnly  bool  `json:"autoBackupInScopeOnly"`
	AutoBackupShowProgress bool  `json:"autoBackupShowProgress"`
	AutoBackupDeleteOnExit *bool `json:"autoBackupDeleteOnExit"` // nil = true (Burp's default)

	// Response modification rules (Settings → Proxy → Response modification rules, R62). All opt-in.
	RespModUnhideFields       bool     `json:"respModUnhideFields"`       // turn type="hidden" inputs into text inputs
	RespModHighlightFields    bool     `json:"respModHighlightFields"`    // with unhide: highlight the revealed fields
	RespModEnableFields       bool     `json:"respModEnableFields"`       // remove disabled attributes
	RespModRemoveMaxLength    bool     `json:"respModRemoveMaxLength"`    // remove maxlength attributes
	RespModRemoveJSValidation bool     `json:"respModRemoveJSValidation"` // strip onsubmit etc. from <form> tags
	RespModRemoveJS           bool     `json:"respModRemoveJs"`           // remove all <script>, javascript: links and on* handlers
	RespModRemoveObject       bool     `json:"respModRemoveObject"`       // remove <object> tags
	RespModHTTPS2HTTP         bool     `json:"respModHttps2Http"`         // convert https:// links / url() to http://
	RespModUnsecureCookies    bool     `json:"respModUnsecureCookies"`    // remove the Secure flag from Set-Cookie
	VerifyUpstream            bool     `json:"verifyUpstream"`
	LoggingEnabled            bool     `json:"loggingEnabled"`
	ScopeInclude              []string `json:"scopeInclude"`
	ScopeExclude              []string `json:"scopeExclude"`
	// R79 P23 — Burp's advanced scope control: component rules (Enabled / Protocol / Host or IP
	// range / Port / File) that decide scope instead of the glob lists when ScopeAdvanced is on.
	ScopeAdvanced     bool        `json:"scopeAdvanced"`
	ScopeIncludeRules []ScopeRule `json:"scopeIncludeRules"`
	ScopeExcludeRules []ScopeRule `json:"scopeExcludeRules"`
	// R79 P33 — what the Proxy does with traffic outside the target scope: "log" (forward it and
	// record it in history — the default, and Burp's out-of-the-box behaviour), "ignore" (forward
	// it, do not record it: Burp's "stop sending out-of-scope items to history and other tools") or
	// "block" (answer 403 locally and never forward it upstream). An empty value normalizes to "log".
	ScopeOOSPolicy string `json:"scopeOOSPolicy"`
	// R79 P35 — Param Miner's Attack config (Burp: Extensions -> Param Miner -> Attack config). Every
	// field here changes what the engine actually sends; see param_miner_config.go for the defaults
	// and param_miner.go for where each one is applied. Missing/zero fields normalize on load.
	ParamMiner              ParamMinerConfig   `json:"paramMiner"`
	MatchReplace            []MatchReplaceRule `json:"matchReplace"`
	MatchReplaceInScopeOnly bool               `json:"matchReplaceInScopeOnly"`
	// R79 P61 — Burp keeps a separate "Only apply to in-scope items" switch for the WebSocket section.
	MatchReplaceWSInScopeOnly bool                 `json:"matchReplaceWSInScopeOnly"`
	LoggerHiddenColumns       []string             `json:"loggerHiddenColumns"`
	LoggerPresets             []LoggerFilterPreset `json:"loggerPresets"`
	// R78 C6: keep at most this many captured flows in the project (oldest are pruned as new ones
	// arrive). 0 = unlimited, which is the default and keeps the previous behaviour.
	LoggerMaxFlows int `json:"loggerMaxFlows"`
	// R78 D1: HTTP history column model — the column keys hidden from the history table. Empty
	// means "the default visible set" (today's columns plus Host and Extension).
	HistoryHiddenColumns []string `json:"historyHiddenColumns"`

	// Network settings (Settings → Network); see R48 docs.
	ConnectTimeoutSec  int                 `json:"connectTimeoutSec"`
	ResponseTimeoutSec int                 `json:"responseTimeoutSec"`
	UpstreamProxyRules []UpstreamProxyRule `json:"upstreamProxyRules"`
	// R79 P51 — Settings → Network → Connections → SOCKS proxy (Burp: "Use SOCKS proxy" + host/port
	// + "Use SOCKS proxy for DNS lookups"). When enabled, every outgoing connection — the proxy's
	// own upstream sends and the raw dial paths — is tunnelled through this one SOCKS5 proxy instead
	// of the upstream proxy rules. SocksProxyUseForDNS nil = on (Burp's default): the proxy resolves
	// the target hostname (socks5h); unticked resolves locally first and sends the IP (socks5).
	SocksProxyEnabled   bool          `json:"socksProxyEnabled"`
	SocksProxyHost      string        `json:"socksProxyHost"`
	SocksProxyPort      int           `json:"socksProxyPort"`
	SocksProxyUseForDNS *bool         `json:"socksProxyUseForDNS"`
	SocksProxyUsername  string        `json:"socksProxyUsername"`
	SocksProxyPassword  string        `json:"socksProxyPassword"`
	DNSOverrides        []DNSOverride `json:"dnsOverrides"`
	// R79 P11 — Settings → Network → DNS: resolve through these DNS servers instead of the system
	// resolvers. DNSOverrides (per-host IP mappings) still win over both.
	DNSCustomServers bool     `json:"dnsCustomServers"`
	DNSServers       []string `json:"dnsServers"`
	TLSMinVersion    string   `json:"tlsMinVersion"` // "1.2" | "1.3"
	// R79 P27 — Settings → Network → TLS fingerprint: the uTLS ClientHello preset every upstream
	// handshake uses ("default" keeps Go's crypto/tls ClientHello).
	TLSFingerprint      string `json:"tlsFingerprint"`
	HTTPDefaultProtocol string `json:"httpDefaultProtocol"` // auto | http1.1 | http2

	// R78 B4 (P1-14): small Settings pages whose behaviour exists.
	ComparerSyncScrollDefault  bool `json:"comparerSyncScrollDefault"`  // new Comparer drafts start with linked scrolling
	SequencerCaptureThreads    int  `json:"sequencerCaptureThreads"`    // default Sequencer capture workers (1..16)
	SequencerCaptureThrottleMs int  `json:"sequencerCaptureThrottleMs"` // default Sequencer per-request pause
	ShowMemoryMeter            bool `json:"showMemoryMeter"`            // memory meter in the status dock

	// Tool defaults (Settings → Tools → Repeater / Intruder).
	RepeaterFollowRedirects bool   `json:"repeaterFollowRedirects"`
	RepeaterRedirectMode    string `json:"repeaterRedirectMode"` // never | onsite | inscope | always (default for new tabs)
	RepeaterUseCookieJar    bool   `json:"repeaterUseCookieJar"`
	// R79 P8 — global Repeater tab-setting defaults (Settings → Tools → Repeater). *bool so a
	// stored false is distinguishable from "never configured"; nil normalizes to Burp's true.
	RepeaterUpdateContentLength       *bool `json:"repeaterUpdateContentLength"`
	RepeaterUnpackCompressed          *bool `json:"repeaterUnpackCompressed"`
	RepeaterProcessCookiesInRedirects *bool `json:"repeaterProcessCookiesInRedirects"`
	RepeaterNormalizeLineEndings      *bool `json:"repeaterNormalizeLineEndings"`
	RepeaterHTTP1ConnectionReuse      *bool `json:"repeaterHttp1ConnectionReuse"`
	RepeaterHTTP2ConnectionReuse      *bool `json:"repeaterHttp2ConnectionReuse"`
	IntruderConcurrency               int   `json:"intruderConcurrency"`
	IntruderFollowRedirects           bool  `json:"intruderFollowRedirects"`

	// User interface → Message editor (R51).
	EditorFontSize      float64 `json:"editorFontSize"`      // HTTP message editor font size in px (8–24)
	EditorFontFamily    string  `json:"editorFontFamily"`    // R79 P54 — "" = default stack (Cascadia Mono, Consolas, Courier New), else a font family name
	EditorFontSmoothing string  `json:"editorFontSmoothing"` // R79 P54 — "on" | "off" — Burp's "Use font smoothing" in the Select font dialog
	EditorWrapText      string  `json:"editorWrapText"`      // "wrap" | "nowrap" — Pretty-view line wrapping
	EditorHighlight     string  `json:"editorHighlight"`     // "on" | "off" — syntax highlight in message editors
	EditorSearchCase    bool    `json:"editorSearchCase"`    // true = Find in message starts case-sensitive

	// Streaming responses / SSE (R78 B1, P1-10). Rules decide which responses are relayed to the
	// client chunk-by-chunk instead of being buffered first. With no rule matching, a response is
	// streamed when its Content-Type is text/event-stream.
	StreamingRules     []StreamingRule `json:"streamingRules"`
	StreamingTimeoutMs int             `json:"streamingTimeoutMs"`

	// Display (Settings → User interface → Display, R61).
	UIFontSize int    `json:"uiFontSize"` // menu / UI font size px: 11 small, 12 normal (default), 13 large, 14 extra large
	TableZebra string `json:"tableZebra"` // "on" (default) | "off" — zebra stripes on data tables
}

// UpstreamProxyRule routes matching outgoing requests through an upstream HTTP proxy
// (Settings → Network → Connections). DestinationHost is a host glob ("*" or empty = every host);
// the first enabled matching rule wins. Username/Password add Proxy-Authorization (Basic).
type UpstreamProxyRule struct {
	ID      int64 `json:"id"`
	Enabled bool  `json:"enabled"`
	// Protocol is "" / "http" for an HTTP proxy (CONNECT for https) or "socks5" for a SOCKS5 proxy
	// (R79 P11). A SOCKS5 rule sends the hostname to the proxy (socks5h semantics) and covers every
	// send path, including the raw ones (Repeater verbatim, group sends, WebSocket, TLS passthrough).
	Protocol        string `json:"protocol,omitempty"`
	DestinationHost string `json:"destinationHost"`
	ProxyHost       string `json:"proxyHost"`
	ProxyPort       int    `json:"proxyPort"`
	Username        string `json:"username,omitempty"`
	Password        string `json:"password,omitempty"`
	Description     string `json:"description,omitempty"`
}

// DNSOverride maps a hostname (exact, or *.suffix / .suffix) to an IP address for every upstream
// connection (Settings → Network → DNS). TLS SNI and Host headers still use the original hostname.
type DNSOverride struct {
	Hostname string `json:"hostname"`
	IP       string `json:"ip"`
}

func defaultSettings() Settings {
	return Settings{
		ProxyHost:                         "127.0.0.1",
		ProxyPort:                         8080,
		VerifyUpstream:                    false,
		LoggingEnabled:                    true,
		ScopeInclude:                      []string{},
		ScopeExclude:                      []string{},
		ScopeIncludeRules:                 []ScopeRule{},
		ScopeOOSPolicy:                    "log",
		ParamMiner:                        defaultParamMinerConfig(),
		ScopeExcludeRules:                 []ScopeRule{},
		MatchReplace:                      []MatchReplaceRule{},
		ConnectTimeoutSec:                 120,
		ResponseTimeoutSec:                120,
		UpstreamProxyRules:                []UpstreamProxyRule{},
		DNSOverrides:                      []DNSOverride{},
		DNSServers:                        []string{},
		TLSMinVersion:                     "1.2",
		TLSFingerprint:                    tlsDefaultProfile,
		HTTPDefaultProtocol:               "auto",
		IntruderConcurrency:               8,
		IntruderFollowRedirects:           false,
		ComparerSyncScrollDefault:         false,
		SequencerCaptureThreads:           1,
		SequencerCaptureThrottleMs:        0,
		ShowMemoryMeter:                   true,
		RepeaterRedirectMode:              "never",
		RepeaterUpdateContentLength:       boolPtr(true),
		RepeaterUnpackCompressed:          boolPtr(true),
		RepeaterProcessCookiesInRedirects: boolPtr(true),
		RepeaterNormalizeLineEndings:      boolPtr(true),
		RepeaterHTTP1ConnectionReuse:      boolPtr(true),
		RepeaterHTTP2ConnectionReuse:      boolPtr(true),
		AutoBackupDeleteOnExit:            boolPtr(true),
		ProxyListenerCertMode:             proxyListenerCertPerHost,
		ProxyListenerProtocols:            []string{"1.2", "1.3"},
		ProxyListenerHTTP2:                boolPtr(true),
		EditorFontSize:                    11.5,
		EditorFontFamily:                  "",
		EditorFontSmoothing:               "on",
		EditorWrapText:                    "wrap",
		EditorHighlight:                   "on",
		EditorSearchCase:                  false,
		UIFontSize:                        12,
		TableZebra:                        "on",
	}
}

type Health struct {
	Status             string `json:"status"`
	Version            string `json:"version"`
	Flows              int    `json:"flows"`
	PendingIntercepts  int    `json:"pendingIntercepts"`
	Issues             int    `json:"issues"`
	ProxyRunning       bool   `json:"proxyRunning"`
	ProxyAddr          string `json:"proxyAddr"`
	ProxyPortRequested int    `json:"proxyPortRequested"`
	ProxyPortFallback  bool   `json:"proxyPortFallback"`
	ProjectPath        string `json:"projectPath"`
	ProjectName        string `json:"projectName"`
	MemoryMB           int    `json:"memoryMB"`
	TotalMemoryMB      int    `json:"totalMemoryMB"`
}

type ProjectInfo struct {
	Path      string `json:"path"`
	Name      string `json:"name"`
	UpdatedAt int64  `json:"updatedAt"`
	Current   bool   `json:"current"`
	// Temp marks a scratch project (startup chooser → "Temporary project in memory"): it is not in
	// the recent list and its folder is deleted when it is closed.
	Temp bool `json:"temp"`
}

// ---- Organizer / Dashboard ----

type OrganizerItem struct {
	ID         int64  `json:"id"`
	FlowID     int64  `json:"flowId"`
	Collection string `json:"collection"`
	Status     string `json:"status"` // New | In progress | Postponed | Done | Ignored
	Note       string `json:"note"`
	Highlight  string `json:"highlight"`
	CreatedAt  int64  `json:"createdAt"`
	UpdatedAt  int64  `json:"updatedAt"`
	Flow       Flow   `json:"flow"`
}

type Task struct {
	ID        int64  `json:"id"`
	Kind      string `json:"kind"` // intruder | scan | live | project
	Title     string `json:"title"`
	Status    string `json:"status"` // finished | error | running | pending
	Detail    string `json:"detail"`
	RefID     int64  `json:"refId"` // linked record: Intruder run ID (0 when none)
	CreatedAt int64  `json:"createdAt"`
	UpdatedAt int64  `json:"updatedAt"`
}

type WSMessage struct {
	ID            int64  `json:"id"`
	URL           string `json:"url"`
	Host          string `json:"host"`
	Port          int    `json:"port"`
	Direction     string `json:"direction"` // to_server | to_client
	Opcode        string `json:"opcode"`    // text | binary
	PayloadText   string `json:"payloadText"`
	PayloadBase64 string `json:"payloadBase64"`
	Length        int    `json:"length"`
	Edited        bool   `json:"edited"`
	Notes         string `json:"notes"`
	StartedAt     int64  `json:"startedAt"`
	ListenerPort  int    `json:"listenerPort"`
}

type WSMessagesResult struct {
	Messages []WSMessage `json:"messages"`
	Total    int         `json:"total"`
}

type PendingWSMessage struct {
	ID            int64  `json:"id"`
	URL           string `json:"url"`
	Host          string `json:"host"`
	Port          int    `json:"port"`
	Direction     string `json:"direction"`
	Opcode        string `json:"opcode"`
	PayloadText   string `json:"payloadText"`
	PayloadBase64 string `json:"payloadBase64"`
	Length        int    `json:"length"`
	Timestamp     int64  `json:"timestamp"`
	ListenerPort  int    `json:"listenerPort"`
}

type WSReplayRequest struct {
	URL           string `json:"url"`
	Opcode        string `json:"opcode"` // text | binary
	PayloadText   string `json:"payloadText"`
	PayloadBase64 string `json:"payloadBase64"`
	TimeoutMs     int    `json:"timeoutMs"`
	MaxMessages   int    `json:"maxMessages"`
}

type WSReplayResponse struct {
	Opcode        string `json:"opcode"`
	PayloadText   string `json:"payloadText"`
	PayloadBase64 string `json:"payloadBase64"`
	Length        int    `json:"length"`
	Timestamp     int64  `json:"timestamp"`
}

type WSReplayResult struct {
	URL        string             `json:"url"`
	Opcode     string             `json:"opcode"`
	SentLength int                `json:"sentLength"`
	Responses  []WSReplayResponse `json:"responses"`
	DurationMs int64              `json:"durationMs"`
	TimedOut   bool               `json:"timedOut"`
	Error      string             `json:"error"`
}

// ---- Scanner / issues ----

type CheckDef struct {
	ID          string   `json:"id"`
	Title       string   `json:"title"`
	Severity    string   `json:"severity"`   // high | medium | low | info
	Confidence  string   `json:"confidence"` // certain | firm | tentative
	Kind        string   `json:"kind"`       // passive | active
	Family      string   `json:"family"`
	Description string   `json:"description"`
	Remediation string   `json:"remediation"`
	References  []string `json:"references"`
}

type Issue struct {
	ID          int64    `json:"id"`
	ScanRunID   int64    `json:"scanRunId"`
	CheckID     string   `json:"checkId"`
	Title       string   `json:"title"`
	Severity    string   `json:"severity"`
	Confidence  string   `json:"confidence"`
	Kind        string   `json:"kind"`
	Family      string   `json:"family"`
	FlowID      int64    `json:"flowId"`
	Host        string   `json:"host"`
	URL         string   `json:"url"`
	Method      string   `json:"method"`
	Path        string   `json:"path"`
	Parameter   string   `json:"parameter"`
	Evidence    string   `json:"evidence"`
	Description string   `json:"description"`
	Remediation string   `json:"remediation"`
	References  []string `json:"references"`
	Status      string   `json:"status"` // New | Confirmed | False positive | Fixed
	CreatedAt   int64    `json:"createdAt"`
	Fingerprint string   `json:"-"`
}

type IssueFilter struct {
	Severity string `json:"severity"`
	CheckID  string `json:"checkId"`
	Query    string `json:"query"`
}

// IssueMessage is one request/response pair attached to an issue — Burp's Request 1 / Response 1,
// Request 2 / Response 2 tabs in the issue detail. Param Miner records the baseline pair (without
// the hidden parameter) and the probe pair (with it) so the finding can be read side by side.
type IssueMessage struct {
	ID       int64  `json:"id"`
	IssueID  int64  `json:"issueId"`
	Label    string `json:"label"`   // Burp-style pair label: "Request 1" ... ("1" is the ordinal)
	Caption  string `json:"caption"` // what this pair is: "Without parameter (baseline)" / "With parameter: debug=dk…"
	Request  string `json:"request"`
	Response string `json:"response"`
	Ordinal  int    `json:"ordinal"`
}

type IssuesResult struct {
	Issues []Issue `json:"issues"`
	Total  int     `json:"total"`
}

// DecoderHistoryEntry is one applied decode in the Decoder tool (R78 C6).
type DecoderHistoryEntry struct {
	ID        int64  `json:"id"`
	Op        string `json:"op"`
	Input     string `json:"input"`
	Output    string `json:"output"`
	Error     string `json:"error"`
	CreatedAt int64  `json:"createdAt"`
}

type ScanRun struct {
	ID           int64  `json:"id"`
	Kind         string `json:"kind"` // passive | active
	Target       string `json:"target"`
	Status       string `json:"status"` // finished | error
	IssuesCount  int    `json:"issuesCount"`
	RequestsSent int    `json:"requestsSent"`
	StartedAt    int64  `json:"startedAt"`
	FinishedAt   int64  `json:"finishedAt"`
}

type ActiveTarget struct {
	Scheme   string   `json:"scheme"`
	Host     string   `json:"host"`
	Port     int      `json:"port"`
	Method   string   `json:"method"`
	Path     string   `json:"path"`
	Headers  []Header `json:"headers"`
	BodyText string   `json:"bodyText"`
}

type ScanOutcome struct {
	Run              ScanRun `json:"run"`
	NewIssues        int     `json:"newIssues"`
	TotalIssues      int     `json:"totalIssues"`
	FlowsScanned     int     `json:"flowsScanned"`
	RequestsSent     int     `json:"requestsSent"`
	Canceled         bool    `json:"canceled"`
	Error            string  `json:"error"`
	Profile          string  `json:"profile"`
	PassiveNewIssues int     `json:"passiveNewIssues"`
	ActiveNewIssues  int     `json:"activeNewIssues"`
}

// ---- Repeater ----

// RepeaterSettings are Burp's "Repeater settings for this tab" toggles (R79 P8). A nil
// RepeaterRequest.Settings inherits the global Repeater defaults (Settings → Tools → Repeater);
// changing any toggle in the tab stores the whole set on the tab, and "Restore global defaults"
// clears it back to nil.
type RepeaterSettings struct {
	UpdateContentLength       bool `json:"updateContentLength"`
	UnpackCompressed          bool `json:"unpackCompressed"`
	ProcessCookiesInRedirects bool `json:"processCookiesInRedirects"`
	NormalizeLineEndings      bool `json:"normalizeLineEndings"`
	HTTP1ConnectionReuse      bool `json:"http1ConnectionReuse"`
	HTTP2ConnectionReuse      bool `json:"http2ConnectionReuse"`
}

// boolPtr returns a pointer to v. The global Repeater defaults in Settings are *bool so a stored
// false stays distinguishable from "never configured" (which normalizes to Burp's true).
func boolPtr(v bool) *bool { return &v }

// AutoBackupDeleteOnShutdown reports Burp's "Delete backup file on clean shutdown" (default on when nil).
func (s Settings) AutoBackupDeleteOnShutdown() bool {
	return s.AutoBackupDeleteOnExit == nil || *s.AutoBackupDeleteOnExit
}

// ProxyListenerAllowsHTTP2 reports Burp's "Allow clients to use HTTP/2" (on unless it was turned off).
func (s Settings) ProxyListenerAllowsHTTP2() bool {
	return s.ProxyListenerHTTP2 == nil || *s.ProxyListenerHTTP2
}

// repeaterDefaults is the global Repeater settings every tab inherits until it overrides one.
func (s Settings) repeaterDefaults() RepeaterSettings {
	d := RepeaterSettings{
		UpdateContentLength:       true,
		UnpackCompressed:          true,
		ProcessCookiesInRedirects: true,
		NormalizeLineEndings:      true,
		HTTP1ConnectionReuse:      true,
		HTTP2ConnectionReuse:      true,
	}
	if s.RepeaterUpdateContentLength != nil {
		d.UpdateContentLength = *s.RepeaterUpdateContentLength
	}
	if s.RepeaterUnpackCompressed != nil {
		d.UnpackCompressed = *s.RepeaterUnpackCompressed
	}
	if s.RepeaterProcessCookiesInRedirects != nil {
		d.ProcessCookiesInRedirects = *s.RepeaterProcessCookiesInRedirects
	}
	if s.RepeaterNormalizeLineEndings != nil {
		d.NormalizeLineEndings = *s.RepeaterNormalizeLineEndings
	}
	if s.RepeaterHTTP1ConnectionReuse != nil {
		d.HTTP1ConnectionReuse = *s.RepeaterHTTP1ConnectionReuse
	}
	if s.RepeaterHTTP2ConnectionReuse != nil {
		d.HTTP2ConnectionReuse = *s.RepeaterHTTP2ConnectionReuse
	}
	return d
}

type RepeaterRequest struct {
	Scheme   string   `json:"scheme"`
	Host     string   `json:"host"`
	Port     int      `json:"port"`
	Method   string   `json:"method"`
	Path     string   `json:"path"`
	Headers  []Header `json:"headers"`
	BodyText string   `json:"bodyText"`
	// R78 C5: a binary request body (sent as-is). BodyText wins when it is non-empty; BodyBase64 is
	// what Repeater carries for a flow whose body is not UTF-8 text, so binary bodies round-trip.
	BodyBase64      string `json:"bodyBase64,omitempty"`
	FollowRedirects bool   `json:"followRedirects"`
	UseCookieJar    bool   `json:"useCookieJar"`
	// RedirectMode (R56) is Burp's Repeater redirect mode: "never" | "onsite" | "inscope" | "always".
	// Empty derives from FollowRedirects (true → always, false → never) for older saved tabs.
	RedirectMode string `json:"redirectMode,omitempty"`
	// Protocol selects the HTTP version used to send: "auto" (TLS ALPN h2 when offered, else
	// HTTP/1.1; plaintext = HTTP/1.1), "http1.1" (force HTTP/1.1), or "http2" (force HTTP/2 via
	// ALPN for https:// or h2c prior knowledge for http://). Empty means auto.
	Protocol string `json:"protocol,omitempty"`
	// SNI is an optional TLS SNI / certificate hostname override for https:// sends. Empty uses
	// the target host.
	SNI string `json:"sni,omitempty"`
	// Settings (R79 P8) are Burp's per-tab "Repeater settings for this tab". Nil inherits the
	// global Repeater defaults (Settings → Tools → Repeater).
	Settings *RepeaterSettings `json:"settings,omitempty"`
}

type RepeaterTab struct {
	ID        int64           `json:"id"`
	Title     string          `json:"title"`
	Request   RepeaterRequest `json:"request"`
	UpdatedAt int64           `json:"updatedAt"`
	Group     string          `json:"group"`
	// GroupColor is the tab group's colour (Burp colours each group). Empty means "use the
	// palette colour derived from the group name".
	GroupColor string `json:"groupColor"`
	Notes      string `json:"notes"`
}

// RepeaterHistoryEntry is one past send of a Repeater tab: the request draft that was sent and the
// response flow it produced. Burp's Repeater keeps a per-tab history (back / forward arrows and a
// numbered dropdown of the URLs); dkproxy stores it in the project DB so it survives a reload.
type RepeaterHistoryEntry struct {
	ID      int64           `json:"id"`
	TabID   int64           `json:"tabId"`
	At      int64           `json:"at"`
	URL     string          `json:"url"`
	Request RepeaterRequest `json:"request"`
	Flow    Flow            `json:"flow"`
}

// RepeaterGroupResult is returned by SendRepeaterGroupSingle: Flows has one entry per request
// in order (per-request failures captured on the flow); Error is a top-level input/dial/TLS
// failure (binding returns no Go error so the UI shows it inline without Wails 422 noise).
type RepeaterGroupResult struct {
	Flows []Flow `json:"flows"`
	Error string `json:"error"`
}

// ---- Intruder ----

type IntruderRequest struct {
	Scheme   string   `json:"scheme"`
	Host     string   `json:"host"`
	Port     int      `json:"port"`
	Method   string   `json:"method"`
	Path     string   `json:"path"`
	Headers  []Header `json:"headers"`
	BodyText string   `json:"bodyText"`
	// Protocol selects the HTTP version for attack requests (auto | http1.1 | http2).
	Protocol string `json:"protocol,omitempty"`
}

type PayloadSet struct {
	Type       string   `json:"type"` // list | file | directory_file | numbers | case_modification | character_frobber | character_blocks | dates | brute_forcer | null_payloads | custom_iterator | character_substitution | illegal_unicode | username_generator | bit_flipper | recursive_grep
	Values     []string `json:"values"`
	Path       string   `json:"path"`
	From       int      `json:"from"`
	To         int      `json:"to"`
	Step       int      `json:"step"`
	Pad        int      `json:"pad"`
	CaseMode   string   `json:"caseMode"`   // case_modification: upper | lower | capitalize | invert
	Charset    string   `json:"charset"`    // character_frobber / character_blocks / brute_forcer
	MinLen     int      `json:"minLen"`     // character_blocks / brute_forcer
	MaxLen     int      `json:"maxLen"`     // character_blocks / brute_forcer
	DateFormat string   `json:"dateFormat"` // dates preset
	FromDate   string   `json:"fromDate"`   // dates: YYYY-MM-DD
	ToDate     string   `json:"toDate"`
	Count      int      `json:"count"` // null_payloads

	// --- R78 B3 (P1-13) ---
	// directory_file: read one file out of Dir. File must be a bare file name inside Dir.
	Dir  string `json:"dir,omitempty"`
	File string `json:"file,omitempty"`
	// custom_iterator: cartesian product of Parts, formatted with Template ("{0}".."{n}" placeholders;
	// default concatenates the parts in order).
	Template string         `json:"template,omitempty"`
	Parts    []IteratorPart `json:"parts,omitempty"`
	// character_substitution / bit_flipper: Base is the input string.
	Base string `json:"base,omitempty"`
	Subs string `json:"subs,omitempty"` // character_substitution: replacement characters
	// username_generator: Names are full names ("John Doe" / "john.doe"); NumericSuffix adds 0..N-1
	// numeric suffixes to every generated form (0 = off).
	Names         []string `json:"names,omitempty"`
	NumericSuffix int      `json:"numericSuffix,omitempty"`
	// recursive_grep: seeds are sent first, Pattern is matched against each response body and the
	// matches become further payloads for up to MaxDepth rounds.
	Pattern  string   `json:"pattern,omitempty"`
	Seed     []string `json:"seed,omitempty"`
	MaxDepth int      `json:"maxDepth,omitempty"`
}

// IteratorPart is one position of a custom iterator payload set: an explicit Values list or a
// numeric range From..To by Step.
type IteratorPart struct {
	Values []string `json:"values,omitempty"`
	From   int      `json:"from,omitempty"`
	To     int      `json:"to,omitempty"`
	Step   int      `json:"step,omitempty"`
	Pad    int      `json:"pad,omitempty"`
}

// ProcessingRule is one Intruder "Payload processing" rule (R79 P14). Burp's rule types map to Kind:
// add_prefix | add_suffix | match_replace | substring | reverse_substring | modify_case | encode |
// decode | hash | add_raw | skip_regex. The legacy kinds (prefix, suffix, replace, regex_replace,
// url_encode, base64_encode, upper, lower, trim) stay accepted so attacks saved before P14 keep working.
type ProcessingRule struct {
	Kind      string `json:"kind"`
	Enabled   *bool  `json:"enabled,omitempty"` // nil = enabled; rules saved before P14 carry no flag
	Value     string `json:"value"`             // add_prefix / add_suffix literal text
	Find      string `json:"find"`              // match_replace / skip_regex regular expression
	Replace   string `json:"replace"`           // match_replace replacement ($1 group refs work)
	Start     int    `json:"start"`             // substring offset; reverse_substring end offset
	Length    int    `json:"length"`            // 0 = to the end of the payload
	Mode      string `json:"mode"`              // modify_case: upper | lower | capitalize | invert; add_raw: before | after
	Scheme    string `json:"scheme"`            // encode/decode: url | html | base64 | asciihex
	Algorithm string `json:"algorithm"`         // hash: sha1 | sha256 | sha512 | md5
}

type IntruderOptions struct {
	AttackType     string           `json:"attackType"` // sniper | battering_ram | pitchfork | cluster_bomb
	PayloadSets    []PayloadSet     `json:"payloadSets"`
	Processing     []ProcessingRule `json:"processing"`
	Concurrency    int              `json:"concurrency"`
	DelayMs        int              `json:"delayMs"`
	MaxRequests    int              `json:"maxRequests"`
	GrepMatch      []string         `json:"grepMatch"`
	GrepExtract    string           `json:"grepExtract"`
	GrepExtractAll []string         `json:"grepExtractAll,omitempty"` // R58: multiple Grep – Extract rules
	// R79 P30 — Burp's "Define extract grep item" list: start/end anchors or a regex group per item.
	// When non-empty these win over GrepExtractAll / GrepExtract (older saved attacks keep working).
	GrepExtractItems   []GrepExtractItem `json:"grepExtractItems,omitempty"`
	GrepPayloads       bool              `json:"grepPayloads"`       // R58: Grep – Payloads (flag reflected payloads)
	GrepCaseSensitive  bool              `json:"grepCaseSensitive"`  // R58: case sensitive grep
	GrepExcludeHeaders bool              `json:"grepExcludeHeaders"` // R58: ignore response headers when grepping
	RecordFlows        bool              `json:"recordFlows"`
	FollowRedirects    bool              `json:"followRedirects"`
	Retries            int               `json:"retries"`
	RetryDelayMs       int               `json:"retryDelayMs"`
	ResourcePoolID     int64             `json:"resourcePoolId"`
	AutoPauseOnMatch   bool              `json:"autoPauseOnMatch"`
	AutoPauseOnError   bool              `json:"autoPauseOnError"`
	// R78 B3 (P1-13) results options, persisted with the saved attack.
	ResultOrder   string   `json:"resultOrder,omitempty"`   // index | status | length | duration | plan
	ResultColumns []string `json:"resultColumns,omitempty"` // visible result columns
	// R79 P31 — results-grid polish that the user arranged: the column order after dragging a header
	// sideways, and Burp's "Intruder view filter" (search term / status classes / notes-only).
	ResultColumnOrder []string            `json:"resultColumnOrder,omitempty"`
	ResultViewFilter  *IntruderViewFilter `json:"resultViewFilter,omitempty"`
	// R79 P13 — Burp's "Payload encoding" section: URL-encode these characters inside the final
	// payload (applied after the payload processing rules).
	UrlEncode      bool   `json:"urlEncode,omitempty"`
	UrlEncodeChars string `json:"urlEncodeChars,omitempty"`
	// R79 P48 — Burp's Intruder target options (Intruder window, next to Scheme / Host / Port):
	//   UpdateHostHeader — "Update Host header to match target": every attack request's Host header
	//                      is rewritten to the target authority (host, plus :port when the port is
	//                      not the scheme default).
	//   SNIHostHeader    — "Set the SNI for the TLS handshake to the same value as the Host header":
	//                      the upstream TLS handshake (and certificate hostname) follows the request's
	//                      own Host header instead of the dial target.
	UpdateHostHeader bool `json:"updateHostHeader,omitempty"`
	SNIHostHeader    bool `json:"sniHostHeader,omitempty"`
}

// IntruderLivePool is the resource pool of a running attack as the results window edits it: the run
// reads these values live on every request (R79 P13).
type IntruderLivePool struct {
	Concurrency      int    `json:"concurrency"`
	DelayMs          int    `json:"delayMs"`
	RandomDelayMs    int    `json:"randomDelayMs"`
	DelayIncrementMs int    `json:"delayIncrementMs"`
	ThrottleCodes    string `json:"throttleCodes"`
}

type IntruderAttack struct {
	Request IntruderRequest `json:"request"`
	Options IntruderOptions `json:"options"`
}

type IntruderAttackConfig struct {
	ID        int64           `json:"id"`
	Name      string          `json:"name"`
	Request   IntruderRequest `json:"request"`
	Options   IntruderOptions `json:"options"`
	UpdatedAt int64           `json:"updatedAt"`
}

type ResourcePool struct {
	ID            int64  `json:"id"`
	Name          string `json:"name"`
	MaxConcurrent int    `json:"maxConcurrent"`
	DelayMs       int    `json:"delayMs"`
	RandomDelayMs int    `json:"randomDelayMs"`
	// R79 P13 — Burp's "Increase delay in increments of X milliseconds": the back-off step added to
	// the delay each time a throttled status code comes back (1000 ms when unset).
	DelayIncrementMs int    `json:"delayIncrementMs,omitempty"`
	ThrottleCodes    string `json:"throttleCodes"`
	UpdatedAt        int64  `json:"updatedAt"`
}

type PositionInfo struct {
	Index    int    `json:"index"`
	Location string `json:"location"`
	Default  string `json:"default"`
}

// IntruderViewFilter is Burp's "Intruder view filter": a search term (optionally a regex, case
// sensitive, or negated), the four HTTP status-code classes and the annotation filter. Unticking a
// class hides that class; unticking all four hides everything. It is stored with the saved attack
// and the tab, never with the run — the results themselves are untouched.
type IntruderViewFilter struct {
	Search        string `json:"search,omitempty"`
	Regex         bool   `json:"regex,omitempty"`
	CaseSensitive bool   `json:"caseSensitive,omitempty"`
	Negative      bool   `json:"negative,omitempty"`
	Status2       bool   `json:"status2"`
	Status3       bool   `json:"status3"`
	Status4       bool   `json:"status4"`
	Status5       bool   `json:"status5"`
	OnlyNotes     bool   `json:"onlyNotes,omitempty"`
}

type IntruderResult struct {
	Index      int      `json:"index"`
	Payloads   []string `json:"payloads"`
	Status     int      `json:"status"`
	DurationMs int64    `json:"durationMs"`
	// R79 P12 — Burp's results table columns: wall-clock start ("Time of day"), send → response
	// headers ("Response received"), send → body complete ("Response completed"), the timeout flag
	// ("Timeout") and the user's note ("Comment").
	StartedAt           int64    `json:"startedAt,omitempty"`
	ResponseReceivedMs  int64    `json:"responseReceivedMs,omitempty"`
	ResponseCompletedMs int64    `json:"responseCompletedMs,omitempty"`
	TimedOut            bool     `json:"timedOut,omitempty"`
	Comment             string   `json:"comment,omitempty"`
	BodyLen             int      `json:"bodyLen"`
	Error               string   `json:"error"`
	GrepMatch           []string `json:"grepMatch"`
	GrepExtract         []string `json:"grepExtract"`
	GrepPayloads        []string `json:"grepPayloads,omitempty"` // R58: payloads reflected in the response
	FlowID              int64    `json:"flowId"`
	BodyPreview         string   `json:"bodyPreview"`
	Stopped             bool     `json:"stopped"`
	// R79 P49 — Burp's Intruder baseline: the first request of every attack is the request
	// template itself, sent exactly as written (payload markers included) with no payload. Its
	// result is stored first with Baseline set so the UI can label the row "baseline".
	Baseline bool `json:"baseline,omitempty"`
	// R78 B3: follow-redirection metadata — the URL the response finally came from, set only when
	// FollowRedirects is on and the request was actually redirected.
	FinalURL   string `json:"finalUrl,omitempty"`
	Redirected bool   `json:"redirected,omitempty"`
}

// IntruderRunSets is one payload set a run used (R79 P15): the set's type plus the values that were
// actually submitted — expanded and processed, with any "Skip if matches regex" payloads dropped.
// It is stored with the run so a result table keeps its own payloads instead of the latest config's.
type IntruderRunSets struct {
	Type   string   `json:"type"`
	Values []string `json:"values"`
}

type IntruderResponse struct {
	AttackType    string           `json:"attackType"`
	Positions     []PositionInfo   `json:"positions"`
	TotalRequests int              `json:"totalRequests"`
	Results       []IntruderResult `json:"results"`
	Error         string           `json:"error"`
	Stopped       bool             `json:"stopped"`
	Paused        bool             `json:"paused"`
	Completed     int              `json:"completed"`
	RunID         int64            `json:"runId"`
	// R79 P15 — the payload sets this run used (see IntruderRunSets).
	PayloadSets []IntruderRunSets `json:"payloadSets,omitempty"`
	// RecursivePayloads carries the payloads extracted from response bodies in this round for a
	// recursive_grep set; the public wrapper feeds them into the next round. Never serialized.
	RecursivePayloads []string `json:"-"`
}

// IntruderRun is a persisted Intruder run (results + summary) shown in Intruder → Run history
// and restored automatically on reload. ListIntruderRuns omits Results (omitempty) to stay light.
type IntruderRun struct {
	ID            int64            `json:"id"`
	AttackType    string           `json:"attackType"`
	Target        string           `json:"target"`
	Status        string           `json:"status"` // finished | stopped | error
	TotalRequests int              `json:"totalRequests"`
	Completed     int              `json:"completed"`
	Stopped       bool             `json:"stopped"`
	Paused        bool             `json:"paused"`
	Error         string           `json:"error"`
	Results       []IntruderResult `json:"results,omitempty"`
	// R79 P15 — the payload sets this run used, persisted with the run.
	PayloadSets []IntruderRunSets `json:"payloadSets,omitempty"`
	// R79 P19 — true when PayloadSets was rebuilt from the run's result rows because the run was
	// stored before dkproxy recorded payload sets per run (payloadsets_json empty).
	PayloadSetsDerived bool  `json:"payloadSetsDerived,omitempty"`
	StartedAt          int64 `json:"startedAt"`
	FinishedAt         int64 `json:"finishedAt"`
}

type IntruderRunStatus struct {
	Running bool `json:"running"`
	Paused  bool `json:"paused"`
	Stopped bool `json:"stopped"`
	// R79 P20 — live progress: how many requests the plan has, how many have finished, and the
	// percentage (floor, 0-100) the status bar and the results window show while the attack runs.
	Total          int      `json:"total"`
	Completed      int      `json:"completed"`
	Percent        int      `json:"percent"`
	Reason         string   `json:"reason"`
	PausedIndex    int      `json:"pausedIndex"`
	PausedPayloads []string `json:"pausedPayloads"`
	AutoPaused     bool     `json:"autoPaused"`
}

type IntruderPlanItem struct {
	AttackType   string
	Replacements []*string // nil = keep marker default
	// R79 P49 — the baseline item (always plan index 0): the request template as written, with
	// its payload markers left in place and nothing substituted.
	Baseline bool
}

// ---- misc helpers ----

func nowMs() int64 { return time.Now().UnixMilli() }

func normalizeMethod(m string) string {
	m = strings.ToUpper(strings.TrimSpace(m))
	if m == "" {
		return "GET"
	}
	return m
}

func normalizeScheme(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	if s == "https" {
		return "https"
	}
	return "http"
}

func defaultPort(scheme string) int {
	if scheme == "https" {
		return 443
	}
	return 80
}

func buildURL(scheme, host string, port int, path string) string {
	if path == "" {
		path = "/"
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	if (scheme == "http" && port == 80) || (scheme == "https" && port == 443) {
		return scheme + "://" + host + path
	}
	return fmt.Sprintf("%s://%s:%d%s", scheme, host, port, path)
}

func splitHostPort(hostport string, fallback int) (string, int) {
	hostport = strings.TrimSpace(hostport)
	if strings.HasPrefix(hostport, "[") {
		if i := strings.LastIndex(hostport, "]"); i >= 0 {
			host := hostport[1:i]
			rest := hostport[i+1:]
			if strings.HasPrefix(rest, ":") {
				var p int
				if _, err := fmt.Sscanf(rest[1:], "%d", &p); err == nil {
					return host, p
				}
			}
			return host, fallback
		}
	}
	if i := strings.LastIndex(hostport, ":"); i > 0 && !strings.Contains(hostport[i+1:], "]") {
		var p int
		if _, err := fmt.Sscanf(hostport[i+1:], "%d", &p); err == nil {
			return hostport[:i], p
		}
	}
	return hostport, fallback
}

func parseURLParts(raw string) (scheme, host string, port int, path string, ok bool) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" || u.Hostname() == "" {
		return "", "", 0, "", false
	}
	scheme = strings.ToLower(u.Scheme)
	if scheme == "ws" {
		scheme = "http"
	}
	if scheme == "wss" {
		scheme = "https"
	}
	port = defaultPort(scheme)
	if p := u.Port(); p != "" {
		if _, err := fmt.Sscanf(p, "%d", &port); err != nil {
			port = defaultPort(scheme)
		}
	}
	path = u.RequestURI()
	if path == "" {
		path = "/"
	}
	return scheme, u.Hostname(), port, path, true
}
