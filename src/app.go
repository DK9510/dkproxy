package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

type FlowsResult struct {
	Flows []Flow `json:"flows"`
	Total int    `json:"total"`
}

// App is the Wails-bound service: the Go backend for the dkproxy desktop UI. All frontend calls go
// through generated Wails bindings (no web server, no browser UI, no REST API).
type App struct {
	mu      sync.RWMutex
	store   *Store
	ca      *CertificateAuthority
	engine  *ProxyEngine
	project ProjectInfo
	lastErr string

	wailsApp   *application.App
	ext        *ExtRuntime // R79 P25: loaded JavaScript extensions (hooks)
	collab     *collaboratorListener
	interactsh *interactshSession
	burpcollab *burpCollabClient
	agentMu    sync.Mutex
	agentSrv   *agentServer

	scanMu      sync.Mutex
	scanCancels map[string]context.CancelFunc

	backupMu   sync.Mutex
	backupStop chan struct{}
	// R79 P43 — what the last automatic/manual backup did (App.BackupStatus drives the progress modal).
	backupRunning   bool
	backupStartedAt int64
	backupLastFile  string
	backupLastKind  string
	backupLastBytes int64
	backupLastAt    int64
	backupLastMs    int64
	backupLastError string

	automationPaused bool   // "Pause automated tasks" from the startup chooser (per session)
	startupBundle    string // .dk file this process was launched with, if any
}

func NewApp() *App {
	a := &App{}
	_ = a.boot()
	return a
}

func (a *App) boot() error {
	projects := loadRegistry()
	start := ""
	for _, p := range projects {
		if _, err := os.Stat(p.Path); err == nil {
			start = p.Path
			break
		}
	}
	if start == "" {
		start = filepath.Join(projectsRoot(), "default")
	}
	_, err := a.openProject(start)
	return err
}

func (a *App) currentProjectInfo() ProjectInfo {
	a.mu.RLock()
	defer a.mu.RUnlock()
	p := a.project
	p.Current = true
	return p
}

// openProject opens a project folder as a trusted, registered, permanent project.
func (a *App) openProject(path string) (ProjectInfo, error) {
	return a.openProjectOpts(path, openOpts{Trust: true, Register: true})
}

// openProjectOpts opens a project folder. opts decides whether the project's extensions are trusted
// (untrusted opens disable them), whether it joins the recent list, and whether it is a scratch
// (temporary) project. See bundle.go for the .dk bundle and startup-chooser entry points.
func (a *App) openProjectOpts(path string, opts openOpts) (ProjectInfo, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return ProjectInfo{}, err
	}
	store, err := OpenStore(abs)
	if err != nil {
		return ProjectInfo{}, err
	}
	// R79 P77 — per-project agents (older builds) move into the global registry so a token already
	// pasted into an agent's MCP config keeps working in this and every later project.
	migrateProjectAgents(store)
	// R79 P80 — ONE certificate authority for the whole dkproxy install (not <project>/ca): the
	// browser and Android certificate is imported once and works in every project. A legacy
	// per-project CA is adopted on first run.
	ca, err := ensureInstallCA(abs)
	if err != nil {
		store.Close()
		return ProjectInfo{}, err
	}
	// R79 P51 — global settings with per-project overrides: the project database holds only the
	// scope fields and the sections this project overrides; everything else is the shared
	// <config dir>/dkproxy/settings.json value.
	migrateLegacyProjectSettings(store)
	globalSettings, hasGlobal := loadGlobalSettings()
	if !hasGlobal {
		_ = saveGlobalSettings(globalSettings) // first run: the shared file exists from now on
	}
	settings := normalizeSettings(mergeSettings(globalSettings, projectSettingsRow(store), settingsSectionOverrides(store)))
	engine := NewProxyEngine(store, ca, settings)
	if engine != nil {
		// Settings the engine changes by itself (a TLS pass-through rule added after a handshake
		// failure) go through the same global/project split as SaveSettings.
		engine.onSettingsAutoSave = func(s Settings) { _ = a.persistSettingsSplit(store, s) }
	}
	// R79 P25: the JavaScript extension runtime follows the project — attach it to the engine so
	// onRequest / onResponse hooks fire for proxy and Repeater/Intruder sends.
	if a.ext == nil {
		a.ext = NewExtRuntime(store)
	} else {
		a.ext.SetStore(store)
	}
	if engine != nil {
		engine.SetExtensions(a.ext)
		// R79 P63 — api.sendRequest() sends through the engine (Logger source "extension").
		eng := engine
		a.ext.SetSender(func(spec ExtSendSpec) ExtSendResult { return eng.sendExtensionRequest(spec) })
	} else {
		a.ext.SetSender(nil)
	}
	// R79 P50 — the reload logs which extensions loaded / failed into the Event log.
	a.reloadExtLog(engine)
	store.SetFlowLimit(settings.LoggerMaxFlows)

	a.mu.Lock()
	oldEngine := a.engine
	oldStore := a.store
	oldProject := a.project
	a.store = store
	a.ca = ca
	a.engine = engine
	a.project = ProjectInfo{Path: abs, Name: filepath.Base(abs), UpdatedAt: nowMs(), Current: true, Temp: opts.Temp}
	a.mu.Unlock()
	if oldEngine != nil {
		oldEngine.Stop()
	}
	if oldStore != nil {
		_ = oldStore.Close()
	}
	if oldProject.Temp && oldProject.Path != abs {
		// leaving a scratch project: delete its folder (cleanupTempProject only removes temp folders)
		a.cleanupProjectDir(oldProject)
	}
	if !opts.Trust {
		if n := store.disableExtensions(); n > 0 {
			engine.logEvent("project opened untrusted: disabled %d extension(s)", n)
		}
	}
	if opts.Register {
		registerProject(abs, filepath.Base(abs))
	}
	if err := a.startEngine(engine, settings); err != nil {
		// project still opens; proxy can be retried from Settings
		engine.logEvent("proxy start failed: %v", err)
	}
	a.restartAutoBackup()
	// R79 P77 — global MCP: the server follows the project automatically on the shared port, so the
	// agent config saved once reaches whichever project is open (past or future).
	a.startAgentServerOnOpen()
	return a.currentProjectInfo(), nil
}

// historyDefaultHiddenColumns is the HTTP history column set hidden on a fresh project.
// R79 H1: Burp shows its history columns by default (incl. TLS, Title, Cookies) — only dkproxy's
// own Annotations (highlight) column starts hidden.
var historyDefaultHiddenColumns = []string{"highlight"}

// normalizeEditorFontFamily (R79 P54) keeps a message-editor font family usable as a CSS
// font-family token: letters, digits, spaces and . _ - only, max 64 chars. Anything else falls back
// to the default stack ("" → "Cascadia Mono", Consolas, "Courier New", monospace in the UI).
func normalizeEditorFontFamily(in string) string {
	f := strings.TrimSpace(in)
	if f == "" || len(f) > 64 {
		return ""
	}
	for _, r := range f {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == ' ', r == '.', r == '_', r == '-':
		default:
			return ""
		}
	}
	return f
}

