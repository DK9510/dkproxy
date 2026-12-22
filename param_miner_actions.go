package main

// R79 P24c — the rest of burpsuite/param-miner's right-click actions, ported natively.
//
// Upstream (github.com/portswigger/param-miner, commit e43e3b1) exposes, besides the guess
// actions, a set of cache-key / parser-differential checks. Each one is implemented here with the
// same technique, against the request the user right-clicked:
//
//	Unkeyed param                     UnkeyedParamScan     poison a param, re-request with a new cache buster
//	fat GET                           FatGet               GET with a body + X-HTTP-Method-Override: POST
//	input transformation              InputTransformation  overlong UTF-8 / unicode overflow / circled chars
//	normalised param                  NormalisedParamScan  URL-encoded parameter name in the value
//	normalised path                   NormalisedPathScan   "?" sent as "%3f" — path decoded before keying
//	rails param cloaking scan         RailsUtmScan         "&utm_content=x;name=canary" value cloaking
//	port-DoS                          PortDOS              Host: host:41810 — is the port in the cache key?
//	identify header smuggling mutations  HeaderMutationGuesser  the 37 HeaderMutator mutations
//	Detect server-side injection      TimeInjector         5 paired payloads, timing / status differential
//	Detect scoped-SSRF                Lenscrack            Host-header routing to an unroutable host
//	Exploit scoped-SSRF               Lensmine             Host-header routing to localhost / metadata
//
// Every probe is sent as source "param-miner" and persisted with a note, so the Logger lists the
// whole run (P24b). Two actions need bytes Go's HTTP transport would normalise — the Host header
// (dropped by doUpstreamOpts) and header names carrying control characters — so those go through
// pmSendRaw, a raw HTTP/1.1 writer modelled on ProxyEngine.sendRepeaterVerbatim.
//
// Documented differences from upstream:
//   - "Detect scoped-SSRF" upstream mines proxyable destinations inside the target's own domain
//     (DNS wildcard probing with a subdomain wordlist, Lenscrack/Lensmine); dkproxy has no
//     wildcard-DNS resolver for that, so the port detects Host-header routing by comparing the
//     response for an unroutable host against the baseline, and the exploit action probes
//     localhost / link-local metadata hosts through the same header.
//   - The guess-style cache checks probe the request's own parameters (up to 6) rather than every
//     Burp scanner insertion point, and the timing differential uses 6 rounds per payload pair
//     instead of upstream's up-to-100-iteration statistical sampler.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ParamMinerActionDef describes one action for the UI/menu.
type ParamMinerActionDef struct {
	Slug  string `json:"slug"`
	Label string `json:"label"`
}

// ParamMinerActions lists the non-guess actions in menu order (mirrors Burp's Param Miner menu).
func (a *App) ParamMinerActions() []ParamMinerActionDef {
	out := make([]ParamMinerActionDef, 0, len(paramMinerActionDefs))
	out = append(out, paramMinerActionDefs...)
	return out
}

var paramMinerActionDefs = []ParamMinerActionDef{
	{"unkeyed-param", "Unkeyed param"},
	{"fat-get", "fat GET"},
	{"input-transformation", "input transformation"},
	{"normalised-param", "normalised param"},
	{"normalised-path", "normalised path"},
	{"rails-param-cloaking", "rails param cloaking scan"},
	{"port-dos", "port-DoS"},
	{"header-smuggling", "identify header smuggling mutations"},
	{"server-side-injection", "Detect server-side injection"},
	{"scoped-ssrf-detect", "Detect scoped-SSRF"},
	{"scoped-ssrf-exploit", "Exploit scoped-SSRF"},
}

// ParamMineFlowAction runs one Param Miner action against a stored flow.
func (a *App) ParamMineFlowAction(flowID int64, action string) (ParamMineResult, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return ParamMineResult{}, err
	}
	flow, err := store.GetFlow(flowID)
	if err != nil {
		return ParamMineResult{}, fmt.Errorf("flow %d: %w", flowID, err)
	}
	if flow.Host == "" {
		return ParamMineResult{}, fmt.Errorf("flow %d has no host", flowID)
	}
	meta := paramMineMeta{FlowID: flow.ID, URL: flow.URL, Host: flow.Host, Method: flow.Method, Path: flow.Path}
	return a.paramMineAction(paramMinerRequestFromFlow(flow), meta, action)
}

// ParamMineRequestAction runs one Param Miner action against a live request (Repeater / editors).
func (a *App) ParamMineRequestAction(req RepeaterRequest, action string) (ParamMineResult, error) {
	if strings.TrimSpace(req.Host) == "" {
		return ParamMineResult{}, fmt.Errorf("request has no host")
	}
	base := req
	if strings.TrimSpace(base.Scheme) == "" {
		base.Scheme = "http"
	}
	meta := paramMineMeta{URL: paramMineRequestURL(base), Host: base.Host, Method: base.Method, Path: base.Path}
	return a.paramMineAction(base, meta, action)
}

// pmActionCtx carries the run state for one action.
type pmActionCtx struct {
	store  *Store
	engine *ProxyEngine
	base   RepeaterRequest
	meta   paramMineMeta
	res    ParamMineResult
}

func (c *pmActionCtx) send(req RepeaterRequest, note string) Flow {
	f := c.engine.sendRepeaterFlow(req, "param-miner", true)
	if f.ID > 0 && note != "" {
		_ = c.store.UpdateFlowMeta(f.ID, note, "")
	}
	c.res.Tested++
	return f
}

func (c *pmActionCtx) hit(kind, name, title, evidence string, probeFlowID int64) {
	c.res.Hits = append(c.res.Hits, ParamMineHit{
		Name: name, Kind: kind, Title: title, Evidence: evidence, Confirmed: true,
		ProbeFlowID: probeFlowID, Status: 0,
	})
}

