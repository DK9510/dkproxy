package main

import (
	"encoding/base64"
	"fmt"
	"math/rand/v2"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const marker = "~"

type markerSpan struct{ start, end int }

func markerSpans(s string) []markerSpan {
	var out []markerSpan
	cur := 0
	for {
		rel := strings.Index(s[cur:], marker)
		if rel < 0 {
			break
		}
		a := cur + rel
		relB := strings.Index(s[a+len(marker):], marker)
		if relB < 0 {
			break
		}
		bStart := a + len(marker) + relB
		bEnd := bStart + len(marker)
		out = append(out, markerSpan{a, bEnd})
		cur = bEnd
	}
	return out
}

func positionsOf(req IntruderRequest) []PositionInfo {
	var out []PositionInfo
	push := func(location, s string) {
		for _, sp := range markerSpans(s) {
			inner := s[sp.start+len(marker) : sp.end-len(marker)]
			out = append(out, PositionInfo{Index: len(out), Location: location, Default: inner})
		}
	}
	push("path", req.Path)
	for i, h := range req.Headers {
		push(fmt.Sprintf("header:%d:%s", i, h.Name), h.Value)
	}
	push("body", req.BodyText)
	return out
}

func renderField(template string, repl []*string, cursor *int) string {
	spans := markerSpans(template)
	if len(spans) == 0 {
		return template
	}
	var b strings.Builder
	last := 0
	for _, sp := range spans {
		b.WriteString(template[last:sp.start])
		inner := template[sp.start+len(marker) : sp.end-len(marker)]
		idx := *cursor
		*cursor++
		if idx < len(repl) && repl[idx] != nil {
			b.WriteString(*repl[idx])
		} else {
			b.WriteString(inner)
		}
		last = sp.end
	}
	b.WriteString(template[last:])
	return b.String()
}

func renderIntruderRequest(req IntruderRequest, repl []*string) IntruderRequest {
	cursor := 0
	out := IntruderRequest{
		Scheme: req.Scheme, Host: req.Host, Port: req.Port, Method: req.Method,
		Path:     renderField(req.Path, repl, &cursor),
		Headers:  make([]Header, 0, len(req.Headers)),
		BodyText: renderField(req.BodyText, repl, &cursor),
		Protocol: req.Protocol,
	}
	for _, h := range req.Headers {
		out.Headers = append(out.Headers, Header{Name: h.Name, Value: renderField(h.Value, repl, &cursor)})
	}
	return out
}

func expandPayloadSet(spec PayloadSet) ([]string, error) {
	var vals []string
	switch strings.ToLower(strings.TrimSpace(spec.Type)) {
	case "", "list":
		vals = append(vals, spec.Values...)
	case "file":
		b, err := os.ReadFile(spec.Path)
		if err != nil {
			return nil, fmt.Errorf("read payload file %s: %w", spec.Path, err)
		}
		for _, line := range strings.Split(string(b), "\n") {
			line = strings.TrimRight(line, "\r")
			if line != "" {
				vals = append(vals, line)
			}
		}
	case "numbers":
		from, to, step, pad := spec.From, spec.To, spec.Step, spec.Pad
		if step == 0 {
			step = 1
		}
		if from == 0 && to == 0 && len(spec.Values) == 0 {
			from, to = 1, 10
		}
		if step > 0 {
			for v := from; v <= to; v += step {
				if pad > 0 {
					vals = append(vals, fmt.Sprintf("%0*d", pad, v))
				} else {
					vals = append(vals, fmt.Sprintf("%d", v))
				}
				if len(vals) > 200000 {
					return nil, fmt.Errorf("numbers payload too large (>200000)")
				}
			}
		} else {
			for v := from; v >= to; v += step {
				if pad > 0 {
					vals = append(vals, fmt.Sprintf("%0*d", pad, v))
				} else {
					vals = append(vals, fmt.Sprintf("%d", v))
				}
				if len(vals) > 200000 {
					return nil, fmt.Errorf("numbers payload too large (>200000)")
				}
			}
		}
	case "case_modification":
		return genCaseModification(spec)
	case "character_frobber":
		return genCharacterFrobber(spec)
	case "character_blocks":
		return genCharacterBlocks(spec)
	case "dates":
		return genDates(spec)
	case "brute_forcer":
		return genBruteForcer(spec)
	case "null_payloads":
		return genNullPayloads(spec)
	case "directory_file":
		return genDirectoryFile(spec)
	case "custom_iterator":
		return genCustomIterator(spec)
	case "character_substitution":
		return genCharacterSubstitution(spec)
	case "illegal_unicode":
		return genIllegalUnicode(spec)
	case "username_generator":
		return genUsername(spec)
	case "bit_flipper":
		return genBitFlipper(spec)
	case "recursive_grep":
		return genRecursiveGrep(spec)
	default:
		return nil, fmt.Errorf("unknown payload set type: %s", spec.Type)
	}
	return vals, nil
}

func urlEncodePayload(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func applyProcessing(value string, rules []ProcessingRule) (string, error) {
	for _, r := range rules {
		switch strings.ToLower(strings.TrimSpace(r.Kind)) {
		case "prefix":
			value = r.Value + value
		case "suffix":
			value = value + r.Value
		case "replace":
			value = strings.ReplaceAll(value, r.Find, r.Replace)
		case "regex_replace":
			re, err := regexp.Compile(r.Find)
			if err != nil {
				return "", fmt.Errorf("invalid regex in processing rule: %w", err)
			}
			value = re.ReplaceAllString(value, r.Replace)
		case "url_encode":
			value = urlEncodePayload(value)
		case "base64_encode":
			value = base64.StdEncoding.EncodeToString([]byte(value))
		case "upper":
			value = strings.ToUpper(value)
		case "lower":
			value = strings.ToLower(value)
		case "trim":
			value = strings.TrimSpace(value)
		default:
			return "", fmt.Errorf("unknown processing rule kind: %s", r.Kind)
		}
	}
	return value, nil
}

type intruderPlan struct {
	positions []PositionInfo
	items     []IntruderPlanItem
	expanded  [][]string
}

func planIntruder(req IntruderRequest, opts IntruderOptions) (*intruderPlan, error) {
	positions := positionsOf(req)
	if len(positions) == 0 {
		return nil, fmt.Errorf("no payload positions found: wrap payload positions with ~...~ in path, headers or body")
	}
	if len(opts.PayloadSets) == 0 {
		return nil, fmt.Errorf("at least one payload set is required")
	}
	npos := len(positions)
	expanded := make([][]string, 0, len(opts.PayloadSets))
	for _, spec := range opts.PayloadSets {
		vals, err := expandPayloadSet(spec)
		if err != nil {
			return nil, err
		}
		out := make([]string, 0, len(vals))
		for _, v := range vals {
			v2, err := applyProcessing(v, opts.Processing)
			if err != nil {
				return nil, err
			}
			out = append(out, v2)
		}
		if len(out) == 0 {
			return nil, fmt.Errorf("one or more payload sets are empty")
		}
		expanded = append(expanded, out)
	}
	setForPosition := func(p int) []string {
		if len(expanded) == 1 {
			return expanded[0]
		}
		return expanded[p%len(expanded)]
	}
	cap := opts.MaxRequests
	if cap <= 0 {
		cap = 10000
	}
	var items []IntruderPlanItem
	attack := strings.ToLower(strings.TrimSpace(opts.AttackType))
	if attack == "" {
		attack = "sniper"
	}
	canonical := attack
	switch attack {
	case "sniper":
		for p := 0; p < npos; p++ {
			for _, val := range setForPosition(p) {
				r := make([]*string, npos)
				v := val
				r[p] = &v
				items = append(items, IntruderPlanItem{AttackType: "sniper", Replacements: r})
				if len(items) > cap {
					return nil, fmt.Errorf("attack has more than max_requests (%d); raise the limit or use smaller sets", cap)
				}
			}
		}
	case "battering_ram", "batteringram", "battering ram":
		canonical = "battering_ram"
		for _, val := range expanded[0] {
			r := make([]*string, npos)
			v := val
			for p := 0; p < npos; p++ {
				r[p] = &v
			}
			items = append(items, IntruderPlanItem{AttackType: canonical, Replacements: r})
			if len(items) > cap {
				return nil, fmt.Errorf("attack has more than max_requests (%d)", cap)
			}
		}
	case "pitchfork":
		minLen := len(expanded[0])
		for _, s := range expanded[1:] {
			if len(s) < minLen {
				minLen = len(s)
			}
		}
		for i := 0; i < minLen; i++ {
			r := make([]*string, npos)
			for p := 0; p < npos; p++ {
				set := setForPosition(p)
				v := set[i%len(set)]
				vCopy := v
				r[p] = &vCopy
			}
			items = append(items, IntruderPlanItem{AttackType: "pitchfork", Replacements: r})
			if len(items) > cap {
				return nil, fmt.Errorf("attack has more than max_requests (%d)", cap)
			}
		}
	case "cluster_bomb", "clusterbomb", "cluster bomb":
		canonical = "cluster_bomb"
		cur := make([]*string, npos)
		var rec func(p int) error
		rec = func(p int) error {
			if len(items) >= cap {
				return fmt.Errorf("attack exceeded max_requests (%d)", cap)
			}
			if p == npos {
				cp := make([]*string, npos)
				for i := range cur {
					if cur[i] != nil {
						v := *cur[i]
						cp[i] = &v
					}
				}
				items = append(items, IntruderPlanItem{AttackType: canonical, Replacements: cp})
				return nil
			}
			set := setForPosition(p)
			for i := range set {
				v := set[i]
				cur[p] = &v
				if err := rec(p + 1); err != nil {
					return err
				}
			}
			cur[p] = nil
			return nil
		}
		if err := rec(0); err != nil {
			return nil, err
		}
	default:
		return nil, fmt.Errorf("unknown attack type: %s", opts.AttackType)
	}
	if len(items) > cap {
		return nil, fmt.Errorf("attack has %d requests, above max_requests (%d)", len(items), cap)
	}
	return &intruderPlan{positions: positions, items: items, expanded: expanded}, nil
}

// intruderRunState is the pause / resume / stop gate for one running Intruder attack. Workers
// block on wait() before sending new requests; in-flight requests finish normally. The state is
// kept in ProxyEngine.intruderRuns under the run key while RunIntruderWithKey is in flight.
type intruderRunState struct {
	mu             sync.Mutex
	cond           *sync.Cond
	paused         bool
	stopped        bool
	everPaused     bool
	reason         string
	pausedIndex    int
	pausedPayloads []string
	autoPaused     bool
}

func newIntruderRunState() *intruderRunState {
	r := &intruderRunState{pausedIndex: -1}
	r.cond = sync.NewCond(&r.mu)
	return r
}

// wait blocks while paused and reports whether the run may continue (false when stopped).
func (r *intruderRunState) wait() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for r.paused && !r.stopped {
		r.cond.Wait()
	}
	return !r.stopped
}

func (r *intruderRunState) setPaused(reason string, index int, payloads []string, auto bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.stopped || r.paused {
		return
	}
	r.paused = true
	r.everPaused = true
	r.reason = reason
	r.pausedIndex = index
	r.pausedPayloads = append([]string{}, payloads...)
	r.autoPaused = auto
	r.cond.Broadcast()
}

func (r *intruderRunState) setResumed() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.paused {
		return
	}
	r.paused = false
	r.reason = ""
	r.pausedIndex = -1
	r.pausedPayloads = nil
	r.autoPaused = false
	r.cond.Broadcast()
}