func normalizeSettings(s Settings) Settings {
	d := defaultSettings()
	if s.ProxyHost == "" {
		s.ProxyHost = d.ProxyHost
	}
	if s.ProxyPort == 0 {
		s.ProxyPort = d.ProxyPort
	}
	// R79 P44 — listener request handling (Burp "Edit proxy listener → Request handling").
	s.ProxyRedirectHost = strings.ToLower(strings.TrimSpace(s.ProxyRedirectHost))
	s.ProxyRedirectHost = strings.TrimSuffix(strings.TrimSuffix(s.ProxyRedirectHost, "/"), ":")
	if i := strings.Index(s.ProxyRedirectHost, "/"); i >= 0 {
		s.ProxyRedirectHost = s.ProxyRedirectHost[:i]
	}
	// "host:port" typed into Redirect to host fills Redirect to port when it is still empty.
	if h, p, herr := net.SplitHostPort(s.ProxyRedirectHost); herr == nil {
		s.ProxyRedirectHost = h
		if s.ProxyRedirectPort == 0 && p != "" {
			if n, perr := strconv.Atoi(p); perr == nil {
				s.ProxyRedirectPort = n
			}
		}
	}
	if s.ProxyRedirectPort < 0 || s.ProxyRedirectPort > 65535 {
		s.ProxyRedirectPort = 0
	}
	// R79 P45 — the "Edit proxy listener" dialog tabs: certificate, TLS protocols, HTTP.
	s.ProxyListenerCertMode = normalizeProxyListenerCertMode(s.ProxyListenerCertMode)
	s.ProxyListenerCertHostname = strings.TrimSpace(s.ProxyListenerCertHostname)
	s.ProxyListenerCertFile = strings.TrimSpace(s.ProxyListenerCertFile)
	s.ProxyListenerKeyFile = strings.TrimSpace(s.ProxyListenerKeyFile)
	s.ProxyListenerProtocols = normalizeProxyListenerProtocols(s.ProxyListenerProtocols)
	if len(s.ProxyListenerProtocols) == 0 {
		s.ProxyListenerProtocols = d.ProxyListenerProtocols
	}
	if s.ProxyListenerHTTP2 == nil {
		s.ProxyListenerHTTP2 = d.ProxyListenerHTTP2
	}
	if s.ScopeInclude == nil {
		s.ScopeInclude = []string{}
	}
	if s.ScopeExclude == nil {
		s.ScopeExclude = []string{}
	}
	if s.ScopeIncludeRules == nil {
		s.ScopeIncludeRules = []ScopeRule{}
	}
	// R79 P33: the out-of-scope traffic policy. An empty or unknown value (every project saved
	// before this field existed) keeps the historical behaviour: log it and pass it through.
	switch s.ScopeOOSPolicy {
	case "log", "ignore", "block":
	default:
		s.ScopeOOSPolicy = "log"
	}
	if s.ScopeExcludeRules == nil {
		s.ScopeExcludeRules = []ScopeRule{}
	}
	// R79 P35 — Param Miner's Attack config: defaults for a project saved before it existed, and
	// clamped numbers so a dialog field can never put the engine in a silly state.
	s.ParamMiner = normalizeParamMinerConfig(s.ParamMiner)
	if s.MatchReplace == nil {
		s.MatchReplace = []MatchReplaceRule{}
	}
	if s.LoggerHiddenColumns == nil {
		s.LoggerHiddenColumns = []string{}
	}
	if s.LoggerPresets == nil {
		s.LoggerPresets = []LoggerFilterPreset{}
	}
	// R78 D1: a nil list means "never configured" -> the default hidden set. An explicit empty
	// list is a real choice (every column visible) and is left alone.
	if s.HistoryHiddenColumns == nil {
		s.HistoryHiddenColumns = append([]string{}, historyDefaultHiddenColumns...)
	}
	// ---- Network settings (Settings → Network → Connections / DNS / TLS / HTTP) ----
	if s.ConnectTimeoutSec <= 0 {
		s.ConnectTimeoutSec = d.ConnectTimeoutSec
	}
	if s.ResponseTimeoutSec <= 0 {
		s.ResponseTimeoutSec = d.ResponseTimeoutSec
	}
	if s.UpstreamProxyRules == nil {
		s.UpstreamProxyRules = []UpstreamProxyRule{}
	}
	cleanProxy := make([]UpstreamProxyRule, 0, len(s.UpstreamProxyRules))
	for i, r := range s.UpstreamProxyRules {
		r.DestinationHost = strings.TrimSpace(r.DestinationHost)
		if r.DestinationHost == "" {
			r.DestinationHost = "*"
		}
		r.ProxyHost = strings.TrimSpace(r.ProxyHost)
		r.Protocol = normalizeUpstreamProtocol(r.Protocol)
		r.Username = strings.TrimSpace(r.Username)
		r.Description = strings.TrimSpace(r.Description)
		if r.ProxyHost == "" || r.ProxyPort <= 0 || r.ProxyPort > 65535 {
			continue
		}
		if r.ID == 0 {
			r.ID = int64(i + 1)
		}
		cleanProxy = append(cleanProxy, r)
	}
	s.UpstreamProxyRules = cleanProxy
	// R79 P51 — SOCKS proxy section: trim the host, clamp the port, default "use for DNS" to on
	// (Burp's ticked default) and switch the section off when there is no usable host:port.
	s.SocksProxyHost = strings.TrimSpace(s.SocksProxyHost)
	s.SocksProxyUsername = strings.TrimSpace(s.SocksProxyUsername)
	if s.SocksProxyUseForDNS == nil {
		s.SocksProxyUseForDNS = boolPtr(true)
	}
	if s.SocksProxyPort < 0 || s.SocksProxyPort > 65535 {
		s.SocksProxyPort = 0
	}
	if s.SocksProxyEnabled && (s.SocksProxyHost == "" || s.SocksProxyPort == 0) {
		s.SocksProxyEnabled = false
	}
	if s.DNSOverrides == nil {
		s.DNSOverrides = []DNSOverride{}
	}
	cleanDNS := make([]DNSOverride, 0, len(s.DNSOverrides))
	for _, r := range s.DNSOverrides {
		r.Hostname = strings.TrimSpace(r.Hostname)
		r.IP = strings.TrimSpace(r.IP)
		if r.Hostname == "" || net.ParseIP(r.IP) == nil {
			continue
		}
		cleanDNS = append(cleanDNS, r)
	}
	s.DNSOverrides = cleanDNS
	// R79 P11 — custom DNS servers: keep only valid IPs (an optional :port is allowed), dedupe.
	if s.DNSServers == nil {
		s.DNSServers = []string{}
	}
	cleanServers := make([]string, 0, len(s.DNSServers))
	seenServers := map[string]bool{}
	for _, raw := range s.DNSServers {
		addr := strings.TrimSpace(raw)
		if addr == "" {
			continue
		}
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			host, port = strings.Trim(addr, "[]"), "53"
		}
		ip := net.ParseIP(host)
		if ip == nil {
			continue
		}
		if port == "" {
			port = "53"
		}
		if _, perr := strconv.Atoi(port); perr != nil {
			continue
		}
		norm := net.JoinHostPort(host, port)
		if seenServers[norm] {
			continue
		}
		seenServers[norm] = true
		cleanServers = append(cleanServers, norm)
		if len(cleanServers) >= 8 {
			break
		}
	}
	s.DNSServers = cleanServers
	if len(s.DNSServers) == 0 {
		s.DNSCustomServers = false
	}
	s.TLSFingerprint = normalizeTLSFingerprint(s.TLSFingerprint)
	switch strings.ToLower(strings.TrimSpace(s.TLSMinVersion)) {
	case "1.3", "tls1.3", "tlsv1.3", "tlsv1_3":
		s.TLSMinVersion = "1.3"
	default:
		s.TLSMinVersion = "1.2"
	}
	if proto, err := normalizeHTTPProtocol(s.HTTPDefaultProtocol); err == nil {
		s.HTTPDefaultProtocol = proto
	} else {
		s.HTTPDefaultProtocol = httpProtocolAuto
	}
	if s.IntruderConcurrency <= 0 {
		s.IntruderConcurrency = d.IntruderConcurrency
	}
	if s.IntruderConcurrency > 64 {
		s.IntruderConcurrency = 64
	}
	// Repeater redirect default: mode string wins; otherwise derive from the legacy boolean.
	if mode := normalizeRedirectMode(s.RepeaterRedirectMode); mode != "" {
		s.RepeaterRedirectMode = mode
	} else if s.RepeaterFollowRedirects {
		s.RepeaterRedirectMode = redirectModeAlways
	} else {
		s.RepeaterRedirectMode = redirectModeNever
	}
	s.RepeaterFollowRedirects = s.RepeaterRedirectMode == redirectModeAlways
	// R79 P8 — global Repeater tab-setting defaults. Nil means "never configured" → Burp's true;
	// an explicit false (the user unticked it) is kept.
	repDef := defaultSettings()
	if s.RepeaterUpdateContentLength == nil {
		s.RepeaterUpdateContentLength = repDef.RepeaterUpdateContentLength
	}
	if s.RepeaterUnpackCompressed == nil {
		s.RepeaterUnpackCompressed = repDef.RepeaterUnpackCompressed
	}
	if s.RepeaterProcessCookiesInRedirects == nil {
		s.RepeaterProcessCookiesInRedirects = repDef.RepeaterProcessCookiesInRedirects
	}
	if s.RepeaterNormalizeLineEndings == nil {
		s.RepeaterNormalizeLineEndings = repDef.RepeaterNormalizeLineEndings
	}
	if s.RepeaterHTTP1ConnectionReuse == nil {
		s.RepeaterHTTP1ConnectionReuse = repDef.RepeaterHTTP1ConnectionReuse
	}
	if s.RepeaterHTTP2ConnectionReuse == nil {
		s.RepeaterHTTP2ConnectionReuse = repDef.RepeaterHTTP2ConnectionReuse
	}
	// User interface → Message editor
	if s.EditorFontSize < 8 || s.EditorFontSize > 24 {
		s.EditorFontSize = d.EditorFontSize
	}
	if s.EditorWrapText != "nowrap" {
		s.EditorWrapText = "wrap"
	}
	if s.EditorFontSmoothing != "off" {
		s.EditorFontSmoothing = "on"
	}
	s.EditorFontFamily = normalizeEditorFontFamily(s.EditorFontFamily)
	if s.EditorHighlight != "off" {
		s.EditorHighlight = "on"
	}
	// Client TLS certificates (R68): drop incomplete rules.
	s.ClientTlsCerts = normalizeClientTLSCertRules(s.ClientTlsCerts)
	// Automatic backup (R72/R79 P43): 0 = off, 1..1440 minutes; the delete-on-shutdown option takes
	// Burp's checked default when it was never saved.
	if s.AutoBackupDeleteOnExit == nil {
		s.AutoBackupDeleteOnExit = d.AutoBackupDeleteOnExit
	}
	// Automatic backup (R72): 0 = off, 1..1440 minutes.
	if s.AutoBackupMinutes < 0 {
		s.AutoBackupMinutes = 0
	}
	if s.AutoBackupMinutes > 1440 {
		s.AutoBackupMinutes = 1440
	}
	// TLS pass-through rules (R67): drop empty patterns and invalid ports.
	s.TlsPassThroughRules = normalizeTlsPassThroughRules(s.TlsPassThroughRules)
	// Conditional interception rules (R66): clean + default operators/relationships.
	s.InterceptRequestRules = normalizeInterceptRules(s.InterceptRequestRules)
	s.InterceptResponseRules = normalizeInterceptRules(s.InterceptResponseRules)
	// Display (R61): menu/UI font size 11–14 px (default 12) and zebra stripes "on"/"off".
	if s.UIFontSize < 11 || s.UIFontSize > 14 {
		s.UIFontSize = d.UIFontSize
	}
	if s.TableZebra != "off" {
		s.TableZebra = "on"
	}
	// R78 B4: sequencer capture defaults are clamped to the same range the capture honours.
	if s.SequencerCaptureThreads <= 0 {
		s.SequencerCaptureThreads = 1
	}
	if s.SequencerCaptureThreads > 16 {
		s.SequencerCaptureThreads = 16
	}
	if s.SequencerCaptureThrottleMs < 0 {
		s.SequencerCaptureThrottleMs = 0
	}
	if s.SequencerCaptureThrottleMs > 60000 {
		s.SequencerCaptureThrottleMs = 60000
	}
	// Streaming responses / SSE (R78 B1).
	s.StreamingRules = normalizeStreamingRules(s.StreamingRules)
	if s.StreamingTimeoutMs <= 0 {
		s.StreamingTimeoutMs = defaultStreamingTimeoutMs
	}
	return s
}

