package main

// R79 P24 — Param Miner: an embedded, dkproxy-native port of burpsuite/param-miner's core.
//
// Upstream (Java Burp API) guesses hidden, unlinked parameters — query/body params, cookies and
// headers — by sending one probe per candidate name against a baseline request and diffing the
// response, with a curated wordlist plus words harvested from in-scope traffic. This file is the
// same engine behind dkproxy's Extensions store entry "Param Miner" (extensionStoreCatalog): the
// Guess actions send real requests through the ProxyEngine (so upstream proxy, DNS map, SOCKS5,
// TLS and the Repeater settings for the tab all apply — never a bare dialer), a hit is confirmed
// by a second identical probe, and every confirmed name is reported as an Issue in Target → Issues.
//
// Deliberate limits of this port (documented, not faked): the upstream binary-search trick that
// encodes 65,000 names into one request is not implemented (one probe per candidate), and the
// cache-poisoning / cache-entanglement specific probes need a cache model dkproxy does not have.

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"time"
)

type ParamMineHit struct {
	Name           string `json:"name"`
	Kind           string `json:"kind"`            // param | cookie | header | body param | action kind
	Title          string `json:"title,omitempty"` // issue title when the hit comes from an action
	Evidence       string `json:"evidence"`
	Status         int    `json:"status"`
	Length         int    `json:"length"`
	BaselineLength int    `json:"baselineLength"`
	ProbeFlowID    int64  `json:"probeFlowId,omitempty"`
	Confirmed      bool   `json:"confirmed"`
}

type ParamMineResult struct {
	Action         string         `json:"action,omitempty"`  // P24c: set when an action ran instead of a guess
	Skipped        string         `json:"skipped,omitempty"` // why an action did nothing (e.g. POST-only)
	FlowID         int64          `json:"flowId"`
	URL            string         `json:"url"`
	Kinds          []string       `json:"kinds"`
	Tested         int            `json:"tested"`
	Hits           []ParamMineHit `json:"hits"`
	Issues         int            `json:"issues"`
	BaselineStatus int            `json:"baselineStatus"`
	BaselineLength int            `json:"baselineLength"`
	BaselineHash   string         `json:"baselineHash"`
	Harvested      int            `json:"harvested"`
	DurationMs     int64          `json:"durationMs"`
	Error          string         `json:"error,omitempty"`
}

// paramMineProbe is what one candidate produced, before/after the confirmation re-test.
type paramMineProbe struct {
	status   int
	length   int
	hash     string
	duration int64
	err      string
}

const paramMinerDefaultKinds = "params,bodyparams,cookies,headers"

// ParamMineFlow guesses hidden params / body params / cookies / headers on one captured flow.
// kinds is a comma separated list ("params", "bodyparams", "cookies", "headers", or "everything");
// empty means all four.
func (a *App) ParamMineFlow(flowID int64, kinds string) (ParamMineResult, error) {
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
	return a.paramMineRun(paramMinerRequestFromFlow(flow), meta, kinds)
}

// ParamMineRequest guesses from a live request instead of a stored flow — the Repeater tab's
// request editor sends this (Burp's Extensions → Param Miner → Guess … on the request itself).
func (a *App) ParamMineRequest(req RepeaterRequest, kinds string) (ParamMineResult, error) {
	if strings.TrimSpace(req.Host) == "" {
		return ParamMineResult{}, fmt.Errorf("request has no host")
	}
	base := req
	if base.Schema() == "" {
		base.Scheme = "http"
	}
	meta := paramMineMeta{URL: paramMineRequestURL(base), Host: base.Host, Method: base.Method, Path: base.Path}
	return a.paramMineRun(base, meta, kinds)
}

// Schema is a tiny guard so an empty scheme falls back to http like Repeater does.
func (r RepeaterRequest) Schema() string { return strings.TrimSpace(r.Scheme) }

