package main

// R79 P25 — the Extender APIs: dkproxy's counterpart to Burp's Extender
// (`burpextender.BurpExtension.initialize(MontoyaApi api)`).
//
// A library entry of kind "script" with language "javascript" is a JavaScript extension. When it
// is enabled and the project loads it, its body is executed in a sandboxed goja VM and — if it
// defines `initialize(api)` — it receives the dkproxy extension API:
//
//	function initialize(api) {
//	  api.version                       // "dkproxy/<version>"
//	  api.log(...args)                  // Extensions → APIs → Output
//	  api.issue(title, severity, detail)// an issue (from onResponse / scanCheck)
//	  api.onRequest(fn)                 // fn(request) -> optional {method, path, body, headers}
//	  api.onResponse(fn)                // fn(request, response) -> report issues through api.issue
//	  api.scanCheck(fn)                 // fn(request, response) during a passive scan
//	  api.uiTab(title, fn)              // fn() -> HTML string shown in Extensions → APIs
//	}
//
// The hooks fire for real: onRequest rewrites proxy + Repeater/Intruder sends before they go
// upstream, onResponse runs after the response is assembled, scanCheck runs inside the passive
// scan, uiTab is rendered into the Extensions page. Each extension keeps its own VM, guarded by a
// mutex; every hook call is bounded by JSCaps (wall clock, heap, output, reports, body size) and a
// failure is recorded on the run and never propagates into the proxy or the scan.

import (
	"fmt"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/dop251/goja"
)

// ExtensionTab is one UI tab contributed by a uiTab hook.
type ExtensionTab struct {
	Extension string `json:"extension"`
	Title     string `json:"title"`
	HTML      string `json:"html"`
	Error     string `json:"error,omitempty"`
}

// ExtensionLoaded is the live state of one loaded JS extension.
type ExtensionLoaded struct {
	ID        int64          `json:"id"`
	Name      string         `json:"name"`
	Hooks     []string       `json:"hooks"`
	Calls     map[string]int `json:"calls"`
	Errors    []string       `json:"errors"`
	Output    []string       `json:"output"`
	LoadError string         `json:"loadError,omitempty"`
}

type jsExt struct {
	id   int64
	name string

	mu         sync.Mutex
	vm         *goja.Runtime
	onRequest  goja.Callable
	onResponse goja.Callable
	scanCheck  goja.Callable
	tabFns     []tabFn
	// R79 P63 — the second-tier capabilities (extension_extra.go).
	editorTabFns []tabFn
	menuFns      []menuFn
	inSend       atomic.Bool // true while an api.sendRequest() is in flight (pauses the wall clock)

	calls     map[string]int
	errors    []string
	output    []string
	loadError string
}

type tabFn struct {
	title string
	fn    goja.Callable
}

type menuFn struct {
	label string
	fn    goja.Callable
}

const (
	extMaxErrors = 20
	extMaxOutput = 100
	extMaxTabs   = 8
)

// ExtRuntime owns the loaded JS extensions of the current project.
type ExtRuntime struct {
	mu       sync.RWMutex
	store    *Store
	exts     []*jsExt
	loadedAt int64
	active   atomic.Bool // true when at least one hook is registered
	caps     JSCaps
	// R79 P63 — the outbound sender api.sendRequest() uses (wired to the proxy engine by the App).
	sender ExtSender
}

func NewExtRuntime(store *Store) *ExtRuntime {
	rt := &ExtRuntime{store: store, caps: JSCaps{TimeoutMs: jsDefaultTimeoutMs, MaxHeap: jsDefaultMaxHeap, MaxOutput: jsDefaultMaxOutput, MaxReports: jsDefaultMaxReports, MaxBody: jsDefaultMaxBody}}
	rt.active.Store(false)
	return rt
}

// SetStore swaps the project store (project switch) and forgets the old extensions.
func (rt *ExtRuntime) SetStore(store *Store) {
	rt.mu.Lock()
	rt.store = store
	rt.exts = nil
	rt.loadedAt = 0
	rt.mu.Unlock()
	rt.active.Store(false)
}

// HasHooks is the fast path the request pipeline asks before doing anything.
func (rt *ExtRuntime) HasHooks() bool { return rt != nil && rt.active.Load() }

