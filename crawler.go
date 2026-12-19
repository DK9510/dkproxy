package main

// R78 C3 — recursive crawl for Target → Crawl paths.
//
// The passive crawl view already discovers paths from captured responses, one response at a time.
// This is the driven version: start at one path on a host, fetch it, extract the links it points
// at, fetch those, and repeat up to a depth and a URL cap. It is a plain HTTP crawl — it parses
// HTML attributes, quoted "/paths" in HTML/JS/JSON/text bodies and Location redirects. It does NOT
// execute JavaScript: a link that only exists after client-side rendering is not found here.
//
// Every fetched URL is persisted as a flow with source "crawler" (same as FetchCrawlPath), so the
// results show up in Target, Logger and history counts.

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"
)

type CrawlRequest struct {
	Scheme    string   `json:"scheme"`
	Host      string   `json:"host"`
	Port      int      `json:"port"`
	Path      string   `json:"path"` // start path+query; default "/"
	Method    string   `json:"method"`
	Headers   []Header `json:"headers"`
	MaxDepth  int      `json:"maxDepth"`  // default 2, capped at crawlMaxDepthCap
	MaxURLs   int      `json:"maxUrls"`   // default 40, capped at crawlMaxURLsCap
	CrossHost bool     `json:"crossHost"` // false (default) = only the target host:port
}

type CrawlURL struct {
	Path        string   `json:"path"`
	URL         string   `json:"url"`
	Depth       int      `json:"depth"`
	Status      int      `json:"status"`
	ContentType string   `json:"contentType"`
	FoundIn     []string `json:"foundIn"`
	Fetched     bool     `json:"fetched"`
	Error       string   `json:"error,omitempty"`
}

type CrawlResult struct {
	Start      string     `json:"start"`
	URLs       []CrawlURL `json:"urls"`
	Fetched    int        `json:"fetched"`
	Discovered int        `json:"discovered"`
	Truncated  bool       `json:"truncated"`
	Canceled   bool       `json:"canceled"`
	Error      string     `json:"error,omitempty"`
	DurationMs int64      `json:"durationMs"`
}

const (
	crawlDefaultDepth = 2
	crawlDefaultURLs  = 40
	crawlMaxDepthCap  = 5
	crawlMaxURLsCap   = 200
	crawlMaxBodyBytes = 2 << 20
	crawlPerReqTimout = 10 * time.Second
)

var (
	crawlAttrRe    = regexp.MustCompile(`(?i)(?:href|src|action)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'` + "`" + `<>]+))`)
	crawlQuotedRe  = regexp.MustCompile("[\"'`](/[A-Za-z0-9_\\-./~?=&%:@!+,;]+)[\"'`]")
	crawlAbsURLRe  = regexp.MustCompile(`(?i)https?://[^\s"'<>()\\]+`)
	crawlMediaExts = map[string]bool{"png": true, "jpg": true, "jpeg": true, "gif": true, "svg": true, "ico": true, "webp": true, "bmp": true, "woff": true, "woff2": true, "ttf": true, "eot": true, "mp4": true, "mp3": true, "webm": true, "zip": true, "gz": true, "pdf": true, "css": true}
	crawlAttrKinds = map[string]bool{"href": true, "src": true, "action": true}
)

// crawlSkipExt reports whether a path points at a static asset a crawl should not spend a request
// on. Skipped paths are not recorded at all.
func crawlSkipExt(p string) bool {
	q := p
	if i := strings.IndexAny(q, "?#"); i >= 0 {
		q = q[:i]
	}
	q = strings.TrimRight(q, "/")
	dot := strings.LastIndex(q, ".")
	if dot < 0 || dot < strings.LastIndex(q, "/") {
		return false
	}
	return crawlMediaExts[strings.ToLower(q[dot+1:])]
}

// crawlNormalize resolves a discovered reference against the page it was found on and returns the
// path+query to crawl, or "" when it is not a crawlable reference (other host, non-http scheme,
// asset, empty).
func crawlNormalize(base *url.URL, ref string, crossHost bool) string {
	ref = strings.TrimSpace(ref)
	if ref == "" || strings.HasPrefix(ref, "#") {
		return ""
	}
	low := strings.ToLower(ref)
	for _, bad := range []string{"javascript:", "mailto:", "tel:", "data:", "blob:", "about:"} {
		if strings.HasPrefix(low, bad) {
			return ""
		}
	}
	u, err := url.Parse(ref)
	if err != nil {
		return ""
	}
	abs := base.ResolveReference(u)
	if abs.Scheme != "http" && abs.Scheme != "https" {
		return ""
	}
	if !crossHost && !strings.EqualFold(abs.Host, base.Host) {
		return ""
	}
	p := abs.EscapedPath()
	if p == "" {
		p = "/"
	}
	if abs.RawQuery != "" {
		p += "?" + abs.RawQuery
	}
	if crawlSkipExt(p) {
		return ""
	}
	return p
}