func paramMineRequestURL(r RepeaterRequest) string {
	scheme := normalizeScheme(r.Scheme)
	port := r.Port
	if port == 0 {
		port = defaultPort(scheme)
	}
	path := r.Path
	if path == "" {
		path = "/"
	}
	return fmt.Sprintf("%s://%s:%d%s", scheme, r.Host, port, path)
}

type paramMineMeta struct {
	FlowID int64
	URL    string
	Host   string
	Method string
	Path   string
}

// paramMineRun is the engine both entry points share. Every probe is sent through
// ProxyEngine.sendRepeaterFlow and PERSISTED with source "param-miner" plus a note naming the
// candidate, so the whole run shows up in the Logger (Tool column "Param Miner") exactly like
// Repeater and Intruder traffic — Burp's "Extension generated" log rows.
func (a *App) paramMineRun(base RepeaterRequest, meta paramMineMeta, kinds string) (ParamMineResult, error) {
	store, engine, _, err := a.refs()
	if err != nil {
		return ParamMineResult{}, err
	}
	want := paramMinerKinds(kinds)
	res := ParamMineResult{FlowID: meta.FlowID, URL: meta.URL, Kinds: want, Hits: []ParamMineHit{}}
	started := time.Now()

	// ---- baseline: the request exactly as captured/sent (not persisted — it is the same traffic) ----
	baseFlow := engine.sendRepeaterFlow(base, "param-miner", false)
	if baseFlow.Error != "" {
		res.Error = baseFlow.Error
		res.DurationMs = time.Since(started).Milliseconds()
		return res, nil
	}
	baseProbe := paramMineProbe{status: baseFlow.Status, length: paramMineLength(baseFlow), hash: paramMineBodyHash(baseFlow), duration: baseFlow.DurationMs}
	res.BaselineStatus, res.BaselineLength, res.BaselineHash = baseProbe.status, baseProbe.length, baseProbe.hash

	harvested := paramMinerHarvest(store)
	res.Harvested = len(harvested)

	for _, kind := range want {
		if kind == "bodyparams" && !paramMineBodyProbeable(base) {
			continue
		}
		names := paramMinerCandidates(kind, harvested[kind])
		for _, name := range names {
			nonce := paramMinerNonce()
			probe := paramMinerProbeRequest(base, kind, name, nonce)
			pf := engine.sendRepeaterFlow(probe, "param-miner", true)
			res.Tested++
			if pf.Error != "" {
				continue
			}
			got := paramMineProbe{status: pf.Status, length: paramMineLength(pf), hash: paramMineBodyHash(pf), duration: pf.DurationMs}
			if !paramMineDiffers(baseProbe, got) {
				paramMineAnnotate(store, pf.ID, paramMinerProbeNote(kind, name, false))
				continue
			}
			// confirmed: always re-test a differing hit once (Param Miner's noise rule) and keep it
			// only when the same difference shows up again
			again := engine.sendRepeaterFlow(paramMinerProbeRequest(base, kind, name, paramMinerNonce()), "param-miner", false)
			confirmed := false
			if again.Error == "" {
				g2 := paramMineProbe{status: again.Status, length: paramMineLength(again), hash: paramMineBodyHash(again), duration: again.DurationMs}
				confirmed = paramMineDiffers(baseProbe, g2) &&
					(g2.status != baseProbe.status) == (got.status != baseProbe.status) &&
					(g2.length != baseProbe.length) == (got.length != baseProbe.length)
			}
			hit := ParamMineHit{
				Name: name, Kind: paramMinerKindWord(kind), Status: got.status, Length: got.length,
				BaselineLength: baseProbe.length, Confirmed: confirmed,
				Evidence: paramMineEvidence(kind, name, baseProbe, got),
			}
			if confirmed {
				hit.ProbeFlowID = pf.ID
				paramMineAnnotate(store, pf.ID, paramMinerProbeNote(kind, name, true))
			} else {
				paramMineAnnotate(store, pf.ID, paramMinerProbeNote(kind, name, false))
			}
			res.Hits = append(res.Hits, hit)
		}
	}

	paramMineRecordIssues(store, meta, &res)
	res.DurationMs = time.Since(started).Milliseconds()
	return res, nil
}