func (a *App) startEngine(engine *ProxyEngine, settings Settings) error {
	host, port := settings.ProxyHost, settings.ProxyPort
	if host == "" {
		host = "127.0.0.1"
	}
	if port == 0 {
		port = 8080
	}
	err := engine.Start(host, port)
	if err == nil {
		engine.setPortFallback(0, 0)
		return nil
	}
	// If the default/configured port is busy (e.g. Burp Suite is running on 8080), fall back to
	// a nearby free port. R78 A3: the configured port is *not* persisted — it stays what the user
	// chose, so the listener returns to it once the port is free — and the engine records the
	// fallback so GetHealth/the status bar can say the address is not the configured one.
	if port == 8080 || port == 8081 {
		for _, alt := range []int{18080, 18081, 18082, 18083} {
			if e2 := engine.Start(host, alt); e2 == nil {
				// Only the listener moves. The engine keeps the configured settings, so
				// GetSettings/Settings -> Proxy still show the port the user chose, it is retried on
				// the next start, and proxyAddr/GetHealth report the port actually in use.
				engine.setPortFallback(port, alt)
				engine.logEvent("port %d busy (%v); listening on %d instead (configured port unchanged)", port, err, alt)
				return nil
			}
		}
	}
	return err
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func (a *App) refs() (*Store, *ProxyEngine, *CertificateAuthority, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if a.store == nil || a.engine == nil || a.ca == nil {
		return nil, nil, nil, errors.New("no project is open")
	}
	return a.store, a.engine, a.ca, nil
}

// ---- lifecycle / project bindings ----

func (a *App) GetHealth() Health {
	store, engine, _, err := a.refs()
	h := Health{Status: "ok", Version: appVersion}
	if err != nil {
		h.Status = "error: " + err.Error()
		return h
	}
	_, total, _ := store.ListFlows(1, 0, "")
	h.Flows = total
	h.Issues, _ = store.CountIssues()
	h.PendingIntercepts = len(engine.PendingIntercepts())
	h.ProxyRunning = engine.Running()
	h.ProxyAddr = engine.Addr()
	if from, _, active := engine.PortFallback(); active {
		h.ProxyPortRequested = from
		h.ProxyPortFallback = true
	}
	p := a.currentProjectInfo()
	h.ProjectPath = p.Path
	h.ProjectName = p.Name
	h.MemoryMB, h.TotalMemoryMB = memoryUsageMB()
	return h
}

// AnalyzeSequencer runs the statistical randomness tests over a token sample (pure; no engine
// or project state required). Validation errors are returned in Result.Error.
func (a *App) AnalyzeSequencer(req SequencerRequest) SequencerResult {
	return analyzeSequencer(req)
}

// CaptureSequencerTokens sends one request repeatedly directly (not through the proxy, not
// recorded as a flow) and extracts a token from each response body. Used by Sequencer live capture.
func (a *App) CaptureSequencerTokens(req SequencerCaptureRequest) SequencerCaptureResult {
	// R78 B4: a request that leaves threads/throttle at 0 inherits the Sequencer defaults from
	// Settings -> Tools -> Sequencer, so the page has a real effect on live capture.
	if _, engine, _, err := a.refs(); err == nil && engine != nil {
		s := normalizeSettings(engine.Settings())
		if req.Threads <= 0 {
			req.Threads = s.SequencerCaptureThreads
		}
		if req.ThrottleMs <= 0 {
			req.ThrottleMs = s.SequencerCaptureThrottleMs
		}
	}
	return captureSequencerTokens(req)
}

// DispatchMenuAction emits a native-menu action to the embedded UI. The native application menu
// and this binding share the same "dkproxy:menu" event path; the binding is also the automation
// hook used to verify menu routing without physically clicking the OS menu.
func (a *App) DispatchMenuAction(action string) error {
	if a.wailsApp == nil {
		return errors.New("application is not ready")
	}
	a.wailsApp.Event.Emit(menuEventName, action)
	return nil
}

func (a *App) GetProject() ProjectInfo { return a.currentProjectInfo() }

func (a *App) GetProjects() []ProjectInfo {
	list := loadRegistry()
	cur := a.currentProjectInfo()
	for i := range list {
		list[i].Current = list[i].Path == cur.Path
	}
	return list
}

func (a *App) NewProject(name string) (ProjectInfo, error) {
	root := projectsRoot()
	base := safeProjectName(name)
	path := filepath.Join(root, base)
	if _, err := os.Stat(path); err == nil {
		path = filepath.Join(root, fmt.Sprintf("%s-%d", base, nowMs()/1000))
	}
	return a.openProject(path)
}

func (a *App) OpenProject(path string) (ProjectInfo, error) {
	if strings.TrimSpace(path) == "" {
		return ProjectInfo{}, errors.New("project path is empty")
	}
	return a.openProject(path)
}

// OpenProjectWithTrust opens an existing project folder; trust=false disables the extensions saved
// in it (the startup chooser's "Trust this project file" checkbox).
func (a *App) OpenProjectWithTrust(path string, trust bool) (ProjectInfo, error) {
	if strings.TrimSpace(path) == "" {
		return ProjectInfo{}, errors.New("project path is empty")
	}
	return a.openProjectOpts(path, openOpts{Trust: trust, Register: true})
}

// OpenProjectDialog opens a native folder picker (Wails dialog) for an existing project directory.
func (a *App) OpenProjectDialog() (ProjectInfo, error) {
	if a.wailsApp == nil {
		return ProjectInfo{}, errors.New("native dialog not ready")
	}
	path, err := a.pickDialog(fileDialog{
		Title:    "Open dkproxy project folder",
		StartDir: projectsRoot(),
		Folder:   true,
	})
	if err != nil {
		return ProjectInfo{}, err
	}
	if strings.TrimSpace(path) == "" {
		return ProjectInfo{}, errors.New("cancelled")
	}
	return a.openProject(path)
}

func (a *App) CloseProject() error {
	a.stopAutoBackup()
	a.mu.Lock()
	eng, st := a.engine, a.store
	proj := a.project
	a.engine, a.store, a.ca = nil, nil, nil
	a.project = ProjectInfo{}
	a.mu.Unlock()
	if eng != nil {
		eng.Stop()
	}
	if st != nil {
		_ = st.Close()
	}
	// R79 P77 — with no project open the MCP server has nothing to serve; the next project open
	// starts it again (startAgentServerOnOpen) on the same global port.
	a.stopAgentServerOnExit()
	a.cleanupProjectDir(proj)
	return nil
}

// ---- settings, CA, logs ----

func (a *App) GetSettings() Settings {
	_, engine, _, err := a.refs()
	if err != nil {
		return defaultSettings()
	}
	return normalizeSettings(engine.Settings())
}

// ---- streaming responses / SSE bindings (R78 B1) ----

// ListStreams returns every streamed response the engine has relayed, newest last. The UI polls
// this to show a live stream panel while an event stream is open.
func (a *App) ListStreams() []StreamState {
	_, engine, _, err := a.refs()
	if err != nil {
		return []StreamState{}
	}
	return engine.ListStreams()
}

// GetStream returns one stream's state with only the chunks after fromSeq, so a polling UI appends
// instead of re-receiving the whole body.
func (a *App) GetStream(id int64, fromSeq int) (StreamState, error) {
	_, engine, _, err := a.refs()
	if err != nil {
		return StreamState{}, err
	}
	return engine.GetStream(id, fromSeq)
}

// CancelStream stops a live stream (the upstream request is cancelled).
func (a *App) CancelStream(id int64) bool {
	_, engine, _, err := a.refs()
	if err != nil {
		return false
	}
	return engine.CancelStream(id)
}

func (a *App) SaveSettings(s Settings) (Settings, error) {
	store, engine, _, err := a.refs()
	if err != nil {
		return Settings{}, err
	}
	s = normalizeSettings(s)
	old := engine.Settings()
	// R79 P51 — split the payload: the scope fields and every section this project overrides stay
	// in the project's database, everything else becomes the shared global value every project uses.
	overridden := settingsSectionOverrides(store)
	prevGlobal, _ := loadGlobalSettings()
	newGlobal, projectRow, effective := splitSettingsWrite(prevGlobal, overridden, s)
	if err := saveGlobalSettings(newGlobal); err != nil {
		return Settings{}, err
	}
	if err := writeProjectSettings(store, projectRow, overridden); err != nil {
		return Settings{}, err
	}
	if err := a.applySettingsRuntime(store, engine, old, effective); err != nil {
		return effective, err
	}
	return effective, nil
}

// persistSettingsSplit stores a settings payload the engine produced on its own (the TLS
// pass-through rule it adds after a client handshake failure) through the global/project split.
func (a *App) persistSettingsSplit(store *Store, s Settings) Settings {
	overridden := settingsSectionOverrides(store)
	prevGlobal, _ := loadGlobalSettings()
	newGlobal, projectRow, effective := splitSettingsWrite(prevGlobal, overridden, normalizeSettings(s))
	if err := saveGlobalSettings(newGlobal); err == nil {
		_ = writeProjectSettings(store, projectRow, overridden)
	}
	return effective
}

// applySettingsRuntime applies already-persisted settings to the running engine and its side
// effects: scope re-evaluation, flow cap, automatic backup schedule and a listener restart when the
// binding changed.
func (a *App) applySettingsRuntime(store *Store, engine *ProxyEngine, old, s Settings) error {
	engine.UpdateSettings(s)
	// R79 P33 — the scope changed: recompute the stored in_scope flag of every captured flow so the
	// history filter, the Logger scope filter and the scanner stops agree with the scope on screen.
	if scopeFieldsChanged(old, s) {
		_, _ = store.RecomputeFlowScope(func(rawURL string) bool { return scopeAllows(s, rawURL) })
	}
	// R78 C6: apply the captured-flow cap immediately when it is set or lowered.
	store.SetFlowLimit(s.LoggerMaxFlows)
	if s.LoggerMaxFlows > 0 {
		_, _ = store.PruneFlowsTo(s.LoggerMaxFlows)
	}
	a.restartAutoBackup()
	// restart listener if host/port changed
	if old.ProxyHost != s.ProxyHost || old.ProxyPort != s.ProxyPort {
		engine.Stop()
		if err := a.startEngine(engine, s); err != nil {
			return err
		}
	}
	return nil
}

// GetSettingsSections lists the override sections (Burp: "Override options for this project only")
// and whether this project currently overrides each one.
func (a *App) GetSettingsSections() []SettingsSectionInfo {
	store, _, _, err := a.refs()
	if err != nil {
		return settingsSectionsInfo(nil)
	}
	return settingsSectionsInfo(settingsSectionOverrides(store))
}

// SetSettingsSectionOverride ticks or unticks "Override options for this project only" for one
// section. Ticking copies the values currently in force into the project, so behaviour does not
// change until the section is edited; unticking drops the project's copy and the global value
// applies again. Returns the new effective settings.
func (a *App) SetSettingsSectionOverride(section string, on bool) (Settings, error) {
	store, engine, _, err := a.refs()
	if err != nil {
		return Settings{}, err
	}
	def, ok := settingsSectionByID(section)
	if !ok {
		return Settings{}, fmt.Errorf("unknown settings section %q", section)
	}
	overridden := settingsSectionOverrides(store)
	have := false
	for _, id := range overridden {
		if id == section {
			have = true
		}
	}
	if on == have {
		return normalizeSettings(engine.Settings()), nil // nothing to change
	}
	old := engine.Settings()
	effective := normalizeSettings(old)
	global, _ := loadGlobalSettings()
	row := projectSettingsRow(store)
	ids := overridden
	if on {
		// snapshot the values in force into the project, then mark the section overridden
		copySettingsFields(&row, effective, def.Fields)
		ids = append(ids, section)
	} else {
		next := make([]string, 0, len(ids))
		for _, id := range ids {
			if id != section {
				next = append(next, id)
			}
		}
		ids = next
	}
	if err := writeProjectSettings(store, row, ids); err != nil {
		return Settings{}, err
	}
	newEffective := mergeSettings(global, row, normalizeSectionIDs(ids))
	if err := a.applySettingsRuntime(store, engine, old, newEffective); err != nil {
		return newEffective, err
	}
	return newEffective, nil
}

func (a *App) GetCACertPEM() string {
	_, _, ca, err := a.refs()
	if err != nil {
		return ""
	}
	return ca.CertPEM()
}

func (a *App) GetCACertPath() string {
	_, _, ca, err := a.refs()
	if err != nil {
		return ""
	}
	return ca.CertPath()
}

// ExportCACert opens a native save dialog and writes the CA certificate PEM.
func (a *App) ExportCACert() (string, error) {
	_, _, ca, err := a.refs()
	if err != nil {
		return "", err
	}
	if a.wailsApp == nil {
		return "", errors.New("native dialog not ready")
	}
	path, err := a.pickDialog(fileDialog{
		Title:      "Export dkproxy CA certificate",
		Filename:   "dkproxy-ca.pem",
		FilterName: "PEM certificate",
		Pattern:    "*.pem",
		Save:       true,
	})
	if err != nil {
		return "", err
	}
	if path == "" {
		return "", errors.New("cancelled")
	}
	if err := os.WriteFile(path, []byte(ca.CertPEM()), 0o644); err != nil {
		return "", err
	}
	return path, nil
}

func (a *App) GetLogs() []string {
	_, engine, _, err := a.refs()
	if err != nil {
		return []string{}
	}
	return engine.Logs()
}

func (a *App) ClearLogs() {
	if _, engine, _, err := a.refs(); err == nil {
		engine.ClearLogs()
	}
}

// ---- flows ----

func (a *App) GetFlows(limit int, offset int, query string) (FlowsResult, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return FlowsResult{}, err
	}
	flows, total, err := store.ListFlows(limit, offset, query)
	if err != nil {
		return FlowsResult{}, err
	}
	if flows == nil {
		flows = []Flow{}
	}
	return FlowsResult{Flows: flows, Total: total}, nil
}