type crawlFound struct {
	kind string
	ref  string
}

// crawlExtract returns the references a response points at: HTML href/src/action attributes,
// quoted "/paths" anywhere in HTML/JS/JSON/text bodies, and absolute URLs on the page.
func crawlExtract(path, contentType, location string, body []byte) []crawlFound {
	out := []crawlFound{}
	if location != "" {
		out = append(out, crawlFound{"redirect", location})
	}
	ct := strings.ToLower(contentType)
	if ct != "" && !strings.Contains(ct, "html") && !strings.Contains(ct, "javascript") && !strings.Contains(ct, "json") && !strings.Contains(ct, "text") && !strings.Contains(ct, "xml") {
		return out // images, fonts, archives: nothing to crawl
	}
	text := string(body)
	if len(text) > crawlMaxBodyBytes {
		text = text[:crawlMaxBodyBytes]
	}
	eaten := map[string]bool{} // refs already reported by an HTML attribute
	html := strings.Contains(ct, "html") || strings.Contains(strings.ToLower(text), "<html") || strings.Contains(strings.ToLower(text), "<a ")
	if html {
		for _, m := range crawlAttrRe.FindAllStringSubmatch(text, -1) {
			ref := m[1]
			if ref == "" {
				ref = m[2]
			}
			if ref == "" {
				ref = m[3]
			}
			if strings.TrimSpace(ref) == "" {
				continue
			}
			eaten[strings.TrimSpace(ref)] = true
			out = append(out, crawlFound{"html-link", ref})
		}
	}
	for _, m := range crawlQuotedRe.FindAllStringSubmatch(text, -1) {
		if m[1] != "" && !eaten[m[1]] {
			out = append(out, crawlFound{"quoted-path", m[1]})
		}
	}
	for _, m := range crawlAbsURLRe.FindAllString(text, -1) {
		out = append(out, crawlFound{"absolute-url", strings.TrimRight(m, ".,;")})
	}
	return out
}

type crawlNode struct {
	path    string
	depth   int
	foundIn []string
}

