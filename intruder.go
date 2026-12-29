package main

import (
	"crypto/md5"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"html"
	"math/rand/v2"
	"net"
	"net/url"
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

// R79 P48 — Burp's Intruder target options.
//
// intruderHostAuthority is the Host header value of the target: the host name, with :port only when
// the port is not the default for the scheme (http 80 / https 443) — what Burp writes when
// "Update Host header to match target" is ticked.
func intruderHostAuthority(scheme, host string, port int) string {
	host = strings.TrimSpace(strings.Trim(host, "[]"))
	scheme = normalizeScheme(scheme)
	if port == 0 {
		port = defaultPort(scheme)
	}
	if (scheme == "http" && port == 80) || (scheme == "https" && port == 443) {
		return host
	}
	return net.JoinHostPort(host, strconv.Itoa(port))
}

// intruderSNIHostValue reduces a Host header value to the name used for TLS SNI: the port and any
// IPv6 brackets are dropped. It returns "" when what is left is not a plausible hostname, so a
// malformed Host payload leaves the default SNI (the dial target) in place instead of failing the
// handshake with an invalid-SNI error.
func intruderSNIHostValue(hostHeader string) string {
	h := strings.TrimSpace(hostHeader)
	if h == "" {
		return ""
	}
	if strings.HasPrefix(h, "[") {
		// [2001:db8::1] or [2001:db8::1]:8443 — the brackets carry the port, the SNI is the bare IP
		end := strings.Index(h, "]")
		if end < 0 {
			return ""
		}
		inner := h[1:end]
		if rest := strings.TrimSpace(h[end+1:]); rest != "" && !strings.HasPrefix(rest, ":") {
			return ""
		}
		if ip := net.ParseIP(inner); ip != nil {
			return inner
		}
		return ""
	}
	if i := strings.LastIndex(h, ":"); i > 0 && strings.Count(h, ":") == 1 {
		h = h[:i]
	}
	h = strings.TrimSpace(h)
	if h == "" || strings.ContainsAny(h, " \t\r\n/\\:@?#") {
		return ""
	}
	return h
}

// applyIntruderHostOptions applies the two Intruder target options to one concrete (payload-filled)
// request and returns the TLS SNI override to send with it:
//
//	UpdateHostHeader — the Host header becomes the target authority (added when the request had none)
//	SNIHostHeader    — the TLS SNI / certificate hostname follows the request's Host header
//
// The dial target (concrete.Host/Port) is never changed by either option.
func applyIntruderHostOptions(concrete *IntruderRequest, opts IntruderOptions) string {
	if opts.UpdateHostHeader {
		authority := intruderHostAuthority(concrete.Scheme, concrete.Host, concrete.Port)
		found := false
		for i := range concrete.Headers {
			if strings.EqualFold(strings.TrimSpace(concrete.Headers[i].Name), "Host") {
				concrete.Headers[i].Value = authority
				found = true
			}
		}
		if !found {
			concrete.Headers = append([]Header{{Name: "Host", Value: authority}}, concrete.Headers...)
		}
	}
	if !opts.SNIHostHeader {
		return ""
	}
	return intruderSNIHostValue(headerValue(concrete.Headers, "Host"))
}
func expandPayloadSet(spec PayloadSet) ([]string, error) {
	var vals []string
	switch strings.ToLower(strings.TrimSpace(spec.Type)) {
	case "", "list":
		vals = append(vals, spec.Values...)
	case "file":
		// R79 P67: the same "~" expansion the file browser and the preview use, so a path typed by
		// hand works exactly like one picked in the Browse dialog.
		b, err := os.ReadFile(expandHomePath(spec.Path))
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

// processingRuleEnabled reports whether a rule is on: rules saved before R79 P14 carry no flag.
func processingRuleEnabled(r ProcessingRule) bool { return r.Enabled == nil || *r.Enabled }

// modifyCasePayload mirrors the case-modification payload type's modes.
func modifyCasePayload(value, mode string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "", "upper":
		return strings.ToUpper(value), nil
	case "lower":
		return strings.ToLower(value), nil
	case "capitalize", "title":
		return titleCaseWords(value), nil
	case "invert", "swap":
		return invertCase(value), nil
	}
	return "", fmt.Errorf("unknown modify-case mode: %s", mode)
}

// encodePayloadScheme / decodePayloadScheme cover Burp's Encode/Decode schemes: URL, HTML, Base64,
// ASCII hex (Burp's extra "construct string" platform variants are not implemented).
func encodePayloadScheme(value, scheme string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(scheme)) {
	case "", "url":
		return urlEncodePayload(value), nil
	case "html":
		var b strings.Builder
		for _, r := range value {
			switch r {
			case '&':
				b.WriteString("&amp;")
			case '<':
				b.WriteString("&lt;")
			case '>':
				b.WriteString("&gt;")
			case '"':
				b.WriteString("&quot;")
			case '\'':
				b.WriteString("&#39;")
			default:
				if r > 127 {
					fmt.Fprintf(&b, "&#%d;", r)
				} else {
					b.WriteRune(r)
				}
			}
		}
		return b.String(), nil
	case "base64":
		return base64.StdEncoding.EncodeToString([]byte(value)), nil
	case "asciihex", "hex":
		return hex.EncodeToString([]byte(value)), nil
	}
	return "", fmt.Errorf("unknown encode scheme: %s", scheme)
}

func decodePayloadScheme(value, scheme string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(scheme)) {
	case "", "url":
		if out, err := url.QueryUnescape(value); err == nil {
			return out, nil
		}
		out, err := url.PathUnescape(value)
		if err != nil {
			return "", fmt.Errorf("URL-decode failed: %w", err)
		}
		return out, nil
	case "html":
		return html.UnescapeString(value), nil
	case "base64":
		s := strings.TrimSpace(value)
		if out, err := base64.StdEncoding.DecodeString(s); err == nil {
			return string(out), nil
		}
		if out, err := base64.RawStdEncoding.DecodeString(strings.TrimRight(s, "=")); err == nil {
			return string(out), nil
		}
		out, err := base64.URLEncoding.DecodeString(s)
		if err != nil {
			return "", fmt.Errorf("Base64-decode failed: %w", err)
		}
		return string(out), nil
	case "asciihex", "hex":
		out, err := hex.DecodeString(strings.TrimSpace(value))
		if err != nil {
			return "", fmt.Errorf("ASCII-hex decode failed: %w", err)
		}
		return string(out), nil
	}
	return "", fmt.Errorf("unknown decode scheme: %s", scheme)
}