// GetFlowsBySource returns only flows from one tool ("proxy", "repeater", "intruder").
// GetLoggerFlows lists the flows the Logger tab shows (R79 P71: rows with in_logger=1, so a Logger
// "Clear log" hides rows from the Logger without touching Proxy → HTTP history, which reads the
// same table through GetFlowsBySource("proxy", …)).
func (a *App) GetLoggerFlows(limit int, offset int, query string) (FlowsResult, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return FlowsResult{}, err
	}
	flows, total, err := store.ListLoggerFlows(limit, offset, query)
	if err != nil {
		return FlowsResult{}, err
	}
	if flows == nil {
		flows = []Flow{}
	}
	return FlowsResult{Flows: flows, Total: total}, nil
}

// GetLoggerWSMessages lists the WebSocket messages the Logger tab shows (R79 P71: in_logger=1).
func (a *App) GetLoggerWSMessages(limit int, offset int, query string) (WSMessagesResult, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return WSMessagesResult{}, err
	}
	msgs, total, err := store.ListLoggerWSMessages(limit, offset, query)
	if err != nil {
		return WSMessagesResult{}, err
	}
	if msgs == nil {
		msgs = []WSMessage{}
	}
	return WSMessagesResult{Messages: msgs, Total: total}, nil
}

func (a *App) GetFlowsBySource(source string, limit int, offset int, query string) (FlowsResult, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return FlowsResult{}, err
	}
	flows, total, err := store.ListFlowsBySource(source, limit, offset, query)
	if err != nil {
		return FlowsResult{}, err
	}
	if flows == nil {
		flows = []Flow{}
	}
	return FlowsResult{Flows: flows, Total: total}, nil
}