func (r *intruderRunState) setStopped() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.stopped = true
	r.paused = false
	r.cond.Broadcast()
}

func (r *intruderRunState) snapshot() IntruderRunStatus {
	r.mu.Lock()
	defer r.mu.Unlock()
	return IntruderRunStatus{
		Running: true, Paused: r.paused, Stopped: r.stopped, Reason: r.reason,
		PausedIndex: r.pausedIndex, PausedPayloads: append([]string{}, r.pausedPayloads...), AutoPaused: r.autoPaused,
	}
}

func (r *intruderRunState) wasPaused() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.everPaused
}

func (p *ProxyEngine) registerIntruderRun(key string) (*intruderRunState, string) {
	p.intruderRunsMu.Lock()
	defer p.intruderRunsMu.Unlock()
	if p.intruderRuns == nil {
		p.intruderRuns = map[string]*intruderRunState{}
	}
	if key == "" || p.intruderRuns[key] != nil {
		p.intruderNext++
		key = fmt.Sprintf("intruder-run-%d", p.intruderNext)
	}
	st := newIntruderRunState()
	p.intruderRuns[key] = st
	return st, key
}

func (p *ProxyEngine) unregisterIntruderRun(key string) {
	p.intruderRunsMu.Lock()
	delete(p.intruderRuns, key)
	p.intruderRunsMu.Unlock()
}