func (a *App) paramMineAction(base RepeaterRequest, meta paramMineMeta, action string) (ParamMineResult, error) {
	store, engine, _, err := a.refs()
	if err != nil {
		return ParamMineResult{}, err
	}
	act := strings.ToLower(strings.TrimSpace(action))
	known := false
	for _, d := range paramMinerActionDefs {
		if d.Slug == act {
			known = true
			break
		}
	}
	if !known {
		return ParamMineResult{}, fmt.Errorf("unknown Param Miner action %q", action)
	}
	c := &pmActionCtx{store: store, engine: engine, base: base, meta: meta}
	c.res = ParamMineResult{Action: act, FlowID: meta.FlowID, URL: meta.URL, Kinds: []string{act}, Hits: []ParamMineHit{}}
	started := time.Now()
	switch act {
	case "unkeyed-param":
		c.unkeyedParam()
	case "fat-get":
		c.fatGet()
	case "input-transformation":
		c.inputTransformation()
	case "normalised-param":
		c.normalisedParam()
	case "normalised-path":
		c.normalisedPath()
	case "rails-param-cloaking":
		c.railsParamCloaking()
	case "port-dos":
		c.portDos()
	case "header-smuggling":
		c.headerSmuggling()
	case "server-side-injection":
		c.serverSideInjection()
	case "scoped-ssrf-detect":
		c.scopedSsrfDetect()
	case "scoped-ssrf-exploit":
		c.scopedSsrfExploit()
	}
	paramMineRecordIssues(store, meta, &c.res, normalizeParamMinerConfig(c.engine.Settings().ParamMiner))
	c.res.DurationMs = time.Since(started).Milliseconds()
	return c.res, nil
}

// ---------------------------------------------------------------- request helpers

func pmCloneReq(r RepeaterRequest) RepeaterRequest {
	out := r
	out.Headers = append([]Header(nil), r.Headers...)
	return out
}

func pmHeaderGet(r RepeaterRequest, name string) string {
	for _, h := range r.Headers {
		if strings.EqualFold(strings.TrimSpace(h.Name), name) {
			return h.Value
		}
	}
	return ""
}

func pmHeaderSet(r *RepeaterRequest, name, value string) {
	for i := range r.Headers {
		if strings.EqualFold(strings.TrimSpace(r.Headers[i].Name), name) {
			r.Headers[i].Value = value
			return
		}
	}
	r.Headers = append(r.Headers, Header{Name: name, Value: value})
}

func pmQueryNames(path string) []string {
	i := strings.Index(path, "?")
	if i < 0 {
		return nil
	}
	names := []string{}
	for _, kv := range strings.Split(path[i+1:], "&") {
		if kv == "" {
			continue
		}
		name := kv
		if j := strings.Index(kv, "="); j >= 0 {
			name = kv[:j]
		}
		if name != "" {
			names = append(names, name)
		}
	}
	return names
}

func pmQueryGet(path, name string) (string, bool) {
	i := strings.Index(path, "?")
	if i < 0 {
		return "", false
	}
	for _, kv := range strings.Split(path[i+1:], "&") {
		j := strings.Index(kv, "=")
		if j < 0 {
			continue
		}
		if kv[:j] == name {
			return kv[j+1:], true
		}
	}
	return "", false
}

// pmQuerySet replaces the value of the first `name` parameter, or appends it. Values are written
// raw (no encoding) — the checks depend on sending exactly the bytes they name.
func pmQuerySet(path, name, value string) string {
	i := strings.Index(path, "?")
	if i < 0 {
		return path + "?" + name + "=" + value
	}
	head, query := path[:i], path[i+1:]
	parts := strings.Split(query, "&")
	for k, kv := range parts {
		j := strings.Index(kv, "=")
		pn := kv
		if j >= 0 {
			pn = kv[:j]
		}
		if pn == name {
			parts[k] = name + "=" + value
			return head + "?" + strings.Join(parts, "&")
		}
	}
	if query == "" {
		return head + "?" + name + "=" + value
	}
	return path + "&" + name + "=" + value
}

func pmTargetParam(base RepeaterRequest) string {
	if names := pmQueryNames(base.Path); len(names) > 0 {
		return names[0]
	}
	return "dkpm"
}

func pmBody(f Flow) string { return f.Response.BodyText }

func pmContains(f Flow, needle string) bool {
	return needle != "" && strings.Contains(pmBody(f), needle)
}

func pmRand(prefix string, n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%s%d", prefix, time.Now().UnixNano())
	}
	return prefix + hex.EncodeToString(b)
}

// ---------------------------------------------------------------- cache-key actions

// unkeyedParam: poison a query parameter, re-send with a new cache buster and see whether the
// poisoned value survives. Ported from UnkeyedParamScan.
func (c *pmActionCtx) unkeyedParam() {
	if !strings.EqualFold(c.base.Method, "GET") {
		c.res.Skipped = "Unkeyed param only tests GET requests"
		return
	}
	names := pmQueryNames(c.base.Path)
	if len(names) == 0 {
		names = []string{"dkpm"}
	}
	if len(names) > 6 {
		names = names[:6]
	}
	for _, name := range names {
		canary := pmRand("akz", 4)
		cb := pmRand("cb", 5)
		poison := pmCloneReq(c.base)
		poison.Path = pmQuerySet(poison.Path, name, canary)
		poison.Path = pmQuerySet(poison.Path, "dkcb", cb)
		r0 := c.send(poison, "Param Miner probe — unkeyed param reflection: "+name)
		if r0.Error != "" || !pmContains(r0, canary) {
			continue
		}
		for i := 0; i < 5; i++ {
			c.send(poison, "Param Miner probe — unkeyed param poison: "+name)
		}
		victim := pmCloneReq(c.base)
		victim.Path = pmQuerySet(victim.Path, name, "zzmkdfq")
		victim.Path = pmQuerySet(victim.Path, "dkcb", cb)
		v := c.send(victim, "Param Miner probe — unkeyed param victim: "+name)
		if !pmContains(v, canary) {
			continue
		}
		victim2 := pmCloneReq(victim)
		victim2.Path = pmQuerySet(victim2.Path, "dkcb", cb+"2")
		v2 := c.send(victim2, "Param Miner probe — unkeyed param victim (new cache buster): "+name)
		if pmContains(v2, canary) {
			c.hit("unkeyed param", name, "Web Cache Poisoning: Query string unkeyed?",
				fmt.Sprintf("Canary %s injected through parameter %q was still returned for a victim request with a different cache buster (%s) — the query string is not part of the cache key.", canary, name, cb+"2"), v2.ID)
		} else {
			c.hit("unkeyed param", name, "Web Cache Poisoning: Query param blacklist",
				fmt.Sprintf("Parameter %q appears excluded from the cache key: the canary %s survived a victim request with the same cache buster (%s) but a fresh cache buster returned clean output.", name, canary, cb), v.ID)
		}
	}
}

