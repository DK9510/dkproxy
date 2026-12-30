package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// HTTP Match & Replace rules (Proxy screenshot "Match and replace"):
//   kinds: request_first_line, request_header, request_body, response_first_line,
//          response_header, response_body
//   modes: regex (Go RE2 syntax, $1/$name replacements) | literal (plain string replace)
// They are applied in rule-list order per message part. Invalid regex rules are skipped.
// Header rules operate on the full "Name: value" line; an empty replacement removes the header.
// Rules are applied to Proxy traffic and to Repeater/Intruder sends (shared HTTP path).

func applyOneRule(line string, r MatchReplaceRule) (string, bool) {
	if !r.Enabled {
		return line, false
	}
	// R79 P61 — Script mode: a JS body that receives `text` and returns the modified text. It runs
	// for every Item type because every kind funnels its text through here.
	if strings.EqualFold(strings.TrimSpace(r.Mode), "script") {
		return applyScriptRule(line, r)
	}
	if r.Pattern == "" {
		return line, false
	}
	if strings.EqualFold(strings.TrimSpace(r.Mode), "regex") {
		re, err := regexp.Compile(r.Pattern)
		if err != nil {
			return line, false
		}
		if !re.MatchString(line) {
			return line, false
		}
		return re.ReplaceAllString(line, r.Replacement), true
	}
	// literal
	if !strings.Contains(line, r.Pattern) {
		return line, false
	}
	return strings.ReplaceAll(line, r.Pattern, r.Replacement), true
}

// hasHeaderName reports whether the message already carries a header with this name (used by the
// "blank Match = add a new header" rule so a re-applied rule stays idempotent).
func hasHeaderName(headers []Header, name string) bool {
	for _, h := range headers {
		if strings.EqualFold(h.Name, name) {
			return true
		}
	}
	return false
}

func splitHeaderLine(line string) (name, value string, ok bool) {
	i := strings.Index(line, ":")
	if i <= 0 {
		return "", "", false
	}
	name = strings.TrimSpace(line[:i])
	value = strings.TrimSpace(line[i+1:])
	if name == "" {
		return "", "", false
	}
	return name, value, true
}

func applyHeaderRules(headers []Header, rules []MatchReplaceRule, kind string) ([]Header, bool) {
	changed := false
	for _, r := range rules {
		if !r.Enabled || r.Kind != kind {
			continue
		}
		// R79 P61 — Burp: "leave Match blank to add a new header". An empty pattern with a
		// replacement that parses as Name: value appends that header when the message has no header
		// of that name yet (an existing one is left alone, so the rule stays idempotent).
		if r.Pattern == "" && !strings.EqualFold(strings.TrimSpace(r.Mode), "script") {
			line := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(r.Replacement, "\r", ""), "\n", ""))
			if name, val, ok := splitHeaderLine(line); ok && !hasHeaderName(headers, name) {
				headers = append(headers, Header{Name: name, Value: val})
				changed = true
			}
			continue
		}
		out := make([]Header, 0, len(headers))
		for _, h := range headers {
			line := h.Name + ": " + h.Value
			nl, matched := applyOneRule(line, r)
			if !matched || nl == line {
				out = append(out, h)
				continue
			}
			if strings.TrimSpace(nl) == "" {
				// empty replacement removes the header
				changed = true
				continue
			}
			name, val, ok := splitHeaderLine(nl)
			if !ok {
				// replacement is not a valid header line: leave the original untouched
				out = append(out, h)
				continue
			}
			if name != h.Name || val != h.Value {
				changed = true
			}
			out = append(out, Header{Name: name, Value: val})
		}
		headers = out
	}
	return headers, changed
}

func applyBodyRules(body []byte, rules []MatchReplaceRule, kind string) ([]byte, bool) {
	s := string(body)
	changed := false
	for _, r := range rules {
		if !r.Enabled || r.Kind != kind {
			continue
		}
		ns, matched := applyOneRule(s, r)
		if matched && ns != s {
			s = ns
			changed = true
		}
	}
	return []byte(s), changed
}

