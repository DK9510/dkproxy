package main

// R79 P63 — the Extender API's second tier: the capabilities a Burp extension reaches for beyond the
// four hooks (onRequest / onResponse / scanCheck / uiTab):
//
//	api.sendRequest({method, url, headers, body, timeoutMs})  → {status, mime, headers, body, ms, id, error?}
//	api.history({limit, host, method, source})                → [{id, method, url, host, path, status, mime, source, hasResponse}]
//	api.flow(id)                                              → {…list fields, request:{headers,body}, response:{…}}
//	api.editorTab(title, fn)                                  → a tab in every message editor (Repeater,
//	                                                            Proxy history, Logger, Intruder results);
//	                                                            fn({kind, raw}) → HTML string
//	api.contextMenu(label, fn)                                → an item in the flow row context menu;
//	                                                            fn(flow) → toast message (string)
//	api.getSetting(key) / api.setSetting(key, value)          → per-extension settings stored on the project
//
// Everything here is restriction-aware: a send is persisted as Logger traffic with source
// "extension" (so the user always sees what the app sent on their behalf), an extension's own
// requests skip the extension hooks (re-entrancy: the hook holds ex.mu), and every send is bounded
// by its own deadline.

import (
	"context"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/dop251/goja"
)

// ExtSendSpec is one api.sendRequest() call.
type ExtSendSpec struct {
	Method    string
	URL       string
	Headers   map[string]string
	Body      string
	TimeoutMs int
}

// ExtSendResult is what the engine hands back to api.sendRequest().
type ExtSendResult struct {
	Status  int
	Mime    string
	Headers map[string]string
	Body    string
	Ms      int64
	ID      int64
	URL     string
	Error   string
}

// ExtSender performs one outbound request (the App wires this to the proxy engine).
type ExtSender func(spec ExtSendSpec) ExtSendResult

// ExtensionEditorTab describes one api.editorTab() tab (ExtensionsState.EditorTabs).
type ExtensionEditorTab struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Extension string `json:"extension"`
}

// ExtensionMenuItem describes one api.contextMenu() item (ExtensionsState.MenuItems).
type ExtensionMenuItem struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	Extension string `json:"extension"`
}

// ExtensionTabResult is the reply of App.ExtensionEditorTab: the HTML the tab renders, or the error.
type ExtensionTabResult struct {
	HTML  string `json:"html"`
	Error string `json:"error,omitempty"`
}

// ExtensionMenuResult is the reply of App.ExtensionMenuAction: the message to toast, or the error.
type ExtensionMenuResult struct {
	Message string `json:"message"`
	Error   string `json:"error,omitempty"`
}

func (rt *ExtRuntime) SetSender(fn ExtSender) {
	rt.mu.Lock()
	rt.sender = fn
	rt.mu.Unlock()
}

// editorTabID / menuItemID are stable across reloads: <ext-slug>:<n>.
func editorTabID(ex *jsExt, i int) string {
	return extSlug(ex.name) + ":tab:" + strconv.Itoa(i)
}
func menuItemID(ex *jsExt, i int) string { return extSlug(ex.name) + ":menu:" + strconv.Itoa(i) }

// EditorTabs lists every editor tab the loaded extensions registered.
func (rt *ExtRuntime) EditorTabs() []ExtensionEditorTab {
	out := []ExtensionEditorTab{}
	if rt == nil {
		return out
	}
	rt.mu.RLock()
	exts := append([]*jsExt(nil), rt.exts...)
	rt.mu.RUnlock()
	for _, ex := range exts {
		ex.mu.Lock()
		for i, tf := range ex.editorTabFns {
			out = append(out, ExtensionEditorTab{ID: editorTabID(ex, i), Title: tf.title, Extension: ex.name})
		}
		ex.mu.Unlock()
	}
	return out
}

// MenuItems lists every flow context-menu item the loaded extensions registered.
func (rt *ExtRuntime) MenuItems() []ExtensionMenuItem {
	out := []ExtensionMenuItem{}
	if rt == nil {
		return out
	}
	rt.mu.RLock()
	exts := append([]*jsExt(nil), rt.exts...)
	rt.mu.RUnlock()
	for _, ex := range exts {
		ex.mu.Lock()
		for i, mf := range ex.menuFns {
			out = append(out, ExtensionMenuItem{ID: menuItemID(ex, i), Label: mf.label, Extension: ex.name})
		}
		ex.mu.Unlock()
	}
	return out
}