// paramMinerProbeNote is the note shown in the Logger Comment column for every probe flow.
func paramMinerProbeNote(kind, name string, hit bool) string {
	verb := paramMinerKindWord(kind)
	if kind == "bodyparams" {
		verb = "body param"
	}
	if hit {
		return fmt.Sprintf("Param Miner HIT — %s %s changed the response", verb, name)
	}
	return fmt.Sprintf("Param Miner probe — %s %s", verb, name)
}

// paramMineAnnotate writes the probe note (best effort: a failed note never fails the run).
func paramMineAnnotate(store *Store, flowID int64, note string) {
	if store == nil || flowID <= 0 || note == "" {
		return
	}
	_ = store.UpdateFlowMeta(flowID, note, "")
}

// paramMineBodyProbeable reports whether a body parameter can be added: the body must be absent,
// form-encoded, or (for an empty body) any method — a JSON or multipart body is left alone.
func paramMineBodyProbeable(base RepeaterRequest) bool {
	body := strings.TrimSpace(base.BodyText)
	if body == "" {
		return true
	}
	ct := ""
	for _, h := range base.Headers {
		if strings.EqualFold(h.Name, "Content-Type") {
			ct = strings.ToLower(h.Value)
		}
	}
	if strings.Contains(ct, "application/x-www-form-urlencoded") {
		return true
	}
	if ct == "" {
		// no content type: treat a=b&c=d shaped bodies as form, anything else as opaque
		return !strings.HasPrefix(body, "{") && !strings.HasPrefix(body, "[") && !strings.HasPrefix(body, "<")
	}
	return false
}

// ParamMineAll runs every guess kind (the "Guess everything!" menu entry / MCP default).
func (a *App) ParamMineAll(flowID int64) (ParamMineResult, error) {
	return a.ParamMineFlow(flowID, paramMinerDefaultKinds)
}

// paramMinerKinds normalises the kinds argument into an ordered, deduplicated list.
func paramMinerKinds(kinds string) []string {
	raw := strings.TrimSpace(kinds)
	if raw == "" {
		raw = paramMinerDefaultKinds
	}
	out := []string{}
	seen := map[string]bool{}
	for _, k := range strings.Split(raw, ",") {
		k = strings.ToLower(strings.TrimSpace(k))
		switch k {
		case "param", "params", "parameter", "parameters":
			k = "params"
		case "bodyparams", "body-params", "body_params", "bodyparam", "body", "form", "formparams":
			k = "bodyparams"
		case "cookie", "cookies":
			k = "cookies"
		case "header", "headers":
			k = "headers"
		case "everything", "all", "everything!":
			for _, all := range []string{"params", "bodyparams", "cookies", "headers"} {
				if !seen[all] {
					seen[all] = true
					out = append(out, all)
				}
			}
			continue
		default:
			continue
		}
		if !seen[k] {
			seen[k] = true
			out = append(out, k)
		}
	}
	if len(out) == 0 {
		out = strings.Split(paramMinerDefaultKinds, ",")
	}
	return out
}

func paramMinerKindWord(kind string) string {
	switch kind {
	case "cookies":
		return "cookie"
	case "headers":
		return "header"
	case "bodyparams":
		return "body param"
	default:
		return "param"
	}
}

// paramMinerRequestFromFlow rebuilds the Repeater request for a captured flow.
func paramMinerRequestFromFlow(f Flow) RepeaterRequest {
	req := RepeaterRequest{Scheme: f.Scheme, Host: f.Host, Port: f.Port, Method: f.Method, Path: f.Path, Headers: f.Request.Headers, BodyText: f.Request.BodyText}
	if req.Path == "" {
		req.Path = "/"
	}
	if req.Method == "" {
		req.Method = "GET"
	}
	return req
}

