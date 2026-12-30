package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// R79 P30 — Burp's "Define extract grep item" dialog (Intruder → Settings → Grep – Extract).
//
// A Grep – Extract item grabs one value out of each response. Burp offers two definitions and this
// file implements both:
//
//	kind "start_end": StartAfter is the text right before the value, EndDelimiter the text right after
//	                  it (the dialog's "Define start and end" box).
//	kind "regex":     Regex is a Go RE2 pattern; capture group 1 is the value (group 0 when the
//	                  pattern has no group). CaseSensitive drops the (?i) prefix.
//
// Both kinds are filled from one text selection in the fetched response (SuggestGrepExtract): the
// shortest unique anchor before and after the selection becomes StartAfter/EndDelimiter, and the same
// anchors become the regex — the dialog shows both, the user picks which one to keep.

// GrepExtractItem is one configured Grep – Extract rule.
type GrepExtractItem struct {
	Kind           string `json:"kind"` // "start_end" | "regex"
	StartAfter     string `json:"startAfter,omitempty"`
	EndDelimiter   string `json:"endDelimiter,omitempty"`
	Regex          string `json:"regex,omitempty"`
	CaseSensitive  bool   `json:"caseSensitive,omitempty"`
	ExcludeHeaders bool   `json:"excludeHeaders,omitempty"` // scan the body only
	Label          string `json:"label,omitempty"`          // "Extract 1" style name in the list
}

// GrepExtractSuggestion is what a text selection in the response panel yields: both the start/end
// anchors and the equivalent regex, plus the value the start/end rule actually extracts from that
// response (Extracted == the selection when the suggestion is sound).
type GrepExtractSuggestion struct {
	StartAfter   string `json:"startAfter"`
	EndDelimiter string `json:"endDelimiter"`
	Regex        string `json:"regex"`
	Extracted    string `json:"extracted"`
	Offset       int    `json:"offset"`
	Length       int    `json:"length"`
}

// IntruderProbeResponse is the live response the dialog shows ("Refetch response").
type IntruderProbeResponse struct {
	Raw        string   `json:"raw"` // status line + headers + blank line + body, in reading order
	StatusLine string   `json:"statusLine"`
	Status     int      `json:"status"`
	Headers    []Header `json:"headers"`
	Body       string   `json:"body"`
	DurationMs int      `json:"durationMs"`
	Error      string   `json:"error,omitempty"`
}

// extractBetween returns the text between startAfter and endDelimiter. An empty startAfter starts at
// the beginning of text, an empty endDelimiter runs to the end. A start or end that is not present
// yields no value (Burp shows nothing rather than a garbage capture).
func extractBetween(text, startAfter, endDelimiter string) (string, bool) {
	from := 0
	if startAfter != "" {
		i := strings.Index(text, startAfter)
		if i < 0 {
			return "", false
		}
		from = i + len(startAfter)
	}
	if from > len(text) {
		return "", false
	}
	if endDelimiter == "" {
		return text[from:], true
	}
	j := strings.Index(text[from:], endDelimiter)
	if j < 0 {
		return "", false
	}
	return text[from : from+j], true
}

// compileExtractRegex compiles a regex item: case-insensitive with multi-line "." by default (Burp's
// default is case-insensitive), or case sensitive with the flag set. A pattern that rejects the
// leading flag group still works as written.
func compileExtractRegex(item GrepExtractItem) (*regexp.Regexp, error) {
	// Only the emptiness test trims: a pattern may legitimately start or end with a newline (the
	// dialog derives "(?s)<start>(.+?)\n" when the end delimiter is a line break), and trimming it
	// would make "(.+?)" stop at the first character. R79 P56.
	pat := normalizeGrepNewlines(item.Regex)
	if strings.TrimSpace(pat) == "" {
		return nil, errors.New("empty regex")
	}
	prefix := "(?is)"
	if item.CaseSensitive {
		prefix = "(?s)"
	}
	re, err := regexp.Compile(prefix + pat)
	if err != nil {
		if re2, err2 := regexp.Compile(pat); err2 == nil {
			return re2, nil
		}
		return nil, err
	}
	return re, nil
}