// Reload (re)loads every enabled JavaScript library entry of the current project and runs its
// initialize(api). Entries that fail to load are kept with their LoadError so the UI can show it.
func (rt *ExtRuntime) Reload() {
	if rt == nil {
		return
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	rt.exts = nil
	rt.active.Store(false)
	rt.loadedAt = nowMs()
	if rt.store == nil {
		return
	}
	items, err := rt.store.ListExtensions()
	if err != nil {
		return
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].ID < items[j].ID })
	for _, it := range items {
		if !it.Enabled || !strings.EqualFold(strings.TrimSpace(it.Kind), "script") || !isJSLanguage(it.Language) {
			continue
		}
		if strings.TrimSpace(it.Body) == "" {
			continue
		}
		ex := rt.loadOne(it)
		rt.exts = append(rt.exts, ex)
		if ex.onRequest != nil || ex.onResponse != nil || ex.scanCheck != nil || len(ex.tabFns) > 0 {
			rt.active.Store(true)
		}
	}
}

// loadOne builds a VM for one extension and calls its initialize(api).
func (rt *ExtRuntime) loadOne(it ExtensionItem) *jsExt {
	ex := &jsExt{id: it.ID, name: it.Name, calls: map[string]int{}}
	vm := goja.New()
	vm.SetMaxCallStackSize(jsMaxCallStack)
	ex.vm = vm

	output := func(vals ...goja.Value) {
		if len(ex.output) >= extMaxOutput {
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
				s = s[:jsMaxLineLen] + "…"
			}
			parts = append(parts, s)
		}
		ex.output = append(ex.output, strings.Join(parts, " "))
	}
	vm.Set("log", func(c goja.FunctionCall) goja.Value { output(c.Arguments...); return goja.Undefined() })
	vm.Set("print", func(c goja.FunctionCall) goja.Value { output(c.Arguments...); return goja.Undefined() })
	console := vm.NewObject()
	_ = console.Set("log", func(c goja.FunctionCall) goja.Value { output(c.Arguments...); return goja.Undefined() })
	_ = console.Set("warn", func(c goja.FunctionCall) goja.Value { output(c.Arguments...); return goja.Undefined() })
	_ = console.Set("error", func(c goja.FunctionCall) goja.Value { output(c.Arguments...); return goja.Undefined() })
	vm.Set("console", console)

	api := vm.NewObject()
	_ = api.Set("version", "dkproxy/"+strings.TrimSpace(appVersion))
	_ = api.Set("name", it.Name)
	_ = api.Set("log", func(c goja.FunctionCall) goja.Value { output(c.Arguments...); return goja.Undefined() })
	_ = api.Set("issue", func(c goja.FunctionCall) goja.Value {
		// outside a hook there is no flow to attach an issue to; the text still reaches Output
		args := []string{}
		for _, a := range c.Arguments {
			args = append(args, a.String())
		}
		if len(ex.errors) < extMaxErrors {
			ex.errors = append(ex.errors, "api.issue() called outside onResponse/scanCheck: "+strings.Join(args, " "))
		}
		return goja.Undefined()
	})
	register := func(hook string, dst *goja.Callable) func(c goja.FunctionCall) goja.Value {
		return func(c goja.FunctionCall) goja.Value {
			if len(c.Arguments) == 0 {
				return goja.Undefined()
			}
			fn, ok := goja.AssertFunction(c.Arguments[0])
			if !ok {
				if len(ex.errors) < extMaxErrors {
					ex.errors = append(ex.errors, fmt.Sprintf("api.%s() expects a function", hook))
				}
				return goja.Undefined()
			}
			*dst = fn
			return goja.Undefined()
		}
	}
	_ = api.Set("onRequest", register("onRequest", &ex.onRequest))
	_ = api.Set("onResponse", register("onResponse", &ex.onResponse))
	_ = api.Set("scanCheck", register("scanCheck", &ex.scanCheck))
	_ = api.Set("uiTab", func(c goja.FunctionCall) goja.Value {
		if len(c.Arguments) < 2 {
			if len(ex.errors) < extMaxErrors {
				ex.errors = append(ex.errors, "api.uiTab(title, renderFn) needs two arguments")
			}
			return goja.Undefined()
		}
		title := strings.TrimSpace(c.Arguments[0].String())
		fn, ok := goja.AssertFunction(c.Arguments[1])
		if !ok || title == "" || len(ex.tabFns) >= extMaxTabs {
			return goja.Undefined()
		}
		ex.tabFns = append(ex.tabFns, tabFn{title: title, fn: fn})
		return goja.Undefined()
	})
	vm.Set("api", api)

	// R79 P63 — the capability APIs (extension_extra.go): outbound HTTP, captured traffic,
	// extension editor tabs, flow context-menu items and per-extension settings.
	_ = api.Set("sendRequest", func(c goja.FunctionCall) goja.Value {
		out := vm.NewObject()
		fail := func(msg string) goja.Value { _ = out.Set("error", msg); return out }
		if len(c.Arguments) == 0 {
			return fail("sendRequest({url, method?, headers?, body?}) needs an argument")
		}
		so, ok := c.Arguments[0].(*goja.Object)
		if !ok || so == nil {
			return fail("sendRequest expects an object: {url, method?, headers?, body?}")
		}
		spec := ExtSendSpec{Method: "GET"}
		str := func(k string) string {
			v := so.Get(k)
			if v == nil || goja.IsUndefined(v) || goja.IsNull(v) {
				return ""
			}
			return v.String()
		}
		spec.URL = strings.TrimSpace(str("url"))
		if m := strings.TrimSpace(str("method")); m != "" {
			spec.Method = normalizeMethod(m)
		}
		spec.Body = str("body")
		if hv := so.Get("headers"); hv != nil && !goja.IsUndefined(hv) && !goja.IsNull(hv) {
			if ho, ok := hv.(*goja.Object); ok {
				spec.Headers = map[string]string{}
				for _, k := range ho.Keys() {
					v := ho.Get(k)
					if v == nil || goja.IsUndefined(v) || goja.IsNull(v) {
						continue
					}
					spec.Headers[k] = v.String()
				}
			}
		}
		if tv := so.Get("timeoutMs"); tv != nil && !goja.IsUndefined(tv) && !goja.IsNull(tv) {
			spec.TimeoutMs = int(tv.ToInteger())
		}
		res := rt.sendFromAPI(ex, spec)
		if res.Error != "" {
			return fail(res.Error)
		}
		_ = out.Set("status", res.Status)
		_ = out.Set("mime", res.Mime)
		_ = out.Set("ms", res.Ms)
		_ = out.Set("id", res.ID)
		_ = out.Set("url", res.URL)
		hb := vm.NewObject()
		for k, v := range res.Headers {
			_ = hb.Set(strings.ToLower(k), v)
		}
		_ = out.Set("headers", hb)
		body := res.Body
		if max := rt.caps.normalized().MaxBody; len(body) > max {
			body = body[:max]
		}
		_ = out.Set("body", body)
		ex.calls["sendRequest"]++
		return out
	})
	_ = api.Set("history", func(c goja.FunctionCall) goja.Value {
		limit := 50
		query, source := "", ""
		if len(c.Arguments) > 0 && c.Arguments[0] != nil && !goja.IsUndefined(c.Arguments[0]) && !goja.IsNull(c.Arguments[0]) {
			if o, ok := c.Arguments[0].(*goja.Object); ok {
				if v := o.Get("limit"); v != nil && !goja.IsUndefined(v) && !goja.IsNull(v) {
					limit = int(v.ToInteger())
				}
				if v := o.Get("query"); v != nil && !goja.IsUndefined(v) && !goja.IsNull(v) {
					query = v.String()
				}
				if v := o.Get("source"); v != nil && !goja.IsUndefined(v) && !goja.IsNull(v) {
					source = v.String()
				}
			} else if n := c.Arguments[0].ToInteger(); n > 0 {
				limit = int(n)
			}
		}
		if limit <= 0 || limit > 500 {
			limit = 50
		}
		arr := vm.NewArray()
		if rt.store == nil {
			return arr
		}
		var flows []Flow
		var err error
		if source != "" {
			flows, _, err = rt.store.ListFlowsBySource(source, limit, 0, query)
		} else {
			flows, _, err = rt.store.ListFlows(limit, 0, query)
		}
		if err != nil {
			return arr
		}
		for i, f := range flows {
			_ = arr.Set(strconv.FormatInt(int64(i), 10), jsHistoryObject(vm, f))
		}
		return arr
	})
	_ = api.Set("flow", func(c goja.FunctionCall) goja.Value {
		if len(c.Arguments) == 0 || rt.store == nil {
			return goja.Null()
		}
		f, err := rt.store.GetFlow(c.Arguments[0].ToInteger())
		if err != nil || f.ID == 0 {
			return goja.Null()
		}
		return rt.jsMenuFlowObject(vm, f)
	})
	_ = api.Set("editorTab", func(c goja.FunctionCall) goja.Value {
		if len(c.Arguments) < 2 {
			if len(ex.errors) < extMaxErrors {
				ex.errors = append(ex.errors, "api.editorTab(title, renderFn) needs two arguments")
			}
			return goja.Undefined()
		}
		title := strings.TrimSpace(c.Arguments[0].String())
		fn, ok := goja.AssertFunction(c.Arguments[1])
		if !ok || title == "" || len(ex.editorTabFns) >= extMaxTabs {
			return goja.Undefined()
		}
		ex.editorTabFns = append(ex.editorTabFns, tabFn{title: title, fn: fn})
		return goja.Undefined()
	})
	_ = api.Set("contextMenu", func(c goja.FunctionCall) goja.Value {
		if len(c.Arguments) < 2 {
			if len(ex.errors) < extMaxErrors {
				ex.errors = append(ex.errors, "api.contextMenu(label, fn) needs two arguments")
			}
			return goja.Undefined()
		}
		label := strings.TrimSpace(c.Arguments[0].String())
		fn, ok := goja.AssertFunction(c.Arguments[1])
		if !ok || label == "" || len(ex.menuFns) >= extMaxTabs {
			return goja.Undefined()
		}
		ex.menuFns = append(ex.menuFns, menuFn{label: label, fn: fn})
		return goja.Undefined()
	})
	_ = api.Set("getSetting", func(c goja.FunctionCall) goja.Value {
		if len(c.Arguments) == 0 || rt.store == nil {
			return goja.Undefined()
		}
		return vm.ToValue(rt.store.GetAgentMeta(extSettingKey(ex, c.Arguments[0].String()), ""))
	})
	_ = api.Set("setSetting", func(c goja.FunctionCall) goja.Value {
		if len(c.Arguments) < 2 || rt.store == nil {
			return vm.ToValue(false)
		}
		if err := rt.store.SetAgentMeta(extSettingKey(ex, c.Arguments[0].String()), c.Arguments[1].String()); err != nil {
			return vm.ToValue(false)
		}
		return vm.ToValue(true)
	})

	// R79 P63 — the same capabilities, grouped by family the way Burp's Extender API is organised
	// (http / proxy / scanner / ui / persistence). The namespaces are thin aliases over the flat
	// functions above, so `api.http.send()` and `api.sendRequest()` are the same call.
	callIssue := func(c goja.FunctionCall) goja.Value {
		// api.issue is swapped per hook call (the collector), so resolve it at call time
		v := api.Get("issue")
		if fn, ok := goja.AssertFunction(v); ok {
			if out, err := fn(api, c.Arguments...); err == nil {
				return out
			}
		}
		return goja.Undefined()
	}
	bind := func(dst *goja.Object, name, key string) { _ = dst.Set(name, api.Get(key)) }
	httpNS := vm.NewObject()
	bind(httpNS, "send", "sendRequest")
	bind(httpNS, "sendRequest", "sendRequest")
	_ = api.Set("http", httpNS)
	proxyNS := vm.NewObject()
	bind(proxyNS, "history", "history")
	bind(proxyNS, "flow", "flow")
	bind(proxyNS, "onRequest", "onRequest")
	bind(proxyNS, "onResponse", "onResponse")
	_ = api.Set("proxy", proxyNS)
	scannerNS := vm.NewObject()
	bind(scannerNS, "scanCheck", "scanCheck")
	_ = scannerNS.Set("issue", callIssue)
	_ = api.Set("scanner", scannerNS)
	uiNS := vm.NewObject()
	bind(uiNS, "tab", "uiTab")
	bind(uiNS, "uiTab", "uiTab")
	bind(uiNS, "editorTab", "editorTab")
	bind(uiNS, "contextMenu", "contextMenu")
	_ = api.Set("ui", uiNS)
	persistNS := vm.NewObject()
	bind(persistNS, "get", "getSetting")
	bind(persistNS, "set", "setSetting")
	_ = api.Set("persistence", persistNS)

	prog, err := goja.Compile(it.Name, it.Body, true)
	if err != nil {
		ex.loadError = "syntax: " + strings.TrimSpace(err.Error())
		return ex
	}
	if _, err := rt.callLocked(ex, "initialize", func() (goja.Value, error) {
		return vm.RunProgram(prog)
	}); err != nil {
		ex.loadError = strings.TrimSpace(err.Error())
		return ex
	}
	// run initialize(api) when the script defines it
	if v := vm.Get("initialize"); v != nil && !goja.IsUndefined(v) && !goja.IsNull(v) {
		initFn, ok := goja.AssertFunction(v)
		if !ok {
			ex.loadError = "initialize is not a function"
			return ex
		}
		if _, err := rt.callLocked(ex, "initialize", func() (goja.Value, error) { return initFn(goja.Undefined(), api) }); err != nil {
			ex.loadError = strings.TrimSpace(err.Error())
			return ex
		}
	}
	return ex
}