// paramMinerProbeRequest clones the baseline request and adds one candidate with a random value.
func paramMinerProbeRequest(base RepeaterRequest, kind, name, nonce string) RepeaterRequest {
	req := base
	req.Headers = append([]Header(nil), base.Headers...)
	switch kind {
	case "cookies":
		// append to the existing Cookie header(s), or add one
		found := false
		for i := range req.Headers {
			if strings.EqualFold(req.Headers[i].Name, "Cookie") {
				req.Headers[i].Value = strings.TrimRight(req.Headers[i].Value, "; ") + "; " + name + "=" + nonce
				found = true
			}
		}
		if !found {
			req.Headers = append(req.Headers, Header{Name: "Cookie", Value: name + "=" + nonce})
		}
	case "headers":
		replaced := false
		for i := range req.Headers {
			if strings.EqualFold(req.Headers[i].Name, name) {
				req.Headers[i].Value = nonce
				replaced = true
			}
		}
		if !replaced {
			req.Headers = append(req.Headers, Header{Name: name, Value: nonce})
		}
	case "bodyparams":
		// appended to the form body; an absent body becomes a form body with a Content-Type so
		// the probe is a well-formed request (a JSON / multipart body is never touched)
		sep := ""
		if strings.TrimSpace(req.BodyText) != "" {
			sep = "&"
		}
		req.BodyText = req.BodyText + sep + paramMinerEscape(name) + "=" + nonce
		if sep == "" {
			hasCT := false
			for i := range req.Headers {
				if strings.EqualFold(req.Headers[i].Name, "Content-Type") {
					req.Headers[i].Value = "application/x-www-form-urlencoded"
					hasCT = true
				}
			}
			if !hasCT {
				req.Headers = append(req.Headers, Header{Name: "Content-Type", Value: "application/x-www-form-urlencoded"})
			}
			if strings.EqualFold(req.Method, "GET") || strings.EqualFold(req.Method, "HEAD") {
				req.Method = "POST"
			}
		}
	default: // params — appended to the query string
		sep := "?"
		if strings.Contains(req.Path, "?") {
			sep = "&"
		}
		req.Path = req.Path + sep + paramMinerEscape(name) + "=" + nonce
	}
	return req
}

func paramMinerEscape(name string) string {
	// parameter names from the wordlist are plain; the harvested ones can carry [] or spaces
	r := strings.NewReplacer(" ", "%20", "[", "%5B", "]", "%5D", "&", "%26", "#", "%23", "=", "%3D")
	return r.Replace(name)
}

func paramMinerNonce() string {
	b := make([]byte, 6)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("dk%d", time.Now().UnixNano())
	}
	return "dk" + hex.EncodeToString(b)
}

func paramMineLength(f Flow) int {
	return len(f.Response.BodyText)
}

func paramMineBodyHash(f Flow) string {
	sum := sha256.Sum256([]byte(f.Response.BodyText))
	return hex.EncodeToString(sum[:8])
}

// paramMineDiffers is the baseline-vs-probe comparison: status, body length or body content.
func paramMineDiffers(base, probe paramMineProbe) bool {
	if probe.status != base.status {
		return true
	}
	if probe.length != base.length {
		return true
	}
	return probe.hash != base.hash
}

func paramMineEvidence(kind, name string, base, probe paramMineProbe) string {
	what := "query parameter"
	if kind == "cookies" {
		what = "cookie"
	} else if kind == "headers" {
		what = "header"
	} else if kind == "bodyparams" {
		what = "body parameter"
	}
	return fmt.Sprintf("%s %s=%s: baseline %d %d B → probe %d %d B (body hash %s → %s)",
		strings.ToUpper(what[:1])+what[1:], name, "<random>", base.status, base.length, probe.status, probe.length, base.hash, probe.hash)
}