// ruleParamFilterOK reports whether a rule's optional parameter-name filter (R78 C4) lets a
// parameter through. No filter means every parameter. A filter that does not compile skips the
// rule rather than silently matching everything.
func ruleParamFilterOK(r MatchReplaceRule, name string) bool {
	f := strings.TrimSpace(r.ParamFilter)
	if f == "" {
		return true
	}
	re, err := regexp.Compile(f)
	if err != nil {
		return false
	}
	return re.MatchString(name)
}

// applyParameterRules applies parameter-name or parameter-value rules to a raw
// "a=1&b=2" sequence (URL query or application/x-www-form-urlencoded body). Names and values
// are matched decoded; only changed components are re-encoded, so untouched parameters keep
// their original raw encoding. kind ends in _parameter_name or _parameter_value, so the same
// function serves request and response rules; a rule's ParamFilter narrows it to matching names.
func applyParameterRules(raw string, rules []MatchReplaceRule, kind string) (string, bool) {
	relevant := false
	for _, r := range rules {
		if r.Enabled && r.Kind == kind {
			relevant = true
			break
		}
	}
	if !relevant || raw == "" {
		return raw, false
	}
	parts := strings.Split(raw, "&")
	changed := false
	for i, part := range parts {
		if part == "" {
			continue
		}
		hasEq := strings.Contains(part, "=")
		kv := strings.SplitN(part, "=", 2)
		rawName := kv[0]
		rawVal := ""
		if hasEq {
			rawVal = kv[1]
		}
		name, nerr := url.QueryUnescape(rawName)
		if nerr != nil {
			name = rawName
		}
		val, verr := url.QueryUnescape(rawVal)
		if verr != nil {
			val = rawVal
		}
		origName, origVal := name, val
		for _, r := range rules {
			if !r.Enabled || r.Kind != kind {
				continue
			}
			if !ruleParamFilterOK(r, origName) {
				continue
			}
			if strings.HasSuffix(kind, "_parameter_name") {
				if nn, matched := applyOneRule(name, r); matched {
					name = nn
				}
			} else {
				if nv, matched := applyOneRule(val, r); matched {
					val = nv
				}
			}
		}
		if name == origName && val == origVal {
			continue
		}
		changed = true
		if name != origName || nerr != nil {
			rawName = url.QueryEscape(name)
		}
		if val != origVal || verr != nil {
			rawVal = url.QueryEscape(val)
		}
		if hasEq {
			parts[i] = rawName + "=" + rawVal
		} else {
			parts[i] = rawName
		}
	}
	return strings.Join(parts, "&"), changed
}

// ---- R78 C4: multipart/form-data part rules ----

func isMultipartContentType(ct string) bool {
	return strings.Contains(strings.ToLower(ct), "multipart/form-data")
}

// multipartBoundary reads the boundary parameter out of a Content-Type header value.
func multipartBoundary(ct string) string {
	for _, part := range strings.Split(ct, ";") {
		part = strings.TrimSpace(part)
		if len(part) >= 9 && strings.EqualFold(part[:9], "boundary=") {
			return strings.Trim(strings.TrimSpace(part[9:]), "\"")
		}
	}
	return ""
}

// multipartPartNameOf reads name="..." out of a part's Content-Disposition header block.
func multipartPartNameOf(head string) (string, bool) {
	for _, line := range strings.Split(head, "\r\n") {
		if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(line)), "content-disposition:") {
			continue
		}
		for _, seg := range strings.Split(line, ";") {
			t := strings.TrimSpace(seg)
			if len(t) >= 5 && strings.EqualFold(t[:5], "name=") {
				return strings.Trim(t[5:], "\""), true
			}
		}
	}
	return "", false
}

// setMultipartPartName rewrites the name parameter of the Content-Disposition line in head.
func setMultipartPartName(head, newName string) string {
	lines := strings.Split(head, "\r\n")
	for i, line := range lines {
		if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(line)), "content-disposition:") {
			continue
		}
		segs := strings.Split(line, ";")
		for j, seg := range segs {
			t := strings.TrimSpace(seg)
			if len(t) >= 5 && strings.EqualFold(t[:5], "name=") {
				segs[j] = " name=\"" + newName + "\""
			}
		}
		lines[i] = strings.Join(segs, ";")
	}
	return strings.Join(lines, "\r\n")
}