func hashPayload(value, algorithm string) (string, error) {
	b := []byte(value)
	switch strings.ToLower(strings.TrimSpace(algorithm)) {
	case "", "sha1", "sha-1":
		sum := sha1.Sum(b)
		return hex.EncodeToString(sum[:]), nil
	case "sha256", "sha-256":
		sum := sha256.Sum256(b)
		return hex.EncodeToString(sum[:]), nil
	case "sha512", "sha-512":
		sum := sha512.Sum512(b)
		return hex.EncodeToString(sum[:]), nil
	case "md5":
		sum := md5.Sum(b)
		return hex.EncodeToString(sum[:]), nil
	}
	return "", fmt.Errorf("unknown hash algorithm: %s", algorithm)
}

// substringForward: start offset (0-indexed) and length; length <= 0 means "to the end".
func substringForward(value string, start, length int) string {
	if start < 0 {
		start = 0
	}
	if start >= len(value) {
		return ""
	}
	out := value[start:]
	if length > 0 && length < len(out) {
		out = out[:length]
	}
	return out
}

// substringReverse: end offset counted back from the end, length counted backwards from there —
// Burp's "Reverse substring".
func substringReverse(value string, endOffset, length int) string {
	end := len(value) - endOffset
	if end > len(value) {
		end = len(value)
	}
	if end < 0 {
		end = 0
	}
	start := end - length
	if length <= 0 || start < 0 {
		start = 0
	}
	return value[start:end]
}

