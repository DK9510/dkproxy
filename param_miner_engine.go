package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// R79 P35 — the Param Miner attack engine, driven by Settings.ParamMiner (the Attack config dialog).
// Every option that changes what goes on the wire lives here; the pure wordlist/candidate helpers
// stay in param_miner.go.

// pmSample is everything a probe comparison may look at. Filled from a Flow.
type pmSample struct {
	status      int
	length      int
	hash        string
	headersHash string
	contentType string
	server      string
	headerNames string
	echoed      bool
	durationMs  int64
}

// pmRun holds the state one guess run shares between its workers.
type pmRun struct {
	store  *Store
	engine *ProxyEngine
	cfg    ParamMinerConfig
	base   RepeaterRequest
	meta   paramMineMeta

	baseline   pmSample
	baseFlow   Flow
	timingBase int64 // median baseline duration when the time key is on
	timingOn   bool

	mu       sync.Mutex
	hits     []ParamMineHit
	tested   int
	seq      int
	aborted  bool
	stopHost bool
	hostHits map[string]bool // "host|status" keys when MaxOnePerHostStatus is on
	hostAny  map[string]bool // host keys when MaxOnePerHost is on
}

// ---- small helpers ---------------------------------------------------------------------------

// paramMineRegexMatch compiles a case-insensitive regex; an invalid expression never matches (the
// dialog validates, this is the safety net) and never silently matches everything.
func paramMineRegexMatch(pattern, s string) bool {
	re, err := regexp.Compile("(?i)" + pattern)
	if err != nil {
		return false
	}
	return re.MatchString(s)
}

func paramMineHeaderValue(f Flow, name string) string {
	for _, h := range f.Response.Headers {
		if strings.EqualFold(h.Name, name) {
			return h.Value
		}
	}
	return ""
}

// paramMineCacheable reports whether a response carries cache indicators — the `skip uncacheable`
// and `try cache poison` tests both hang off this.
func paramMineCacheable(f Flow) bool {
	for _, h := range f.Response.Headers {
		n := strings.ToLower(strings.TrimSpace(h.Name))
		v := strings.ToLower(h.Value)
		switch n {
		case "age", "x-cache", "cf-cache-status", "x-proxy-cache", "cdn-cache-control", "x-cache-status", "x-served-by":
			return true
		case "cache-control":
			if strings.Contains(v, "public") || strings.Contains(v, "max-age") || strings.Contains(v, "s-maxage") {
				return true
			}
		case "expires":
			return true
		}
	}
	return false
}

// paramMineSampleOf turns a Flow into the comparison sample. value is the probe value that was
// sent (used for the reflection test); header name comparison is case-insensitive.
func paramMineSampleOf(f Flow, value string) pmSample {
	names := make([]string, 0, len(f.Response.Headers))
	for _, h := range f.Response.Headers {
		names = append(names, strings.ToLower(strings.TrimSpace(h.Name)))
	}
	sort.Strings(names)
	hdrs := sha256.Sum256([]byte(strings.Join(names, ",")))
	body := f.Response.BodyText
	echoed := false
	if value != "" {
		echoed = strings.Contains(body, value)
		if !echoed {
			for _, h := range f.Response.Headers {
				if strings.Contains(h.Value, value) {
					echoed = true
					break
				}
			}
		}
	}
	return pmSample{
		status: f.Status, length: len(body), hash: paramMineBodyHash(f),
		headersHash: hex.EncodeToString(hdrs[:8]), contentType: paramMineHeaderValue(f, "Content-Type"),
		server: paramMineHeaderValue(f, "Server"), headerNames: strings.Join(names, ","),
		echoed: echoed, durationMs: f.DurationMs,
	}
}