// callLocked runs fn on the extension's VM under the wall-clock / heap caps. Callers must hold ex.mu.
func (rt *ExtRuntime) callLocked(ex *jsExt, hook string, fn func() (goja.Value, error)) (goja.Value, error) {
	caps := rt.caps.normalized()
	var timedOut, heapCapped atomic.Bool
	ex.vm.ClearInterrupt()
	// R79 P63: while an api.sendRequest() is in flight the wall clock is pushed out (the request
	// carries its own deadline); every other hook keeps the normal budget.
	var timer *time.Timer
	timer = time.AfterFunc(time.Duration(caps.TimeoutMs)*time.Millisecond, func() {
		if ex.inSend.Load() {
			timer.Reset(time.Duration(caps.TimeoutMs) * time.Millisecond)
			return
		}
		timedOut.Store(true)
		ex.vm.Interrupt("time limit exceeded")
	})
	defer timer.Stop()
	done := make(chan struct{})
	defer close(done)
	go func() {
		t := time.NewTicker(25 * time.Millisecond)
		defer t.Stop()
		start := time.Now()
		var base uint64
		if ms, ok := heapSnapshot(); ok {
			base = ms
		}
		for {
			select {
			case <-done:
				return
			case <-t.C:
				if cur, ok := heapSnapshot(); ok && base > 0 && cur > base+uint64(caps.MaxHeap) {
					heapCapped.Store(true)
					ex.vm.Interrupt("memory limit exceeded")
					return
				}
				if time.Since(start) > time.Duration(caps.TimeoutMs+2000)*time.Millisecond {
					return
				}
			}
		}
	}()
	v, err := fn()
	if r := recover(); r != nil {
		err = fmt.Errorf("panic: %v", r)
	}
	if err != nil {
		msg := strings.TrimSpace(err.Error())
		switch {
		case timedOut.Load():
			msg = fmt.Sprintf("%s timed out after %d ms", hook, caps.TimeoutMs)
		case heapCapped.Load():
			msg = fmt.Sprintf("%s exceeded the %d MiB heap cap", hook, caps.MaxHeap>>20)
		}
		if len(ex.errors) < extMaxErrors {
			ex.errors = append(ex.errors, msg)
		}
		if je, ok := err.(*goja.Exception); ok {
			return goja.Undefined(), fmt.Errorf("%s", strings.TrimSpace(je.Error()))
		}
		return goja.Undefined(), fmt.Errorf("%s", msg)
	}
	return v, nil
}