// isRegexItem reports whether an item is matched with a regex (rather than start/end anchors).
func isRegexItem(it GrepExtractItem) bool {
	if strings.EqualFold(strings.TrimSpace(it.Kind), "start_end") {
		return false
	}
	return strings.TrimSpace(it.Regex) != ""
}

// normalizeGrepNewlines removes CR from CRLF so extraction does not care which line ending a text
// carries. R79 P56: the dialog's response panel is a textarea (it always reads back LF), so the
// anchors a selection produces are LF-based, while the attack builds its grep text from the response
// headers joined with CRLF — a start anchor or regex spanning a line break matched in the dialog's
// preview and extracted nothing during the run.
func normalizeGrepNewlines(s string) string {
	if !strings.Contains(s, "\r\n") {
		return s
	}
	return strings.ReplaceAll(s, "\r\n", "\n")
}

// extractItemValue applies one Grep – Extract item to the response text (headers+body or body only).
func extractItemValue(item GrepExtractItem, grepText, body string) (string, bool) {
	text := grepText
	if item.ExcludeHeaders {
		text = body
	}
	text = normalizeGrepNewlines(text)
	if strings.EqualFold(item.Kind, "start_end") {
		if item.StartAfter == "" && item.EndDelimiter == "" {
			return "", false
		}
		return extractBetween(text, normalizeGrepNewlines(item.StartAfter), normalizeGrepNewlines(item.EndDelimiter))
	}
	re, err := compileExtractRegex(item)
	if err != nil {
		return "", false
	}
	m := re.FindStringSubmatch(text)
	if len(m) == 0 {
		return "", false
	}
	if len(m) > 1 {
		return m[1], true
	}
	return m[0], true
}

// extractRulesFromOptions returns the Grep – Extract items a run should apply. Items win; saved
// attacks written before P30 carry plain regex strings (GrepExtractAll / GrepExtract) and keep
// working as regex items.
func extractRulesFromOptions(opts IntruderOptions) []GrepExtractItem {
	items := make([]GrepExtractItem, 0, len(opts.GrepExtractItems)+len(opts.GrepExtractAll)+1)
	for _, it := range opts.GrepExtractItems {
		switch strings.ToLower(strings.TrimSpace(it.Kind)) {
		case "", "regex":
			if strings.TrimSpace(it.Regex) == "" {
				continue
			}
			it.Kind = "regex"
		case "start_end":
			if it.StartAfter == "" && it.EndDelimiter == "" {
				continue
			}
			it.Kind = "start_end"
		default:
			continue
		}
		items = append(items, it)
	}
	if len(items) > 0 {
		return items
	}
	pats := make([]string, 0, len(opts.GrepExtractAll)+1)
	for _, p := range opts.GrepExtractAll {
		if s := strings.TrimSpace(p); s != "" {
			pats = append(pats, s)
		}
	}
	if len(pats) == 0 {
		if s := strings.TrimSpace(opts.GrepExtract); s != "" {
			pats = append(pats, s)
		}
	}
	for _, p := range pats {
		items = append(items, GrepExtractItem{Kind: "regex", Regex: p, CaseSensitive: opts.GrepCaseSensitive})
	}
	return items
}