// paramMineRawRequest renders the request the probe actually sent, as HTTP/1.1 text.
func paramMineRawRequest(req RepeaterRequest, hostHeader string) string {
	method := req.Method
	if method == "" {
		method = "GET"
	}
	path := req.Path
	if path == "" {
		path = "/"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%s %s HTTP/1.1\r\n", method, path)
	hasHost := false
	for _, h := range req.Headers {
		if strings.EqualFold(h.Name, "Host") {
			hasHost = true
		}
		fmt.Fprintf(&b, "%s: %s\r\n", h.Name, h.Value)
	}
	if !hasHost && hostHeader != "" {
		fmt.Fprintf(&b, "Host: %s\r\n", hostHeader)
	}
	b.WriteString("\r\n")
	b.WriteString(req.BodyText)
	return b.String()
}

// paramMineRawResponse renders a stored response flow as HTTP/1.1 text.
func paramMineRawResponse(f Flow) string {
	var b strings.Builder
	ver := f.HTTPVersion
	if ver == "" {
		ver = "HTTP/1.1"
	}
	fmt.Fprintf(&b, "%s %d\r\n", ver, f.Status)
	for _, h := range f.Response.Headers {
		fmt.Fprintf(&b, "%s: %s\r\n", h.Name, h.Value)
	}
	b.WriteString("\r\n")
	b.WriteString(f.Response.BodyText)
	return b.String()
}

func paramMineHostHeader(req RepeaterRequest) string {
	scheme := normalizeScheme(req.Scheme)
	port := req.Port
	if port == 0 {
		port = defaultPort(scheme)
	}
	if (scheme == "http" && port == 80) || (scheme == "https" && port == 443) {
		return req.Host
	}
	return req.Host + ":" + strconv.Itoa(port)
}

// ---- Attack config hooks ---------------------------------------------------------------------

// paramMinerCachebusterActive reports whether any cachebuster option is on.
func paramMinerCachebusterActive(c ParamMinerConfig) bool {
	return c.IncludeQueryParamCB || c.IncludeOriginCB || c.IncludePathCB || c.IncludeViaCB || c.MiscHeaderCB || strings.TrimSpace(c.CustomHeaderCB) != ""
}

// paramMineAddCachebusters adds the cachebusters the Attack config selects to every request of the
// run (baseline and probes alike, so the cache key stays comparable).
func paramMineAddCachebusters(req RepeaterRequest, cfg ParamMinerConfig) RepeaterRequest {
	req.Headers = append([]Header(nil), req.Headers...)
	cb := strings.TrimSpace(cfg.Canary)
	if cb == "" {
		cb = "dkmncanary"
	}
	if cfg.IncludeQueryParamCB {
		sep := "?"
		if strings.Contains(req.Path, "?") {
			sep = "&"
		}
		req.Path = req.Path + sep + "cb=" + cb
	}
	if cfg.IncludePathCB {
		p := req.Path
		if !strings.HasPrefix(p, "/") {
			p = "/" + p
		}
		req.Path = "/" + cb + p
	}
	add := func(name, value string) {
		for i := range req.Headers {
			if strings.EqualFold(req.Headers[i].Name, name) {
				req.Headers[i].Value = value
				return
			}
		}
		req.Headers = append(req.Headers, Header{Name: name, Value: value})
	}
	if cfg.IncludeOriginCB {
		add("Origin", "https://"+cb+".invalid")
	}
	if cfg.IncludeViaCB {
		add("Via", "1.1 "+cb)
	}
	if cfg.MiscHeaderCB {
		add("X-Cache-Buster", cb)
	}
	if name := strings.TrimSpace(cfg.CustomHeaderCB); name != "" {
		add(name, cb)
	}
	return req
}

// paramMineValue is the value sent for candidate seq: the canary (rotated every RotationInterval
// probes by RotationIncrement characters) plus a short random suffix, or the canary verbatim when
// "force canary" is on.
func paramMineValue(cfg ParamMinerConfig, seq int) string {
	canary := strings.TrimSpace(cfg.Canary)
	if canary == "" {
		canary = "dkmncanary"
	}
	if v := strings.TrimSpace(cfg.ForceCanary); v != "" {
		return v
	}
	rot := canary
	if cfg.RotationInterval > 0 && seq > 0 {
		step := (seq / cfg.RotationInterval) * cfg.RotationIncrement
		if step > 0 {
			rot = paramMineRotate(canary, step)
		}
	}
	return rot + "-" + paramMinerNonce()
}

func paramMineRotate(s string, by int) string {
	r := []rune(s)
	if len(r) == 0 {
		return s
	}
	by = by % len(r)
	if by < 0 {
		by += len(r)
	}
	return string(r[by:]) + string(r[:by])
}

// paramMineWantsTime reports whether the quantitative "time" key is selected.
func paramMineWantsTime(cfg ParamMinerConfig) bool {
	for _, k := range cfg.QuantitativeKeys {
		if strings.EqualFold(strings.TrimSpace(k), "time") {
			return true
		}
	}
	return false
}

// paramMineDiffer compares a probe sample against the baseline using the Attack config's diff
// options. The key* options are additive: they add the cache-key components (status, content type,
// Server, the response header-name set, whether the submitted name is echoed) to the comparison.
func paramMineDiffer(base, probe pmSample, cfg ParamMinerConfig, timingBase int64) bool {
	if cfg.ResponseBody && (probe.status != base.status || probe.length != base.length || probe.hash != base.hash) {
		return true
	}
	if cfg.ResponseHeaders && probe.headersHash != base.headersHash {
		return true
	}
	if cfg.RequestDiff && probe.echoed && !base.echoed {
		return true
	}
	if cfg.UseKey {
		if cfg.KeyStatus && probe.status != base.status {
			return true
		}
		if cfg.KeyContentType && probe.contentType != base.contentType {
			return true
		}
		if cfg.KeyServer && probe.server != base.server {
			return true
		}
		if cfg.KeyHeaderNames && probe.headerNames != base.headerNames {
			return true
		}
		if cfg.KeyInputName && probe.echoed && !base.echoed {
			return true
		}
	}
	if timingBase > 0 && cfg.QuantileFactor > 0 {
		// a probe is a timing hit when it is the quantile factor or more times the baseline median
		// and at least 50 ms slower (the floor keeps a fast LAN from producing noise hits)
		if float64(probe.durationMs) >= cfg.QuantileFactor*float64(timingBase) && probe.durationMs-timingBase >= 50 {
			return true
		}
	}
	return false
}

// ---- the run ---------------------------------------------------------------------------------

// paramMineBaseline sends BaselineSize copies of the unmodified request and keeps the majority
// sample, so one flaky response cannot become the yardstick for the whole run.
func (r *pmRun) baselineSamples() (pmSample, bool) {
	n := r.cfg.BaselineSize
	if n <= 0 {
		n = 1
	}
	samples := make([]pmSample, 0, n)
	var first Flow
	for i := 0; i < n; i++ {
		f := r.send(r.base, false)
		if f.Error != "" {
			if i == 0 {
				return pmSample{}, false
			}
			continue
		}
		if i == 0 {
			first = f
		}
		samples = append(samples, paramMineSampleOf(f, ""))
	}
	if len(samples) == 0 {
		return pmSample{}, false
	}
	// majority by (status, length, hash)
	type key struct {
		status, length int
		hash           string
	}
	counts := map[key]int{}
	for _, s := range samples {
		counts[key{s.status, s.length, s.hash}]++
	}
	best, bestN := samples[0], 0
	for _, s := range samples {
		if c := counts[key{s.status, s.length, s.hash}]; c > bestN {
			best, bestN = s, c
		}
	}
	r.baseFlow = first
	return best, true
}

// timingMedian samples the baseline duration QuantConfirmations times and returns the median.
func (r *pmRun) timingMedian() int64 {
	n := r.cfg.QuantConfirmations
	if n < 1 {
		n = 1
	}
	d := make([]int64, 0, n)
	for i := 0; i < n; i++ {
		f := r.send(r.base, false)
		if f.Error != "" {
			continue
		}
		d = append(d, f.DurationMs)
	}
	if len(d) == 0 {
		return 0
	}
	sort.Slice(d, func(i, j int) bool { return d[i] < d[j] })
	return d[len(d)/2]
}

// send writes one request through the Repeater path (upstream proxy rules, DNS map, SOCKS5, TLS
// settings all apply) and retries a failed send TunnelRetryCount times.
func (r *pmRun) send(req RepeaterRequest, persist bool) Flow {
	f := r.engine.sendRepeaterFlow(req, "param-miner", persist)
	for i := 0; f.Error != "" && i < r.cfg.TunnelRetryCount; i++ {
		wait := time.Duration(20*(i+1)) * time.Millisecond
		if wait > 250*time.Millisecond {
			wait = 250 * time.Millisecond
		}
		time.Sleep(wait)
		f = r.engine.sendRepeaterFlow(req, "param-miner", persist)
	}
	if f.Error != "" && r.cfg.AbortOnTunnelFailure {
		r.mu.Lock()
		r.aborted = true
		r.mu.Unlock()
	}
	return f
}

// probeOne runs one candidate: send it, compare it, confirm a difference and record the hit.
func (r *pmRun) probeOne(kind, name string) {
	if r.stopped() {
		return
	}
	r.mu.Lock()
	r.seq++
	seq := r.seq
	r.mu.Unlock()

	value := paramMineValue(r.cfg, seq)
	req := paramMinerProbeRequest(r.base, kind, name, value)
	if kind == "headers" {
		req = paramMineShapeHeader(req, name, value, r.cfg)
	}
	pf := r.send(req, true)
	if pf.Error != "" {
		return
	}
	// every persisted probe counts as tested, hit or not (the result card reports this number)
	r.mu.Lock()
	r.tested++
	r.mu.Unlock()
	got := paramMineSampleOf(pf, value)
	if !paramMineDiffer(r.baseline, got, r.cfg, r.timingBase) {
		paramMineAnnotate(r.store, pf.ID, paramMinerProbeNote(kind, name, false))
		return
	}
	// confirmations: Confirmations identical re-tests, each with a fresh value. Require consistent
	// evidence means every re-test must differ in the same direction as the first probe.
	confirmed := true
	for i := 0; i < r.cfg.Confirmations; i++ {
		again := r.send(paramMinerProbeRequest(r.base, kind, name, paramMineValue(r.cfg, seq+i+1)), false)
		if again.Error != "" {
			confirmed = false
			break
		}
		g2 := paramMineSampleOf(again, value)
		if !paramMineDiffer(r.baseline, g2, r.cfg, r.timingBase) {
			confirmed = false
			break
		}
		if r.cfg.RequireConsistent {
			d1Status := got.status != r.baseline.status
			d2Status := g2.status != r.baseline.status
			d1Len := got.length != r.baseline.length
			d2Len := g2.length != r.baseline.length
			if d1Status != d2Status || d1Len != d2Len {
				confirmed = false
				break
			}
		}
	}
	hit := ParamMineHit{
		Name: name, Kind: paramMinerKindWord(kind), Status: got.status, Length: got.length,
		BaselineLength: r.baseline.length, Confirmed: confirmed,
		Evidence:   paramMineEvidence(kind, name, r.baselineProbe(), paramMineProbeOf(got)),
		ProbeValue: value,
	}
	if confirmed {
		hit.ProbeFlowID = pf.ID
		paramMineAnnotate(r.store, pf.ID, paramMinerProbeNote(kind, name, true))
		// try cache poison (default on): report whether the changed response is cacheable
		if r.cfg.TryCachePoison {
			hit.Cacheable = paramMineCacheable(pf)
		}
		hit.BaselineRequest = paramMineRawRequest(r.base, paramMineHostHeader(r.base))
		hit.BaselineResponse = paramMineRawResponse(r.baseFlow)
		hit.ProbeRequest = paramMineRawRequest(req, paramMineHostHeader(r.base))
		hit.ProbeResponse = paramMineRawResponse(pf)
		if r.cfg.OnlyUniqueParams && paramMineNameSeenElsewhere(r.store, name, r.meta.URL) {
			hit.Confirmed = false
			hit.ProbeFlowID = 0
		}
	} else {
		paramMineAnnotate(r.store, pf.ID, paramMinerProbeNote(kind, name, false))
	}
	r.mu.Lock()
	r.hits = append(r.hits, hit)
	if hit.Confirmed {
		r.hostAny[r.meta.Host] = true
		r.hostHits[r.meta.Host+"|"+strconv.Itoa(hit.Status)] = true
	}
	r.mu.Unlock()
}

func (r *pmRun) stopped() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.aborted {
		return true
	}
	if r.cfg.MaxOnePerHost && r.hostAny[r.meta.Host] {
		return true
	}
	if r.cfg.MaxOnePerHostStatus && r.hostHits[r.meta.Host+"|"+strconv.Itoa(r.baseline.status)] {
		return true
	}
	return false
}

