package main

// Custom scan checks — Extensions → Custom scan checks entries can now run in the passive
// scanner. A rule is a small JSON document (language "json") describing match conditions on a
// captured response and the finding to report. JavaScript/Go entries are still stored outlines
// (no JS runtime in this pure Go build); only valid enabled JSON checks execute.
//
// Example:
//
//	{
//	  "title": "CORS wildcard allows credentials",
//	  "severity": "medium", "confidence": "certain",
//	  "description": "...", "remediation": "...", "evidence": "optional",
//	  "match": {
//	    "status": [200],
//	    "responseHeaderContains": {"access-control-allow-origin": "*"},
//	    "bodyContains": "token"
//	  }
//	}
//
// All match conditions are ANDed. Supported keys: status, method, urlContains,
// requestHeaderPresent, requestHeaderMissing, responseHeaderPresent, responseHeaderMissing,
// responseHeaderContains, responseHeaderEquals, contentTypeContains, bodyContains,
// bodyNotContains, bodyRegex. At least one condition is required.

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/dop251/goja"
)

type CustomCheckMatch struct {
	Status                 []int             `json:"status"`
	Method                 []string          `json:"method"`
	URLContains            string            `json:"urlContains"`
	RequestHeaderPresent   string            `json:"requestHeaderPresent"`
	RequestHeaderMissing   string            `json:"requestHeaderMissing"`
	ResponseHeaderPresent  string            `json:"responseHeaderPresent"`
	ResponseHeaderMissing  string            `json:"responseHeaderMissing"`
	ResponseHeaderContains map[string]string `json:"responseHeaderContains"`
	ResponseHeaderEquals   map[string]string `json:"responseHeaderEquals"`
	ContentTypeContains    string            `json:"contentTypeContains"`
	BodyContains           string            `json:"bodyContains"`
	BodyNotContains        string            `json:"bodyNotContains"`
	BodyRegex              string            `json:"bodyRegex"`
}

type CustomCheckSpec struct {
	Title       string           `json:"title"`
	Severity    string           `json:"severity"`
	Confidence  string           `json:"confidence"`
	Description string           `json:"description"`
	Remediation string           `json:"remediation"`
	Evidence    string           `json:"evidence"`
	Match       CustomCheckMatch `json:"match"`

	bodyRe *regexp.Regexp
}

var customCheckIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
var customCheckSeverities = []string{"info", "low", "medium", "high", "critical"}
var customCheckConfidences = []string{"certain", "firm", "tentative"}

// ParseCustomCheck validates and decodes one custom-check rule. name is the library entry name
// used as the fallback title.
func ParseCustomCheck(name, body string) (CustomCheckSpec, error) {
	var spec CustomCheckSpec
	raw := strings.TrimSpace(body)
	if raw == "" {
		return spec, errors.New("rule body is empty — paste a JSON check rule")
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&spec); err != nil {
		return spec, fmt.Errorf("invalid JSON rule: %v", err)
	}
	spec.Title = strings.TrimSpace(spec.Title)
	if spec.Title == "" {
		spec.Title = strings.TrimSpace(name)
	}
	if spec.Title == "" {
		return spec, errors.New("rule needs a title (or name the library entry)")
	}
	if len(spec.Title) > 160 {
		spec.Title = spec.Title[:160]
	}
	spec.Severity = strings.ToLower(strings.TrimSpace(spec.Severity))
	if spec.Severity == "" {
		spec.Severity = "info"
	}
	if !scanOneOf(spec.Severity, customCheckSeverities) {
		return spec, fmt.Errorf("invalid severity %q (use info, low, medium, high or critical)", spec.Severity)
	}
	spec.Confidence = strings.ToLower(strings.TrimSpace(spec.Confidence))
	if spec.Confidence == "" {
		spec.Confidence = "tentative"
	}
	if !scanOneOf(spec.Confidence, customCheckConfidences) {
		return spec, fmt.Errorf("invalid confidence %q (use certain, firm or tentative)", spec.Confidence)
	}
	spec.Description = strings.TrimSpace(spec.Description)
	spec.Remediation = strings.TrimSpace(spec.Remediation)
	spec.Evidence = strings.TrimSpace(spec.Evidence)
	if spec.Description == "" {
		spec.Description = "A custom scan check matched this response."
	}
	if spec.Remediation == "" {
		spec.Remediation = "Review the matched response against the rule definition and apply the appropriate fix."
	}
	m := &spec.Match
	if m.BodyRegex != "" {
		re, err := regexp.Compile(m.BodyRegex)
		if err != nil {
			return spec, fmt.Errorf("invalid bodyRegex: %v", err)
		}
		spec.bodyRe = re
	}
	if !m.hasConditions() {
		return spec, errors.New("rule has no match conditions — add at least one under \"match\"")
	}
	return spec, nil
}

func (m CustomCheckMatch) hasConditions() bool {
	return len(m.Status) > 0 || len(m.Method) > 0 || m.URLContains != "" ||
		m.RequestHeaderPresent != "" || m.RequestHeaderMissing != "" ||
		m.ResponseHeaderPresent != "" || m.ResponseHeaderMissing != "" ||
		len(m.ResponseHeaderContains) > 0 || len(m.ResponseHeaderEquals) > 0 ||
		m.ContentTypeContains != "" || m.BodyContains != "" || m.BodyNotContains != "" || m.BodyRegex != ""
}

func customReqHeader(flow *Flow, name string) (string, bool) {
	if flow == nil {
		return "", false
	}
	for _, h := range flow.Request.Headers {
		if strings.EqualFold(h.Name, name) {
			return h.Value, true
		}
	}
	return "", false
}