func (p *ProxyEngine) intruderRun(key string) *intruderRunState {
	p.intruderRunsMu.Lock()
	defer p.intruderRunsMu.Unlock()
	return p.intruderRuns[key]
}

// PauseIntruder pauses new requests for a running attack (in-flight requests finish).
func (p *ProxyEngine) PauseIntruder(key string) bool {
	st := p.intruderRun(key)
	if st == nil {
		return false
	}
	st.setPaused("Paused by user", -1, nil, false)
	return true
}

// ResumeIntruder releases a paused attack so waiting workers continue.
func (p *ProxyEngine) ResumeIntruder(key string) bool {
	st := p.intruderRun(key)
	if st == nil {
		return false
	}
	st.setResumed()
	return true
}

// StopIntruder stops a running or paused attack; workers that have not sent a request are skipped.
func (p *ProxyEngine) StopIntruder(key string) bool {
	st := p.intruderRun(key)
	if st == nil {
		return false
	}
	st.setStopped()
	return true
}

// IntruderRunStatus returns the current pause/stop state for a run key. Unknown/finished keys
// return a zero value (Running=false).
func (p *ProxyEngine) IntruderRunStatus(key string) IntruderRunStatus {
	st := p.intruderRun(key)
	if st == nil {
		return IntruderRunStatus{}
	}
	return st.snapshot()
}