func (r *pmRun) baselineProbe() paramMineProbe {
	return paramMineProbe{status: r.baseline.status, length: r.baseline.length, hash: r.baseline.hash}
}

func paramMineProbeOf(s pmSample) paramMineProbe {
	return paramMineProbe{status: s.status, length: s.length, hash: s.hash, duration: s.durationMs}
}

// paramMineShapeHeader applies the Attack config's header-name casing options to a header probe.
func paramMineShapeHeader(req RepeaterRequest, name, value string, cfg ParamMinerConfig) RepeaterRequest {
	want := name
	if cfg.LowercaseHeaders {
		want = strings.ToLower(name)
	} else if cfg.HyphenatedPascal {
		want = paramMinePascalHeader(name)
	}
	// rename the header we just added/replaced (the last one carrying our value)
	for i := len(req.Headers) - 1; i >= 0; i-- {
		if req.Headers[i].Value == value {
			req.Headers[i].Name = want
			break
		}
	}
	return req
}

func paramMinePascalHeader(name string) string {
	parts := strings.Split(strings.ToLower(strings.TrimSpace(name)), "-")
	for i, p := range parts {
		if p == "" {
			continue
		}
		parts[i] = strings.ToUpper(p[:1]) + p[1:]
	}
	return strings.Join(parts, "-")
}