func (a *App) GetFlow(id int64) (Flow, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return Flow{}, err
	}
	return store.GetFlow(id)
}

// ---- WebSocket history ----

func (a *App) GetWSMessages(limit int, offset int, query string) (WSMessagesResult, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return WSMessagesResult{}, err
	}
	msgs, total, err := store.ListWSMessages(limit, offset, query)
	if err != nil {
		return WSMessagesResult{}, err
	}
	if msgs == nil {
		msgs = []WSMessage{}
	}
	return WSMessagesResult{Messages: msgs, Total: total}, nil
}

// GetWSMessage returns one stored WebSocket message by id (ok=false when it does not exist).
func (a *App) GetWSMessage(id int64) (WSMessage, bool, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return WSMessage{}, false, err
	}
	return store.GetWSMessage(id)
}

// SearchWSMessages lists stored WebSocket messages newest-first with a query plus optional
// direction/opcode filters (used by the MCP server; the UI's own listing calls GetWSMessages).
func (a *App) SearchWSMessages(limit, offset int, filter WSMessageFilter) (WSMessagesResult, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return WSMessagesResult{}, err
	}
	msgs, total, err := store.SearchWSMessages(limit, offset, filter)
	if err != nil {
		return WSMessagesResult{}, err
	}
	if msgs == nil {
		msgs = []WSMessage{}
	}
	return WSMessagesResult{Messages: msgs, Total: total}, nil
}

func (a *App) ClearWSMessages() error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.ClearWSMessages()
}

func (a *App) DeleteWSMessage(id int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.DeleteWSMessage(id)
}

func (a *App) UpdateWSMessageNote(id int64, notes string) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.UpdateWSMessageNote(id, notes)
}

// ---- WebSocket interception ----

func (a *App) GetWSPending() []PendingWSMessage {
	_, engine, _, err := a.refs()
	if err != nil {
		return []PendingWSMessage{}
	}
	return engine.PendingWS()
}

func (a *App) ResolveWSIntercept(id int64, action string, message WSMessage) error {
	_, engine, _, err := a.refs()
	if err != nil {
		return err
	}
	return engine.ResolveWSIntercept(id, action, message)
}

// SendWSMessage sends one text/binary WebSocket message on a fresh connection to the given
// ws:// or wss:// URL and collects the responses (one-shot replay / send dialog).
func (a *App) SendWSMessage(req WSReplayRequest) (WSReplayResult, error) {
	_, engine, _, err := a.refs()
	if err != nil {
		return WSReplayResult{}, err
	}
	res, serr := engine.SendWSMessage(req)
	if serr != nil {
		res.Error = serr.Error()
		return res, nil
	}
	return res, nil
}

// ---- R78 C2: interactive WebSocket repeater (websocket_repeater.go) ---------------------------

// WSOpenRepeater opens a persistent WebSocket connection and returns its session state.
func (a *App) WSOpenRepeater(url string) WSRepeaterState {
	_, engine, _, err := a.refs()
	if err != nil {
		return WSRepeaterState{URL: url, Error: err.Error()}
	}
	return engine.WSOpenRepeater(url)
}

// WSSendRepeater sends one (possibly edited) frame on an open session and returns the replies.
func (a *App) WSSendRepeater(sessionID, opcode, payloadText, payloadBase64 string, maxMessages, timeoutMs int) WSReplayResult {
	_, engine, _, err := a.refs()
	if err != nil {
		return WSReplayResult{Responses: []WSReplayResponse{}, Error: err.Error()}
	}
	return engine.WSSendRepeater(sessionID, opcode, payloadText, payloadBase64, maxMessages, timeoutMs)
}

// WSCloseRepeater closes a session (and its socket).
func (a *App) WSCloseRepeater(sessionID string) bool {
	_, engine, _, err := a.refs()
	if err != nil {
		return false
	}
	return engine.WSCloseRepeater(sessionID)
}

// WSRepeaterList lists the open repeater sessions.
func (a *App) WSRepeaterList() []WSRepeaterState {
	_, engine, _, err := a.refs()
	if err != nil {
		return []WSRepeaterState{}
	}
	return engine.WSRepeaterList()
}

func (a *App) DeleteFlow(id int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.DeleteFlow(id)
}

func (a *App) ClearFlows() error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.ClearFlows()
}

// LoggerPruneResult is what the Logger's Clear log reports back: rows removed, rows left and the
// database file size before and after the space was reclaimed.
type LoggerPruneResult struct {
	Kind        string `json:"kind"`
	Deleted     int64  `json:"deleted"`     // Logger entries cleared
	RowsDeleted int64  `json:"rowsDeleted"` // rows physically removed from the database
	Remaining   int64  `json:"remaining"`   // Logger entries left
	BytesBefore int64  `json:"bytesBefore"`
	BytesAfter  int64  `json:"bytesAfter"`
}

// ClearLogger clears what the Logger tab shows. R79 P71: it does NOT delete Proxy → HTTP history
// (kind "http") or Proxy → WebSocket history (kind "ws") any more — those views read the same tables.
// History-owned rows (source='proxy' / every ws_messages row) are hidden from the Logger
// (in_logger=0), rows only the Logger showed (repeater, intruder, interactsh, …) are deleted.
// keep > 0 keeps the newest `keep` Logger entries; keep <= 0 clears them all. The database is then
// compacted (VACUUM) so the space the deleted rows used is released back to the disk. R79 P20.
func (a *App) ClearLogger(kind string, keep int) (LoggerPruneResult, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return LoggerPruneResult{}, err
	}
	out := LoggerPruneResult{Kind: kind}
	if strings.EqualFold(strings.TrimSpace(kind), "ws") {
		out.Kind = "ws"
		n, perr := store.ClearLoggerWSMessages(keep)
		if perr != nil {
			return out, perr
		}
		out.Deleted = n
		_, ws := store.CountLoggerRows()
		out.Remaining = ws
	} else {
		out.Kind = "http"
		n, rows, perr := store.ClearLoggerFlows(keep)
		if perr != nil {
			return out, perr
		}
		out.Deleted = n
		out.RowsDeleted = rows
		flows, _ := store.CountLoggerRows()
		out.Remaining = flows
	}
	before, after, cerr := store.Compact()
	out.BytesBefore, out.BytesAfter = before, after
	if cerr != nil {
		return out, cerr
	}
	return out, nil
}

