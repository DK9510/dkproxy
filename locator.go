package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

// Locator: search the project's captured traffic for text, comments, scripts, references and
// parameters (Open Suite parity P4). Own Go implementation; searches the newest 2,000 stored
// flows in memory via the store (the store caps ListFlows at 2,000 rows).

type LocatorRequest struct {
	Type            string `json:"type"` // text | comments | scripts | references | parameters
	Text            string `json:"text"`
	Regex           bool   `json:"regex"`
	MatchCase       bool   `json:"matchCase"`
	Invert          bool   `json:"invert"` // text searches only
	RequestHeaders  bool   `json:"requestHeaders"`
	RequestBody     bool   `json:"requestBody"`
	ResponseHeaders bool   `json:"responseHeaders"`
	ResponseBody    bool   `json:"responseBody"`
	ScopeOnly       bool   `json:"scopeOnly"`
	Limit           int    `json:"limit"`
}

type LocatorHit struct {
	FlowID    int64    `json:"flowId"`
	Count     int      `json:"count"`
	Preview   string   `json:"preview"`
	Kind      string   `json:"kind"`
	Matches   []string `json:"matches"`
	Method    string   `json:"method"`
	URL       string   `json:"url"`
	Host      string   `json:"host"`
	Path      string   `json:"path"`
	Source    string   `json:"source"`
	Status    int      `json:"status"`
	// R79 LO1: Burp's Locator results table has a Length column — the response body length.
	Length    int   `json:"length"`
	StartedAt int64 `json:"startedAt"`
	InScope   bool     `json:"inScope"`
}

type LocatorResult struct {
	Error       string       `json:"error"`
	Type        string       `json:"type"`
	Hits        []LocatorHit `json:"hits"`
	Count       int          `json:"count"`
	Scanned     int          `json:"scanned"`
	TotalFlows  int          `json:"totalFlows"`
	FlowsLoaded int          `json:"flowsLoaded"`
	Truncated   bool         `json:"truncated"`
	DurationMs  int64        `json:"durationMs"`
}

type locatorItem struct {
	Kind string
	Text string
}

var locatorBodyCap = 2 << 20 // inspect at most 2 MiB of a message body

func locatorCollapse(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func locatorTruncate(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max]) + "…"
}

func locatorCutBody(s string) string {
	if len(s) > locatorBodyCap {
		return s[:locatorBodyCap]
	}
	return s
}

func locatorCompile(text string, regex, matchCase bool) (*regexp.Regexp, error) {
	if text == "" {
		return nil, nil
	}
	pat := text
	if !regex {
		pat = regexp.QuoteMeta(text)
	}
	if !matchCase {
		pat = "(?i)" + pat
	}
	re, err := regexp.Compile(pat)
	if err != nil {
		return nil, err
	}
	return re, nil
}

func locatorSnippet(s string, start, end int) string {
	const radius = 70
	a, b := start-radius, end+radius
	if a < 0 {
		a = 0
	}
	if b > len(s) {
		b = len(s)
	}
	out := locatorCollapse(s[a:b])
	if a > 0 {
		out = "…" + out
	}
	if b < len(s) {
		out += "…"
	}
	return locatorTruncate(out, 200)
}

func locatorTextItem(preview string) string {
	return locatorTruncate(locatorCollapse(preview), 200)
}

// ---- extraction for non-text modes ----

var (
	locCommentHTML  = regexp.MustCompile(`(?s)<!--(.*?)-->`)
	locCommentBlock = regexp.MustCompile(`(?s)/\*(.*?)\*/`)
	locCommentLine  = regexp.MustCompile(`(?m)(?:^|[ \t;{}()])//([^\r\n]*)`)

	locScriptExternal = regexp.MustCompile(`(?is)<script\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>`)
	locScriptInline   = regexp.MustCompile(`(?is)<script\b([^>]*)>(.*?)</script>`)

	locRefAttr = regexp.MustCompile(`(?is)\b(?:href|src|action|formaction|poster|data-url)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))`)
	locRefCSS  = regexp.MustCompile(`(?i)url\(\s*['"]?([^'")]+)['"]?\s*\)`)
	locRefURL  = regexp.MustCompile(`(?i)https?://[^\s"'<>()\\]+`)
)

func locatorFirstGroup(m []string) string {
	for i := 1; i < len(m); i++ {
		if m[i] != "" {
			return m[i]
		}
	}
	return ""
}

func locatorExtractComments(body string) []locatorItem {
	body = locatorCutBody(body)
	out := []locatorItem{}
	seen := map[string]bool{}
	add := func(kind, text string) {
		text = strings.TrimSpace(text)
		if text == "" {
			return
		}
		key := kind + "|" + text
		if seen[key] {
			return
		}
		seen[key] = true
		out = append(out, locatorItem{Kind: kind, Text: locatorTruncate(text, 400)})
	}
	for _, m := range locCommentHTML.FindAllStringSubmatch(body, -1) {
		add("HTML comment", m[1])
	}
	for _, m := range locCommentBlock.FindAllStringSubmatch(body, -1) {
		add("Block comment", m[1])
	}
	for _, m := range locCommentLine.FindAllStringSubmatch(body, -1) {
		add("Line comment", m[1])
	}
	return out
}