// fatGet: a GET with a form body plus X-HTTP-Method-Override: POST, then the same request without
// the body — if the canary is still served the backend honoured the body but the cache key did not.
func (c *pmActionCtx) fatGet() {
	if !strings.EqualFold(c.base.Method, "GET") {
		c.res.Skipped = "fat GET only tests GET requests"
		return
	}
	name := pmTargetParam(c.base)
	canary := pmRand("fat", 4)
	cb := pmRand("cb", 5)
	body := name + "=" + canary
	poison := pmCloneReq(c.base)
	poison.Path = pmQuerySet(poison.Path, "dkcb", cb)
	poison.BodyText = body
	pmHeaderSet(&poison, "Content-Length", strconv.Itoa(len(body)))
	pmHeaderSet(&poison, "Content-Type", "application/x-www-form-urlencoded")
	pmHeaderSet(&poison, "X-HTTP-Method-Override", "POST")
	pmHeaderSet(&poison, "X-HTTP-Method", "POST")
	pmHeaderSet(&poison, "X-Method-Override", "POST")
	r0 := c.send(poison, "Param Miner probe — fat GET reflection: "+name)
	if r0.Error != "" || !pmContains(r0, canary) {
		return
	}
	for i := 0; i < 5; i++ {
		c.send(poison, "Param Miner probe — fat GET poison: "+name)
	}
	getPoison := pmCloneReq(poison)
	getPoison.BodyText = ""
	pmHeaderSet(&getPoison, "Content-Length", "0")
	v := c.send(getPoison, "Param Miner probe — fat GET victim (no body)")
	if pmContains(v, canary) {
		c.hit("fat GET", name, "Web Cache Poisoning via Fat GET",
			fmt.Sprintf("The backend accepts %q in the body of a GET (with X-HTTP-Method-Override: POST) but the cache key ignores the body: the canary %s was still returned for a body-less GET on the same cache entry (dkcb=%s).", name, canary, cb), v.ID)
	}
}

// normalisedParam: a URL-encoded parameter name/value pair in the value — the app decodes before
// keying so the encoded and decoded forms share a cache entry.
func (c *pmActionCtx) normalisedParam() {
	name := pmTargetParam(c.base)
	canary := "kkvjq%61mdk"
	cb := pmRand("cb", 5)
	poison := pmCloneReq(c.base)
	poison.Path = pmQuerySet(poison.Path, name, canary)
	poison.Path = pmQuerySet(poison.Path, "dkcb", cb)
	r0 := c.send(poison, "Param Miner probe — normalised param reflection: "+name)
	if r0.Error != "" || !pmContains(r0, canary) {
		return
	}
	for i := 0; i < 5; i++ {
		c.send(poison, "Param Miner probe — normalised param poison: "+name)
	}
	victim := pmCloneReq(poison)
	victim.Path = pmQuerySet(victim.Path, name, "kkvjqamdk")
	v := c.send(victim, "Param Miner probe — normalised param victim: "+name)
	if pmContains(v, canary) {
		c.hit("normalised param", name, "URL-decoded parameter",
			fmt.Sprintf("The application URL-decodes the parameter before keying: %q and %q share a cache entry — the poisoned response for kkvjq%%61mdk was returned for kkvjqamdk (dkcb=%s).", "kkvjq%61mdk", "kkvjqamdk", cb), v.ID)
	}
}

// normalisedPath: send the query separator as "%3f". If the status changes and a clean victim
// request then gets the poisoned status, the path is decoded before keying.
func (c *pmActionCtx) normalisedPath() {
	if !strings.Contains(c.base.Path, "?") {
		c.res.Skipped = "normalised path needs a query string to hide the separator"
		return
	}
	cb := pmRand("cb", 5)
	ref := pmCloneReq(c.base)
	ref.Path = pmQuerySet(ref.Path, "dkcb", cb)
	ref.Path = pmQuerySet(ref.Path, "dkref", "zxcv")
	b := c.send(ref, "Param Miner probe — normalised path baseline")
	poison := pmCloneReq(c.base)
	poison.Path = pmQuerySet(poison.Path, "dkcb", cb) // cache buster first, then hide the separator
	pos := strings.Index(poison.Path, "?")
	poison.Path = poison.Path[:pos] + "%3f" + poison.Path[pos+1:]
	p := c.send(poison, "Param Miner probe — normalised path poison (%3f)")
	if p.Error != "" || p.Status == b.Status {
		return
	}
	for i := 0; i < 5; i++ {
		c.send(poison, "Param Miner probe — normalised path poison repeat")
	}
	victim := pmCloneReq(c.base)
	victim.Path = pmQuerySet(victim.Path, "dkcb", cb)
	v := c.send(victim, "Param Miner probe — normalised path victim")
	if v.Status == p.Status {
		c.hit("normalised path", "path", "Web Cache Poisoning: URL-decoded path",
			fmt.Sprintf("The path is URL-decoded before keying: the poisoned request (%s%%3f…) returned status %d while the baseline returned %d, and a clean victim request then also received %d (dkcb=%s).", "", p.Status, b.Status, v.Status, cb), v.ID)
	}
}