func (a *App) UpdateFlowNote(id int64, note, highlight string) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.UpdateFlowMeta(id, note, highlight)
}

// UpdateFlowMessageNote saves the per-message (request or response) note of a flow — R78 C5.
func (a *App) UpdateFlowMessageNote(id int64, kind, note string) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.UpdateFlowMessageNote(id, kind, note)
}

// ---- intercept ----

func (a *App) GetIntercepts() []PendingIntercept {
	_, engine, _, err := a.refs()
	if err != nil {
		return []PendingIntercept{}
	}
	return engine.PendingIntercepts()
}

func (a *App) ResolveIntercept(id int64, action string, flow Flow) error {
	_, engine, _, err := a.refs()
	if err != nil {
		return err
	}
	return engine.ResolveIntercept(id, action, flow)
}

// ---- repeater ----

func (a *App) SendRepeater(req RepeaterRequest) (Flow, error) {
	_, engine, _, err := a.refs()
	if err != nil {
		return Flow{}, err
	}
	return engine.SendRepeater(req)
}

func (a *App) SendRepeaterCancelable(req RepeaterRequest, requestKey string) (Flow, error) {
	_, engine, _, err := a.refs()
	if err != nil {
		return Flow{}, err
	}
	return engine.SendRepeaterCancelable(req, requestKey)
}

func (a *App) CancelRepeater(requestKey string) (bool, error) {
	_, engine, _, err := a.refs()
	if err != nil {
		return false, err
	}
	return engine.CancelRepeater(requestKey), nil
}

// SendRepeaterGroupSingle sends the given group tabs sequentially over one persistent HTTP/1.1
// connection (same scheme/host/port required). Returns one Flow per request in order; per-request
// network errors are captured on the flow.
func (a *App) SendRepeaterGroupSingle(reqs []RepeaterRequest) RepeaterGroupResult {
	_, engine, _, err := a.refs()
	if err != nil {
		return RepeaterGroupResult{Flows: []Flow{}, Error: err.Error()}
	}
	flows, serr := engine.SendRepeaterGroupSingle(reqs)
	if serr != nil {
		return RepeaterGroupResult{Flows: []Flow{}, Error: serr.Error()}
	}
	if flows == nil {
		flows = []Flow{}
	}
	return RepeaterGroupResult{Flows: flows}
}

func (a *App) ListRepeaterTabs() ([]RepeaterTab, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.ListRepeaterTabs()
}

func (a *App) SaveRepeaterTab(tab RepeaterTab) (RepeaterTab, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return RepeaterTab{}, err
	}
	tab.UpdatedAt = nowMs()
	if err := store.SaveRepeaterTab(&tab); err != nil {
		return RepeaterTab{}, err
	}
	return tab, nil
}

func (a *App) DeleteRepeaterTab(id int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.DeleteRepeaterTab(id)
}

// ListRepeaterHistory returns one Repeater tab's stored history, oldest first.
func (a *App) ListRepeaterHistory(tabID int64) ([]RepeaterHistoryEntry, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.ListRepeaterHistory(tabID)
}

// SearchRepeaterHistory lists Repeater sends newest-first across every tab (tabID <= 0) or for one
// tab, optionally filtered by text (URL / request). Used by the MCP repeater-history search.
func (a *App) SearchRepeaterHistory(tabID int64, query string, limit int) ([]RepeaterHistoryEntry, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.SearchRepeaterHistory(tabID, query, limit)
}

// AddRepeaterHistory stores one Repeater send (request draft + response flow) on the tab's history.
func (a *App) AddRepeaterHistory(entry RepeaterHistoryEntry) (RepeaterHistoryEntry, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return RepeaterHistoryEntry{}, err
	}
	if entry.TabID <= 0 {
		return RepeaterHistoryEntry{}, errors.New("tabId is required")
	}
	if err := store.AddRepeaterHistory(&entry); err != nil {
		return RepeaterHistoryEntry{}, err
	}
	return entry, nil
}

// ClearRepeaterHistory drops one tab's history (tabID > 0) or every tab's (tabID == 0).
func (a *App) ClearRepeaterHistory(tabID int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.ClearRepeaterHistory(tabID)
}

// ---- Organizer ----

func (a *App) GetOrganizerItems(collection string, status string, query string) ([]OrganizerItem, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.ListOrganizerItems(collection, status, query)
}

func (a *App) SaveOrganizerItem(item OrganizerItem) (OrganizerItem, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return OrganizerItem{}, err
	}
	if err := store.SaveOrganizerItem(&item); err != nil {
		return OrganizerItem{}, err
	}
	return item, nil
}

func (a *App) DeleteOrganizerItem(id int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.DeleteOrganizerItem(id)
}

// MoveOrganizerItems moves the selected Organizer items into one collection (bulk move). An
// empty collection means Inbox; the collection is created if it does not exist yet.
func (a *App) MoveOrganizerItems(ids []int64, collection string) (int, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return 0, err
	}
	collection = strings.TrimSpace(collection)
	if collection == "" {
		return 0, errors.New("target collection is required")
	}
	if len(collection) > 80 {
		collection = collection[:80]
	}
	if strings.EqualFold(collection, "All items") || strings.EqualFold(collection, "__all__") {
		return 0, errors.New("that name is reserved for the All items view")
	}
	if len(ids) == 0 {
		return 0, errors.New("no items selected")
	}
	moved, err := store.MoveOrganizerItems(ids, collection)
	if err != nil {
		return 0, err
	}
	// a collection that was only named in the move must still show up in the collection list
	_ = store.AddOrganizerCollection(collection)
	return moved, nil
}

func (a *App) GetOrganizerCollections() ([]string, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.OrganizerCollections()
}

// CreateOrganizerCollection creates a named collection (persisted even when empty) and returns
// the full collection list. Open Suite keeps collections with the project; ours now does too.
func (a *App) CreateOrganizerCollection(name string) ([]string, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, errors.New("collection name is required")
	}
	if len(name) > 80 {
		name = name[:80]
	}
	if strings.EqualFold(name, "All items") || strings.EqualFold(name, "__all__") {
		return nil, errors.New("that name is reserved for the All items view")
	}
	if err := store.AddOrganizerCollection(name); err != nil {
		return nil, err
	}
	return store.OrganizerCollections()
}

// validateOrganizerCollectionEdit applies the rename/delete name rules shared with creation.
func validateOrganizerCollectionEdit(oldName, newName string, rename bool) (string, string, error) {
	oldName = strings.TrimSpace(oldName)
	newName = strings.TrimSpace(newName)
	if rename {
		if newName == "" {
			return "", "", errors.New("collection name is required")
		}
		if len(newName) > 80 {
			return "", "", errors.New("collection name is too long (80 characters max)")
		}
		if strings.EqualFold(newName, "All items") || strings.EqualFold(newName, "__all__") {
			return "", "", errors.New("that name is reserved for the All items view")
		}
		if strings.EqualFold(newName, "Inbox") && !strings.EqualFold(oldName, "Inbox") {
			return "", "", errors.New("that name is reserved for the built-in Inbox collection")
		}
	}
	if strings.EqualFold(oldName, "Inbox") {
		return "", "", errors.New("the built-in Inbox collection cannot be renamed or deleted")
	}
	if strings.EqualFold(oldName, "All items") || strings.EqualFold(oldName, "__all__") {
		return "", "", errors.New("collection not found")
	}
	return oldName, newName, nil
}