func locatorExtractScripts(body string) []locatorItem {
	body = locatorCutBody(body)
	out := []locatorItem{}
	seen := map[string]bool{}
	add := func(kind, text string) {
		text = strings.TrimSpace(text)
		if text == "" {
			return
		}
		key := kind + "|" + text
		if seen[key] {
			return
		}
		seen[key] = true
		out = append(out, locatorItem{Kind: kind, Text: locatorTruncate(text, 400)})
	}
	for _, m := range locScriptExternal.FindAllStringSubmatch(body, -1) {
		add("External script", locatorFirstGroup(m))
	}
	for _, m := range locScriptInline.FindAllStringSubmatch(body, -1) {
		content := strings.TrimSpace(m[2])
		if content == "" {
			continue // e.g. <script src="..."></script> already captured above
		}
		add("Inline script", content)
	}
	return out
}

func locatorExtractReferences(body string) []locatorItem {
	body = locatorCutBody(body)
	out := []locatorItem{}
	seen := map[string]bool{}
	add := func(kind, text string) {
		text = strings.TrimSpace(text)
		if text == "" {
			return
		}
		if seen[text] {
			return
		}
		seen[text] = true
		out = append(out, locatorItem{Kind: kind, Text: locatorTruncate(text, 400)})
	}
	for _, m := range locRefAttr.FindAllStringSubmatch(body, -1) {
		add("Attribute", locatorFirstGroup(m))
	}
	for _, m := range locRefCSS.FindAllStringSubmatch(body, -1) {
		add("CSS URL", strings.TrimSpace(m[1]))
	}
	for _, m := range locRefURL.FindAllString(body, -1) {
		add("Absolute URL", strings.TrimRight(m, ".,;:"))
	}
	return out
}

func locatorJSONScalar(v any) (string, bool) {
	switch x := v.(type) {
	case string:
		return x, true
	case float64:
		if x == float64(int64(x)) {
			return fmt.Sprintf("%d", int64(x)), true
		}
		return fmt.Sprintf("%v", x), true
	case bool:
		return fmt.Sprintf("%v", x), true
	case nil:
		return "null", true
	}
	return "", false
}

func locatorWalkJSON(v any, add func(kind, text string)) {
	switch x := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			val := x[k]
			if s, ok := locatorJSONScalar(val); ok {
				add("JSON", k+"="+s)
			} else {
				add("JSON", k)
				locatorWalkJSON(val, add)
			}
		}
	case []any:
		for _, el := range x {
			locatorWalkJSON(el, add)
		}
	}
}

func locatorExtractParameters(f *Flow) []locatorItem {
	out := []locatorItem{}
	seen := map[string]bool{}
	add := func(kind, text string) {
		text = strings.TrimSpace(text)
		if text == "" {
			return
		}
		key := kind + "|" + text
		if seen[key] {
			return
		}
		seen[key] = true
		out = append(out, locatorItem{Kind: kind, Text: locatorTruncate(text, 400)})
	}
	addPairs := func(kind, raw string) {
		for _, pair := range strings.Split(raw, "&") {
			pair = strings.TrimSpace(pair)
			if pair == "" {
				continue
			}
			name, val, hasEq := strings.Cut(pair, "=")
			nu, err := url.QueryUnescape(name)
			if err != nil {
				nu = name
			}
			nv, err := url.QueryUnescape(val)
			if err != nil {
				nv = val
			}
			if hasEq {
				add(kind, nu+"="+nv)
			} else {
				add(kind, nu)
			}
		}
	}
	if i := strings.Index(f.Path, "?"); i >= 0 && i+1 < len(f.Path) {
		addPairs("Query", f.Path[i+1:])
	}
	for _, h := range f.Request.Headers {
		if strings.EqualFold(h.Name, "Cookie") {
			for _, part := range strings.Split(h.Value, ";") {
				p := strings.TrimSpace(part)
				if p != "" {
					add("Cookie", p)
				}
			}
		}
	}
	body := locatorCutBody(string(f.Request.Bytes()))
	ct := strings.ToLower(headerValue(f.Request.Headers, "Content-Type"))
	if strings.Contains(ct, "application/x-www-form-urlencoded") && body != "" {
		addPairs("Form", body)
	}
	if isJSONContentType(ct) && body != "" {
		var v any
		if err := json.Unmarshal([]byte(body), &v); err == nil {
			locatorWalkJSON(v, add)
		}
	}
	return out
}

func locatorExtract(kind string, f *Flow) []locatorItem {
	switch kind {
	case "comments":
		return locatorExtractComments(string(f.Response.Bytes()))
	case "scripts":
		return locatorExtractScripts(string(f.Response.Bytes()))
	case "references":
		return locatorExtractReferences(string(f.Response.Bytes()))
	case "parameters":
		return locatorExtractParameters(f)
	}
	return nil
}