// railsParamCloaking: Rack/Rails split "&" inside a parameter value, so "x&utm_content=x;name=canary"
// hides a second parameter from the cache key.
func (c *pmActionCtx) railsParamCloaking() {
	if !strings.EqualFold(c.base.Method, "GET") {
		c.res.Skipped = "rails param cloaking only tests GET requests"
		return
	}
	name := pmTargetParam(c.base)
	orig, ok := pmQueryGet(c.base.Path, name)
	if !ok || orig == "" {
		orig = "1"
	}
	canary := pmRand("akz", 4)
	cb := pmRand("cb", 5)
	poison := pmCloneReq(c.base)
	poison.Path = pmQuerySet(poison.Path, name, orig+"&utm_content=x;"+name+"="+canary)
	poison.Path = pmQuerySet(poison.Path, "dkcb", cb)
	r0 := c.send(poison, "Param Miner probe — rails cloaking reflection: "+name)
	if r0.Error != "" || !pmContains(r0, canary) {
		return
	}
	for i := 0; i < 5; i++ {
		c.send(poison, "Param Miner probe — rails cloaking poison: "+name)
	}
	victim := pmCloneReq(c.base)
	victim.Path = pmQuerySet(victim.Path, name, orig)
	victim.Path = pmQuerySet(victim.Path, "dkcb", cb)
	v := c.send(victim, "Param Miner probe — rails cloaking victim: "+name)
	if pmContains(v, canary) {
		c.hit("rails param cloaking", name, "Web Cache Poisoning: Parameter Cloaking",
			fmt.Sprintf("The application cloaks a parameter behind %q: the canary %s smuggled with the utm_content trick was served to a clean victim request (dkcb=%s).", orig+"&utm_content=x;"+name+"="+canary, canary, cb), v.ID)
	}
}

// portDos: Host: <host>:41810 — if the canary port is reflected and sticks, the port is not part
// of the cache key and any cached response can be invalidated for everyone.
func (c *pmActionCtx) portDos() {
	cb := pmRand("cb", 5)
	path := pmQuerySet(c.base.Path, "dkcb", cb)
	host := c.base.Host
	if (strings.EqualFold(c.base.Scheme, "http") && c.base.Port != 80 && c.base.Port != 0) || (strings.EqualFold(c.base.Scheme, "https") && c.base.Port != 443 && c.base.Port != 0) {
		host = host + ":" + strconv.Itoa(c.base.Port)
	}
	bad := strings.TrimSpace(c.base.Host) + ":41810" // upstream: service.getHost() + ":" + canary (host only)
	poison := c.rawSendParam(c.base.Method, path, "Host", bad, nil, "Param Miner probe — port-DoS Host: "+bad)
	if poison.Error != "" || !pmContains(poison, "41810") {
		return
	}
	for i := 0; i < 5; i++ {
		c.rawSendParam(c.base.Method, path, "Host", bad, nil, "Param Miner probe — port-DoS poison repeat")
	}
	victim := c.rawSendParam(c.base.Method, path, "Host", host, nil, "Param Miner probe — port-DoS victim (normal Host)")
	if pmContains(victim, "41810") {
		c.hit("port-DoS", bad, "Web Cache Poisoning: unkeyed port",
			fmt.Sprintf("The port in the Host header is not part of the cache key: after poisoning with Host: %s, a request with the normal Host %q still received the 41810 response — a single request can take the page out of the cache for everyone (dkcb=%s).", bad, host, cb), victim.ID)
	}
}

// ---------------------------------------------------------------- header smuggling mutations

// pmHeaderMutations is the HeaderMutator mutation set (decompiled from param-miner's
// bulkScan-all.jar, burp/HeaderMutator.java) applied to a full header line.
var pmHeaderMutations = []string{
	"nospace", "underscore", "cr-hyphen", "letter-hyphen", "linePrefixSpace", "linePrefixTab",
	"linePrefixVTab", "linePrefixNull", "lineAppendixNull", "colonPreNull", "colonPreSpace",
	"colonPreTab", "colonPreVTab", "colonPreCR", "colonPreLF", "colonPreJunk", "colonPostNull",
	"colonPostSpace", "colonPostTab", "colonPostVTab", "colonPostCR", "colonPostLF",
	"colonPostJunk", "singleQuote", "doubleQuote", "upperCase", "lowerCase", "mixedCase",
	"headerStartLF", "headerStartDoubleLF", "headerStartCR", "headerStartDoubleCR",
	"headerEndLF", "headerEndDoubleLF", "headerEndCR", "headerEndDoubleCR",
}

// pmMutateHeaderLine applies one HeaderMutator mutation to a header line ("Name: value").
func pmMutateHeaderLine(line, mutation string) string {
	rep := func(old, new string) string { return strings.Replace(line, old, new, 1) }
	switch mutation {
	case "nospace":
		return rep(": ", ":")
	case "underscore":
		return rep("-", "_")
	case "cr-hyphen":
		return rep("-", "\r")
	case "letter-hyphen":
		return rep("-", "s")
	case "linePrefixSpace":
		return " " + line
	case "linePrefixTab":
		return "\t" + line
	case "linePrefixVTab":
		return "\x0b" + line
	case "linePrefixNull":
		return "\x00" + line
	case "lineAppendixNull":
		return line + "\x00"
	case "colonPreNull":
		return rep(":", "\x00:")
	case "colonPreSpace":
		return rep(":", " :")
	case "colonPreTab":
		return rep(":", "\t:")
	case "colonPreVTab":
		return rep(":", "\x0b:")
	case "colonPreCR":
		return rep(":", "\r:")
	case "colonPreLF":
		return rep(":", "\n:")
	case "colonPreJunk":
		return rep(":", " abcd:")
	case "colonPostNull":
		return rep(":", ":\x00")
	case "colonPostSpace":
		return rep(":", ": ")
	case "colonPostTab":
		return rep(":", ":\t")
	case "colonPostVTab":
		return rep(":", ":\x0b")
	case "colonPostCR":
		return rep(":", ":\r")
	case "colonPostLF":
		return rep(":", ":\n")
	case "colonPostJunk":
		return rep(":", ":abcd ")
	case "singleQuote":
		return strings.TrimSuffix(rep(": ", ": '"), "\n") + "'"
	case "doubleQuote":
		return strings.TrimSuffix(rep(": ", ": \""), "\n") + "\""
	case "upperCase":
		return strings.ToUpper(line)
	case "lowerCase":
		return strings.ToLower(line)
	case "mixedCase":
		b := []byte(line)
		for i := range b {
			if i%2 == 0 {
				b[i] = byte(strings.ToLower(string(b[i]))[0])
			} else {
				b[i] = byte(strings.ToUpper(string(b[i]))[0])
			}
		}
		return string(b)
	case "headerStartLF":
		return "Foo: Bar\n" + line
	case "headerStartDoubleLF":
		return "Foo: Bar\n\n" + line
	case "headerStartCR":
		return "Foo: Bar\r" + line
	case "headerStartDoubleCR":
		return "Foo: Bar\r\r" + line
	case "headerEndLF":
		return line + "\nFoo: Bar"
	case "headerEndDoubleLF":
		return line + "\n\nFoo: Bar"
	case "headerEndCR":
		return line + "\rFoo: Bar"
	case "headerEndDoubleCR":
		return line + "\r\rFoo: Bar"
	}
	return line
}