// jsRequestObject builds the `request` argument the hooks see.
func (rt *ExtRuntime) jsRequestObject(vm *goja.Runtime, flow Flow) *goja.Object {
	caps := rt.caps.normalized()
	body := messageBodyText(flow.Request)
	cut := false
	if len(body) > caps.MaxBody {
		body, cut = body[:caps.MaxBody], true
	}
	obj := vm.NewObject()
	_ = obj.Set("method", flow.Method)
	_ = obj.Set("url", flow.URL)
	_ = obj.Set("path", flow.Path)
	_ = obj.Set("host", flow.Host)
	_ = obj.Set("scheme", flow.Scheme)
	_ = obj.Set("port", flow.Port)
	_ = obj.Set("body", body)
	_ = obj.Set("bodyTruncated", cut)
	_ = obj.Set("headers", headersLower(flow.Request.Headers))
	return obj
}

func (rt *ExtRuntime) jsResponseObject(vm *goja.Runtime, flow Flow) *goja.Object {
	caps := rt.caps.normalized()
	body := messageBodyText(flow.Response)
	cut := false
	if len(body) > caps.MaxBody {
		body, cut = body[:caps.MaxBody], true
	}
	obj := vm.NewObject()
	_ = obj.Set("status", flow.Status)
	_ = obj.Set("mime", flow.Mime)
	_ = obj.Set("body", body)
	_ = obj.Set("bodyTruncated", cut)
	_ = obj.Set("hasResponse", flow.HasResponse)
	_ = obj.Set("headers", headersLower(flow.Response.Headers))
	return obj
}