func ciContains(haystack, needle string) bool {
	return strings.Contains(strings.ToLower(haystack), strings.ToLower(needle))
}

// Matches reports whether the rule's conditions all hold for a captured flow.
func (s CustomCheckSpec) Matches(flow *Flow) bool {
	if flow == nil || !flow.HasResponse {
		return false
	}
	m := s.Match
	if len(m.Status) > 0 {
		ok := false
		for _, st := range m.Status {
			if flow.Status == st {
				ok = true
				break
			}
		}
		if !ok {
			return false
		}
	}
	if len(m.Method) > 0 {
		ok := false
		for _, me := range m.Method {
			if strings.EqualFold(flow.Method, me) {
				ok = true
				break
			}
		}
		if !ok {
			return false
		}
	}
	if m.URLContains != "" && !ciContains(flow.URL, m.URLContains) {
		return false
	}
	if m.RequestHeaderPresent != "" {
		if _, ok := customReqHeader(flow, m.RequestHeaderPresent); !ok {
			return false
		}
	}
	if m.RequestHeaderMissing != "" {
		if _, ok := customReqHeader(flow, m.RequestHeaderMissing); ok {
			return false
		}
	}
	if m.ResponseHeaderPresent != "" {
		if _, ok := flowRespHeader(flow, m.ResponseHeaderPresent); !ok {
			return false
		}
	}
	if m.ResponseHeaderMissing != "" {
		if _, ok := flowRespHeader(flow, m.ResponseHeaderMissing); ok {
			return false
		}
	}
	for name, want := range m.ResponseHeaderContains {
		got, ok := flowRespHeader(flow, name)
		if !ok || !ciContains(got, want) {
			return false
		}
	}
	for name, want := range m.ResponseHeaderEquals {
		got, ok := flowRespHeader(flow, name)
		if !ok || !strings.EqualFold(strings.TrimSpace(got), strings.TrimSpace(want)) {
			return false
		}
	}
	ct := flow.Mime
	if v, ok := flowRespHeader(flow, "content-type"); ok {
		ct = v
	}
	if m.ContentTypeContains != "" && !ciContains(ct, m.ContentTypeContains) {
		return false
	}
	body := flow.Response.BodyText
	if m.BodyContains != "" && !ciContains(body, m.BodyContains) {
		return false
	}
	if m.BodyNotContains != "" && ciContains(body, m.BodyNotContains) {
		return false
	}
	if m.BodyRegex != "" {
		if s.bodyRe == nil {
			return false
		}
		if !s.bodyRe.MatchString(body) {
			return false
		}
	}
	return true
}

// customPassiveIssues evaluates every custom check against a flow: JSON rules (language "json") on
// the fast path, and JavaScript bodies (language "javascript", R78 C1) through the sandboxed
// runtime in jsruntime.go. The Scanner rule policy (scan_rules.go: custom-<extension id> rows)
// decides whether the rule is enabled and whether the threshold lets the finding through — the same
// filter that applies to built-in passive issues. Invalid rules are skipped so a broken entry
// cannot stop a scan. Issues use the check id "custom-<extension id>" and family "custom".
func customPassiveIssues(store *Store, exts []ExtensionItem, flow Flow) []Issue {
	if !flow.HasResponse {
		return nil
	}
	var out []Issue
	for _, ext := range exts {
		if ext.Kind != "check" {
			continue
		}
		if isJSLanguage(ext.Language) {
			// Runs in its own sandbox; a throw, a timeout or a heap blow-up is recorded on the run
			// and never reaches this loop.
			out = append(out, jsPassiveIssues(store, []ExtensionItem{ext}, flow)...)
			continue
		}
		if !strings.EqualFold(strings.TrimSpace(ext.Language), "json") {
			continue
		}
		spec, err := ParseCustomCheck(ext.Name, ext.Body)
		if err != nil {
			continue
		}
		if !spec.Matches(&flow) {
			continue
		}
		cid := fmt.Sprintf("custom-%d", ext.ID)
		evidence := spec.Evidence
		if evidence == "" {
			evidence = "Custom check matched: " + spec.Title
		}
		out = append(out, Issue{
			CheckID: cid, Title: spec.Title, Severity: spec.Severity, Confidence: spec.Confidence,
			Kind: "passive", Family: "custom", FlowID: flow.ID, Host: flow.Host, URL: flow.URL,
			Method: flow.Method, Path: flow.Path, Parameter: "", Evidence: evidence,
			Description: spec.Description, Remediation: spec.Remediation, References: []string{},
			Status: "New", CreatedAt: nowMs(),
			Fingerprint: issueFingerprint(cid, flow.URL, "", evidence),
		})
	}
	return out
}

// validateExtensionRule is called by SaveExtension so a broken rule is rejected when saved rather
// than silently skipped at scan time — JSON rules must parse, JavaScript bodies must compile.
func validateExtensionRule(kind, language, name, body string) error {
	if kind == "script" && isJSLanguage(language) {
		// R79 P25: a JavaScript script entry is an extension (initialize(api) + hooks), so it must
		// compile before it is stored — a broken body would only fail at load time otherwise.
		if strings.TrimSpace(body) != "" {
			if _, err := goja.Compile(name, body, true); err != nil {
				return fmt.Errorf("extension script: %v", err)
			}
		}
		return nil
	}
	if kind != "check" {
		return nil
	}
	if isJSLanguage(language) {
		if err := validateJSExtension(name, body); err != nil {
			return fmt.Errorf("custom check script: %v", err)
		}
		return nil
	}
	if strings.EqualFold(strings.TrimSpace(language), "json") {
		if _, err := ParseCustomCheck(name, body); err != nil {
			return fmt.Errorf("custom check rule: %v", err)
		}
	}
	return nil
}