// headerSmuggling: find the mutations that sneak an invalid Content-Length past the front-end to
// the back-end (the front-end errors, the mutated line reaches the backend which reacts to the
// valid form). Ported from HeaderMutationGuesser.
func (c *pmActionCtx) headerSmuggling() {
	baseLines := pmBaseHeaderLines(c.base, "", false)
	cb := pmRand("cb", 4)
	path := pmQuerySet(c.base.Path, "dkcb", cb)
	frontErr := c.rawSendParam(c.base.Method, path, "Content-Length", "z", baseLines, "Param Miner probe — header mutation front-end error")
	noErr := c.rawSendParam(c.base.Method, path, "Content-Length", "0", baseLines, "Param Miner probe — header mutation valid baseline")
	if frontErr.Error != "" && noErr.Error != "" {
		c.res.Skipped = "the origin did not answer the header-mutation baseline"
		return
	}
	if pmRespMatch(frontErr, noErr) {
		c.res.Skipped = "an invalid Content-Length did not change the response, so header mutations cannot be told apart here"
		return
	}
	for _, mut := range pmHeaderMutations {
		badLine := pmMutateHeaderLine("Content-Length: z", mut)
		lines := append(append([]string{}, baseLines...), badLine)
		r := c.rawSendLines(c.base.Method, path, lines, nil, "Param Miner probe — header mutation "+mut)
		if pmRespMatch(frontErr, r) || pmRespMatch(noErr, r) {
			continue
		}
		goodLine := pmMutateHeaderLine("Content-Length: 0", mut)
		goodLines := append(append([]string{}, baseLines...), goodLine)
		vr := c.rawSendLines(c.base.Method, path, goodLines, nil, "Param Miner probe — header mutation valid "+mut)
		if pmRespMatch(noErr, vr) {
			c.hit("header smuggling mutation", mut, "Header mutation found",
				fmt.Sprintf("Headers can be smuggled to the back-end server using the %q mutation: %q reached the backend (status %d) while the plain invalid header produced status %d.", mut, badLine, r.Status, frontErr.Status), r.ID)
		}
	}
}

// pmRespMatch is HeaderMutationGuesser.requestMatch: same status and a body length within ±10 %.
func pmRespMatch(a, b Flow) bool {
	if !a.HasResponse || !b.HasResponse || a.Status != b.Status {
		return false
	}
	la, lb := len(a.Response.BodyText), len(b.Response.BodyText)
	if la == 0 || lb == 0 {
		la, lb = len(a.Response.Bytes()), len(b.Response.Bytes())
	}
	if la == 0 {
		return lb == 0
	}
	// HeaderMutationGuesser.requestMatch: ±10 % of the reference body length. A floor of one byte
	// keeps the window usable for the tiny bodies a probe fixture (or a 404) returns.
	tol := la / 10
	if tol < 1 {
		tol = 1
	}
	return lb >= la-tol && lb <= la+tol
}

// ---------------------------------------------------------------- input transformation

// circledAlphaDigit maps ASCII letters/digits to their circled Unicode forms ('a'→'ⓐ', '1'→'①').
func pmCircled(in string) string {
	var sb strings.Builder
	for _, r := range in {
		switch {
		case r >= 'A' && r <= 'Z':
			sb.WriteRune(rune(0x24B6 + int(r-'A')))
		case r >= 'a' && r <= 'z':
			sb.WriteRune(rune(0x24D0 + int(r-'a')))
		case r >= '1' && r <= '9':
			sb.WriteRune(rune(0x2460 + int(r-'1')))
		case r == '0':
			sb.WriteRune(0x24EA)
		default:
			sb.WriteRune(r)
		}
	}
	return sb.String()
}

// pmOverlong encodes every byte of s as an n-byte overlong UTF-8 sequence (n = 2..4).
func pmOverlong(s string, n int) string {
	var out []byte
	for i := 0; i < len(s); i++ {
		chr := int(s[i])
		first := byte((0x100 - (1 << (8 - n))) | (((1 << (7 - n)) - 1) & (chr >> (6 * (n - 1)))))
		chr %= 1 << (6 * (n - 1))
		out = append(out, first)
		for k := 1; k < n; k++ {
			out = append(out, byte(0x80|(63&(chr>>(6*(n-k-1))))))
			chr %= 1 << (6 * (n - k - 1))
		}
	}
	return string(out)
}

// pmUnicodeOverflow is UnicodeOverflowEncoder: F4 90 80 (0x80 + c) per character.
func pmUnicodeOverflow(s string) string {
	out := make([]byte, 0, len(s)*4)
	for i := 0; i < len(s); i++ {
		out = append(out, 0xF4, 0x90, 0x80, byte(0x80+s[i]))
	}
	return string(out)
}

// pmEscapeBytes percent-encodes every byte (NormalisationEncoder.escape).
func pmEscapeBytes(s string) string {
	var sb strings.Builder
	for i := 0; i < len(s); i++ {
		fmt.Fprintf(&sb, "%%%02X", s[i])
	}
	return sb.String()
}