// ---- store lookups ---------------------------------------------------------------------------

// paramMineHostAlreadyFlagged explains why a host is skipped, or returns "".
func paramMineHostAlreadyFlagged(store *Store, host string, flaggedOnly, anyIssue bool) string {
	if store == nil || host == "" {
		return ""
	}
	issues, _, err := store.ListIssues(IssueFilter{})
	if err != nil {
		return ""
	}
	for _, is := range issues {
		if is.Family != "Param Miner" && !strings.HasPrefix(is.CheckID, "param-miner-") {
			continue
		}
		if !strings.EqualFold(is.Host, host) {
			continue
		}
		if flaggedOnly && !strings.EqualFold(strings.TrimSpace(is.Status), "Confirmed") {
			continue
		}
		if flaggedOnly {
			return "skip flagged hosts: " + host + " already has a confirmed Param Miner issue"
		}
		if anyIssue {
			return "skip vulnerable hosts: " + host + " already has a Param Miner issue"
		}
	}
	return ""
}

// paramMineNameSeenElsewhere reports whether this parameter name already has a Param Miner issue
// for a different URL (the "only report unique params" option).
func paramMineNameSeenElsewhere(store *Store, name, url string) bool {
	if store == nil || name == "" {
		return false
	}
	issues, _, err := store.ListIssues(IssueFilter{})
	if err != nil {
		return false
	}
	for _, is := range issues {
		if !strings.EqualFold(is.Parameter, name) {
			continue
		}
		if is.URL != url {
			return true
		}
	}
	return false
}