// RenameOrganizerCollection renames a user collection (items move with it) and returns the list.
func (a *App) RenameOrganizerCollection(oldName, newName string) ([]string, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	oldName, newName, err = validateOrganizerCollectionEdit(oldName, newName, true)
	if err != nil {
		return nil, err
	}
	cols, err := store.OrganizerCollections()
	if err != nil {
		return nil, err
	}
	found := false
	for _, c := range cols {
		if c == oldName {
			found = true
		}
	}
	if !found {
		return nil, errors.New("collection not found")
	}
	if !strings.EqualFold(oldName, newName) {
		for _, c := range cols {
			if strings.EqualFold(c, newName) && c != "Inbox" {
				return nil, errors.New("a collection with that name already exists")
			}
		}
	}
	if err := store.RenameOrganizerCollection(oldName, newName); err != nil {
		return nil, err
	}
	return store.OrganizerCollections()
}

// DeleteOrganizerCollection deletes a user collection; its items move to Inbox. Returns the list.
func (a *App) DeleteOrganizerCollection(name string) ([]string, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	name, _, err = validateOrganizerCollectionEdit(name, "", false)
	if err != nil {
		return nil, err
	}
	cols, err := store.OrganizerCollections()
	if err != nil {
		return nil, err
	}
	found := false
	for _, c := range cols {
		if c == name {
			found = true
		}
	}
	if !found {
		return nil, errors.New("collection not found")
	}
	if err := store.DeleteOrganizerCollection(name); err != nil {
		return nil, err
	}
	return store.OrganizerCollections()
}

// ---- Dashboard tasks ----

func (a *App) GetTasks(limit int) ([]Task, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.ListTasks(limit)
}

// RenameTask renames one Dashboard task (Burp's task context menu → "Rename task").
func (a *App) RenameTask(id int64, title string) error {
	title = strings.TrimSpace(title)
	if title == "" {
		return fmt.Errorf("task title cannot be empty")
	}
	if len(title) > 200 {
		title = title[:200]
	}
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.RenameTask(id, title)
}

func (a *App) DeleteTask(id int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.DeleteTask(id)
}

// DeleteTasks removes several Dashboard tasks from the project in one call (R79 P69 — Dashboard
// multi-select). Returns the number of tasks that were deleted.
func (a *App) DeleteTasks(ids []int64) (int, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return 0, err
	}
	return store.DeleteTasks(ids)
}

func (a *App) ClearTasks() error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.ClearTasks()
}

// ---- Scanner / issues ----

func (a *App) GetScanCatalog() []CheckDef { return checkCatalog }

func (a *App) RunPassiveScan() (ScanOutcome, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return ScanOutcome{}, err
	}
	flows, err := store.AllFlows()
	if err != nil {
		return ScanOutcome{}, err
	}
	label := fmt.Sprintf("all captured flows (%d)", len(flows))
	return scanPassive(store, flows, label, a.ext)
}

func (a *App) RunActiveScan(target ActiveTarget, selected []string, maxRequests int) (ScanOutcome, error) {
	return a.RunActiveScanWithKey(target, selected, maxRequests, "")
}

// RunActiveScanWithKey runs an active scan that can be canceled via CancelActiveScan(runKey).
// Partial results/issues collected before cancellation are persisted and the run status is
// "canceled"; the binding returns when the in-flight probe aborts.
func (a *App) RunActiveScanWithKey(target ActiveTarget, selected []string, maxRequests int, runKey string) (ScanOutcome, error) {
	_, engine, _, err := a.refs()
	if err != nil {
		return ScanOutcome{}, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	gate := engine.registerScanGate(runKey)
	if runKey != "" {
		a.scanMu.Lock()
		if a.scanCancels == nil {
			a.scanCancels = map[string]context.CancelFunc{}
		}
		a.scanCancels[runKey] = cancel
		a.scanMu.Unlock()
		defer func() {
			a.scanMu.Lock()
			delete(a.scanCancels, runKey)
			a.scanMu.Unlock()
			engine.unregisterScanGate(runKey)
			cancel()
		}()
	} else {
		defer cancel()
	}
	out, err := scanActiveGate(ctx, engine, gate, target, selected, maxRequests)
	if ctx.Err() != nil && err == nil {
		out.Canceled = true
	}
	return out, err
}

// PauseActiveScan pauses a running active scan: probes that have not been sent yet wait until
// ResumeActiveScan, the run keeps its collected issues and request count, and Cancel still works.
func (a *App) PauseActiveScan(runKey string) (bool, error) {
	_, engine, _, err := a.refs()
	if err != nil {
		return false, err
	}
	return engine.ScanPause(runKey), nil
}

// ResumeActiveScan resumes a paused active scan.
func (a *App) ResumeActiveScan(runKey string) (bool, error) {
	_, engine, _, err := a.refs()
	if err != nil {
		return false, err
	}
	return engine.ScanResume(runKey), nil
}

// ActiveScanPaused reports whether the run under runKey is currently paused.
func (a *App) ActiveScanPaused(runKey string) bool {
	_, engine, _, err := a.refs()
	if err != nil {
		return false
	}
	return engine.ScanPaused(runKey)
}

// CancelActiveScan cancels a running active scan (no new probes; the in-flight probe aborts).
func (a *App) CancelActiveScan(runKey string) (bool, error) {
	a.scanMu.Lock()
	c, ok := a.scanCancels[runKey]
	a.scanMu.Unlock()
	if !ok {
		return false, nil
	}
	c()
	return true, nil
}

// DeleteScanRun removes one scan-run history row; issues found by it are kept.
func (a *App) DeleteScanRun(id int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.DeleteScanRun(id)
}

func (a *App) GetIssues(severity string, checkID string, query string) (IssuesResult, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return IssuesResult{}, err
	}
	issues, total, err := store.ListIssues(IssueFilter{Severity: severity, CheckID: checkID, Query: query})
	if err != nil {
		return IssuesResult{}, err
	}
	if issues == nil {
		issues = []Issue{}
	}
	return IssuesResult{Issues: issues, Total: total}, nil
}

func (a *App) GetScanRuns(limit int) ([]ScanRun, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.ListScanRuns(limit)
}

func (a *App) DeleteIssue(id int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.DeleteIssue(id)
}

func (a *App) ClearIssues() error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.ClearIssues()
}

func (a *App) UpdateIssueStatus(id int64, status string) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.UpdateIssueStatus(id, status)
}

// GetIssueMessages returns the request/response pairs stored with an issue — Burp's Request 1 /
// Response 1, Request 2 / Response 2 tabs in the issue detail (R79 P35).
func (a *App) GetIssueMessages(id int64) ([]IssueMessage, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return []IssueMessage{}, err
	}
	if id <= 0 {
		return []IssueMessage{}, nil
	}
	return store.ListIssueMessages(id)
}

// ExportIssues writes a CSV or HTML report of all issues using a native save dialog.
func (a *App) ExportIssues(format string) (string, error) {
	return a.ExportIssuesFiltered(format, "", "", "")
}

// ExportIssuesFiltered writes a CSV or HTML report of issues matching the current Issues-view
// filters (severity, check id, search query) using a native save dialog.
func (a *App) ExportIssuesFiltered(format string, severity string, checkID string, query string) (string, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return "", err
	}
	if a.wailsApp == nil {
		return "", errors.New("native dialog not ready")
	}
	filter := IssueFilter{Severity: strings.TrimSpace(severity), CheckID: strings.TrimSpace(checkID), Query: strings.TrimSpace(query)}
	content, ext, err := buildIssuesReportFiltered(store, format, filter)
	if err != nil {
		return "", err
	}
	name := "dkproxy-issues." + ext
	if ext == "html" {
		name = "dkproxy-scan-report.html"
	}
	fd := fileDialog{Title: "Export dkproxy issues report", Filename: name, FilterName: "CSV", Pattern: "*.csv", Save: true}
	if ext == "html" {
		fd.FilterName, fd.Pattern = "HTML report", "*.html"
	}
	path, derr := a.pickDialog(fd)
	if derr != nil {
		return "", derr
	}
	if path == "" {
		return "", errors.New("cancelled")
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		return "", err
	}
	return path, nil
}

// ---- Decoder / Comparer ----

func (a *App) GetDecoderOperations() []DecoderOp {
	return DecoderOperations()
}

func (a *App) Decode(op string, input string) DecodeResult {
	return ApplyDecoder(op, input)
}

func (a *App) DecoderHints(input string) []string {
	return DecoderHint(input)
}