func intruderPayloadsOf(item IntruderPlanItem) []string {
	out := make([]string, 0, len(item.Replacements))
	for _, rv := range item.Replacements {
		if rv == nil {
			out = append(out, "")
		} else {
			out = append(out, *rv)
		}
	}
	return out
}

// RunIntruder executes an Intruder attack synchronously without pause/stop control.
func (p *ProxyEngine) RunIntruder(attack IntruderAttack) IntruderResponse {
	return p.RunIntruderWithKey(attack, "")
}

// RunIntruderWithKey executes an Intruder attack synchronously. The Wails binding blocks until the
// run finishes, is stopped, or is resumed after a pause; the frontend polls IntruderRunStatus(key)
// while waiting and can call PauseIntruder / ResumeIntruder / StopIntruder from another binding.
// Auto-pause options: AutoPauseOnMatch pauses when a result has any GrepMatch; AutoPauseOnError
// pauses on a network error or HTTP >= 500. Requests already in flight finish; no new requests are
// sent while paused. Stopped runs return only completed results (Stopped=true, Completed=count).
func (p *ProxyEngine) runIntruderOnce(attack IntruderAttack, runKey string) IntruderResponse {
	opts := attack.Options
	resp := IntruderResponse{AttackType: opts.AttackType, Positions: positionsOf(attack.Request), Results: []IntruderResult{}}
	if proto, perr := normalizeHTTPProtocol(attack.Request.Protocol); perr != nil {
		resp.Error = perr.Error()
		return resp
	} else {
		attack.Request.Protocol = proto
	}
	planned, err := planIntruder(attack.Request, opts)
	if err != nil {
		resp.Error = err.Error()
		return resp
	}
	resp.Positions = planned.positions
	resp.AttackType = planned.items[0].AttackType
	resp.TotalRequests = len(planned.items)

	ctrl, actualKey := p.registerIntruderRun(runKey)
	defer p.unregisterIntruderRun(actualKey)

	// Resource pool (if selected) overrides concurrency/delay and may add random delay +
	// automatic throttling on selected status codes. The pool lives in the project DB.
	randomDelayMs := 0
	throttleCodes := map[int]bool{}
	if opts.ResourcePoolID > 0 && p.store != nil {
		if pool, perr := p.store.GetResourcePool(opts.ResourcePoolID); perr == nil && pool != nil {
			if pool.MaxConcurrent > 0 {
				opts.Concurrency = pool.MaxConcurrent
			}
			if pool.DelayMs >= 0 {
				opts.DelayMs = pool.DelayMs
			}
			randomDelayMs = pool.RandomDelayMs
			for _, part := range strings.Split(pool.ThrottleCodes, ",") {
				if n, cerr := strconv.Atoi(strings.TrimSpace(part)); cerr == nil && n > 0 {
					throttleCodes[n] = true
				}
			}
		}
	}

	// R58 — Burp-style grep options: case sensitivity, header exclusion, Grep – Payloads and
	// multiple Grep – Extract rules. Burp's default is case-insensitive.
	grepPrefix := ""
	if !opts.GrepCaseSensitive {
		grepPrefix = "(?i)"
	}
	compileGrep := func(pat string) *regexp.Regexp {
		pat = strings.TrimSpace(pat)
		if pat == "" {
			return nil
		}
		re, err := regexp.Compile(grepPrefix + pat)
		if err != nil && grepPrefix != "" {
			re, err = regexp.Compile(pat) // a pattern that rejects a leading flag group still works as written
		}
		if err != nil {
			return nil
		}
		return re
	}
	var grepMatch []*regexp.Regexp
	for _, pat := range opts.GrepMatch {
		if re := compileGrep(pat); re != nil {
			grepMatch = append(grepMatch, re)
		}
	}
	extractPatterns := make([]string, 0, len(opts.GrepExtractAll)+1)
	if len(opts.GrepExtractAll) > 0 {
		for _, p := range opts.GrepExtractAll {
			if s := strings.TrimSpace(p); s != "" {
				extractPatterns = append(extractPatterns, s)
			}
		}
	} else if s := strings.TrimSpace(opts.GrepExtract); s != "" {
		extractPatterns = append(extractPatterns, s)
	}
	var grepExtracts []*regexp.Regexp
	for _, pat := range extractPatterns {
		if re := compileGrep(pat); re != nil {
			grepExtracts = append(grepExtracts, re)
		}
	}
	// R78 B3: recursive grep — one set may be type recursive_grep; payloads matching its pattern
	// are collected from each response body during this round and fed to the next one by
	// RunIntruderWithKey.
	recPattern := ""
	for _, ps := range opts.PayloadSets {
		if strings.EqualFold(strings.TrimSpace(ps.Type), "recursive_grep") {
			recPattern = strings.TrimSpace(ps.Pattern)
			break
		}
	}
	var recMu sync.Mutex
	recFound := []string{}
	recSeen := map[string]bool{}
	if recPattern != "" {
		for _, ps := range opts.PayloadSets {
			for _, v := range ps.Seed {
				recSeen[v] = true
			}
			for _, v := range ps.Values {
				recSeen[v] = true
			}
		}
	}
	conc := opts.Concurrency
	if conc <= 0 {
		conc = 8
	}
	if conc > 64 {
		conc = 64
	}
	results := make([]IntruderResult, len(planned.items))
	var throttleBackoff atomic.Int64
	var wg sync.WaitGroup
	skip := func(item IntruderPlanItem, idx int) {
		results[idx] = IntruderResult{Index: idx, Payloads: intruderPayloadsOf(item), Stopped: true, Error: "stopped by user"}
	}
	// A fixed worker pool consumes planned requests in order via an unbuffered jobs channel.
	// With concurrency 1 requests are therefore sent strictly in plan order; paused workers block
	// before starting their next job, and stopped workers skip the remaining jobs quickly.
	jobs := make(chan int)
	worker := func() {
		defer wg.Done()
		for idx := range jobs {
			item := planned.items[idx]
			if !ctrl.wait() {
				skip(item, idx)
				continue
			}
			delay := opts.DelayMs
			if randomDelayMs > 0 {
				delay += rand.IntN(randomDelayMs + 1)
			}
			if backoff := int(throttleBackoff.Load()); backoff > 0 {
				delay += backoff
			}
			if delay > 0 {
				time.Sleep(time.Duration(delay) * time.Millisecond)
			}
			if !ctrl.wait() {
				skip(item, idx)
				continue
			}
			concrete := renderIntruderRequest(attack.Request, item.Replacements)
			rr := RepeaterRequest{
				Scheme: concrete.Scheme, Host: concrete.Host, Port: concrete.Port, Method: concrete.Method,
				Path: concrete.Path, Headers: concrete.Headers, BodyText: concrete.BodyText, FollowRedirects: opts.FollowRedirects,
				Protocol: concrete.Protocol,
			}
			attempts := 1 + opts.Retries
			if attempts < 1 {
				attempts = 1
			}
			if attempts > 10 {
				attempts = 10
			}
			var flow Flow
			for attempt := 0; attempt < attempts; attempt++ {
				flow = p.sendRepeaterFlow(rr, "intruder", opts.RecordFlows)
				if flow.Error == "" {
					break
				}
				if attempt < attempts-1 && opts.RetryDelayMs > 0 {
					time.Sleep(time.Duration(opts.RetryDelayMs) * time.Millisecond)
				}
			}
			if flow.Error == "" && throttleCodes[flow.Status] {
				throttleBackoff.Store(1000)
			}
			res := IntruderResult{Index: idx, Payloads: intruderPayloadsOf(item), Status: flow.Status, DurationMs: flow.DurationMs, Error: flow.Error, FlowID: flow.ID}
			// R78 B3: follow-redirection metadata comes from the flow, which knows the URL the
			// response actually came from after the redirect chain.
			if opts.FollowRedirects && flow.Redirected {
				res.FinalURL = flow.FinalURL
				res.Redirected = true
			}
			body := ""
			if flow.HasResponse {
				body = string(flow.Response.Bytes())
				res.BodyLen = len(flow.Response.Bytes())
			}
			if recPattern != "" && body != "" {
				recMu.Lock()
				recFound = append(recFound, extractRecursivePayloads(recPattern, body, recSeen)...)
				recMu.Unlock()
			}
			// Grep text = response headers + body by default; "Exclude response headers" greps the
			// body only (Burp's Grep – Match / Extract / Payloads option).
			grepText := body
			if !opts.GrepExcludeHeaders && flow.HasResponse {
				var hb strings.Builder
				for _, h := range flow.Response.Headers {
					hb.WriteString(h.Name)
					hb.WriteString(": ")
					hb.WriteString(h.Value)
					hb.WriteString("\r\n")
				}
				hb.WriteString("\r\n")
				hb.WriteString(body)
				grepText = hb.String()
			}
			for _, re := range grepMatch {
				if m := re.FindString(grepText); m != "" {
					res.GrepMatch = append(res.GrepMatch, m)
				}
			}
			for _, re := range grepExtracts {
				if cap := re.FindStringSubmatch(grepText); len(cap) > 1 {
					res.GrepExtract = append(res.GrepExtract, cap[1])
				} else if len(cap) == 1 {
					res.GrepExtract = append(res.GrepExtract, cap[0])
				}
			}
			if opts.GrepPayloads {
				seenPay := map[string]bool{}
				for _, pv := range res.Payloads {
					if pv == "" || seenPay[pv] {
						continue
					}
					if strings.Contains(grepText, pv) {
						seenPay[pv] = true
						res.GrepPayloads = append(res.GrepPayloads, pv)
					}
				}
			}
			if len([]rune(body)) > 2000 {
				res.BodyPreview = string([]rune(body)[:2000])
			} else {
				res.BodyPreview = body
			}
			results[idx] = res
			// Auto-pause after recording the trigger result. Other in-flight workers finish; new
			// requests wait at the pause gate until Resume or Stop.
			if opts.AutoPauseOnMatch && len(res.GrepMatch) > 0 {
				ctrl.setPaused(fmt.Sprintf("grep match at request #%d: %s", idx+1, res.GrepMatch[0]), idx, res.Payloads, true)
			} else if opts.AutoPauseOnError && (res.Error != "" || res.Status >= 500) {
				why := res.Error
				if why == "" {
					why = fmt.Sprintf("HTTP %d", res.Status)
				}
				ctrl.setPaused(fmt.Sprintf("error/5xx at request #%d: %s", idx+1, why), idx, res.Payloads, true)
			}
		}
	}
	for i := 0; i < conc; i++ {
		wg.Add(1)
		go worker()
	}
	for idx := range planned.items {
		jobs <- idx
	}
	close(jobs)
	wg.Wait()
	kept := make([]IntruderResult, 0, len(results))
	stopped := 0
	for _, r := range results {
		if r.Stopped {
			stopped++
			continue
		}
		kept = append(kept, r)
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].Index < kept[j].Index })
	resp.Results = kept
	resp.TotalRequests = len(planned.items)
	resp.Completed = len(kept)
	resp.Stopped = stopped > 0
	resp.Paused = ctrl.wasPaused()
	resp.RecursivePayloads = recFound
	return resp
}

