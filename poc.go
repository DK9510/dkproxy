package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"mime"
	"mime/multipart"
	"net/url"
	"os"
	"strings"
)

// Engagement proof-of-concept generators (Open Suite parity P5): CSRF self-submitting form /
// fetch PoC and a clickjacking overlay page, built from a captured flow. Own implementation.

type CsrfPocResult struct {
	HTML  string `json:"html"`
	Mode  string `json:"mode"` // form-get | form-post | form-multipart | fetch
	Error string `json:"error"`
}

type ClickjackPocRequest struct {
	FlowID    int64  `json:"flowId"`
	TargetURL string `json:"targetUrl"`
	Opacity   int    `json:"opacity"`
	OffsetX   int    `json:"offsetX"`
	OffsetY   int    `json:"offsetY"`
	DecoyText string `json:"decoyText"`
}

type ClickjackPocResult struct {
	HTML      string `json:"html"`
	TargetURL string `json:"targetUrl"`
	Error     string `json:"error"`
}

func pocHTMLAttr(s string) string {
	return html.EscapeString(s)
}

func pocJSString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func pocFlowURL(f *Flow) string {
	if strings.TrimSpace(f.URL) != "" {
		return f.URL
	}
	scheme := f.Scheme
	if scheme == "" {
		scheme = "http"
	}
	host := f.Host
	if f.Port != 0 {
		if !((scheme == "http" && f.Port == 80) || (scheme == "https" && f.Port == 443)) {
			host = fmt.Sprintf("%s:%d", host, f.Port)
		}
	}
	p := f.Path
	if p == "" {
		p = "/"
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return scheme + "://" + host + p
}

func pocActionAndQuery(f *Flow) (action, rawQuery string, err error) {
	raw := pocFlowURL(f)
	u, perr := url.Parse(raw)
	if perr != nil || u.Scheme == "" || u.Host == "" {
		return "", "", fmt.Errorf("flow has no absolute URL to build a PoC from")
	}
	rawQuery = u.RawQuery
	u.RawQuery = ""
	u.Fragment = ""
	return u.String(), rawQuery, nil
}

type pocField struct {
	Name  string
	Value string
	File  string
	Size  int
}

func pocPairs(raw string) []pocField {
	out := []pocField{}
	for _, pair := range strings.Split(raw, "&") {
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
		if !hasEq {
			nv = ""
		}
		out = append(out, pocField{Name: nu, Value: nv})
	}
	return out
}

func pocMultipartFields(f *Flow, ct string, body []byte) ([]pocField, error) {
	_, params, err := mime.ParseMediaType(ct)
	if err != nil {
		return nil, fmt.Errorf("could not parse multipart Content-Type: %v", err)
	}
	boundary := params["boundary"]
	if boundary == "" {
		return nil, errors.New("multipart request has no boundary")
	}
	mr := multipart.NewReader(strings.NewReader(string(body)), boundary)
	fields := []pocField{}
	for {
		part, perr := mr.NextPart()
		if perr != nil {
			if perr.Error() == "EOF" {
				break
			}
			return nil, fmt.Errorf("could not read multipart body: %v", perr)
		}
		name := part.FormName()
		filename := part.FileName()
		data, rerr := readAllLimit(part, 64<<10)
		_ = part.Close()
		if rerr != nil {
			return nil, rerr
		}
		if filename != "" {
			fields = append(fields, pocField{Name: name, File: filename, Size: len(data)})
			continue
		}
		fields = append(fields, pocField{Name: name, Value: string(data)})
	}
	return fields, nil
}

func readAllLimit(r interface{ Read([]byte) (int, error) }, limit int) ([]byte, error) {
	buf := make([]byte, 0, 1024)
	tmp := make([]byte, 4096)
	for len(buf) < limit {
		n, err := r.Read(tmp)
		if n > 0 {
			rem := limit - len(buf)
			if n > rem {
				n = rem
			}
			buf = append(buf, tmp[:n]...)
		}
		if err != nil {
			if err.Error() == "EOF" {
				break
			}
			return buf, err
		}
	}
	return buf, nil
}

func pocFormHTML(action, method, enctype string, fields []pocField, autoSubmit bool, extraComments []string) string {
	var b strings.Builder
	b.WriteString("<!doctype html>\n<html>\n<head>\n<meta charset=\"utf-8\">\n<title>dkproxy CSRF proof of concept</title>\n</head>\n")
	if autoSubmit {
		b.WriteString("<body onload=\"document.forms[0].submit()\">\n")
	} else {
		b.WriteString("<body>\n")
	}
	b.WriteString("  <form action=\"" + pocHTMLAttr(action) + "\" method=\"" + pocHTMLAttr(method) + "\"")
	if enctype != "" {
		b.WriteString(" enctype=\"" + pocHTMLAttr(enctype) + "\"")
	}
	b.WriteString(">\n")
	for _, f := range fields {
		if f.File != "" {
			b.WriteString("    <!-- file field " + pocHTMLAttr(f.Name) + " (" + pocHTMLAttr(f.File) + ", " + fmt.Sprintf("%d", f.Size) + " bytes) cannot be recreated as a hidden form input -->\n")
			continue
		}
		b.WriteString("    <input type=\"hidden\" name=\"" + pocHTMLAttr(f.Name) + "\" value=\"" + pocHTMLAttr(f.Value) + "\">\n")
	}
	for _, c := range extraComments {
		b.WriteString("    <!-- " + c + " -->\n")
	}
	b.WriteString("    <input type=\"submit\" value=\"Submit request\">\n  </form>\n</body>\n</html>\n")
	return b.String()
}

func pocFetchHTML(action, method, contentType, body string) string {
	if strings.TrimSpace(contentType) == "" {
		contentType = "text/plain"
	}
	var b strings.Builder
	b.WriteString("<!doctype html>\n<html>\n<head>\n<meta charset=\"utf-8\">\n<title>dkproxy CSRF proof of concept</title>\n</head>\n<body>\n<script>\n")
	b.WriteString("fetch(" + pocJSString(action) + ", {\n")
	b.WriteString("  method: " + pocJSString(method) + ",\n")
	b.WriteString("  mode: 'no-cors',\n")
	b.WriteString("  credentials: 'include',\n")
	b.WriteString("  headers: { 'Content-Type': " + pocJSString(contentType) + " },\n")
	b.WriteString("  body: " + pocJSString(body) + "\n")
	b.WriteString("});\n</script>\n</body>\n</html>\n")
	return b.String()
}

// buildCsrfPoc builds the proof of concept for a captured flow. GET requests and
// form-urlencoded / multipart POSTs become an auto-submitting HTML form; any other method or
// body (JSON, XML, plain text, PUT/PATCH/DELETE) becomes a fetch() call. autoSubmit controls
// whether the form submits on load or waits for the tester to press the button.
func buildCsrfPoc(f *Flow, autoSubmit bool) CsrfPocResult {
	action, rawQuery, err := pocActionAndQuery(f)
	if err != nil {
		return CsrfPocResult{Error: err.Error()}
	}
	method := strings.ToUpper(strings.TrimSpace(f.Method))
	if method == "" {
		method = "GET"
	}
	ct := headerValue(f.Request.Headers, "Content-Type")
	ctLower := strings.ToLower(ct)
	body := f.Request.Bytes()
	switch {
	case method == "GET" || method == "HEAD":
		fields := pocPairs(rawQuery)
		// GET forms replace the action query with their own inputs.
		return CsrfPocResult{HTML: pocFormHTML(action, "GET", "", fields, autoSubmit, nil), Mode: "form-get"}
	case strings.Contains(ctLower, "application/x-www-form-urlencoded"):
		actionWithQuery := action
		if rawQuery != "" {
			actionWithQuery += "?" + rawQuery
		}
		fields := pocPairs(string(body))
		return CsrfPocResult{HTML: pocFormHTML(actionWithQuery, "POST", "", fields, autoSubmit, nil), Mode: "form-post"}
	case strings.Contains(ctLower, "multipart/"):
		actionWithQuery := action
		if rawQuery != "" {
			actionWithQuery += "?" + rawQuery
		}
		fields, ferr := pocMultipartFields(f, ct, body)
		if ferr != nil {
			return CsrfPocResult{Error: ferr.Error()}
		}
		return CsrfPocResult{HTML: pocFormHTML(actionWithQuery, "POST", "multipart/form-data", fields, autoSubmit, nil), Mode: "form-multipart"}
	default:
		actionWithQuery := action
		if rawQuery != "" {
			actionWithQuery += "?" + rawQuery
		}
		return CsrfPocResult{HTML: pocFetchHTML(actionWithQuery, method, ct, string(body)), Mode: "fetch"}
	}
}

func pocTrimFloat(v float64) string {
	s := fmt.Sprintf("%.2f", v)
	s = strings.TrimRight(s, "0")
	s = strings.TrimRight(s, ".")
	if s == "" {
		return "0"
	}
	return s
}

// buildClickjackPoc builds an overlay page that frames targetURL. opacity is 0..100,
// offsetX/offsetY position the decoy, decoyText is the bait. Values are clamped.
func buildClickjackPoc(targetURL string, opacity, offsetX, offsetY int, decoyText string) ClickjackPocResult {
	targetURL = strings.TrimSpace(targetURL)
	if targetURL == "" {
		return ClickjackPocResult{Error: "target URL is required"}
	}
	u, err := url.Parse(targetURL)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ClickjackPocResult{Error: "target URL must be an absolute http:// or https:// URL"}
	}
	if opacity < 0 {
		opacity = 0
	}
	if opacity > 100 {
		opacity = 100
	}
	if offsetX < -2000 {
		offsetX = -2000
	}
	if offsetX > 2000 {
		offsetX = 2000
	}
	if offsetY < -2000 {
		offsetY = -2000
	}
	if offsetY > 2000 {
		offsetY = 2000
	}
	bait := strings.TrimSpace(decoyText)
	if bait == "" {
		bait = "Click here"
	}
	frac := float64(opacity) / 100.0
	page := `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>dkproxy clickjacking proof of concept</title>
<style>
  html, body { margin: 0; height: 100%; font-family: "Segoe UI", system-ui, sans-serif; background: #ffffff; }
  #target { position: absolute; top: 0; left: 0; width: 100%; height: 100%; border: 0; z-index: 1; opacity: ` + pocTrimFloat(frac) + `; }
  #decoy { position: absolute; top: ` + fmt.Sprintf("%d", offsetY) + `px; left: ` + fmt.Sprintf("%d", offsetX) + `px; z-index: 2; padding: 10px 18px; background: #26639c; color: #ffffff; font-size: 16px; border-radius: 4px; pointer-events: none; }
  #note { position: fixed; left: 8px; bottom: 8px; z-index: 3; max-width: 720px; color: #555555; font-size: 12px; line-height: 1.45; background: rgba(255,255,255,.92); padding: 4px 7px; border-radius: 3px; }
</style>
</head>
<body>
  <div id="decoy">` + pocHTMLAttr(bait) + `</div>
  <iframe id="target" src="` + pocHTMLAttr(targetURL) + `"></iframe>
  <div id="note">If the target site appears inside the frame above, it may be susceptible to clickjacking. A blank area usually means the site blocks framing with X-Frame-Options or a Content-Security-Policy frame-ancestors directive.</div>
</body>
</html>
`
	return ClickjackPocResult{HTML: page, TargetURL: targetURL}
}