// applyMultipartRules rewrites multipart/form-data request bodies: request_multipart_name renames
// the part (its Content-Disposition name parameter), request_multipart_value rewrites the part's
// body. Everything else — boundary, per-part headers, part order, the closing boundary — is
// preserved byte for byte. Part bodies are matched raw (multipart values are not URL-encoded), and
// a rule's ParamFilter is tested against the part name as it was before any rename.
func applyMultipartRules(body []byte, contentType string, rules []MatchReplaceRule) ([]byte, bool) {
	relevant := false
	for _, r := range rules {
		if r.Enabled && r.Pattern != "" && (r.Kind == "request_multipart_name" || r.Kind == "request_multipart_value") {
			relevant = true
			break
		}
	}
	if !relevant {
		return body, false
	}
	boundary := multipartBoundary(contentType)
	if boundary == "" {
		return body, false
	}
	delim := "--" + boundary
	s := string(body)
	if !strings.Contains(s, delim) {
		return body, false
	}
	segs := strings.Split(s, delim)
	changed := false
	for i := 1; i < len(segs); i++ {
		seg := segs[i]
		if strings.HasPrefix(seg, "--") || !strings.HasPrefix(seg, "\r\n") {
			continue // closing boundary, or not a part we can parse
		}
		inner := seg[2:]
		idx := strings.Index(inner, "\r\n\r\n")
		var head, pbody, tail string
		if idx < 0 {
			head = inner
		} else {
			head = inner[:idx]
			rest := inner[idx+4:]
			pbody = rest
			if strings.HasSuffix(rest, "\r\n") {
				pbody = rest[:len(rest)-2]
				tail = "\r\n"
			}
		}
		name, hasName := multipartPartNameOf(head)
		origName, origBody := name, pbody
		for _, r := range rules {
			if !r.Enabled || r.Pattern == "" {
				continue
			}
			switch r.Kind {
			case "request_multipart_name":
				if hasName && ruleParamFilterOK(r, origName) {
					if nn, ok := applyOneRule(name, r); ok {
						name = nn
					}
				}
			case "request_multipart_value":
				if ruleParamFilterOK(r, origName) {
					if nb, ok := applyOneRule(pbody, r); ok {
						pbody = nb
					}
				}
			}
		}
		if name == origName && pbody == origBody {
			continue
		}
		changed = true
		if name != origName && hasName {
			head = setMultipartPartName(head, name)
		}
		if idx < 0 {
			segs[i] = "\r\n" + head
		} else {
			segs[i] = "\r\n" + head + "\r\n\r\n" + pbody + tail
		}
	}
	if !changed {
		return body, false
	}
	return []byte(strings.Join(segs, delim)), true
}

// isJSONContentType reports whether a Content-Type names JSON (application/json or +json).
func isJSONContentType(ct string) bool {
	ct = strings.ToLower(strings.TrimSpace(strings.SplitN(ct, ";", 2)[0]))
	return ct == "application/json" || strings.HasSuffix(ct, "+json")
}

