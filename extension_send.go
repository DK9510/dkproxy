package main

// R79 P63 — api.sendRequest(): an extension can send its own HTTP request through the same engine
// path Repeater uses (upstream proxy rules, DNS overrides, TLS fingerprint, redirect mode defaults),
// and the send is recorded in the Logger with source "extension" so the user sees every request the
// app made on their behalf.
//
// The guard (extSendDepth) matters: an extension's onRequest hook holds that extension's mutex
// while it runs, so a send issued from inside a hook must not re-enter the extension hooks
// (OnRequest would lock the same mutex → deadlock). Extension-originated traffic therefore skips
// the hooks; other extensions see it only in the Logger.

import (
	"context"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
)

// extHooksReady is the fast path every hook call site asks before doing anything.
func (p *ProxyEngine) extHooksReady() bool {
	return p != nil && p.ext != nil && p.ext.HasHooks() && atomic.LoadInt32(&p.extSendDepth) == 0
}

// sendExtensionRequest runs one api.sendRequest() call through sendRepeaterFlowCtx and persists it.
func (p *ProxyEngine) sendExtensionRequest(spec ExtSendSpec) ExtSendResult {
	res := ExtSendResult{URL: spec.URL}
	u, err := url.Parse(strings.TrimSpace(spec.URL))
	if err != nil || u.Host == "" || u.Scheme == "" {
		res.Error = "invalid url"
		if err != nil {
			res.Error = "invalid url: " + err.Error()
		}
		return res
	}
	scheme := normalizeScheme(u.Scheme)
	host := u.Hostname()
	port := 0
	if ps := u.Port(); ps != "" {
		port, _ = strconv.Atoi(ps)
	}
	if port == 0 {
		port = defaultPort(scheme)
	}
	path := u.RequestURI()
	if path == "" {
		path = "/"
	}
	hs := make([]Header, 0, len(spec.Headers))
	for k, v := range spec.Headers {
		hs = append(hs, Header{Name: k, Value: v})
	}
	sort.Slice(hs, func(i, j int) bool { return strings.ToLower(hs[i].Name) < strings.ToLower(hs[j].Name) })
	method := spec.Method
	if strings.TrimSpace(method) == "" {
		method = "GET"
	}
	req := RepeaterRequest{Scheme: scheme, Host: host, Port: port, Method: normalizeMethod(method),
		Path: path, Headers: hs, BodyText: spec.Body}

	ctx, cancel := context.WithTimeout(context.Background(), sendTimeout(spec))
	defer cancel()
	atomic.AddInt32(&p.extSendDepth, 1)
	flow := p.sendRepeaterFlowCtx(ctx, req, "extension", true)
	atomic.AddInt32(&p.extSendDepth, -1)
	if flow.ID > 0 && p.store != nil {
		_ = p.store.UpdateFlowMeta(flow.ID, "extension request (api.sendRequest)", "")
	}
	if flow.Error != "" {
		res.Error = flow.Error
	}
	res.Status = flow.Status
	res.Mime = flow.Mime
	res.Ms = flow.DurationMs
	res.ID = flow.ID
	res.URL = flow.URL
	res.Body = messageBodyText(flow.Response)
	res.Headers = map[string]string{}
	for _, h := range flow.Response.Headers {
		res.Headers[h.Name] = h.Value
	}
	return res
}