// suggestExtractAnchors finds the shortest unique anchor before the selection and the shortest
// unique anchor after it, so "start after X" / "end at Y" extracts exactly the selection from the
// response. It extends the anchors until the extracted value equals the selection.
func suggestExtractAnchors(text string, offset, length int) (string, string, error) {
	if length <= 0 || offset < 0 || offset+length > len(text) {
		return "", "", errors.New("no text is selected in the response")
	}
	sel := text[offset : offset+length]
	prefix := text[:offset]
	suffix := text[offset+length:]
	maxStart := len(prefix)
	if maxStart > 120 {
		maxStart = 120
	}
	maxEnd := len(suffix)
	if maxEnd > 120 {
		maxEnd = 120
	}
	// Walk outwards from the selection: the start anchor is always the tail of the text before the
	// selection, the end anchor the head of the text after it.
	//
	// R79 P56 — the START anchor must be unique in the response (the extraction takes the first
	// occurrence, so an anchor that repeats earlier would start at the wrong place). The END delimiter
	// only has to occur right after the selection: extractBetween takes the first match after the
	// start, so requiring it to be unique as well forced the anchor out to the entire response prefix
	// whenever the selection sat near the end (the trailing "\n" repeats everywhere) — and that
	// prefix contains headers that change on every request (Date, proxy Connection/Keep-Alive), so
	// the preview extracted the value while the attack recorded nothing. ke = 0 means "to the end of
	// the response" (Burp's empty end delimiter).
	//
	// Among the valid pairs, anchors that begin at a structural boundary ("\n", ">", quote, ",", ";")
	// win, then the shortest total — that is what makes Burp's own suggestions read like ">\n" /
	// "\n<meta" instead of a stray "r " that would break on the next page.
	type pair struct {
		start, end string
		score      int
		length     int
	}
	best := pair{}
	found := false
	boundaryStart := func(b byte) bool { return strings.IndexByte("\n>\"' ;,)}]", b) >= 0 }
	boundaryEnd := func(b byte) bool { return strings.IndexByte("\n<\"' ;,)}]", b) >= 0 }
	for ks := 1; ks <= maxStart; ks++ {
		start := prefix[len(prefix)-ks:]
		if strings.Count(text, start) != 1 {
			continue
		}
		for ke := 0; ke <= maxEnd; ke++ {
			end := suffix[:ke]
			if v, ok := extractBetween(text, start, end); ok && v == sel {
				score := 0
				if boundaryStart(start[0]) {
					score++
				}
				if ke > 0 && boundaryEnd(end[0]) {
					score++
				}
				cand := pair{start, end, score, ks + ke}
				if !found || cand.score > best.score || (cand.score == best.score && cand.length < best.length) {
					best = cand
					found = true
				}
				break // shortest end for this start is enough
			}
		}
	}
	if found {
		return best.start, best.end, nil
	}
	// Fall back to the whole prefix/suffix when nothing shorter disambiguates.
	if v, ok := extractBetween(text, prefix, suffix); ok && v == sel && len(prefix)+len(suffix) > 0 {
		return prefix, suffix, nil
	}
	return "", "", fmt.Errorf("could not build a start/end anchor for that selection (%d bytes)", len(sel))
}

// escapeForRegexLiteral wraps a literal anchor as a RE2 literal. Anchors often contain newlines, so
// the pattern opens with (?s) to let "." span them.
func regexFromAnchors(start, end string) string {
	return "(?s)" + regexp.QuoteMeta(start) + "(.+?)" + regexp.QuoteMeta(end)
}