// applyProcessing runs the payload processing rules in order over one payload. raw is the payload
// value before any rule (Burp's "Add raw payload"); the bool result is true when a
// "Skip if matches regex" rule dropped the payload from the attack.
func applyProcessing(raw string, rules []ProcessingRule) (string, bool, error) {
	value := raw
	for _, r := range rules {
		if !processingRuleEnabled(r) {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(r.Kind)) {
		case "prefix", "add_prefix":
			value = r.Value + value
		case "suffix", "add_suffix":
			value = value + r.Value
		case "replace", "match_replace", "regex_replace":
			re, err := regexp.Compile(r.Find)
			if err != nil {
				return "", false, fmt.Errorf("invalid regex in processing rule: %w", err)
			}
			value = re.ReplaceAllString(value, r.Replace)
		case "substring":
			value = substringForward(value, r.Start, r.Length)
		case "reverse_substring":
			value = substringReverse(value, r.Start, r.Length)
		case "modify_case", "upper", "lower":
			mode := r.Mode
			if mode == "" {
				mode = strings.ToLower(strings.TrimSpace(r.Kind)) // legacy upper / lower rules
			}
			out, err := modifyCasePayload(value, mode)
			if err != nil {
				return "", false, err
			}
			value = out
		case "encode", "url_encode", "base64_encode":
			scheme := r.Scheme
			if scheme == "" {
				switch strings.ToLower(strings.TrimSpace(r.Kind)) {
				case "url_encode":
					scheme = "url"
				case "base64_encode":
					scheme = "base64"
				}
			}
			out, err := encodePayloadScheme(value, scheme)
			if err != nil {
				return "", false, err
			}
			value = out
		case "decode":
			out, err := decodePayloadScheme(value, r.Scheme)
			if err != nil {
				return "", false, err
			}
			value = out
		case "hash":
			out, err := hashPayload(value, r.Algorithm)
			if err != nil {
				return "", false, err
			}
			value = out
		case "add_raw":
			if strings.EqualFold(strings.TrimSpace(r.Mode), "before") {
				value = raw + value
			} else {
				value = value + raw
			}
		case "skip_regex", "skip_if_matches", "skip":
			re, err := regexp.Compile(r.Find)
			if err != nil {
				return "", false, fmt.Errorf("invalid regex in skip rule: %w", err)
			}
			if re.MatchString(value) {
				return "", true, nil
			}
		case "trim":
			value = strings.TrimSpace(value)
		default:
			return "", false, fmt.Errorf("unknown processing rule kind: %s", r.Kind)
		}
	}
	return value, false, nil
}

type intruderPlan struct {
	positions []PositionInfo
	items     []IntruderPlanItem
	expanded  [][]string
}

// runPayloadSets turns the plan's expanded payload lists (post-processing, post-skip) into the
// per-set record stored with a run (R79 P15).
func runPayloadSets(opts IntruderOptions, expanded [][]string) []IntruderRunSets {
	out := make([]IntruderRunSets, 0, len(expanded))
	for i, vals := range expanded {
		typ := "list"
		if i < len(opts.PayloadSets) {
			if t := strings.TrimSpace(opts.PayloadSets[i].Type); t != "" {
				typ = t
			}
		}
		out = append(out, IntruderRunSets{Type: typ, Values: append([]string{}, vals...)})
	}
	return out
}