// ---- candidate sources -----------------------------------------------------------------------

// paramMinerCandidatesFor builds the candidate list for one kind from the Attack config's
// wordlist options: the embedded lists ("use basic wordlist"), names harvested from this project's
// traffic ("use bonus wordlist") and a custom file ("use custom wordlist").
func paramMinerCandidatesFor(kind string, cfg ParamMinerConfig, harvested map[string][]string, custom []string, base RepeaterRequest) []string {
	var raw []string
	if cfg.UseBasicWordlist {
		raw = append(raw, paramMinerCandidates(kind, nil)...)
	}
	if cfg.UseBonusWordlist {
		raw = append(raw, paramMinerCandidates(kind, harvested[kind])...)
	}
	if cfg.UseCustomWordlist {
		raw = append(raw, custom...)
	}
	present := paramMinePresentNames(base)
	out := []string{}
	seen := map[string]bool{}
	for _, name := range raw {
		name = strings.TrimSpace(name)
		if name == "" || len(name) > cfg.MaxParamLength {
			continue
		}
		k := strings.ToLower(name)
		if seen[k] {
			continue
		}
		if cfg.SkipBoringWords && present[k] {
			continue
		}
		seen[k] = true
		out = append(out, name)
	}
	return out
}

// paramMinePresentNames is the set of parameter / cookie / header names the base request already
// carries — "skip boring words" drops them from the candidate list.
func paramMinePresentNames(base RepeaterRequest) map[string]bool {
	out := map[string]bool{}
	if i := strings.Index(base.Path, "?"); i >= 0 {
		for _, kv := range strings.Split(base.Path[i+1:], "&") {
			if j := strings.Index(kv, "="); j > 0 {
				out[strings.ToLower(kv[:j])] = true
			} else if kv != "" {
				out[strings.ToLower(kv)] = true
			}
		}
	}
	for _, h := range base.Headers {
		out[strings.ToLower(h.Name)] = true
		if strings.EqualFold(h.Name, "Cookie") {
			for _, part := range strings.Split(h.Value, ";") {
				if j := strings.Index(part, "="); j > 0 {
					out[strings.ToLower(strings.TrimSpace(part[:j]))] = true
				}
			}
		}
	}
	for _, kv := range strings.Split(base.BodyText, "&") {
		if j := strings.Index(kv, "="); j > 0 {
			out[strings.ToLower(kv[:j])] = true
		}
	}
	return out
}

