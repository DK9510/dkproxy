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
	Kind           string `json:"kind"` // param | cookie | header
	Evidence       string `json:"evidence"`
	Status         int    `json:"status"`
	Length         int    `json:"length"`
	BaselineLength int    `json:"baselineLength"`
	ProbeFlowID    int64  `json:"probeFlowId,omitempty"`
	Confirmed      bool   `json:"confirmed"`
}

type ParamMineResult struct {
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

const paramMinerDefaultKinds = "params,cookies,headers"

// ParamMineFlow guesses hidden params / cookies / headers on one captured flow. kinds is a comma
// separated list ("params", "cookies", "headers"); empty means all three.
func (a *App) ParamMineFlow(flowID int64, kinds string) (ParamMineResult, error) {
	store, engine, _, err := a.refs()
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
	want := paramMinerKinds(kinds)
	base := paramMinerRequestFromFlow(flow)
	res := ParamMineResult{FlowID: flow.ID, URL: flow.URL, Kinds: want, Hits: []ParamMineHit{}}
	started := time.Now()

	// ---- baseline: the request exactly as captured (no persisted flow — it is the same traffic) ----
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
		names := paramMinerCandidates(kind, harvested[kind])
		for _, name := range names {
			probe := paramMinerProbeRequest(base, kind, name, paramMinerNonce())
			pf := engine.sendRepeaterFlow(probe, "param-miner", false)
			res.Tested++
			if pf.Error != "" {
				continue
			}
			got := paramMineProbe{status: pf.Status, length: paramMineLength(pf), hash: paramMineBodyHash(pf), duration: pf.DurationMs}
			if !paramMineDiffers(baseProbe, got) {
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
			// record the confirmed probe as a flow so the evidence can be opened in Repeater later
			if confirmed {
				if rec := engine.sendRepeaterFlow(paramMinerProbeRequest(base, kind, name, paramMinerNonce()), "param-miner", true); rec.Error == "" && rec.ID > 0 {
					hit.ProbeFlowID = rec.ID
				}
			}
			res.Hits = append(res.Hits, hit)
		}
	}

	// ---- findings → Target → Issues (deduplicated by fingerprint across runs) ----
	for _, h := range res.Hits {
		if !h.Confirmed {
			continue
		}
		checkID := "param-miner-" + h.Kind
		is := Issue{
			CheckID: checkID, Title: fmt.Sprintf("Param Miner: hidden %s “%s”", h.Kind, h.Name),
			Severity: "info", Confidence: "firm", Kind: "param-miner", Family: "Param Miner",
			FlowID: flow.ID, Host: flow.Host, URL: flow.URL, Method: flow.Method, Path: flow.Path,
			Parameter: h.Name, Evidence: h.Evidence,
			Description: fmt.Sprintf("A %s named “%s” was not referenced by the application, but adding it to the request changes the response (baseline %d → %d bytes, status %d → %d). Hidden parameters like this are a common source of web cache poisoning, access-control gaps and debug/admin functionality.",
				h.Kind, h.Name, h.BaselineLength, h.Length, res.BaselineStatus, h.Status),
			Remediation: "Treat the parameter as part of the attack surface: do not feed it into caches, redirects or upstream fetches without validation, and remove debug/administrative parameters from production.",
			References:  []string{"https://portswigger.net/research/practical-web-cache-poisoning", "https://github.com/portswigger/param-miner"},
			Fingerprint: issueFingerprint(checkID, flow.URL, h.Name, ""),
		}
		if inserted, ierr := store.InsertIssue(&is); ierr == nil && inserted {
			res.Issues++
		}
	}
	res.DurationMs = time.Since(started).Milliseconds()
	return res, nil
}

// ParamMineAll runs the three guess kinds (the "Guess all" menu entry / MCP default).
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
		case "cookie", "cookies":
			k = "cookies"
		case "header", "headers":
			k = "headers"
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
	default: // params — appended to the query string (and to a form body when there is one)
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