// OnRequest runs every onRequest hook. A hook may return an object {method, path, body, headers}
// — what it returns replaces the request before it goes upstream (the flow is marked Edited).
// It returns the number of extensions that changed something.
func (rt *ExtRuntime) OnRequest(flow *Flow) int {
	if !rt.HasHooks() || flow == nil {
		return 0
	}
	rt.mu.RLock()
	exts := append([]*jsExt(nil), rt.exts...)
	rt.mu.RUnlock()
	changed := 0
	for _, ex := range exts {
		if ex.onRequest == nil {
			continue
		}
		ex.mu.Lock()
		req := rt.jsRequestObject(ex.vm, *flow)
		var ret goja.Value
		_, err := rt.callLocked(ex, "onRequest", func() (goja.Value, error) {
			v, cerr := ex.onRequest(goja.Undefined(), req)
			ret = v
			return v, cerr
		})
		if err == nil {
			ex.calls["onRequest"]++
			if obj, ok := ret.(*goja.Object); ok && obj != nil {
				if applyJSRequestEdits(flow, obj) {
					changed++
					ex.calls["onRequest.changed"]++
				}
			}
		}
		ex.mu.Unlock()
	}
	return changed
}

// applyJSRequestEdits copies {method, path, body, headers} from a hook's return value onto flow.
func applyJSRequestEdits(flow *Flow, obj *goja.Object) bool {
	changed := false
	str := func(key string) (string, bool) {
		v := obj.Get(key)
		if v == nil || goja.IsUndefined(v) || goja.IsNull(v) {
			return "", false
		}
		return v.String(), true
	}
	if m, ok := str("method"); ok && strings.TrimSpace(m) != "" {
		nm := normalizeMethod(m)
		if nm != flow.Method {
			flow.Method = nm
			changed = true
		}
	}
	if p, ok := str("path"); ok && strings.TrimSpace(p) != "" && p != flow.Path {
		flow.Path = p
		changed = true
	}
	bodyChanged := false
	newBody := flow.Request.BodyText
	if b, ok := str("body"); ok && b != flow.Request.BodyText {
		newBody = b
		bodyChanged = true
	}
	if hv := obj.Get("headers"); hv != nil && !goja.IsUndefined(hv) && !goja.IsNull(hv) {
		if hobj, ok := hv.(*goja.Object); ok {
			keys := hobj.Keys()
			if len(keys) > 0 || len(flow.Request.Headers) > 0 {
				hs := make([]Header, 0, len(keys))
				for _, k := range keys {
					v := hobj.Get(k)
					if v == nil || goja.IsUndefined(v) || goja.IsNull(v) {
						continue
					}
					hs = append(hs, Header{Name: k, Value: v.String()})
				}
				if !headersEqual(flow.Request.Headers, hs) {
					flow.Request.Headers = hs
					changed = true
				}
			}
		}
	}
	if bodyChanged {
		hs := flow.Request.Headers
		flow.Request = messageFromBytes(hs, []byte(newBody))
		changed = true
	}
	if changed {
		flow.Edited = true
		flow.ensureURL()
	}
	return changed
}