// mergeRunPayloadSets unions the values of each set index, keeping first-seen order (recursive_grep
// runs several rounds whose payloads all belong to the same run).
func mergeRunPayloadSets(base, extra []IntruderRunSets) []IntruderRunSets {
	if len(extra) == 0 {
		return base
	}
	out := append([]IntruderRunSets{}, base...)
	for i, e := range extra {
		for len(out) <= i {
			out = append(out, IntruderRunSets{Type: e.Type})
		}
		if out[i].Type == "" {
			out[i].Type = e.Type
		}
		have := make(map[string]bool, len(out[i].Values))
		for _, v := range out[i].Values {
			have[v] = true
		}
		for _, v := range e.Values {
			if !have[v] {
				have[v] = true
				out[i].Values = append(out[i].Values, v)
			}
		}
	}
	return out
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
			v2, skip, err := applyProcessing(v, opts.Processing)
			if err != nil {
				return nil, err
			}
			if skip {
				continue // R79 P14 — a "Skip if matches regex" rule dropped this payload
			}
			// R79 P13 — Burp's "Payload encoding": URL-encode the listed characters in the final
			// payload (after the processing rules), e.g. to keep a "/" or "&" inside a single value.
			if opts.UrlEncode {
				v2 = urlEncodeChars(v2, opts.UrlEncodeChars)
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
	// R79 P20 — default cap raised to 2,000,000 requests (was 10,000) so large payload sets run
	// without the "attack has more than max_requests" error; the attack's own Max requests field
	// still wins when it is set.
	cap := opts.MaxRequests
	if cap <= 0 {
		cap = 2000000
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
	// R79 P49 — Burp's baseline request: the template itself is sent first, exactly as written
	// (markers included, no payload), so every payload request has a response to compare with.
	// It is plan index 0 and does not count against MaxRequests (that cap is on payload items).
	items = append([]IntruderPlanItem{{AttackType: canonical, Baseline: true}}, items...)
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
	// R79 P13 — results collected so far, so the attack window can show rows and the resource pool can
	// be edited while the run is still in flight (Burp's live results table).
	liveResults []IntruderResult
	// R79 P20 — progress counters: plan size and finished requests (results + stopped/skipped rows).
	total int
	done  int
}

// setTotal records the plan size so progress can be reported as a percentage.
func (r *intruderRunState) setTotal(n int) {
	r.mu.Lock()
	r.total = n
	r.mu.Unlock()
}

// setLiveResult stores one finished result for the in-flight view.
func (r *intruderRunState) setLiveResult(idx int, res IntruderResult) {
	r.mu.Lock()
	if r.liveResults == nil {
		r.liveResults = make([]IntruderResult, 0, 64)
	}
	r.liveResults = append(r.liveResults, res)
	r.done++
	r.mu.Unlock()
}

// addDone counts a request that finished without a live result (a row skipped after Stop).
func (r *intruderRunState) addDone(n int) {
	r.mu.Lock()
	r.done += n
	r.mu.Unlock()
}

// liveResultsCopy returns the results finished so far, in plan order.
func (r *intruderRunState) liveResultsCopy() []IntruderResult {
	r.mu.Lock()
	out := append([]IntruderResult(nil), r.liveResults...)
	r.mu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].Index < out[j].Index })
	return out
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
	pct := 0
	if r.total > 0 {
		pct = r.done * 100 / r.total
		if pct > 100 {
			pct = 100
		}
	}
	return IntruderRunStatus{
		Running: true, Paused: r.paused, Stopped: r.stopped, Reason: r.reason,
		PausedIndex: r.pausedIndex, PausedPayloads: append([]string{}, r.pausedPayloads...), AutoPaused: r.autoPaused,
		Total: r.total, Completed: r.done, Percent: pct,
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

// IntruderLiveResults returns the results an attack has produced so far (R79 P13) so the attack
// window shows rows while the run is still going.
func (p *ProxyEngine) IntruderLiveResults(key string) []IntruderResult {
	st := p.intruderRun(key)
	if st == nil {
		return []IntruderResult{}
	}
	return st.liveResultsCopy()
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

// baselineIntruderRequest is the template exactly as written — markers and all — for the
// baseline request of an attack (R79 P49). renderIntruderRequest is what substitutes payloads;
// the baseline is never rendered.
func baselineIntruderRequest(req IntruderRequest) IntruderRequest {
	out := req
	out.Headers = append([]Header(nil), req.Headers...)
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
	// R79 P15 — the payload sets this run actually uses, kept with the response so the results table
	// can show its own payloads instead of whatever the config holds now.
	resp.PayloadSets = runPayloadSets(opts, planned.expanded)

	ctrl, actualKey := p.registerIntruderRun(runKey)
	defer p.unregisterIntruderRun(actualKey)
	ctrl.setTotal(len(planned.items))

	// Resource pool (if selected) overrides concurrency/delay and may add random delay +
	// automatic throttling on selected status codes. The pool lives in the project DB.
	randomDelayMs := 0
	throttleCodes := map[int]bool{}
	delayIncrementMs := 1000
	if opts.ResourcePoolID > 0 && p.store != nil {
		if pool, perr := p.store.GetResourcePool(opts.ResourcePoolID); perr == nil && pool != nil {
			if pool.MaxConcurrent > 0 {
				opts.Concurrency = pool.MaxConcurrent
			}
			if pool.DelayMs >= 0 {
				opts.DelayMs = pool.DelayMs
			}
			randomDelayMs = pool.RandomDelayMs
			if pool.DelayIncrementMs > 0 {
				delayIncrementMs = pool.DelayIncrementMs
			}
			for _, part := range strings.Split(pool.ThrottleCodes, ",") {
				if n, cerr := strconv.Atoi(strings.TrimSpace(part)); cerr == nil && n > 0 {
					throttleCodes[n] = true
				}
			}
		}
	}
	// R79 P13 — the pool is editable while the attack runs: concurrency, delays, the back-off
	// increment and the throttle list are read from this live state on every request, so a change in
	// the results window takes effect for the next request instead of the next attack.
	live := newIntruderLivePool(opts.Concurrency, opts.DelayMs, randomDelayMs, delayIncrementMs, joinThrottleCodes(throttleCodes))
	p.registerIntruderLive(actualKey, live)
	defer p.unregisterIntruderLive(actualKey)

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
	// R79 P30 — Grep – Extract items: Burp's "Define extract grep item" list (start after / end
	// delimiter, or a regex group). Saved attacks that predate the items carry plain regex strings;
	// extractRulesFromOptions folds those in, so old configs extract exactly as before.
	extractRules := extractRulesFromOptions(opts)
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
	results := make([]IntruderResult, len(planned.items))
	var throttleBackoff atomic.Int64
	var wg sync.WaitGroup
	skip := func(item IntruderPlanItem, idx int) {
		results[idx] = IntruderResult{Index: idx, Payloads: intruderPayloadsOf(item), Baseline: item.Baseline, Stopped: true, Error: "stopped by user"}
		ctrl.addDone(1)
	}
	// R79 P13 — workers pull the next plan index atomically instead of reading a fixed jobs channel,
	// so the worker count can follow the live concurrency: `nextJob` is the index the next worker
	// takes, extra workers are spawned when the pool's concurrency is raised, and a worker that finds
	// itself above the live limit waits (it does not exit, so raising it again resumes the work).
	// With concurrency 1 requests are still sent strictly in plan order; paused workers block before
	// starting their next job and stopped workers skip the remaining jobs quickly.
	var nextJob atomic.Int64
	var spawned atomic.Int64
	done := make(chan struct{})
	worker := func(wnum int) {
		defer wg.Done()
		for {
			for wnum >= int(live.conc.Load()) {
				select {
				case <-done:
					return
				case <-time.After(10 * time.Millisecond):
				}
			}
			idx := int(nextJob.Add(1) - 1)
			if idx >= len(planned.items) {
				return
			}
			item := planned.items[idx]
			if !ctrl.wait() {
				skip(item, idx)
				continue
			}
			delay := int(live.delayMs.Load())
			if rm := int(live.randomMs.Load()); rm > 0 {
				delay += rand.IntN(rm + 1)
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
			var concrete IntruderRequest
			if item.Baseline {
				concrete = baselineIntruderRequest(attack.Request)
			} else {
				concrete = renderIntruderRequest(attack.Request, item.Replacements)
			}
			// R79 P48 — "Update Host header to match target" / "Set the SNI to the Host header".
			sniOverride := applyIntruderHostOptions(&concrete, opts)
			rr := RepeaterRequest{
				Scheme: concrete.Scheme, Host: concrete.Host, Port: concrete.Port, Method: concrete.Method,
				Path: concrete.Path, Headers: concrete.Headers, BodyText: concrete.BodyText, FollowRedirects: opts.FollowRedirects,
				Protocol: concrete.Protocol, SNI: sniOverride,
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
			if flow.Error == "" && live.throttled(flow.Status) {
				throttleBackoff.Store(live.incrementMs.Load())
			}
			res := IntruderResult{Index: idx, Payloads: intruderPayloadsOf(item), Baseline: item.Baseline, Status: flow.Status, DurationMs: flow.DurationMs, Error: flow.Error, FlowID: flow.ID,
				StartedAt: flow.StartedAt, ResponseReceivedMs: flow.ResponseReceivedMs, ResponseCompletedMs: flow.ResponseCompletedMs, TimedOut: flow.TimedOut}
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
			for _, rule := range extractRules {
				if v, ok := extractItemValue(rule, grepText, body); ok {
					res.GrepExtract = append(res.GrepExtract, v)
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
			ctrl.setLiveResult(idx, res)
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
	spawn := func(n int) {
		for int(spawned.Load()) < n {
			wnum := int(spawned.Add(1) - 1)
			wg.Add(1)
			go worker(wnum)
		}
	}
	spawn(clampIntruderConcurrency(int(live.conc.Load())))
	// Supervisor: raise the worker count when the live concurrency goes up, and close `done` once
	// every plan index has been handed out so waiting workers can exit.
	superStop := make(chan struct{})
	go func() {
		t := time.NewTicker(15 * time.Millisecond)
		defer t.Stop()
		for {
			select {
			case <-superStop:
				return
			case <-t.C:
				spawn(clampIntruderConcurrency(int(live.conc.Load())))
				if nextJob.Load() >= int64(len(planned.items)) {
					close(done)
					return
				}
			}
		}
	}()
	wg.Wait()
	close(superStop)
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
		for i := range roundResp.Results {
			r := roundResp.Results[i]
			if r.Baseline {
				// R79 P49 — the baseline belongs to the attack, not to every recursive round.
				continue
			}
			r.Index = len(merged.Results)
			merged.Results = append(merged.Results, r)
		}
		// R79 P49 — a later round's plan carries its own baseline item but no baseline result is
		// appended for it, so the round adds one request less than its plan size.
		merged.TotalRequests += roundResp.TotalRequests - 1
		merged.Completed += roundResp.Completed
		merged.Stopped = merged.Stopped || roundResp.Stopped
		merged.PayloadSets = mergeRunPayloadSets(merged.PayloadSets, roundResp.PayloadSets) // R79 P15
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
