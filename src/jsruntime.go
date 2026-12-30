package main

// Sandboxed JavaScript runtime for extension checks (R78 C1 / P1-15).
//
// Until now a check with language "javascript" was stored and listed but never ran: customPassiveIssues
// only executed language "json". This file adds a real runtime for those bodies, with a bounded API
// and hard caps so a hostile or buggy script cannot take the scanner down.
//
// The API a script sees:
//
//	request.method  request.url  request.path  request.host  request.scheme  request.port
//	request.headers[<lowercase name>]  request.body
//	response.status  response.headers[<lowercase name>]  response.body  response.mime
//	report(title, severity, detail)     -> an issue (severity: info|low|medium|high|critical)
//	issue(title, severity, detail)      -> alias of report
//	log(...args)  print(...args)  console.log(...args)   -> the Output pane
//
// Caps (all enforced, none configurable from inside a script):
//   - wall clock:  default 2000 ms, hard max 10000 ms
//   - heap growth: default 256 MiB above the pre-run reading
//   - recursion:   1024 frames
//   - output:      200 lines (each truncated to 4096 chars)
//   - reports:     50 per flow per check
//   - body handed to the script: 1 MiB, and `request.bodyTruncated` / `response.bodyTruncated`
//     tell the script it is looking at a prefix rather than the whole message.
//
// A script that throws, times out or blows the heap is recorded as an error on the run and NEVER
// propagates into the scan: the capture pipeline keeps working exactly as if the check had not run.

import (
	"fmt"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/dop251/goja"
)

const (
	jsDefaultTimeoutMs  = 2000
	jsMaxTimeoutMs      = 10000
	jsDefaultMaxHeap    = 256 << 20
	jsDefaultMaxOutput  = 200
	jsMaxOutputLines    = 2000
	jsDefaultMaxReports = 50
	jsMaxReports        = 500
	jsDefaultMaxBody    = 1 << 20
	jsMaxBody           = 8 << 20
	jsMaxCallStack      = 1024
	jsMaxLineLen        = 4096
	jsMaxRunsKept       = 200
)

// JSCaps bounds one run. Zero values take the defaults above; values above the hard caps are clamped.
type JSCaps struct {
	TimeoutMs  int64
	MaxHeap    int64
	MaxOutput  int
	MaxReports int
	MaxBody    int
}

func (c JSCaps) normalized() JSCaps {
	if c.TimeoutMs <= 0 {
		c.TimeoutMs = jsDefaultTimeoutMs
	}
	if c.TimeoutMs > jsMaxTimeoutMs {
		c.TimeoutMs = jsMaxTimeoutMs
	}
	if c.MaxHeap <= 0 {
		c.MaxHeap = jsDefaultMaxHeap
	}
	if c.MaxOutput <= 0 {
		c.MaxOutput = jsDefaultMaxOutput
	}
	if c.MaxOutput > jsMaxOutputLines {
		c.MaxOutput = jsMaxOutputLines
	}
	if c.MaxReports <= 0 {
		c.MaxReports = jsDefaultMaxReports
	}
	if c.MaxReports > jsMaxReports {
		c.MaxReports = jsMaxReports
	}
	if c.MaxBody <= 0 {
		c.MaxBody = jsDefaultMaxBody
	}
	if c.MaxBody > jsMaxBody {
		c.MaxBody = jsMaxBody
	}
	return c
}

// JSReport is one report(title, severity, detail) call.
type JSReport struct {
	Title    string `json:"title"`
	Severity string `json:"severity"`
	Detail   string `json:"detail"`
}

// JSResult is the outcome of running one script against one flow.
type JSResult struct {
	Reports    []JSReport `json:"reports"`
	Output     []string   `json:"output"`
	Errors     []string   `json:"errors"`
	TimedOut   bool       `json:"timedOut"`
	HeapCapped bool       `json:"heapCapped"`
	DurationMs int64      `json:"durationMs"`
	OK         bool       `json:"ok"`
}

// ExtensionRun is the persisted record of one script execution, surfaced in
// Extensions -> Output | Errors.
type ExtensionRun struct {
	ID          int64    `json:"id"`
	ExtensionID int64    `json:"extensionId"`
	Name        string   `json:"name"`
	FlowID      int64    `json:"flowId"`
	URL         string   `json:"url"`
	OK          bool     `json:"ok"`
	TimedOut    bool     `json:"timedOut"`
	DurationMs  int64    `json:"durationMs"`
	Output      []string `json:"output"`
	Errors      []string `json:"errors"`
	Reports     []string `json:"reports"`
	CreatedAt   int64    `json:"createdAt"`
}

// headersLower builds a lower-case name -> last value map so a script reads headers with one casing.
func headersLower(hs []Header) map[string]string {
	out := map[string]string{}
	for _, h := range hs {
		out[strings.ToLower(strings.TrimSpace(h.Name))] = h.Value
	}
	return out
}

func messageBodyText(m Message) string {
	if m.BodyText != "" {
		return m.BodyText
	}
	if m.BodyBase64 != "" {
		return m.BodyBase64
	}
	return ""
}