// paramMineRun is the engine both entry points share. Every probe is sent through
// ProxyEngine.sendRepeaterFlow and PERSISTED with source "param-miner" plus a note naming the
// candidate, so the whole run shows up in the Logger (Tool column "Param Miner") exactly like
// Repeater and Intruder traffic — Burp's "Extension generated" log rows.
func (a *App) paramMineRun(base RepeaterRequest, meta paramMineMeta, kinds string) (ParamMineResult, error) {
	store, engine, _, err := a.refs()
	if err != nil {
		return ParamMineResult{}, err
	}
	cfg := normalizeParamMinerConfig(engine.Settings().ParamMiner)
	want := paramMinerKinds(kinds)
	res := ParamMineResult{FlowID: meta.FlowID, URL: meta.URL, Kinds: want, Hits: []ParamMineHit{}}
	started := time.Now()
	skip := func(why string) (ParamMineResult, error) {
		res.Skipped = why
		res.DurationMs = time.Since(started).Milliseconds()
		return res, nil
	}

	// ---- which requests are probed at all (Attack config filters) ----
	if cfg.FilterHTTP && normalizeScheme(base.Scheme) != "http" {
		return skip("filter HTTP is on: https target skipped")
	}
	if f := strings.TrimSpace(cfg.Filter); f != "" && !paramMineRegexMatch(f, meta.URL) {
		return skip("filter " + f + " does not match the target URL")
	}
	if cfg.SkipVulnerableHosts || cfg.SkipFlaggedHosts {
		if why := paramMineHostAlreadyFlagged(store, meta.Host, cfg.SkipFlaggedHosts, cfg.SkipVulnerableHosts); why != "" {
			return skip(why)
		}
	}

	// ---- cachebusters go on every request of the run, baseline included ----
	if paramMinerCachebusterActive(cfg) {
		base = paramMineAddCachebusters(base, cfg)
	}

	run := &pmRun{
		store: store, engine: engine, cfg: cfg, base: base, meta: meta,
		hostHits: map[string]bool{}, hostAny: map[string]bool{},
	}

	// ---- baseline ----
	baseSample, ok := run.baselineSamples()
	if !ok {
		res.Error = run.baseFlow.Error
		if res.Error == "" {
			res.Error = "baseline request failed"
		}
		res.DurationMs = time.Since(started).Milliseconds()
		return res, nil
	}
	run.baseline = baseSample
	res.BaselineStatus, res.BaselineLength, res.BaselineHash = baseSample.status, baseSample.length, baseSample.hash

	// ---- baseline filters ----
	if f := strings.TrimSpace(cfg.MimeTypeFilter); f != "" && !paramMineRegexMatch(f, baseSample.contentType) {
		return skip("mimetype-filter " + f + " does not match the baseline Content-Type (" + baseSample.contentType + ")")
	}
	if f := strings.TrimSpace(cfg.RespFilter); f != "" && !paramMineRegexMatch(f, run.baseFlow.Response.BodyText) {
		return skip("resp-filter " + f + " does not match the baseline response body")
	}
	if cfg.SkipUncacheable && !paramMineCacheable(run.baseFlow) {
		return skip("skip uncacheable: the baseline response carries no cache indicators")
	}
	if paramMineWantsTime(cfg) {
		if med := run.timingMedian(); med > 0 {
			run.timingBase = med
			run.timingOn = true
		}
	}

	harvested := paramMinerHarvest(store)
	res.Harvested = len(harvested)
	var custom []string
	if cfg.UseCustomWordlist {
		words, cerr := paramMinerCustomWords(cfg.CustomWordlistPath)
		if cerr != nil {
			return skip("custom wordlist could not be read: " + cerr.Error())
		}
		custom = words
	}

	// ---- candidates, then the worker pool ----
	type job struct{ kind, name string }
	var jobs []job
	for _, kind := range want {
		if kind == "bodyparams" && !paramMineBodyProbeable(base) {
			continue
		}
		for _, name := range paramMinerCandidatesFor(kind, cfg, harvested, custom, base) {
			jobs = append(jobs, job{kind, name})
		}
	}
	workers := cfg.ThreadPoolSize
	if workers < 1 {
		workers = 1
	}
	if workers > len(jobs) && len(jobs) > 0 {
		workers = len(jobs)
	}
	if len(jobs) > 0 {
		ch := make(chan job)
		var wg sync.WaitGroup
		for w := 0; w < workers; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for j := range ch {
					run.probeOne(j.kind, j.name)
					if cfg.PerThreadThrottleMs > 0 {
						time.Sleep(time.Duration(cfg.PerThreadThrottleMs) * time.Millisecond)
					}
				}
			}()
		}
		for _, j := range jobs {
			ch <- j
		}
		close(ch)
		wg.Wait()
	}
	res.Tested = run.tested
	res.Hits = run.hits
	if res.Hits == nil {
		res.Hits = []ParamMineHit{}
	}
	sort.SliceStable(res.Hits, func(i, j int) bool {
		if res.Hits[i].Kind != res.Hits[j].Kind {
			return res.Hits[i].Kind < res.Hits[j].Kind
		}
		return strings.ToLower(res.Hits[i].Name) < strings.ToLower(res.Hits[j].Name)
	})

	paramMineRecordIssues(store, meta, &res, cfg)
	res.DurationMs = time.Since(started).Milliseconds()
	return res, nil
}