func (a *App) pocStoreFlow(flowID int64) (Flow, error) {
	a.mu.RLock()
	st := a.store
	a.mu.RUnlock()
	if st == nil {
		return Flow{}, errors.New("no project is open")
	}
	if flowID <= 0 {
		return Flow{}, errors.New("no flow selected")
	}
	f, err := st.GetFlow(flowID)
	if err != nil {
		return Flow{}, fmt.Errorf("flow #%d not found: %v", flowID, err)
	}
	return f, nil
}

// GenerateCsrfPoc builds a CSRF proof of concept from a stored flow (by ID).
func (a *App) GenerateCsrfPoc(flowID int64, autoSubmit bool) CsrfPocResult {
	f, err := a.pocStoreFlow(flowID)
	if err != nil {
		return CsrfPocResult{Error: err.Error()}
	}
	return buildCsrfPoc(&f, autoSubmit)
}

// GenerateCsrfPocFromRequest builds a CSRF proof of concept from a Repeater/raw request without
// needing a stored flow (used by the Repeater and global request context menus).
func (a *App) GenerateCsrfPocFromRequest(req RepeaterRequest, autoSubmit bool) CsrfPocResult {
	host := strings.TrimSpace(req.Host)
	if host == "" {
		return CsrfPocResult{Error: "host is required"}
	}
	scheme := normalizeScheme(req.Scheme)
	port := req.Port
	if port == 0 {
		port = defaultPort(scheme)
	}
	method := normalizeMethod(req.Method)
	path := req.Path
	if path == "" {
		path = "/"
	}
	headers := filterHeaders(req.Headers)
	body := []byte(req.BodyText)
	f := Flow{
		Scheme: scheme, Host: host, Port: port, Method: method, Path: path,
		Request: messageFromBytes(headers, body),
	}
	f.ensureURL()
	return buildCsrfPoc(&f, autoSubmit)
}