// IntruderProbeFetch sends the Intruder base request (payload markers replaced with their default
// text) so the Grep – Extract dialog has a live response to point at. The probe is not recorded as a
// flow: Burp's dialog fetch is a workspace action, not attack traffic.
func (a *App) IntruderProbeFetch(req IntruderRequest) (IntruderProbeResponse, error) {
	var out IntruderProbeResponse
	if a.engine == nil {
		return out, errors.New("the proxy engine is not running")
	}
	if strings.TrimSpace(req.Host) == "" {
		return out, errors.New("the Intruder request has no host")
	}
	concrete := renderIntruderRequest(req, nil)
	rr := RepeaterRequest{
		Scheme: concrete.Scheme, Host: concrete.Host, Port: concrete.Port, Method: concrete.Method,
		Path: concrete.Path, Headers: concrete.Headers, BodyText: concrete.BodyText, Protocol: concrete.Protocol,
	}
	flow := a.engine.sendRepeaterFlow(rr, "intruder-probe", false)
	if flow.Error != "" {
		out.Error = flow.Error
		return out, errors.New(flow.Error)
	}
	resp := flow.Response
	body := resp.BodyText
	if body == "" && resp.BodyBase64 != "" {
		if b, err := base64.StdEncoding.DecodeString(resp.BodyBase64); err == nil {
			body = string(b)
		}
	}
	out.Status = flow.Status
	out.Headers = resp.Headers
	out.Body = body
	out.DurationMs = int(flow.DurationMs)
	proto := strings.TrimSpace(flow.HTTPVersion)
	if proto == "" {
		proto = "HTTP/1.1"
	}
	out.StatusLine = strings.TrimRight(fmt.Sprintf("%s %d %s", proto, flow.Status, statusTextFor(flow.Status)), " ")
	var b strings.Builder
	b.WriteString(out.StatusLine)
	b.WriteString("\n")
	for _, h := range resp.Headers {
		b.WriteString(h.Name)
		b.WriteString(": ")
		b.WriteString(h.Value)
		b.WriteString("\n")
	}
	b.WriteString("\n")
	b.WriteString(body)
	out.Raw = b.String()
	return out, nil
}

// SuggestGrepExtract turns a selection in the fetched response into both definitions the dialog
// offers: start/end anchors and the equivalent regex. offset/length are the selection offsets in the
// response text the dialog shows (offset -1 means "find the selection text").
func (a *App) SuggestGrepExtract(response, selection string, offset int) (GrepExtractSuggestion, error) {
	var sug GrepExtractSuggestion
	if selection == "" {
		return sug, errors.New("no text is selected in the response")
	}
	if offset < 0 || offset+len(selection) > len(response) || response[offset:offset+len(selection)] != selection {
		idx := strings.Index(response, selection)
		if idx < 0 {
			return sug, errors.New("the selection is not in the fetched response")
		}
		offset = idx
	}
	start, end, err := suggestExtractAnchors(response, offset, len(selection))
	if err != nil {
		return sug, err
	}
	sug.StartAfter = start
	sug.EndDelimiter = end
	sug.Regex = regexFromAnchors(start, end)
	sug.Offset = offset
	sug.Length = len(selection)
	if v, ok := extractBetween(response, start, end); ok {
		sug.Extracted = v
	}
	return sug, nil
}

// PreviewGrepExtract runs Grep – Extract items over a fetched response with the same matcher the
// attack uses, so the dialog's preview cannot drift from what a run would record.
func (a *App) PreviewGrepExtract(items []GrepExtractItem, response string) ([]string, error) {
	out := []string{}
	grepText, body := splitResponseForGrep(response)
	for _, it := range items {
		// A pattern that does not compile is a dialog error, not "no match": the dialog shows it
		// instead of silently previewing nothing.
		if isRegexItem(it) {
			if _, err := compileExtractRegex(it); err != nil {
				return nil, fmt.Errorf("invalid regular expression: %v", err)
			}
		}
		if v, ok := extractItemValue(it, grepText, body); ok {
			out = append(out, v)
		}
	}
	return out, nil
}

// splitResponseForGrep divides a raw response into "headers+body" and "body only" the way the
// extractor does: everything after the first blank line is the body.
func splitResponseForGrep(raw string) (grepText, body string) {
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	if i := strings.Index(raw, "\n\n"); i >= 0 {
		return raw, raw[i+2:]
	}
	return raw, ""
}

// statusTextFor is the reason phrase shown on the dialog's status line.
func statusTextFor(code int) string {
	if s, ok := map[int]string{
		200: "OK", 201: "Created", 204: "No Content", 301: "Moved Permanently", 302: "Found",
		304: "Not Modified", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden",
		404: "Not Found", 405: "Method Not Allowed", 500: "Internal Server Error",
		502: "Bad Gateway", 503: "Service Unavailable",
	}[code]; ok {
		return s
	}
	return ""
}