// RunEditorTab renders one editor tab for a message: fn({kind, raw}) → HTML string.
func (rt *ExtRuntime) RunEditorTab(id, kind, raw string) (string, string) {
	if rt == nil {
		return "", "no extension runtime"
	}
	rt.mu.RLock()
	exts := append([]*jsExt(nil), rt.exts...)
	rt.mu.RUnlock()
	for _, ex := range exts {
		ex.mu.Lock()
		for i, tf := range ex.editorTabFns {
			if editorTabID(ex, i) != id {
				continue
			}
			msg := ex.vm.NewObject()
			_ = msg.Set("kind", kind)
			_ = msg.Set("raw", raw)
			_ = msg.Set("extension", ex.name)
			var out string
			var errMsg string
			_, err := rt.callLocked(ex, "editorTab", func() (goja.Value, error) {
				v, cerr := tf.fn(goja.Undefined(), msg)
				if cerr == nil && v != nil && !goja.IsUndefined(v) && !goja.IsNull(v) {
					out = v.String()
				}
				return v, cerr
			})
			if err != nil {
				errMsg = strings.TrimSpace(err.Error())
			} else {
				ex.calls["editorTab"]++
			}
			ex.mu.Unlock()
			return out, errMsg
		}
		ex.mu.Unlock()
	}
	return "", "no editor tab with id " + id
}

// RunMenuAction runs one context-menu item against a flow: fn(flow) → message string.
func (rt *ExtRuntime) RunMenuAction(id string, flow Flow) (string, string, error) {
	if rt == nil {
		return "", "no extension runtime", nil
	}
	rt.mu.RLock()
	exts := append([]*jsExt(nil), rt.exts...)
	rt.mu.RUnlock()
	for _, ex := range exts {
		ex.mu.Lock()
		for i, mf := range ex.menuFns {
			if menuItemID(ex, i) != id {
				continue
			}
			obj := rt.jsMenuFlowObject(ex.vm, flow)
			var msg string
			_, err := rt.callLocked(ex, "contextMenu", func() (goja.Value, error) {
				v, cerr := mf.fn(goja.Undefined(), obj)
				if cerr == nil && v != nil && !goja.IsUndefined(v) && !goja.IsNull(v) {
					msg = v.String()
				}
				return v, cerr
			})
			ex.mu.Unlock()
			if err != nil {
				return "", strings.TrimSpace(err.Error()), nil
			}
			ex.calls["contextMenu"]++
			return msg, "", nil
		}
		ex.mu.Unlock()
	}
	return "", "no context-menu item with id " + id, nil
}

// jsMenuFlowObject is the flow a context-menu hook sees: the request/response summary plus the raw
// bodies (capped like every other hook argument).
func (rt *ExtRuntime) jsMenuFlowObject(vm *goja.Runtime, flow Flow) *goja.Object {
	caps := rt.caps.normalized()
	body := messageBodyText(flow.Response)
	if len(body) > caps.MaxBody {
		body = body[:caps.MaxBody]
	}
	reqBody := messageBodyText(flow.Request)
	if len(reqBody) > caps.MaxBody {
		reqBody = reqBody[:caps.MaxBody]
	}
	obj := vm.NewObject()
	_ = obj.Set("id", flow.ID)
	_ = obj.Set("method", flow.Method)
	_ = obj.Set("url", flow.URL)
	_ = obj.Set("host", flow.Host)
	_ = obj.Set("path", flow.Path)
	_ = obj.Set("status", flow.Status)
	_ = obj.Set("source", flow.Source)
	_ = obj.Set("request", func() *goja.Object {
		r := vm.NewObject()
		_ = r.Set("headers", headersLower(flow.Request.Headers))
		_ = r.Set("body", reqBody)
		return r
	}())
	_ = obj.Set("response", func() *goja.Object {
		r := vm.NewObject()
		_ = r.Set("status", flow.Status)
		_ = r.Set("mime", flow.Mime)
		_ = r.Set("headers", headersLower(flow.Response.Headers))
		_ = r.Set("body", body)
		_ = r.Set("hasResponse", flow.HasResponse)
		return r
	}())
	return obj
}