// paramMinerHarvest collects parameter, cookie and header names from the project's recent traffic
// (the highest-signal wordlist for the target at hand).
func paramMinerHarvest(store *Store) map[string][]string {
	params, cookies, headers := []string{}, []string{}, []string{}
	flows, _, err := store.ListFlows(200, 0, "")
	if err != nil {
		return map[string][]string{"params": {}, "cookies": {}, "headers": {}}
	}
	paramSet, cookieSet, headerSet := map[string]bool{}, map[string]bool{}, map[string]bool{}
	add := func(set map[string]bool, dst *[]string, name string) {
		name = strings.TrimSpace(name)
		if name == "" || len(name) > 64 {
			return
		}
		k := strings.ToLower(name)
		if set[k] {
			return
		}
		set[k] = true
		*dst = append(*dst, name)
	}
	for _, f := range flows {
		if i := strings.Index(f.Path, "?"); i >= 0 {
			for _, kv := range strings.Split(f.Path[i+1:], "&") {
				if j := strings.Index(kv, "="); j > 0 {
					add(paramSet, &params, kv[:j])
				} else if kv != "" {
					add(paramSet, &params, kv)
				}
			}
		}
		for _, h := range f.Request.Headers {
			add(headerSet, &headers, h.Name)
			if strings.EqualFold(h.Name, "Cookie") {
				for _, part := range strings.Split(h.Value, ";") {
					if j := strings.Index(part, "="); j > 0 {
						add(cookieSet, &cookies, strings.TrimSpace(part[:j]))
					}
				}
			}
		}
	}
	return map[string][]string{"params": params, "cookies": cookies, "headers": headers}
}

// paramMineRecordIssues turns every confirmed hit into an Issue in Target → Issues (fingerprint
// deduplicated across runs). Guesses and actions share it: the checkId is "param-miner-<kind>"
// with spaces turned into dashes, so a fat GET hit becomes "param-miner-fat-get".
func paramMineRecordIssues(store *Store, meta paramMineMeta, res *ParamMineResult) {
	if store == nil || res == nil {
		return
	}
	for _, h := range res.Hits {
		if !h.Confirmed {
			continue
		}
		slug := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(h.Kind), " ", "-"))
		checkID := "param-miner-" + slug
		title := h.Title
		if title == "" {
			title = fmt.Sprintf("Param Miner: hidden %s “%s”", h.Kind, h.Name)
		}
		is := Issue{
			CheckID: checkID, Title: title,
			Severity: "info", Confidence: "firm", Kind: "param-miner", Family: "Param Miner",
			FlowID: meta.FlowID, Host: meta.Host, URL: meta.URL, Method: meta.Method, Path: meta.Path,
			Parameter: h.Name, Evidence: h.Evidence,
			Description: fmt.Sprintf("Param Miner (%s): %s\n\n%s", h.Kind, h.Evidence,
				"Hidden parameters and cache-key weaknesses like this are the core of web cache poisoning, access-control gaps and debug/admin functionality."),
			Remediation: "Treat the parameter and the cache key as part of the attack surface: include every parameter that affects the response in the cache key, do not decode parameters before keying, and remove debug/administrative parameters from production.",
			References:  []string{"https://portswigger.net/research/practical-web-cache-poisoning", "https://github.com/portswigger/param-miner"},
			Fingerprint: issueFingerprint(checkID, meta.URL, h.Name, ""),
		}
		if inserted, err := store.InsertIssue(&is); err == nil && inserted {
			res.Issues++
		}
	}
}

// ParamMineMany guesses on several flows from one call (Burp's "guess on multiple selected
// requests"): the flows are processed sequentially and the per-flow results returned in order.
func (a *App) ParamMineMany(flowIDs []int64, kinds string) ([]ParamMineResult, error) {
	if len(flowIDs) == 0 {
		return nil, fmt.Errorf("no flow ids given")
	}
	if len(flowIDs) > 50 {
		flowIDs = flowIDs[:50]
	}
	out := make([]ParamMineResult, 0, len(flowIDs))
	for _, id := range flowIDs {
		res, err := a.ParamMineFlow(id, kinds)
		if err != nil {
			return out, err
		}
		out = append(out, res)
	}
	return out, nil
}