// pmQuotedOctal / pmQuotedString are the two cookie encoders.
func pmQuotedOctal(s string) string {
	var sb strings.Builder
	sb.WriteString("\"")
	for i := 0; i < len(s); i++ {
		fmt.Fprintf(&sb, "\\%03o", s[i])
	}
	sb.WriteString("\"")
	return sb.String()
}

func pmQuotedString(s string) string {
	var sb strings.Builder
	sb.WriteString("\"")
	for i := 0; i < len(s); i++ {
		sb.WriteString("\\")
		sb.WriteByte(s[i])
	}
	sb.WriteString("\"")
	return sb.String()
}

// inputTransformation: send each normalisation encoding of a fresh canary in the parameter and see
// whether the response contains the *plain* canary — meaning the server normalised the input.
func (c *pmActionCtx) inputTransformation() {
	names := pmQueryNames(c.base.Path)
	if len(names) == 0 {
		names = []string{"dkpm"}
	}
	if len(names) > 4 {
		names = names[:4]
	}
	type enc struct {
		name     string
		variants func(string) []string
	}
	encoders := []enc{
		{"Overlong-encoded parameter", func(p string) []string {
			out := []string{}
			for n := 2; n <= 4; n++ {
				v := pmOverlong(p, n)
				out = append(out, v, pmEscapeBytes(v))
			}
			return out
		}},
		{"Unicode-overflow parameter", func(p string) []string {
			v := pmUnicodeOverflow(p)
			return []string{v, pmEscapeBytes(v)}
		}},
		{"Unicode-normalised parameter", func(p string) []string {
			v := pmCircled(p)
			return []string{v, pmEscapeBytes(v)}
		}},
	}
	for _, name := range names {
		canary := pmRand("t", 5)
		poison := pmCloneReq(c.base)
		poison.Path = pmQuerySet(poison.Path, name, canary)
		poison.Path = pmQuerySet(poison.Path, "dkcb", pmRand("cb", 4))
		r0 := c.send(poison, "Param Miner probe — input transformation reflection: "+name)
		if r0.Error != "" || !pmContains(r0, canary) {
			continue
		}
		for _, e := range encoders {
			prob := pmRand("p", 5)
			for vi, variant := range e.variants(prob) {
				victim := pmCloneReq(c.base)
				victim.Path = pmQuerySet(victim.Path, name, variant)
				victim.Path = pmQuerySet(victim.Path, "dkcb", pmRand("cb", 4))
				// raw bytes (overlong sequences, unicode) must go out verbatim
				v := c.rawSendParam(victim.Method, victim.Path, "", "", nil, "Param Miner probe — input transformation "+e.name+" on "+name)
				if v.Error != "" || !pmContains(v, prob) {
					continue
				}
				c.hit("input transformation", name, e.name,
					fmt.Sprintf("The server normalises input before using it: variant %d of the %s encoding of %s came back as the plain canary %s (status %d) — the same value can be used to bypass filters or create distinct cache entries.", vi+1, e.name, prob, prob, v.Status), v.ID)
				break
			}
		}
	}
}

// ---------------------------------------------------------------- server-side injection

// serverSideInjection: five payload pairs whose two halves an interpreter treats differently
// (escape sequences, quotes, XML entities). A consistent timing or status difference between the
// halves across alternating rounds points at server-side injection.
func (c *pmActionCtx) serverSideInjection() {
	name := pmTargetParam(c.base)
	orig, ok := pmQueryGet(c.base.Path, name)
	if !ok {
		orig = ""
	}
	if orig == "" {
		orig = "1"
	}
	pairs := []struct{ title, slow, fast string }{
		{"Escape-sequence-cb", `\u0061`, `\v0061`},
		{"Double-quote", `x"\yz`, `x\"z`},
		{"Single-quote", `x'\z`, `x\'z`},
		{"SQL-apos", `x''z`, `x'z'z`},
		{"XML Entity-cb", `&amp;`, `&amx;`},
	}
	const rounds = 6
	type sample struct {
		status int
		ms     int64
	}
	median := func(in []int64) int64 {
		if len(in) == 0 {
			return 0
		}
		cp := append([]int64(nil), in...)
		sort.Slice(cp, func(i, j int) bool { return cp[i] < cp[j] })
		return cp[len(cp)/2]
	}
	for _, pair := range pairs {
		slowN := []int64{}
		fastN := []int64{}
		slowStatus, fastStatus := []int{}, []int{}
		var lastSlow, lastFast Flow
		for r := 0; r < rounds; r++ {
			sent := func(val string) Flow {
				req := pmCloneReq(c.base)
				req.Path = pmQuerySet(req.Path, name, val)
				req.Path = pmQuerySet(req.Path, "dkcb", pmRand("cb", 4))
				return c.send(req, "Param Miner probe — server-side injection "+pair.title)
			}
			slowVal := orig + pair.slow
			fastVal := orig + pair.fast
			var sf, ff Flow
			if r%2 == 0 { // alternate the order so drift cannot fake a difference
				sf = sent(slowVal)
				ff = sent(fastVal)
			} else {
				ff = sent(fastVal)
				sf = sent(slowVal)
			}
			lastSlow, lastFast = sf, ff
			if sf.Error != "" || ff.Error != "" {
				continue
			}
			slowN = append(slowN, sf.DurationMs)
			fastN = append(fastN, ff.DurationMs)
			slowStatus = append(slowStatus, sf.Status)
			fastStatus = append(fastStatus, ff.Status)
		}
		if len(slowN) < rounds/2 {
			continue
		}
		statusDiff := false
		for i := range slowStatus {
			if slowStatus[i] != fastStatus[i] {
				statusDiff = true
			} else {
				statusDiff = false
				break
			}
		}
		if statusDiff {
			c.hit("server-side injection", pair.title, "Status: "+pair.title,
				fmt.Sprintf("Status differential for payload pair %s on parameter %q: %q → %d, %q → %d in every round (%d rounds).", pair.title, name, orig+pair.slow, lastSlow.Status, orig+pair.fast, lastFast.Status, len(slowN)), lastSlow.ID)
			continue
		}
		sm, fm := median(slowN), median(fastN)
		consistent := true
		for i := range slowN {
			if slowN[i] <= fastN[i] {
				consistent = false
				break
			}
		}
		if consistent && sm >= 2*fm && sm-fm >= 150 {
			c.hit("server-side injection", pair.title, "Time: "+pair.title,
				fmt.Sprintf("Timing differential for payload pair %s on parameter %q: median %d ms (%q) vs %d ms (%q) over %d alternating rounds, slower in every round.", pair.title, name, sm, orig+pair.slow, fm, orig+pair.fast, len(slowN)), lastSlow.ID)
		}
	}
}