// RunIntruderWithKey runs an Intruder attack. When one of its payload sets is recursive_grep, the
// attack runs in rounds: the seeds are sent first, payloads matching the pattern are extracted from
// the response bodies and become the next round's payloads, for up to the set's MaxDepth rounds
// (default 1, capped at 5). Every round shares the returned result list and totals.
func (p *ProxyEngine) RunIntruderWithKey(attack IntruderAttack, runKey string) IntruderResponse {
	idx := -1
	for i, ps := range attack.Options.PayloadSets {
		if strings.EqualFold(strings.TrimSpace(ps.Type), "recursive_grep") {
			idx = i
			break
		}
	}
	if idx < 0 {
		return p.runIntruderOnce(attack, runKey)
	}
	maxDepth := attack.Options.PayloadSets[idx].MaxDepth
	if maxDepth <= 0 {
		maxDepth = 1
	}
	if maxDepth > 5 {
		maxDepth = 5
	}
	merged := p.runIntruderOnce(attack, runKey)
	if merged.Error != "" {
		merged.RecursivePayloads = nil
		return merged
	}
	seen := map[string]bool{}
	for _, v := range attack.Options.PayloadSets[idx].Seed {
		seen[v] = true
	}
	for _, v := range attack.Options.PayloadSets[idx].Values {
		seen[v] = true
	}
	pending := merged.RecursivePayloads
	for round := 1; round <= maxDepth && len(pending) > 0 && !merged.Stopped; round++ {
		next := attack
		next.Options.PayloadSets = append([]PayloadSet(nil), attack.Options.PayloadSets...)
		ps := next.Options.PayloadSets[idx]
		ps.Seed = pending
		ps.Values = nil
		next.Options.PayloadSets[idx] = ps
		roundResp := p.runIntruderOnce(next, fmt.Sprintf("%s#r%d", runKey, round))
		if roundResp.Error != "" {
			merged.Error = roundResp.Error
			break
		}
		base := len(merged.Results)
		for i := range roundResp.Results {
			r := roundResp.Results[i]
			r.Index = base + i
			merged.Results = append(merged.Results, r)
		}
		merged.TotalRequests += roundResp.TotalRequests
		merged.Completed += roundResp.Completed
		merged.Stopped = merged.Stopped || roundResp.Stopped
		fresh := make([]string, 0, len(roundResp.RecursivePayloads))
		for _, v := range roundResp.RecursivePayloads {
			if !seen[v] {
				seen[v] = true
				fresh = append(fresh, v)
			}
		}
		pending = fresh
	}
	merged.RecursivePayloads = nil
	return merged
}
