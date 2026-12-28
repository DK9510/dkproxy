package main

import (
	"errors"
	"fmt"
	"net"
	"regexp"
	"strconv"
	"strings"
)

// R79 P61 — Burp's "Add / Edit match/replace rule" dialog previews the rule on a sample message:
// the left pane is the original ("Original request"), the right pane the "Auto-modified request".
// The preview is not a re-implementation: PreviewMatchReplace runs the very same apply functions the
// proxy uses (applyRequestMatchReplace / applyResponseMatchReplace / applyWSMatchReplace) with the
// single rule from the dialog, so what the pane shows is what live traffic gets.

// MatchReplacePreview is the dialog's preview result.
type MatchReplacePreview struct {
	Output  string `json:"output"`
	Changed bool   `json:"changed"`
	Note    string `json:"note"`
}

func isWSKind(kind string) bool { return strings.HasPrefix(kind, "ws_to_") }

// PreviewMatchReplace applies one candidate rule to the sample text of its Item type.
func (a *App) PreviewMatchReplace(kind, mode, pattern, replacement, paramFilter, script, sample string) (MatchReplacePreview, error) {
	kind = strings.TrimSpace(kind)
	if kind == "" {
		return MatchReplacePreview{Output: sample, Note: "Choose an Item type first."}, nil
	}
	rule := MatchReplaceRule{
		ID: "preview", Enabled: true, Kind: kind, Mode: strings.TrimSpace(mode),
		Pattern: pattern, Replacement: replacement, ParamFilter: paramFilter, Script: script,
	}
	res := MatchReplacePreview{Output: sample}
	switch {
	case strings.EqualFold(rule.Mode, "script"):
		if strings.TrimSpace(rule.Script) == "" {
			res.Note = "Script mode with an empty script: nothing runs."
			return res, nil
		}
		if _, _, err := runMatchReplaceScript("", rule.Script); err != nil {
			res.Note = err.Error()
			return res, nil
		}
	case strings.EqualFold(rule.Mode, "regex"):
		if rule.Pattern != "" {
			if _, err := regexp.Compile(rule.Pattern); err != nil {
				res.Note = "Regex does not compile: " + err.Error()
				return res, nil
			}
		}
	}
	if !strings.EqualFold(rule.Mode, "script") && rule.Pattern == "" {
		if strings.HasSuffix(kind, "_header") {
			if _, _, ok := splitHeaderLine(strings.TrimSpace(rule.Replacement)); ok && strings.TrimSpace(rule.Replacement) != "" {
				res.Note = "Match is blank: the Replace line is added as a new header."
			} else {
				res.Note = "Match is blank: nothing to replace (a header rule needs the full “Name: value” line in Replace to add one)."
			}
		} else {
			res.Note = "Match is blank: nothing to replace."
		}
	}
	if isWSKind(kind) {
		dir := "to_server"
		if strings.HasPrefix(kind, "ws_to_client") {
			dir = "to_client"
		}
		out, changed := applyWSMatchReplace(dir, 0x1, []byte(sample), []MatchReplaceRule{rule})
		res.Output = string(out)
		res.Changed = changed
		if !changed && res.Note == "" {
			res.Note = "The rule did not match this message."
		}
		return res, nil
	}
	first, headers, body, ok := splitSampleHTTP(sample)
	if !ok {
		return res, errors.New("the sample is empty — paste a request or response to preview against")
	}
	if strings.HasPrefix(kind, "response_") {
		flow := flowFromResponseSample(first, headers, body)
		res.Changed = applyResponseMatchReplace(flow, []MatchReplaceRule{rule}, false)
		res.Output = renderSampleHTTP(responseFirstLine(flow), flow.Response.Headers, flow.Response.BodyText)
	} else {
		flow := flowFromRequestSample(first, headers, body)
		res.Changed = applyRequestMatchReplace(flow, []MatchReplaceRule{rule}, false)
		res.Output = renderSampleHTTP(requestFirstLine(flow), flow.Request.Headers, flow.Request.BodyText)
	}
	if !res.Changed && res.Note == "" {
		res.Note = "The rule did not match this message."
	}
	return res, nil
}

// splitSampleHTTP pulls a raw HTTP message apart into its first line, headers and body. CRLF and LF
// are both accepted (the dialog's editor produces LF).
func splitSampleHTTP(raw string) (firstLine string, headers []Header, body string, ok bool) {
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	if strings.TrimSpace(raw) == "" {
		return "", nil, "", false
	}
	head := raw
	if i := strings.Index(raw, "\n\n"); i >= 0 {
		head, body = raw[:i], raw[i+2:]
	}
	lines := strings.Split(strings.TrimRight(head, "\n"), "\n")
	if len(lines) == 0 || strings.TrimSpace(lines[0]) == "" {
		return "", nil, "", false
	}
	firstLine = strings.TrimSpace(lines[0])
	for _, l := range lines[1:] {
		if strings.TrimSpace(l) == "" {
			continue
		}
		name, val, ok2 := splitHeaderLine(l)
		if ok2 {
			headers = append(headers, Header{Name: name, Value: val})
		}
	}
	return firstLine, headers, body, true
}

func renderSampleHTTP(firstLine string, headers []Header, body string) string {
	var b strings.Builder
	b.WriteString(firstLine)
	for _, h := range headers {
		b.WriteString("\n")
		b.WriteString(h.Name + ": " + h.Value)
	}
	if body != "" {
		b.WriteString("\n\n")
		b.WriteString(body)
	}
	return b.String()
}

func sampleHostPort(headers []Header) (string, int) {
	host := headerValue(headers, "Host")
	if host == "" {
		return "example.com", 80
	}
	if h, p, err := net.SplitHostPort(host); err == nil {
		if n, err2 := strconv.Atoi(p); err2 == nil && n > 0 {
			return h, n
		}
		return h, 80
	}
	return host, 80
}

func flowFromRequestSample(firstLine string, headers []Header, body string) *Flow {
	parts := strings.Fields(firstLine)
	method, path, ver := "GET", "/", "HTTP/1.1"
	if len(parts) > 0 {
		method = strings.ToUpper(parts[0])
	}
	if len(parts) > 1 {
		path = parts[1]
	}
	if len(parts) > 2 {
		ver = parts[2]
	}
	host, port := sampleHostPort(headers)
	f := &Flow{
		Scheme: "http", Host: host, Port: port, Method: method, Path: path, HTTPVersion: ver,
		InScope: true, URL: buildURL("http", host, port, path),
	}
	f.Request = Message{Headers: headers, BodyText: body, BodyLen: len(body)}
	return f
}

func flowFromResponseSample(firstLine string, headers []Header, body string) *Flow {
	ver, status := "HTTP/1.1", 200
	parts := strings.Fields(firstLine)
	if len(parts) > 0 && strings.HasPrefix(parts[0], "HTTP/") {
		ver = parts[0]
	}
	if len(parts) > 1 {
		if n, err := strconv.Atoi(parts[1]); err == nil {
			status = n
		}
	}
	f := &Flow{HTTPVersion: ver, Status: status, HasResponse: true, InScope: true}
	f.Response = Message{Headers: headers, BodyText: body, BodyLen: len(body)}
	return f
}

func requestFirstLine(f *Flow) string {
	return fmt.Sprintf("%s %s %s", f.Method, f.Path, f.HTTPVersion)
}

func responseFirstLine(f *Flow) string {
	reason := statusText[f.Status]
	if reason == "" {
		reason = "OK"
	}
	return fmt.Sprintf("%s %d %s", f.HTTPVersion, f.Status, reason)
}