// runJSCheckBody executes body against flow under caps. It never panics out: a panic inside goja is
// recovered and reported as an error, because a check must not be able to kill a scan.
func runJSCheckBody(name, body string, flow Flow, caps JSCaps) JSResult {
	caps = caps.normalized()
	res := JSResult{Reports: []JSReport{}, Output: []string{}, Errors: []string{}}
	started := time.Now()
	defer func() {
		if r := recover(); r != nil {
			res.Errors = append(res.Errors, fmt.Sprintf("runtime panic: %v", r))
			res.OK = false
		}
		res.DurationMs = time.Since(started).Milliseconds()
	}()

	vm := goja.New()
	vm.SetMaxCallStackSize(jsMaxCallStack)

	var outMu sync.Mutex
	addOutput := func(vals ...goja.Value) {
		outMu.Lock()
		defer outMu.Unlock()
		if len(res.Output) >= caps.MaxOutput {
			return
		}
		parts := make([]string, 0, len(vals))
		for _, v := range vals {
			if v == nil || goja.IsUndefined(v) || goja.IsNull(v) {
				parts = append(parts, "")
				continue
			}
			s := v.String()
			if len(s) > jsMaxLineLen {
				s = s[:jsMaxLineLen] + "…" // keep the line from eating the pane
			}
			parts = append(parts, s)
		}
		res.Output = append(res.Output, strings.Join(parts, " "))
	}
	vm.Set("log", func(c goja.FunctionCall) goja.Value { addOutput(c.Arguments...); return goja.Undefined() })
	vm.Set("print", func(c goja.FunctionCall) goja.Value { addOutput(c.Arguments...); return goja.Undefined() })
	console := vm.NewObject()
	_ = console.Set("log", func(c goja.FunctionCall) goja.Value { addOutput(c.Arguments...); return goja.Undefined() })
	_ = console.Set("warn", func(c goja.FunctionCall) goja.Value { addOutput(c.Arguments...); return goja.Undefined() })
	_ = console.Set("error", func(c goja.FunctionCall) goja.Value { addOutput(c.Arguments...); return goja.Undefined() })
	vm.Set("console", console)

	addReport := func(c goja.FunctionCall) goja.Value {
		arg := func(i int) string {
			if i < len(c.Arguments) {
				v := c.Arguments[i]
				if v != nil && !goja.IsUndefined(v) && !goja.IsNull(v) {
					return v.String()
				}
			}
			return ""
		}
		if len(res.Reports) >= caps.MaxReports {
			return goja.Undefined()
		}
		title := strings.TrimSpace(arg(0))
		if title == "" {
			title = strings.TrimSpace(name)
		}
		sev := strings.ToLower(strings.TrimSpace(arg(1)))
		if sev == "" {
			sev = "info"
		}
		if !scanOneOf(sev, customCheckSeverities) {
			sev = "info" // unknown severities fall back rather than aborting the script's other work
		}
		detail := strings.TrimSpace(arg(2))
		if len(detail) > jsMaxLineLen*4 {
			detail = detail[:jsMaxLineLen*4] + "…"
		}
		res.Reports = append(res.Reports, JSReport{Title: title, Severity: sev, Detail: detail})
		return goja.Undefined()
	}
	vm.Set("report", addReport)
	vm.Set("issue", addReport)

	truncBody := func(s string) (string, bool) {
		if len(s) > caps.MaxBody {
			return s[:caps.MaxBody], true
		}
		return s, false
	}

	reqBody, reqCut := truncBody(messageBodyText(flow.Request))
	req := vm.NewObject()
	_ = req.Set("method", flow.Method)
	_ = req.Set("url", flow.URL)
	_ = req.Set("path", flow.Path)
	_ = req.Set("host", flow.Host)
	_ = req.Set("scheme", flow.Scheme)
	_ = req.Set("port", flow.Port)
	_ = req.Set("body", reqBody)
	_ = req.Set("bodyTruncated", reqCut)
	_ = req.Set("headers", headersLower(flow.Request.Headers))
	vm.Set("request", req)

	respBody, respCut := truncBody(messageBodyText(flow.Response))
	resp := vm.NewObject()
	_ = resp.Set("status", flow.Status)
	_ = resp.Set("mime", flow.Mime)
	_ = resp.Set("body", respBody)
	_ = resp.Set("bodyTruncated", respCut)
	_ = resp.Set("headers", headersLower(flow.Response.Headers))
	_ = resp.Set("hasResponse", flow.HasResponse)
	vm.Set("response", resp)

	program, err := goja.Compile(name, body, true)
	if err != nil {
		res.Errors = append(res.Errors, "syntax: "+strings.TrimSpace(err.Error()))
		return res
	}

	// Wall clock and heap watchdog. Both interrupt the vm; which one fired is remembered so the
	// result can say why the script stopped.
	var timedOut, heapCapped atomic.Bool
	timer := time.AfterFunc(time.Duration(caps.TimeoutMs)*time.Millisecond, func() {
		timedOut.Store(true)
		vm.Interrupt("time limit exceeded")
	})
	defer timer.Stop()

	stopWatch := make(chan struct{})
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	base := ms.HeapAlloc
	go func() {
		t := time.NewTicker(20 * time.Millisecond)
		defer t.Stop()
		for {
			select {
			case <-stopWatch:
				return
			case <-t.C:
				var m runtime.MemStats
				runtime.ReadMemStats(&m)
				if int64(m.HeapAlloc) > int64(base)+caps.MaxHeap {
					heapCapped.Store(true)
					vm.Interrupt("memory limit exceeded")
					return
				}
			}
		}
	}()

	_, err = vm.RunProgram(program)
	close(stopWatch)

	if err != nil {
		switch {
		case timedOut.Load():
			res.TimedOut = true
			res.Errors = append(res.Errors, fmt.Sprintf("time limit exceeded after %d ms", caps.TimeoutMs))
		case heapCapped.Load():
			res.HeapCapped = true
			res.Errors = append(res.Errors, fmt.Sprintf("memory limit exceeded (%d MiB)", caps.MaxHeap>>20))
		default:
			res.Errors = append(res.Errors, strings.TrimSpace(err.Error()))
		}
		res.OK = false
		return res
	}
	res.OK = len(res.Errors) == 0
	return res
}