// applyJSONParameterRules applies JSON key (name) or string-value rules to an application/json
// body. kind is request_json_name, request_json_value, response_json_name or
// response_json_value. Object keys and string values at any nesting depth are visited; arrays
// are traversed (objects inside arrays included), but bare strings in arrays are not renamed as
// values. Numbers/booleans/null are preserved (UseNumber). When at least one rule matched, the
// body is re-encoded as compact JSON (object keys sorted by Go's encoder; HTML escaping off);
// when nothing matched the original raw body is returned untouched. Invalid JSON is unchanged.
func applyJSONParameterRules(raw string, rules []MatchReplaceRule, kind string) (string, bool) {
	relevant := false
	for _, r := range rules {
		if r.Enabled && r.Kind == kind && r.Pattern != "" {
			relevant = true
			break
		}
	}
	if !relevant || strings.TrimSpace(raw) == "" {
		return raw, false
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	var root any
	if err := dec.Decode(&root); err != nil {
		return raw, false
	}
	// Detected by suffix so the same walker serves request, response and WebSocket JSON rules.
	isName := strings.HasSuffix(kind, "_json_name")
	isValue := strings.HasSuffix(kind, "_json_value")
	changed := false
	var walk func(any) any
	walk = func(v any) any {
		switch x := v.(type) {
		case map[string]any:
			keys := make([]string, 0, len(x))
			for k := range x {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			out := make(map[string]any, len(x))
			for _, k := range keys {
				nk := k
				if isName {
					for _, r := range rules {
						if r.Enabled && r.Kind == kind && r.Pattern != "" {
							if nn, ok := applyOneRule(nk, r); ok {
								nk = nn
							}
						}
					}
					if nk != k {
						changed = true
					}
				}
				nv := walk(x[k])
				if isValue {
					if s, ok := nv.(string); ok {
						ns := s
						for _, r := range rules {
							if r.Enabled && r.Kind == kind && r.Pattern != "" {
								// R78 C4: a value rule's ParamFilter is tested against the object key the
								// value belongs to, so one rule can target a single field.
								if !ruleParamFilterOK(r, k) {
									continue
								}
								if v2, matched := applyOneRule(ns, r); matched {
									ns = v2
								}
							}
						}
						if ns != s {
							changed = true
						}
						nv = ns
					}
				}
				out[nk] = nv
			}
			return out
		case []any:
			for i := range x {
				x[i] = walk(x[i])
			}
			return x
		default:
			return v
		}
	}
	root = walk(root)
	if !changed {
		return raw, false
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(root); err != nil {
		return raw, false
	}
	return strings.TrimSuffix(buf.String(), "\n"), true
}

// wsRulePrefix maps a relay direction to its Match & Replace kind prefix.
func wsRulePrefix(direction string) string {
	if direction == "to_client" {
		return "ws_to_client"
	}
	return "ws_to_server"
}

// looksLikeJSON reports whether a trimmed text payload starts a JSON object or array.
func looksLikeJSON(t string) bool {
	return strings.HasPrefix(t, "{") || strings.HasPrefix(t, "[")
}

// looksLikeParameterPairs reports whether a trimmed text payload looks like "a=1&b=2" parameters
// (at least one name=value pair, no whitespace — so a bare sentence never qualifies).
func looksLikeParameterPairs(t string) bool {
	if t == "" || strings.ContainsAny(t, " \t\r\n") {
		return false
	}
	for _, part := range strings.Split(t, "&") {
		if i := strings.Index(part, "="); i > 0 && i < len(part)-1 {
			return true
		}
	}
	return false
}

// applyWSMatchReplace applies WebSocket text-message rules to a complete data message (opcode 0x1,
// including a fragmented message that has been reassembled — R78 C2). Binary messages (0x2) are
// never changed. Rules run in list order (regex with capture refs or literal); no-match payloads
// are returned untouched. A changed payload is re-framed by the relay and captured as Edited.
//
// Three rule shapes apply to a text payload:
//
//	ws_to_*                       plain text rules on the raw message (always)
//	ws_to_*_parameter_name/_value "a=1&b=2" payloads only (query/form style)
//	ws_to_*_json_name/_value      JSON payloads only (object keys / string values, any depth)
//
// The parameter and JSON rules only run when the payload actually has that shape, so a rule never
// appears to match a message it could not have applied to.
func applyWSMatchReplace(direction string, opcode byte, payload []byte, rules []MatchReplaceRule) ([]byte, bool) {
	if opcode != 0x1 {
		return payload, false
	}
	prefix := wsRulePrefix(direction)
	kind := prefix
	paramName, paramVal := prefix+"_parameter_name", prefix+"_parameter_value"
	jsonName, jsonVal := prefix+"_json_name", prefix+"_json_value"
	relevant := false
	scriptRule := func(r MatchReplaceRule) bool {
		return strings.EqualFold(strings.TrimSpace(r.Mode), "script") && strings.TrimSpace(r.Script) != ""
	}
	for _, r := range rules {
		if !r.Enabled || (r.Pattern == "" && !scriptRule(r)) {
			continue
		}
		switch r.Kind {
		case kind, paramName, paramVal, jsonName, jsonVal:
			relevant = true
		}
		if relevant {
			break
		}
	}
	if !relevant {
		return payload, false
	}
	text := string(payload)
	changed := false
	for _, r := range rules {
		if !r.Enabled || r.Kind != kind || (r.Pattern == "" && !scriptRule(r)) {
			continue
		}
		if nt, ok := applyOneRule(text, r); ok {
			if nt != text {
				text = nt
				changed = true
			}
		}
	}
	trimmed := strings.TrimSpace(text)
	if looksLikeJSON(trimmed) {
		if nt, c := applyJSONParameterRules(text, rules, jsonName); c {
			text = nt
			changed = true
		}
		if nt, c := applyJSONParameterRules(text, rules, jsonVal); c {
			text = nt
			changed = true
		}
	} else if looksLikeParameterPairs(trimmed) {
		if nt, c := applyParameterRules(text, rules, paramName); c {
			text = nt
			changed = true
		}
		if nt, c := applyParameterRules(text, rules, paramVal); c {
			text = nt
			changed = true
		}
	}
	if !changed {
		return payload, false
	}
	return []byte(text), true
}

// applyCookiePairRules applies request cookie-name/value rules to a Cookie header value
// ("a=1; b=2"). Names/values are matched raw (cookie values are not URL-decoded); parts are
// re-joined with "; "; untouched parts (including original whitespace) keep their raw bytes.
// Attributes are not handled here (see applySetCookieRules for Set-Cookie).
func applyCookiePairRules(raw string, rules []MatchReplaceRule, kind string) (string, bool) {
	if kind != "request_cookie_name" && kind != "request_cookie_value" {
		return raw, false
	}
	relevant := false
	for _, r := range rules {
		if r.Enabled && r.Kind == kind && r.Pattern != "" {
			relevant = true
			break
		}
	}
	if !relevant || raw == "" {
		return raw, false
	}
	isName := kind == "request_cookie_name" || kind == "response_cookie_name"
	parts := strings.Split(raw, ";")
	changed := false
	for i, part := range parts {
		trimmedLeft := strings.TrimLeft(part, " \t")
		lead := part[:len(part)-len(trimmedLeft)]
		trimmed := strings.TrimSpace(trimmedLeft)
		if trimmed == "" {
			continue
		}
		eq := strings.Index(trimmed, "=")
		name, val := trimmed, ""
		hasEq := eq >= 0
		if hasEq {
			name = trimmed[:eq]
			val = trimmed[eq+1:]
		}
		origName, origVal := name, val
		for _, r := range rules {
			if !r.Enabled || r.Kind != kind || r.Pattern == "" {
				continue
			}
			if isName {
				if nn, ok := applyOneRule(name, r); ok {
					name = nn
				}
			} else {
				if nv, ok := applyOneRule(val, r); ok {
					val = nv
				}
			}
		}
		if name == origName && val == origVal {
			continue
		}
		changed = true
		if hasEq {
			parts[i] = lead + name + "=" + val
		} else {
			parts[i] = lead + name
		}
	}
	if !changed {
		return raw, false
	}
	return strings.Join(parts, ";"), true
}

// applySetCookieRules applies response cookie-name/value rules to one Set-Cookie header value.
// Only the leading "name=value" pair is rewritten; attributes after the first ";" (Path,
// HttpOnly, Max-Age, SameSite, …) are preserved verbatim.
func applySetCookieRules(raw string, rules []MatchReplaceRule, kind string) (string, bool) {
	if kind != "response_cookie_name" && kind != "response_cookie_value" {
		return raw, false
	}
	relevant := false
	for _, r := range rules {
		if r.Enabled && r.Kind == kind && r.Pattern != "" {
			relevant = true
			break
		}
	}
	if !relevant || raw == "" {
		return raw, false
	}
	first, rest := raw, ""
	if i := strings.Index(raw, ";"); i >= 0 {
		first = raw[:i]
		rest = raw[i:]
	}
	trimmed := strings.TrimSpace(first)
	eq := strings.Index(trimmed, "=")
	if eq < 0 {
		return raw, false
	}
	name := strings.TrimSpace(trimmed[:eq])
	val := strings.TrimSpace(trimmed[eq+1:])
	origName, origVal := name, val
	isName := kind == "response_cookie_name"
	for _, r := range rules {
		if !r.Enabled || r.Kind != kind || r.Pattern == "" {
			continue
		}
		if isName {
			if nn, ok := applyOneRule(name, r); ok {
				name = nn
			}
		} else {
			if nv, ok := applyOneRule(val, r); ok {
				val = nv
			}
		}
	}
	if name == origName && val == origVal {
		return raw, false
	}
	return name + "=" + val + rest, true
}

// applyRequestMatchReplace mutates the flow's request fields in place and recomputes URL.
func applyRequestMatchReplace(flow *Flow, rules []MatchReplaceRule, inScopeOnly bool) bool {
	if len(rules) == 0 || (inScopeOnly && !flow.InScope) {
		return false
	}
	changed := false
	// first line: METHOD path HTTP/x
	for _, r := range rules {
		if !r.Enabled || r.Kind != "request_first_line" {
			continue
		}
		line := fmt.Sprintf("%s %s %s", flow.Method, flow.Path, flow.HTTPVersion)
		nl, matched := applyOneRule(line, r)
		if !matched || nl == line {
			continue
		}
		parts := strings.Fields(nl)
		if len(parts) < 2 {
			continue
		}
		newMethod := strings.ToUpper(parts[0])
		newPath := parts[1]
		if newMethod != flow.Method || newPath != flow.Path {
			flow.Method = newMethod
			flow.Path = newPath
			if len(parts) >= 3 && strings.HasPrefix(parts[len(parts)-1], "HTTP/") {
				flow.HTTPVersion = parts[len(parts)-1]
			}
			changed = true
		}
	}
	if hs, c := applyHeaderRules(flow.Request.Headers, rules, "request_header"); c {
		flow.Request.Headers = hs
		changed = true
	}
	// Cookie rules: request Cookie header pairs (name then value rules; attributes not present).
	for i := range flow.Request.Headers {
		if !strings.EqualFold(flow.Request.Headers[i].Name, "Cookie") {
			continue
		}
		val := flow.Request.Headers[i].Value
		if nv, c := applyCookiePairRules(val, rules, "request_cookie_name"); c {
			val = nv
			changed = true
		}
		if nv, c := applyCookiePairRules(val, rules, "request_cookie_value"); c {
			val = nv
			changed = true
		}
		flow.Request.Headers[i].Value = val
	}
	// Request parameter rules: URL query and application/x-www-form-urlencoded body.
	if strings.Contains(flow.Path, "?") {
		base, query, _ := strings.Cut(flow.Path, "?")
		q := query
		if nq, c := applyParameterRules(q, rules, "request_parameter_name"); c {
			q = nq
			changed = true
		}
		if nq, c := applyParameterRules(q, rules, "request_parameter_value"); c {
			q = nq
			changed = true
		}
		if q != query {
			flow.Path = base + "?" + q
		}
	}
	if strings.Contains(strings.ToLower(headerValue(flow.Request.Headers, "Content-Type")), "application/x-www-form-urlencoded") {
		body := string(flow.Request.Bytes())
		nb := body
		if v, c := applyParameterRules(nb, rules, "request_parameter_name"); c {
			nb = v
			changed = true
		}
		if v, c := applyParameterRules(nb, rules, "request_parameter_value"); c {
			nb = v
			changed = true
		}
		if nb != body {
			flow.Request.BodyText = nb
			flow.Request.BodyBase64 = ""
			flow.Request.BodyLen = len(nb)
		}
	}
	// Multipart rules: multipart/form-data request bodies (part names / part values).
	if ct := headerValue(flow.Request.Headers, "Content-Type"); isMultipartContentType(ct) {
		body := flow.Request.Bytes()
		if nb, c := applyMultipartRules(body, ct, rules); c {
			flow.Request.BodyText = string(nb)
			flow.Request.BodyBase64 = ""
			flow.Request.BodyLen = len(nb)
			changed = true
		}
	}
	// JSON key/value rules: application/json (or +json) request bodies.
	if isJSONContentType(headerValue(flow.Request.Headers, "Content-Type")) {
		body := string(flow.Request.Bytes())
		nb := body
		if v, c := applyJSONParameterRules(nb, rules, "request_json_name"); c {
			nb = v
			changed = true
		}
		if v, c := applyJSONParameterRules(nb, rules, "request_json_value"); c {
			nb = v
			changed = true
		}
		if nb != body {
			flow.Request.BodyText = nb
			flow.Request.BodyBase64 = ""
			flow.Request.BodyLen = len(nb)
		}
	}
	if body, c := applyBodyRules(flow.Request.Bytes(), rules, "request_body"); c {
		flow.Request.BodyText = string(body)
		flow.Request.BodyBase64 = ""
		flow.Request.BodyLen = len(body)
		changed = true
	}
	if changed {
		flow.URL = buildURL(flow.Scheme, flow.Host, flow.Port, flow.Path)
	}
	return changed
}

// applyResponseMatchReplace mutates the flow's response fields in place.
func applyResponseMatchReplace(flow *Flow, rules []MatchReplaceRule, inScopeOnly bool) bool {
	if len(rules) == 0 || !flow.HasResponse || (inScopeOnly && !flow.InScope) {
		return false
	}
	changed := false
	// status line: HTTP/x status reason
	for _, r := range rules {
		if !r.Enabled || r.Kind != "response_first_line" {
			continue
		}
		line := fmt.Sprintf("%s %d %s", flow.HTTPVersion, flow.Status, statusText[flow.Status])
		nl, matched := applyOneRule(line, r)
		if !matched || nl == line {
			continue
		}
		parts := strings.Fields(nl)
		if len(parts) < 2 {
			continue
		}
		code, err := strconv.Atoi(parts[1])
		if err != nil || code < 100 || code > 599 {
			continue
		}
		if code != flow.Status {
			flow.Status = code
			changed = true
		}
		if len(parts) >= 3 && strings.HasPrefix(parts[0], "HTTP/") {
			flow.HTTPVersion = parts[0]
		}
	}
	if hs, c := applyHeaderRules(flow.Response.Headers, rules, "response_header"); c {
		flow.Response.Headers = hs
		changed = true
	}
	// Cookie rules: response Set-Cookie headers — only the leading name=value pair is rewritten,
	// attributes are preserved.
	for i := range flow.Response.Headers {
		if !strings.EqualFold(flow.Response.Headers[i].Name, "Set-Cookie") {
			continue
		}
		val := flow.Response.Headers[i].Value
		if nv, c := applySetCookieRules(val, rules, "response_cookie_name"); c {
			val = nv
			changed = true
		}
		if nv, c := applySetCookieRules(val, rules, "response_cookie_value"); c {
			val = nv
			changed = true
		}
		flow.Response.Headers[i].Value = val
	}
	// Response parameter rules: application/x-www-form-urlencoded response bodies.
	if strings.Contains(strings.ToLower(headerValue(flow.Response.Headers, "Content-Type")), "application/x-www-form-urlencoded") {
		body := string(flow.Response.Bytes())
		nb := body
		if v, c := applyParameterRules(nb, rules, "response_parameter_name"); c {
			nb = v
			changed = true
		}
		if v, c := applyParameterRules(nb, rules, "response_parameter_value"); c {
			nb = v
			changed = true
		}
		if nb != body {
			flow.Response.BodyText = nb
			flow.Response.BodyBase64 = ""
			flow.Response.BodyLen = len(nb)
		}
	}
	// JSON key/value rules: application/json (or +json) response bodies.
	if isJSONContentType(headerValue(flow.Response.Headers, "Content-Type")) {
		body := string(flow.Response.Bytes())
		nb := body
		if v, c := applyJSONParameterRules(nb, rules, "response_json_name"); c {
			nb = v
			changed = true
		}
		if v, c := applyJSONParameterRules(nb, rules, "response_json_value"); c {
			nb = v
			changed = true
		}
		if nb != body {
			flow.Response.BodyText = nb
			flow.Response.BodyBase64 = ""
			flow.Response.BodyLen = len(nb)
		}
	}
	if body, c := applyBodyRules(flow.Response.Bytes(), rules, "response_body"); c {
		flow.Response.BodyText = string(body)
		flow.Response.BodyBase64 = ""
		flow.Response.BodyLen = len(body)
		changed = true
	}
	if changed {
		flow.Mime = headerValue(flow.Response.Headers, "Content-Type")
	}
	return changed
}