func headersEqual(a, b []Header) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if !strings.EqualFold(strings.TrimSpace(a[i].Name), strings.TrimSpace(b[i].Name)) || a[i].Value != b[i].Value {
			return false
		}
	}
	return true
}

// hookIssueCollector gathers api.issue() calls made during one hook invocation.
type hookIssue struct {
	Title    string
	Severity string
	Detail   string
}

// OnResponse runs every onResponse hook against a completed flow and turns api.issue() calls into
// stored Issues (checkId "ext-<slug>", fingerprint deduplicated).
func (rt *ExtRuntime) OnResponse(store *Store, flow Flow) int {
	if !rt.HasHooks() {
		return 0
	}
	rt.mu.RLock()
	exts := append([]*jsExt(nil), rt.exts...)
	rt.mu.RUnlock()
	added := 0
	for _, ex := range exts {
		if ex.onResponse == nil {
			continue
		}
		added += rt.runIssueHook(ex, "onResponse", store, flow)
	}
	return added
}

// ScanChecks runs every scanCheck hook and returns the issues to insert into the scan run.
func (rt *ExtRuntime) ScanChecks(store *Store, flow Flow) []Issue {
	if !rt.HasHooks() {
		return nil
	}
	rt.mu.RLock()
	exts := append([]*jsExt(nil), rt.exts...)
	rt.mu.RUnlock()
	out := []Issue{}
	for _, ex := range exts {
		if ex.scanCheck == nil {
			continue
		}
		out = append(out, rt.collectIssues(ex, "scanCheck", store, flow)...)
	}
	return out
}