func locatorHitFromFlow(f *Flow, count int, matches []string, kind, preview string) LocatorHit {
	length := 0
	if f.HasResponse {
		length = f.Response.BodyLen
	}
	return LocatorHit{
		FlowID: f.ID, Count: count, Preview: preview, Kind: kind, Matches: matches,
		Method: f.Method, URL: f.URL, Host: f.Host, Path: f.Path, Source: f.Source, Status: f.Status,
		Length: length, StartedAt: f.StartedAt, InScope: f.InScope,
	}
}

// searchLocatorFlows runs one search over the provided flows (already in display order).
func searchLocatorFlows(flows []Flow, req LocatorRequest) LocatorResult {
	started := time.Now()
	kind := strings.ToLower(strings.TrimSpace(req.Type))
	if kind == "" {
		kind = "text"
	}
	res := LocatorResult{Type: kind, Hits: []LocatorHit{}, FlowsLoaded: len(flows)}
	switch kind {
	case "text", "comments", "scripts", "references", "parameters":
	default:
		res.Error = fmt.Sprintf("unknown Locator search type %q", kind)
		return res
	}
	limit := req.Limit
	if limit <= 0 {
		limit = 200
	}
	if limit > 500 {
		limit = 500
	}
	text := req.Text
	var matcher *regexp.Regexp
	var err error
	if kind == "text" && text == "" {
		res.Error = "Enter text to search for"
		return res
	}
	if kind == "text" && !req.RequestHeaders && !req.RequestBody && !req.ResponseHeaders && !req.ResponseBody {
		res.Error = "Select at least one part to look in (request headers/body, response headers/body)"
		return res
	}
	if text != "" {
		matcher, err = locatorCompile(text, req.Regex, req.MatchCase)
		if err != nil {
			if req.Regex {
				res.Error = "Invalid regular expression: " + err.Error()
			} else {
				res.Error = "Invalid search pattern: " + err.Error()
			}
			return res
		}
	}
	for i := range flows {
		f := &flows[i]
		if req.ScopeOnly && !f.InScope {
			continue
		}
		if kind != "text" && kind != "parameters" && !f.HasResponse {
			continue
		}
		res.Scanned++
		if kind == "text" {
			type part struct{ label, text string }
			parts := make([]part, 0, 4)
			if req.RequestHeaders {
				parts = append(parts, part{"request headers", loggerHeadersText(f.Request.Headers)})
			}
			if req.RequestBody {
				parts = append(parts, part{"request body", locatorCutBody(string(f.Request.Bytes()))})
			}
			if f.HasResponse {
				if req.ResponseHeaders {
					parts = append(parts, part{"response headers", loggerHeadersText(f.Response.Headers)})
				}
				if req.ResponseBody {
					parts = append(parts, part{"response body", locatorCutBody(string(f.Response.Bytes()))})
				}
			}
			total := 0
			matches := []string{}
			firstPrev := ""
			for _, p := range parts {
				locs := matcher.FindAllStringIndex(p.text, -1)
				total += len(locs)
				for _, loc := range locs {
					if len(matches) < 8 {
						matches = append(matches, locatorSnippet(p.text, loc[0], loc[1]))
					}
					if firstPrev == "" {
						firstPrev = locatorSnippet(p.text, loc[0], loc[1])
					}
				}
			}
			if req.Invert {
				if total > 0 {
					continue
				}
				res.Hits = append(res.Hits, locatorHitFromFlow(f, 0, []string{}, "text", "(no match)"))
			} else {
				if total == 0 {
					continue
				}
				res.Hits = append(res.Hits, locatorHitFromFlow(f, total, matches, "text", firstPrev))
			}
		} else {
			items := locatorExtract(kind, f)
			matched := make([]locatorItem, 0, len(items))
			for _, it := range items {
				if matcher != nil && !matcher.MatchString(it.Text) {
					continue
				}
				matched = append(matched, it)
			}
			if len(matched) == 0 {
				continue
			}
			matches := make([]string, 0, 20)
			for i, it := range matched {
				if i >= 20 {
					break
				}
				matches = append(matches, locatorTextItem(it.Text))
			}
			preview := matches[0]
			if matched[0].Kind != "" {
				preview = locatorTextItem(matched[0].Kind + ": " + matched[0].Text)
			}
			res.Hits = append(res.Hits, locatorHitFromFlow(f, len(matched), matches, matched[0].Kind, preview))
		}
		if len(res.Hits) >= limit {
			res.Truncated = true
			break
		}
	}
	res.Count = len(res.Hits)
	res.DurationMs = time.Since(started).Milliseconds()
	return res
}

// SearchLocator runs a Locator search over the newest 2,000 flows of the current project.
func (a *App) SearchLocator(req LocatorRequest) LocatorResult {
	res := LocatorResult{Hits: []LocatorHit{}}
	store, _, _, err := a.refs()
	if err != nil {
		res.Error = err.Error()
		return res
	}
	flows, total, err := store.ListFlows(2000, 0, "")
	if err != nil {
		res.Error = "Could not load flows: " + err.Error()
		return res
	}
	res = searchLocatorFlows(flows, req)
	res.TotalFlows = total
	return res
}