// Crawl walks the target host breadth-first from req.Path. It returns what it discovered, fetch
// results per URL, and whether the cap stopped it early. Cancellation (via ctx) returns what was
// collected so far with Canceled set.
func (p *ProxyEngine) Crawl(ctx context.Context, req CrawlRequest) CrawlResult {
	start := time.Now()
	scheme := normalizeScheme(req.Scheme)
	if strings.TrimSpace(req.Host) == "" {
		return CrawlResult{Error: "crawl host is required"}
	}
	port := req.Port
	if port == 0 {
		port = defaultPort(scheme)
	}
	req.Scheme, req.Port = scheme, port
	if strings.TrimSpace(req.Path) == "" {
		req.Path = "/"
	}
	if !strings.HasPrefix(req.Path, "/") {
		req.Path = "/" + req.Path
	}
	method := strings.ToUpper(strings.TrimSpace(req.Method))
	if method == "" {
		method = "GET"
	}
	maxDepth := req.MaxDepth
	if maxDepth <= 0 {
		maxDepth = crawlDefaultDepth
	}
	if maxDepth > crawlMaxDepthCap {
		maxDepth = crawlMaxDepthCap
	}
	maxURLs := req.MaxURLs
	if maxURLs <= 0 {
		maxURLs = crawlDefaultURLs
	}
	if maxURLs > crawlMaxURLsCap {
		maxURLs = crawlMaxURLsCap
	}
	base := &url.URL{Scheme: scheme, Host: fmt.Sprintf("%s:%d", req.Host, port), Path: "/"}
	if (scheme == "http" && port == 80) || (scheme == "https" && port == 443) {
		base.Host = req.Host
	}

	res := CrawlResult{Start: buildURL(scheme, req.Host, port, req.Path)}
	seen := map[string]int{} // path -> index in res.URLs
	var queue []crawlNode

	add := func(n crawlNode, kind string) {
		if idx, ok := seen[n.path]; ok {
			if kind != "" && !containsString(res.URLs[idx].FoundIn, kind) {
				res.URLs[idx].FoundIn = append(res.URLs[idx].FoundIn, kind)
			}
			return
		}
		seen[n.path] = len(res.URLs)
		found := n.foundIn
		if len(found) == 0 && kind != "" {
			found = []string{kind}
		}
		res.URLs = append(res.URLs, CrawlURL{Path: n.path, URL: buildURL(scheme, req.Host, port, n.path), Depth: n.depth, FoundIn: found})
		// A page at depth == maxDepth is fetched, but the links on it are not extracted.
		if n.depth <= maxDepth {
			queue = append(queue, crawlNode{path: n.path, depth: n.depth})
		}
	}
	add(crawlNode{path: req.Path, depth: 0, foundIn: []string{"start"}}, "")

	baseHeaders := append([]Header{}, req.Headers...)
	head := 0
	for head < len(queue) {
		if ctx.Err() != nil {
			res.Canceled = true
			break
		}
		if res.Fetched >= maxURLs {
			res.Truncated = true
			break
		}
		node := queue[head]
		head++
		idx := seen[node.path]
		sentHeaders := append([]Header{}, baseHeaders...)
		qctx, qcancel := context.WithTimeout(ctx, crawlPerReqTimout)
		flow := p.sendRepeaterFlowCtx(qctx, RepeaterRequest{Scheme: scheme, Host: req.Host, Port: port, Method: method, Path: node.path, Headers: sentHeaders}, "crawler", true)
		qcancel()
		if ctx.Err() != nil {
			res.Canceled = true
			break
		}
		res.Fetched++
		res.URLs[idx].Fetched = true
		res.URLs[idx].Status = flow.Status
		res.URLs[idx].ContentType = flowRespContentType(&flow)
		if flow.Error != "" {
			res.URLs[idx].Error = flow.Error
			continue
		}
		if node.depth >= maxDepth {
			continue
		}
		location, _ := flowRespHeader(&flow, "location")
		found := crawlExtract(node.path, res.URLs[idx].ContentType, strings.TrimSpace(location), flowResponseBytes(&flow))
		pageURL := base.ResolveReference(&url.URL{Path: "/"})
		_ = pageURL
		cur, _ := url.Parse(res.URLs[idx].URL)
		if cur == nil {
			cur = base
		}
		for _, f := range found {
			np := crawlNormalize(cur, f.ref, req.CrossHost)
			if np == "" {
				continue
			}
			add(crawlNode{path: np, depth: node.depth + 1, foundIn: []string{f.kind}}, f.kind)
		}
	}
	res.Discovered = len(res.URLs)
	res.DurationMs = time.Since(start).Milliseconds()
	return res
}

func containsString(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// flowRespContentType returns the response Content-Type without parameters.
func flowRespContentType(f *Flow) string {
	ct, _ := flowRespHeader(f, "content-type")
	if i := strings.Index(ct, ";"); i >= 0 {
		ct = ct[:i]
	}
	return strings.TrimSpace(ct)
}

// flowResponseBytes returns the response body bytes (decoded Base64 wins for a binary body).
func flowResponseBytes(f *Flow) []byte {
	if f == nil {
		return nil
	}
	if f.Response.BodyText != "" {
		return []byte(f.Response.BodyText)
	}
	if f.Response.BodyBase64 != "" {
		if b, err := base64.StdEncoding.DecodeString(f.Response.BodyBase64); err == nil {
			return b
		}
	}
	return nil
}

// StartCrawl runs a recursive crawl and returns when it finishes (or is canceled via CancelCrawl).
func (a *App) StartCrawl(req CrawlRequest, runKey string) (CrawlResult, error) {
	_, engine, _, err := a.refs()
	if err != nil {
		return CrawlResult{}, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	if runKey != "" {
		a.scanMu.Lock()
		if a.crawlCancels == nil {
			a.crawlCancels = map[string]context.CancelFunc{}
		}
		a.crawlCancels[runKey] = cancel
		a.scanMu.Unlock()
		defer func() {
			a.scanMu.Lock()
			delete(a.crawlCancels, runKey)
			a.scanMu.Unlock()
			cancel()
		}()
	} else {
		defer cancel()
	}
	res := engine.Crawl(ctx, req)
	if ctx.Err() != nil {
		res.Canceled = true
	}
	return res, nil
}

// CancelCrawl cancels a running crawl; it returns what was collected so far.
func (a *App) CancelCrawl(runKey string) (bool, error) {
	a.scanMu.Lock()
	c, ok := a.crawlCancels[runKey]
	a.scanMu.Unlock()
	if !ok {
		return false, nil
	}
	c()
	return true, nil
}