// GenerateClickjackPoc builds a clickjacking overlay page. TargetURL defaults to the flow's URL
// when empty; the flow is only required then (or for the flow summary).
func (a *App) GenerateClickjackPoc(req ClickjackPocRequest) ClickjackPocResult {
	target := strings.TrimSpace(req.TargetURL)
	if target == "" && req.FlowID > 0 {
		f, err := a.pocStoreFlow(req.FlowID)
		if err != nil {
			return ClickjackPocResult{Error: err.Error()}
		}
		target = pocFlowURL(&f)
	}
	return buildClickjackPoc(target, req.Opacity, req.OffsetX, req.OffsetY, req.DecoyText)
}

// SavePocHTML writes generated PoC HTML to a file chosen with the native save dialog.
func (a *App) SavePocHTML(kind string, content string) (string, error) {
	if a.wailsApp == nil {
		return "", errors.New("native dialog not ready")
	}
	if strings.TrimSpace(content) == "" {
		return "", errors.New("nothing to save")
	}
	name := "csrf-poc.html"
	if kind == "clickjack" || kind == "clickjacking" {
		name = "clickjacking-poc.html"
	} else if kind != "csrf" {
		name = "dkproxy-poc.html"
	}
	dialog := a.wailsApp.Dialog.SaveFile().SetMessage("Save proof of concept").SetFilename(name).AddFilter("HTML", "*.html")
	path, err := dialog.PromptForSingleSelection()
	if err != nil {
		return "", err
	}
	if path == "" {
		return "", errors.New("cancelled")
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		return "", err
	}
	return path, nil
}
