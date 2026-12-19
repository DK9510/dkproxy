package main

// R66 — Proxy conditional interception rules (Burp: Settings → Proxy → Request / Response
// interception rules). An ordered list of rules evaluated as a boolean expression: each rule is
// combined with the previous one using its Boolean operator (AND / OR); disabled rules are
// skipped. When a rules list has at least one enabled rule, a message is intercepted only when
// the expression evaluates true (in addition to the master switch and "only in-scope" checkbox).
// An empty list keeps the old behaviour: all (in-scope) traffic is intercepted.

import (
	"path"
	"regexp"
	"strconv"
	"strings"
)

// InterceptRule is one conditional interception rule.
type InterceptRule struct {
	Enabled      bool   `json:"enabled"`
	Operator     string `json:"operator"`     // and | or — combined with the rule above
	MatchType    string `json:"matchType"`    // url | host | path | method | file_extension | status | content_type | header | in_scope | was_modified | was_intercepted
	Relationship string `json:"relationship"` // matches | does_not_match
	Condition    string `json:"condition"`    // regex (case-insensitive) or literal text
}

var interceptRuleMatchTypes = map[string]bool{
	"url": true, "host": true, "path": true, "method": true, "file_extension": true,
	"status": true, "content_type": true, "header": true, "in_scope": true,
	"was_modified": true, "was_intercepted": true,
}

// InterceptRuleMatchTypes lists the supported match types (for the UI).
func InterceptRuleMatchTypes() []string {
	return []string{"url", "host", "path", "method", "file_extension", "status", "content_type", "header", "in_scope", "was_modified", "was_intercepted"}
}

func normalizeInterceptRules(rules []InterceptRule) []InterceptRule {
	out := make([]InterceptRule, 0, len(rules))
	for _, r := range rules {
		r.MatchType = strings.ToLower(strings.TrimSpace(r.MatchType))
		if !interceptRuleMatchTypes[r.MatchType] {
			continue
		}
		r.Operator = strings.ToLower(strings.TrimSpace(r.Operator))
		if r.Operator != "or" {
			r.Operator = "and"
		}
		r.Relationship = strings.ToLower(strings.TrimSpace(r.Relationship))
		if r.Relationship == "does_not_match" || r.Relationship == "not_matches" || r.Relationship == "not" || r.Relationship == "does not match" {
			r.Relationship = "does_not_match"
		} else {
			r.Relationship = "matches"
		}
		r.Condition = strings.TrimSpace(r.Condition)
		out = append(out, r)
	}
	return out
}

func interceptRuleTruthy(cond string) bool {
	switch strings.ToLower(strings.TrimSpace(cond)) {
	case "", "true", "yes", "1", "on":
		return true
	}
	return false
}

// interceptRuleTextMatches applies a case-insensitive regex (falling back to a literal substring
// check when the condition is not a valid regex; an empty condition matches anything).
func interceptRuleTextMatches(text, cond string) bool {
	cond = strings.TrimSpace(cond)
	if cond == "" {
		return true
	}
	if re, err := regexp.Compile("(?i)(?m)" + cond); err == nil {
		return re.MatchString(text)
	}
	return strings.Contains(strings.ToLower(text), strings.ToLower(cond))
}

func headersAsText(hs []Header) string {
	var b strings.Builder
	for _, h := range hs {
		b.WriteString(h.Name)
		b.WriteString(": ")
		b.WriteString(h.Value)
		b.WriteString("\n")
	}
	return b.String()
}

// interceptRuleMatches evaluates one rule against a flow. direction is "request" or "response"
// (used for the Content-Type / header match types).
func interceptRuleMatches(rule InterceptRule, f *Flow, direction string) bool {
	cond := rule.Condition
	var negate bool
	if rule.Relationship == "does_not_match" {
		negate = true
	}
	apply := func(matched bool) bool {
		if negate {
			return !matched
		}
		return matched
	}
	switch rule.MatchType {
	case "in_scope":
		return apply(f.InScope == interceptRuleTruthy(cond))
	case "was_modified":
		return apply(f.Edited == interceptRuleTruthy(cond))
	case "was_intercepted":
		return apply(f.Intercepted == interceptRuleTruthy(cond))
	case "url":
		raw := f.URL
		if raw == "" {
			ff := *f
			ff.ensureURL()
			raw = ff.URL
		}
		return apply(interceptRuleTextMatches(raw, cond))
	case "host":
		return apply(interceptRuleTextMatches(f.Host, cond))
	case "path":
		p := f.Path
		if p == "" {
			p = "/"
		}
		return apply(interceptRuleTextMatches(p, cond))
	case "method":
		return apply(interceptRuleTextMatches(strings.ToUpper(f.Method), cond))
	case "file_extension":
		p := strings.SplitN(f.Path, "?", 2)[0]
		ext := strings.TrimPrefix(path.Ext(p), ".")
		return apply(interceptRuleTextMatches(ext, cond))
	case "status":
		return apply(interceptRuleTextMatches(strconv.Itoa(f.Status), cond))
	case "content_type":
		raw := headerValue(f.Response.Headers, "Content-Type")
		if direction == "request" || raw == "" {
			if ct := headerValue(f.Request.Headers, "Content-Type"); ct != "" {
				raw = ct
			}
		}
		if raw == "" {
			raw = f.Mime
		}
		return apply(interceptRuleTextMatches(raw, cond))
	case "header":
		var raw string
		if direction == "response" {
			raw = headersAsText(f.Response.Headers)
		} else {
			raw = headersAsText(f.Request.Headers)
		}
		return apply(interceptRuleTextMatches(raw, cond))
	}
	return false
}

// interceptRulesAllow evaluates the ordered rules for one flow. No enabled rules => true.
func interceptRulesAllow(f *Flow, rules []InterceptRule, direction string) bool {
	var active []InterceptRule
	for _, r := range rules {
		if r.Enabled {
			active = append(active, r)
		}
	}
	if len(active) == 0 {
		return true
	}
	result := interceptRuleMatches(active[0], f, direction)
	for i := 1; i < len(active); i++ {
		v := interceptRuleMatches(active[i], f, direction)
		if active[i].Operator == "or" {
			result = result || v
		} else {
			result = result && v
		}
	}
	return result
}