func (rt *ExtRuntime) runIssueHook(ex *jsExt, hook string, store *Store, flow Flow) int {
	iss := rt.collectIssues(ex, hook, store, flow)
	for i := range iss {
		if inserted, err := store.InsertIssue(&iss[i]); err == nil && inserted {
			return 1
		}
	}
	return 0
}

// collectIssues runs one issue-reporting hook with an api.issue() collector bound to the call.
func (rt *ExtRuntime) collectIssues(ex *jsExt, hook string, store *Store, flow Flow) []Issue {
	caps := rt.caps.normalized()
	ex.mu.Lock()
	defer ex.mu.Unlock()

	reports := []hookIssue{}
	prevIssue := ex.vm.Get("api").(*goja.Object).Get("issue")
	collector := func(c goja.FunctionCall) goja.Value {
		arg := func(i int) string {
			if i < len(c.Arguments) {
				v := c.Arguments[i]
				if v != nil && !goja.IsUndefined(v) && !goja.IsNull(v) {
					return strings.TrimSpace(v.String())
				}
			}
			return ""
		}
		if len(reports) >= caps.MaxReports {
			return goja.Undefined()
		}
		title := arg(0)
		if title == "" {
			title = ex.name
		}
		sev := strings.ToLower(arg(1))
		if !scanOneOf(sev, customCheckSeverities) {
			sev = "info"
		}
		detail := arg(2)
		if len(detail) > jsMaxLineLen*4 {
			detail = detail[:jsMaxLineLen*4] + "…"
		}
		reports = append(reports, hookIssue{Title: title, Severity: sev, Detail: detail})
		return goja.Undefined()
	}
	apiObj := ex.vm.Get("api").(*goja.Object)
	_ = apiObj.Set("issue", collector)
	defer func() { _ = apiObj.Set("issue", prevIssue) }()

	req := rt.jsRequestObject(ex.vm, flow)
	resp := rt.jsResponseObject(ex.vm, flow)
	var fn goja.Callable
	if hook == "scanCheck" {
		fn = ex.scanCheck
	} else {
		fn = ex.onResponse
	}
	if _, err := rt.callLocked(ex, hook, func() (goja.Value, error) {
		return fn(goja.Undefined(), req, resp)
	}); err == nil {
		ex.calls[hook]++
	}

	slug := extSlug(ex.name)
	out := make([]Issue, 0, len(reports))
	for _, r := range reports {
		checkID := "ext-" + slug
		out = append(out, Issue{
			CheckID: checkID, Title: r.Title, Severity: r.Severity, Confidence: "firm", Kind: "extension", Family: ex.name,
			FlowID: flow.ID, Host: flow.Host, URL: flow.URL, Method: flow.Method, Path: flow.Path,
			Evidence: r.Detail, Description: r.Detail,
			Fingerprint: issueFingerprint(checkID, flow.URL, r.Title, ""),
		})
	}
	return out
}