// validateJSExtension refuses a check whose JavaScript does not compile, at save time — the same
// courtesy the JSON checks get, so a typo surfaces in the editor instead of silently never running.
func validateJSExtension(name, body string) error {
	if strings.TrimSpace(body) == "" {
		return fmt.Errorf("script body is empty — paste a JavaScript check")
	}
	if _, err := goja.Compile(name, body, true); err != nil {
		return fmt.Errorf("javascript: %v", err)
	}
	return nil
}

func isJSLanguage(lang string) bool {
	switch strings.ToLower(strings.TrimSpace(lang)) {
	case "javascript", "js":
		return true
	}
	return false
}

// jsPassiveIssues runs every enabled JavaScript check against a flow, recording a run for each.
// Reports become issues with the same "custom-<extension id>" check id the JSON checks use, so the
// Scanner rule policy and the Issues view treat both kinds identically.
func jsPassiveIssues(store *Store, exts []ExtensionItem, flow Flow) []Issue {
	var out []Issue
	for _, ext := range exts {
		if ext.Kind != "check" || !isJSLanguage(ext.Language) || !ext.Enabled {
			continue
		}
		res := runJSCheckBody(ext.Name, ext.Body, flow, JSCaps{})
		recordExtensionRun(store, ext, flow, res)
		cid := fmt.Sprintf("custom-%d", ext.ID)
		for _, rep := range res.Reports {
			evidence := rep.Detail
			if evidence == "" {
				evidence = "JavaScript check reported: " + rep.Title
			}
			out = append(out, Issue{
				CheckID: cid, Title: rep.Title, Severity: rep.Severity, Confidence: "firm",
				Kind: "passive", Family: "custom", FlowID: flow.ID, Host: flow.Host, URL: flow.URL,
				Method: flow.Method, Path: flow.Path, Parameter: "", Evidence: evidence,
				Description: "Reported by JavaScript extension check " + ext.Name + ".",
				Remediation: "", References: []string{}, Status: "New", CreatedAt: nowMs(),
				Fingerprint: issueFingerprint(cid, flow.URL, "", evidence),
			})
		}
	}
	return out
}

// --- persistence for the Output / Errors panes -------------------------------------------------

func recordExtensionRun(store *Store, ext ExtensionItem, flow Flow, res JSResult) {
	if store == nil {
		return
	}
	run := ExtensionRun{
		ExtensionID: ext.ID, Name: ext.Name, FlowID: flow.ID, URL: flow.URL,
		OK: res.OK, TimedOut: res.TimedOut, DurationMs: res.DurationMs,
		Output: res.Output, Errors: res.Errors, Reports: []string{}, CreatedAt: nowMs(),
	}
	for _, r := range res.Reports {
		run.Reports = append(run.Reports, fmt.Sprintf("[%s] %s", r.Severity, r.Title))
	}
	_ = store.InsertExtensionRun(&run)
}

// ExtensionRuns returns the newest runs first. limit <= 0 returns the default page.
func (a *App) ExtensionRuns(limit int) []ExtensionRun {
	if a.store == nil {
		return []ExtensionRun{}
	}
	runs, err := a.store.ListExtensionRuns(limit)
	if err != nil {
		return []ExtensionRun{}
	}
	if runs == nil {
		return []ExtensionRun{}
	}
	return runs
}

// ClearExtensionRuns empties the log; the panes then show "no runs yet" rather than stale errors.
func (a *App) ClearExtensionRuns() bool {
	if a.store == nil {
		return false
	}
	return a.store.ClearExtensionRuns() == nil
}

// sortRunsNewestFirst is used by tests to assert ordering without depending on SQL ordering.
func sortRunsNewestFirst(runs []ExtensionRun) []ExtensionRun {
	out := append([]ExtensionRun(nil), runs...)
	sort.Slice(out, func(i, j int) bool {
		if out[i].CreatedAt != out[j].CreatedAt {
			return out[i].CreatedAt > out[j].CreatedAt
		}
		return out[i].ID > out[j].ID
	})
	return out
}