// ---------------------------------------------------------------- scoped SSRF (Host header routing)

// scopedSsrfDetect: does the front-end route on the Host header? An unroutable host must not
// return the baseline page; if it does the Host header is ignored (no SSRF), if it differs the
// front-end is proxying per Host — the scoped-SSRF precondition. The overlong-label variant is the
// dkproxy substitute for upstream's DNS-wildcard probe (Lenscrack).
func (c *pmActionCtx) scopedSsrfDetect() {
	cb := pmRand("cb", 4)
	path := pmQuerySet(c.base.Path, "dkcb", cb)
	host := c.base.Host
	if (strings.EqualFold(c.base.Scheme, "http") && c.base.Port != 80 && c.base.Port != 0) || (strings.EqualFold(c.base.Scheme, "https") && c.base.Port != 443 && c.base.Port != 0) {
		host = host + ":" + strconv.Itoa(c.base.Port)
	}
	base := c.rawSendParam(c.base.Method, path, "Host", host, nil, "Param Miner probe — scoped-SSRF baseline")
	probeHost := pmRand("dk", 4) + ".invalid"
	inj := c.rawSendParam(c.base.Method, path, "Host", probeHost, nil, "Param Miner probe — scoped-SSRF Host: "+probeHost)
	overlongHost := strings.Repeat("a", 63) + "." + probeHost
	over := c.rawSendParam(c.base.Method, path, "Host", overlongHost, nil, "Param Miner probe — scoped-SSRF overlong Host label")
	if base.Error != "" || inj.Error != "" {
		c.res.Skipped = "the origin did not answer the Host-header probes"
		return
	}
	if pmRespMatch(inj, base) {
		c.res.Skipped = "Host header is ignored for routing (an unroutable Host returned the baseline page): nothing to SSRF here"
		return
	}
	evidence := fmt.Sprintf("Host routing detected: Host %q returned status %d / %d B while the baseline Host %q returned %d / %d B (an unroutable hostname must not reach the backend unless the front-end proxies by Host). Overlong-label probe (65-char first label) returned status %d / %d B.",
		probeHost, inj.Status, len(inj.Response.BodyText), host, base.Status, len(base.Response.BodyText), over.Status, len(over.Response.BodyText))
	c.hit("scoped-SSRF", probeHost, "Scoped-SSRF: Host header is used for routing", evidence, inj.ID)
}

// scopedSsrfExploit: with Host routing established, ask for localhost and the cloud metadata
// service through the same header (Lensmine's exploitation step, bounded to the classic targets).
func (c *pmActionCtx) scopedSsrfExploit() {
	cb := pmRand("cb", 4)
	path := pmQuerySet(c.base.Path, "dkcb", cb)
	host := c.base.Host
	if (strings.EqualFold(c.base.Scheme, "http") && c.base.Port != 80 && c.base.Port != 0) || (strings.EqualFold(c.base.Scheme, "https") && c.base.Port != 443 && c.base.Port != 0) {
		host = host + ":" + strconv.Itoa(c.base.Port)
	}
	ref := c.rawSendParam(c.base.Method, path, "Host", pmRand("dk", 4)+".invalid", nil, "Param Miner probe — scoped-SSRF exploit reference (unroutable Host)")
	targets := []string{"localhost", "127.0.0.1", "169.254.169.254", "metadata.google.internal", "169.254.169.253", "0.0.0.0"}
	found := false
	for _, t := range targets {
		r := c.rawSendParam(c.base.Method, path, "Host", t, nil, "Param Miner probe — scoped-SSRF exploit Host: "+t)
		if r.Error != "" || !r.HasResponse {
			continue
		}
		if ref.HasResponse && pmRespMatch(r, ref) {
			continue // same as the unroutable-host answer: nothing routed
		}
		if r.Status < 200 || r.Status >= 500 {
			continue
		}
		snip := strings.TrimSpace(r.Response.BodyText)
		if len(snip) > 160 {
			snip = snip[:160]
		}
		found = true
		c.hit("scoped-SSRF", t, "Scoped-SSRF: routed to "+t,
			fmt.Sprintf("Host: %s reached a live backend through the front-end (status %d, %d B) while an unroutable Host returned status %d: %s", t, r.Status, len(r.Response.BodyText), ref.Status, snip), r.ID)
	}
	if !found && c.res.Skipped == "" {
		c.res.Skipped = "no internal Host target answered through the front-end"
	}
}

// ---------------------------------------------------------------- raw HTTP/1.1 sender

// pmBaseHeaderLines renders the request's own headers as raw lines (Host first when includeHost).
func pmBaseHeaderLines(base RepeaterRequest, host string, includeHost bool) []string {
	lines := []string{}
	if includeHost && host != "" {
		lines = append(lines, "Host: "+host)
	}
	for _, h := range base.Headers {
		n := strings.TrimSpace(h.Name)
		if n == "" || strings.EqualFold(n, "host") || strings.EqualFold(n, "content-length") {
			continue
		}
		lines = append(lines, n+": "+h.Value)
	}
	return lines
}