// jsHistoryObject is the summary api.history() returns per flow.
func jsHistoryObject(vm *goja.Runtime, f Flow) *goja.Object {
	o := vm.NewObject()
	_ = o.Set("id", f.ID)
	_ = o.Set("method", f.Method)
	_ = o.Set("url", f.URL)
	_ = o.Set("host", f.Host)
	_ = o.Set("path", f.Path)
	_ = o.Set("status", f.Status)
	_ = o.Set("mime", f.Mime)
	_ = o.Set("source", f.Source)
	_ = o.Set("length", len(messageBodyText(f.Response)))
	_ = o.Set("hasResponse", f.HasResponse)
	_ = o.Set("edited", f.Edited)
	_ = o.Set("inScope", f.InScope)
	return o
}

// sendFromAPI runs one api.sendRequest() call through the wired sender.
func (rt *ExtRuntime) sendFromAPI(ex *jsExt, spec ExtSendSpec) ExtSendResult {
	if spec.TimeoutMs <= 0 {
		spec.TimeoutMs = 4000
	}
	if spec.TimeoutMs > 8000 {
		spec.TimeoutMs = 8000
	}
	if strings.TrimSpace(spec.URL) == "" {
		return ExtSendResult{Error: "sendRequest needs a url"}
	}
	if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(spec.URL)), "http://") &&
		!strings.HasPrefix(strings.ToLower(strings.TrimSpace(spec.URL)), "https://") {
		return ExtSendResult{Error: "sendRequest only sends http:// and https:// URLs"}
	}
	if rt.sender == nil {
		return ExtSendResult{Error: "sendRequest is not available: no proxy engine is attached to this project"}
	}
	ex.inSend.Store(true)
	defer ex.inSend.Store(false)
	res := rt.sender(spec)
	return res
}

// settingsKey scopes an api.getSetting / setSetting key to one extension.
func extSettingKey(ex *jsExt, key string) string {
	return "ext.setting." + extSlug(ex.name) + "." + key
}

// inSendFlag is used by the callLocked wall-clock watchdog: while a sendRequest is in flight the
// timer is pushed out instead of interrupting the VM (the request has its own deadline).
type extSendFlag = atomic.Bool

// waitForSendDeadline is a tiny helper for the sender implementations.
func sendTimeout(spec ExtSendSpec) time.Duration {
	ms := spec.TimeoutMs
	if ms <= 0 {
		ms = 4000
	}
	return time.Duration(ms) * time.Millisecond
}

var _ = context.Background

// ExtensionEditorTab renders one api.editorTab() tab for the message the UI is showing. raw is the
// message text; kind is "request" or "response".
func (a *App) ExtensionEditorTab(id, kind, raw string) ExtensionTabResult {
	if a.ext == nil {
		return ExtensionTabResult{Error: "no extension runtime"}
	}
	if len(raw) > 512*1024 {
		raw = raw[:512*1024]
	}
	html, errMsg := a.ext.RunEditorTab(id, kind, raw)
	if errMsg != "" {
		return ExtensionTabResult{Error: errMsg}
	}
	return ExtensionTabResult{HTML: html}
}

// ExtensionMenuAction runs one api.contextMenu() item against a stored flow and returns the message
// the UI toasts.
func (a *App) ExtensionMenuAction(id string, flowID int64) ExtensionMenuResult {
	store := a.agentStore()
	if store == nil {
		return ExtensionMenuResult{Error: "no project is open"}
	}
	flow, err := store.GetFlow(flowID)
	if err != nil || flow.ID == 0 {
		return ExtensionMenuResult{Error: "flow not found"}
	}
	msg, errMsg, _ := a.ext.RunMenuAction(id, flow)
	if errMsg != "" {
		return ExtensionMenuResult{Error: errMsg}
	}
	return ExtensionMenuResult{Message: msg}
}