func extSlug(name string) string {
	s := strings.ToLower(strings.TrimSpace(name))
	var sb strings.Builder
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			sb.WriteRune(r)
		case r == ' ' || r == '-' || r == '_' || r == '.' || r == ':':
			sb.WriteRune('-')
		}
	}
	out := strings.Trim(sb.String(), "-")
	out = strings.Join(strings.Fields(strings.ReplaceAll(out, "-", " ")), "-")
	if out == "" {
		out = "extension"
	}
	if len(out) > 48 {
		out = out[:48]
	}
	return out
}

// Tabs renders every registered uiTab hook (fresh HTML each call).
func (rt *ExtRuntime) Tabs() []ExtensionTab {
	if !rt.HasHooks() {
		return []ExtensionTab{}
	}
	rt.mu.RLock()
	exts := append([]*jsExt(nil), rt.exts...)
	rt.mu.RUnlock()
	out := []ExtensionTab{}
	for _, ex := range exts {
		if len(ex.tabFns) == 0 {
			continue
		}
		ex.mu.Lock()
		for _, tf := range ex.tabFns {
			tab := ExtensionTab{Extension: ex.name, Title: tf.title}
			v, err := rt.callLocked(ex, "uiTab", func() (goja.Value, error) {
				return tf.fn(goja.Undefined())
			})
			if err != nil {
				tab.Error = strings.TrimSpace(err.Error())
			} else if v != nil && !goja.IsUndefined(v) && !goja.IsNull(v) {
				tab.HTML = v.String()
			}
			ex.calls["uiTab"]++
			out = append(out, tab)
		}
		ex.mu.Unlock()
	}
	return out
}

// Loaded reports the live state of every loaded extension for the Extensions → APIs page.
func (rt *ExtRuntime) Loaded() []ExtensionLoaded {
	if rt == nil {
		return []ExtensionLoaded{}
	}
	rt.mu.RLock()
	defer rt.mu.RUnlock()
	out := make([]ExtensionLoaded, 0, len(rt.exts))
	for _, ex := range rt.exts {
		ex.mu.Lock()
		hooks := []string{}
		if ex.onRequest != nil {
			hooks = append(hooks, "onRequest")
		}
		if ex.onResponse != nil {
			hooks = append(hooks, "onResponse")
		}
		if ex.scanCheck != nil {
			hooks = append(hooks, "scanCheck")
		}
		if len(ex.tabFns) > 0 {
			hooks = append(hooks, "uiTab")
		}
		// R79 P63 — the second-tier capabilities show up as hooks too.
		if len(ex.editorTabFns) > 0 {
			hooks = append(hooks, "editorTab")
		}
		if len(ex.menuFns) > 0 {
			hooks = append(hooks, "contextMenu")
		}
		calls := map[string]int{}
		for k, v := range ex.calls {
			calls[k] = v
		}
		item := ExtensionLoaded{
			ID: ex.id, Name: ex.name, Hooks: hooks, Calls: calls,
			Errors: append([]string{}, ex.errors...), Output: append([]string{}, ex.output...),
			LoadError: ex.loadError,
		}
		ex.mu.Unlock()
		out = append(out, item)
	}
	return out
}

// ExtensionHookStatus reports which hooks have live implementations — the Extensions → APIs page
// renders these flags, so the page cannot claim a hook that is not wired.
func (rt *ExtRuntime) HookStatuses() map[string]string {
	st := map[string]string{"library": "available"}
	loaded := rt.Loaded()
	counts := map[string]int{}
	for _, ex := range loaded {
		for _, h := range ex.Hooks {
			counts[h]++
		}
	}
	for _, h := range []string{"onRequest", "onResponse", "scanCheck", "uiTab", "editorTab", "contextMenu"} {
		st[h] = fmt.Sprintf("available · %d registered", counts[h])
	}
	// The three non-hook capabilities are always on: they are plain functions on the api object.
	for _, h := range []string{"sendRequest", "history", "settings"} {
		st[h] = "available"
	}
	return st
}

// heapSnapshot is a tiny indirection so the watchdog can be unit-tested.
var heapSnapshot = func() (uint64, bool) {
	return heapAllocBytes()
}

// heapAllocBytes is the live heap reading used by the extension heap watchdog.
func heapAllocBytes() (uint64, bool) {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	return ms.HeapAlloc, true
}