// rawSendParam sends base's request with the Host header replaced (or an extra header line when
// name/value are given) over a raw HTTP/1.1 connection.
func (c *pmActionCtx) rawSendParam(method, path, overrideName, overrideValue string, extra []string, note string) Flow {
	host := c.base.Host
	if (strings.EqualFold(c.base.Scheme, "http") && c.base.Port != 80 && c.base.Port != 0) || (strings.EqualFold(c.base.Scheme, "https") && c.base.Port != 443 && c.base.Port != 0) {
		host = host + ":" + strconv.Itoa(c.base.Port)
	}
	var lines []string
	if extra != nil {
		lines = append(lines, extra...)
		if overrideName != "" {
			lines = append(lines, overrideName+": "+overrideValue)
		}
	} else {
		lines = pmBaseHeaderLines(c.base, "", false)
		if overrideName != "" {
			lines = append(lines, overrideName+": "+overrideValue)
		}
		if overrideName != "Host" {
			lines = append(lines, "Host: "+host)
		}
	}
	if !strings.HasPrefix(strings.ToLower(strings.Join(lines, "|")), "host") {
		hasHost := false
		for _, l := range lines {
			if strings.HasPrefix(strings.ToLower(l), "host:") {
				hasHost = true
			}
		}
		if !hasHost {
			lines = append([]string{"Host: " + host}, lines...)
		}
	}
	return c.rawSendLines(method, path, lines, []byte(c.base.BodyText), note)
}

func (c *pmActionCtx) rawSendLines(method, path string, lines []string, body []byte, note string) Flow {
	c.res.Tested++
	return c.engine.pmSendRaw(c.base.Scheme, c.base.Host, c.base.Port, method, path, lines, body, "param-miner", note, c.store)
}

// pmSendRaw writes a hand-built HTTP/1.1 request (request line, header lines verbatim, body) to the
// origin, reads one response and persists the flow like any other Param Miner probe. It mirrors
// ProxyEngine.sendRepeaterVerbatim because Go's transport refuses or rewrites the header names and
// values these probes need (\r, \n, \t, \0, overlong labels, no-space colons).
func (p *ProxyEngine) pmSendRaw(scheme, host string, port int, method, path string, lines []string, body []byte, source, note string, store *Store) Flow {
	settings := p.Settings()
	if scheme == "" {
		scheme = "http"
	}
	if port == 0 {
		port = defaultPort(scheme)
	}
	if path == "" {
		path = "/"
	}
	start := time.Now()
	flow := Flow{Source: source, StartedAt: start.UnixMilli(), Scheme: scheme, Host: host, Port: port, Method: method, Path: path,
		HTTPVersion: "HTTP/1.1", InScope: scopeAllows(settings, buildURL(scheme, host, port, path))}
	flow.Request = messageFromBytes(pmLinesToHeaders(lines), body)
	flow.ensureURL()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	conn, err := p.dialOrigin(ctx, host, port, 10*time.Second, 0)
	if err != nil {
		return p.pmRawFail(flow, start, "dial failed: "+err.Error(), store, note)
	}
	defer conn.Close()
	if scheme == "https" {
		cfg := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12, InsecureSkipVerify: !settings.VerifyUpstream, NextProtos: []string{"http/1.1"}}
		_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
		tc, herr := p.tlsClientConnUpstream(conn, host, cfg) // R79 P27
		if herr != nil {
			return p.pmRawFail(flow, start, "TLS handshake failed: "+herr.Error(), store, note)
		}
		_ = tc.SetDeadline(time.Time{})
		conn = tc
	}
	var wire bytes.Buffer
	fmt.Fprintf(&wire, "%s %s HTTP/1.1\r\n", method, path)
	for _, l := range lines {
		wire.WriteString(l)
		wire.WriteString("\r\n")
	}
	wire.WriteString("\r\n")
	wire.Write(body)
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	if _, werr := conn.Write(wire.Bytes()); werr != nil {
		return p.pmRawFail(flow, start, "write failed: "+werr.Error(), store, note)
	}
	resp, rerr := http.ReadResponse(bufio.NewReader(conn), &http.Request{Method: method})
	if rerr != nil {
		// a server that slams the connection on a malformed header is a result, not a failure
		flow.DurationMs = time.Since(start).Milliseconds()
		flow.Error = "read failed: " + rerr.Error()
		flow.Status = 0
		flow.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("dkproxy raw probe: "+rerr.Error()))
		flow.HasResponse = false
		p.persistPmFlow(&flow, store, note)
		return flow
	}
	respBody, berr := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	flow.DurationMs = time.Since(start).Milliseconds()
	flow.Status = resp.StatusCode
	flow.HTTPVersion = resp.Proto
	respHeaders := headersFromHTTP(resp.Header)
	flow.Response = messageFromBytes(respHeaders, respBody)
	flow.Mime = headerValue(respHeaders, "Content-Type")
	flow.HasResponse = true
	if berr != nil {
		flow.Error = "response body read failed: " + berr.Error()
	}
	p.persistPmFlow(&flow, store, note)
	return flow
}

func (p *ProxyEngine) pmRawFail(flow Flow, start time.Time, reason string, store *Store, note string) Flow {
	flow.DurationMs = time.Since(start).Milliseconds()
	flow.Error = reason
	flow.Status = 502
	flow.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("dkproxy raw probe: "+reason))
	flow.HasResponse = true
	p.persistPmFlow(&flow, store, note)
	return flow
}

// persistPmFlow stores a raw probe flow (source param-miner) with its note.
func (p *ProxyEngine) persistPmFlow(flow *Flow, store *Store, note string) {
	if store == nil {
		return
	}
	if err := store.InsertFlow(flow); err == nil && flow.ID > 0 && note != "" {
		_ = store.UpdateFlowMeta(flow.ID, note, "")
	}
}

// pmLinesToHeaders turns raw header lines into Header pairs for the stored flow (best effort).
func pmLinesToHeaders(lines []string) []Header {
	out := make([]Header, 0, len(lines))
	for _, l := range lines {
		if i := strings.Index(l, ":"); i > 0 {
			out = append(out, Header{Name: l[:i], Value: strings.TrimSpace(l[i+1:])})
		} else if l != "" {
			out = append(out, Header{Name: l, Value: ""})
		}
	}
	return out
}

var _ = net.JoinHostPort