// RecordDecoderHistory stores an applied decode (explicit Apply / Run recipe / Smart decode) in
// the project's decoder history. Live keystroke decodes are not recorded.
func (a *App) RecordDecoderHistory(op string, input string, output string, errText string) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	const maxField = 64 * 1024
	clip := func(v string) string {
		if len(v) > maxField {
			return v[:maxField]
		}
		return v
	}
	return store.InsertDecoderHistory(&DecoderHistoryEntry{Op: strings.TrimSpace(op), Input: clip(input), Output: clip(output), Error: clip(errText)})
}

// GetDecoderHistory returns the newest applied decodes first (max 40 kept).
func (a *App) GetDecoderHistory(limit int) ([]DecoderHistoryEntry, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.ListDecoderHistory(limit)
}

// ClearDecoderHistory drops the recorded decodes.
func (a *App) ClearDecoderHistory() error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.ClearDecoderHistory()
}

func (a *App) CompareText(left string, right string, mode string) DiffResult {
	return CompareText(left, right, mode)
}

func (a *App) CompareHex(left string, right string) HexDiffResult {
	return CompareHex(left, right)
}

// ---- Intruder attack configs / resource pools ----

func (a *App) GetIntruderAttacks() ([]IntruderAttackConfig, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.ListIntruderAttacks()
}

func (a *App) SaveIntruderAttack(cfg IntruderAttackConfig) (IntruderAttackConfig, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return IntruderAttackConfig{}, err
	}
	if err := store.SaveIntruderAttack(&cfg); err != nil {
		return IntruderAttackConfig{}, err
	}
	return cfg, nil
}

func (a *App) DeleteIntruderAttack(id int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.DeleteIntruderAttack(id)
}

func (a *App) GetResourcePools() ([]ResourcePool, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.ListResourcePools()
}

func (a *App) SaveResourcePool(p ResourcePool) (ResourcePool, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return ResourcePool{}, err
	}
	if err := store.SaveResourcePool(&p); err != nil {
		return ResourcePool{}, err
	}
	return p, nil
}

func (a *App) DeleteResourcePool(id int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.DeleteResourcePool(id)
}

// ---- intruder ----

func (a *App) RunIntruder(attack IntruderAttack) IntruderResponse {
	return a.runIntruderWithKey(attack, "")
}

// RunIntruderWithKey runs an Intruder attack that can be paused/resumed/stopped via the run key.
// The binding blocks until the attack finishes or is stopped; the UI polls GetIntruderRunStatus
// and calls PauseIntruder / ResumeIntruder / StopIntruder from separate bindings.
func (a *App) RunIntruderWithKey(attack IntruderAttack, runKey string) IntruderResponse {
	return a.runIntruderWithKey(attack, runKey)
}

func (a *App) runIntruderWithKey(attack IntruderAttack, runKey string) IntruderResponse {
	store, engine, _, err := a.refs()
	if err != nil {
		return IntruderResponse{Error: err.Error(), Results: []IntruderResult{}}
	}
	if attack.Options.Concurrency == 0 {
		attack.Options.Concurrency = 8
	}
	startedAt := nowMs()
	res := engine.RunIntruderWithKey(attack, runKey)
	// Persist the run + results (newest 50 runs kept) so the Dashboard task can re-open the
	// results popup from the attached run after the popup is closed or the app is reloaded.
	// Results-only for the live response; stored run ID returned in RunID.
	run := IntruderRun{
		AttackType: res.AttackType, Target: fmt.Sprintf("%s %s%s", strings.ToUpper(attack.Request.Method), attack.Request.Host, attack.Request.Path),
		Status: "finished", TotalRequests: res.TotalRequests, Completed: res.Completed, Stopped: res.Stopped, Paused: res.Paused,
		Error: res.Error, Results: res.Results, StartedAt: startedAt, FinishedAt: nowMs(),
		// R79 P15 — keep the payload sets this run used with the run record.
		PayloadSets: res.PayloadSets,
	}
	if run.AttackType == "" {
		run.AttackType = attack.Options.AttackType
	}
	if res.Error != "" {
		run.Status = "error"
	} else if res.Stopped {
		run.Status = "stopped"
	}
	if saveErr := store.SaveIntruderRun(&run); saveErr != nil {
		engine.logEvent("could not save intruder run: %v", saveErr)
	} else {
		res.RunID = run.ID
	}
	// Record the attack as a Dashboard task (persisted in the project DB) and attach the run so
	// Dashboard → Open results re-opens this run's results popup.
	title := fmt.Sprintf("%s attack · %s %s", attack.Options.AttackType, strings.ToUpper(attack.Request.Method), attack.Request.Host+attack.Request.Path)
	if len(title) > 120 {
		title = title[:120]
	}
	task := Task{Kind: "intruder", Title: title, Status: "finished", RefID: run.ID}
	if res.Error != "" {
		task.Status = "error"
		task.Detail = res.Error
	} else if res.Stopped {
		task.Detail = fmt.Sprintf("%d/%d request(s) completed · stopped · %d position(s)", res.Completed, res.TotalRequests, len(res.Positions))
	} else {
		task.Detail = fmt.Sprintf("%d request(s) · %d position(s) · %d result(s)%s", res.TotalRequests, len(res.Positions), len(res.Results), map[bool]string{true: " · paused during run", false: ""}[res.Paused])
	}
	if saveErr := store.SaveTask(&task); saveErr != nil {
		engine.logEvent("could not save dashboard task: %v", saveErr)
	}
	return res
}

// GetIntruderRuns returns recent persisted Intruder runs (newest first, results omitted).
func (a *App) GetIntruderRuns(limit int) ([]IntruderRun, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.ListIntruderRuns(limit)
}

// GetIntruderRun returns one persisted Intruder run including its result rows.
func (a *App) GetIntruderRun(id int64) (IntruderRun, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return IntruderRun{}, err
	}
	return store.GetIntruderRun(id)
}

// GetIntruderLiveResults returns the results a running attack has produced so far (R79 P13): the
// attack window shows them as they arrive and its Resource pool / Payloads panels stay editable.
func (a *App) GetIntruderLiveResults(runKey string) []IntruderResult {
	_, engine, _, err := a.refs()
	if err != nil || engine == nil {
		return []IntruderResult{}
	}
	return engine.IntruderLiveResults(runKey)
}

// SetIntruderResultComment saves Burp's Comment column value for one result row of a saved run
// (R79 P12). Returns an error when the run or the row is gone.
func (a *App) SetIntruderResultComment(runID int64, index int, comment string) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	if runID <= 0 {
		return errors.New("no saved run to attach the comment to")
	}
	return store.SetIntruderResultComment(runID, index, comment)
}

// PauseIntruder pauses new requests for a running attack (in-flight requests finish).
func (a *App) PauseIntruder(runKey string) bool {
	_, engine, _, err := a.refs()
	if err != nil {
		return false
	}
	return engine.PauseIntruder(runKey)
}

// ResumeIntruder resumes a paused Intruder attack.
func (a *App) ResumeIntruder(runKey string) bool {
	_, engine, _, err := a.refs()
	if err != nil {
		return false
	}
	return engine.ResumeIntruder(runKey)
}

// AdjustIntruderPool applies live resource-pool edits (concurrency, request delays, throttle codes)
// to the attack running under runKey (R79 P13). It reports false when no attack is running under that
// key, so the results window can tell the user the edit will apply to the next run instead.
func (a *App) AdjustIntruderPool(runKey string, live IntruderLivePool) bool {
	_, engine, _, err := a.refs()
	if err != nil || engine == nil {
		return false
	}
	return engine.AdjustIntruderPool(runKey, live)
}

// StopIntruder stops a running or paused Intruder attack; unsent requests are skipped.
func (a *App) StopIntruder(runKey string) bool {
	_, engine, _, err := a.refs()
	if err != nil {
		return false
	}
	return engine.StopIntruder(runKey)
}

// GetIntruderRunStatus returns the pause/stop state of a running attack (zero value if finished).
func (a *App) GetIntruderRunStatus(runKey string) IntruderRunStatus {
	_, engine, _, err := a.refs()
	if err != nil {
		return IntruderRunStatus{}
	}
	return engine.IntruderRunStatus(runKey)
}
