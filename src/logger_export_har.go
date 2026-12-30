package main

// HAR 1.2 export for the Logger (Open Suite's Logger "Export log" offers CSV or HAR).
// buildFlowsHAR serializes the filtered HTTP flows as a HAR 1.2 document: one entry per flow
// with request/response headers, cookies, query string, post data, body content, timings and
// the flow note/error as the entry comment. Binary bodies are embedded as base64 with
// "encoding":"base64". WebSocket messages have no HAR representation and are rejected.

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
)

type harNameValue struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type harPostData struct {
	MimeType string `json:"mimeType"`
	Text     string `json:"text,omitempty"`
}

type harRequest struct {
	Method      string         `json:"method"`
	URL         string         `json:"url"`
	HTTPVersion string         `json:"httpVersion"`
	Cookies     []harNameValue `json:"cookies"`
	Headers     []harNameValue `json:"headers"`
	QueryString []harNameValue `json:"queryString"`
	PostData    *harPostData   `json:"postData,omitempty"`
	HeadersSize int            `json:"headersSize"`
	BodySize    int            `json:"bodySize"`
}

type harContent struct {
	Size     int    `json:"size"`
	MimeType string `json:"mimeType"`
	Text     string `json:"text,omitempty"`
	Encoding string `json:"encoding,omitempty"`
}

type harResponse struct {
	Status      int            `json:"status"`
	StatusText  string         `json:"statusText"`
	HTTPVersion string         `json:"httpVersion"`
	Cookies     []harNameValue `json:"cookies"`
	Headers     []harNameValue `json:"headers"`
	Content     harContent     `json:"content"`
	RedirectURL string         `json:"redirectURL"`
	HeadersSize int            `json:"headersSize"`
	BodySize    int            `json:"bodySize"`
}

type harTimings struct {
	Send    int64 `json:"send"`
	Wait    int64 `json:"wait"`
	Receive int64 `json:"receive"`
}

type harEntry struct {
	StartedDateTime string         `json:"startedDateTime"`
	Time            int64          `json:"time"`
	Request         harRequest     `json:"request"`
	Response        harResponse    `json:"response"`
	Cache           map[string]any `json:"cache"`
	Timings         harTimings     `json:"timings"`
	Comment         string         `json:"comment,omitempty"`
}

type harCreator struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type harLog struct {
	Version string     `json:"version"`
	Creator harCreator `json:"creator"`
	Entries []harEntry `json:"entries"`
}

type harDocument struct {
	Log harLog `json:"log"`
}

func harHeaders(hs []Header) []harNameValue {
	out := make([]harNameValue, 0, len(hs))
	for _, h := range hs {
		out = append(out, harNameValue{Name: h.Name, Value: h.Value})
	}
	return out
}

func harHeaderValue(hs []Header, name string) string {
	for _, h := range hs {
		if strings.EqualFold(h.Name, name) {
			return h.Value
		}
	}
	return ""
}

// harCookiePairs parses simple Cookie / Set-Cookie headers into HAR name/value pairs
// (attributes after the first ';' on Set-Cookie are ignored).
func harCookiePairs(hs []Header, setCookie bool) []harNameValue {
	out := []harNameValue{}
	for _, h := range hs {
		if setCookie && !strings.EqualFold(h.Name, "Set-Cookie") {
			continue
		}
		if !setCookie && !strings.EqualFold(h.Name, "Cookie") {
			continue
		}
		for _, part := range strings.Split(h.Value, ";") {
			part = strings.TrimSpace(part)
			if part == "" || strings.Contains(part, "=") == false {
				continue
			}
			kv := strings.SplitN(part, "=", 2)
			k := strings.TrimSpace(kv[0])
			v := strings.TrimSpace(kv[1])
			if k == "" {
				continue
			}
			if setCookie && (strings.EqualFold(k, "Path") || strings.EqualFold(k, "Domain") || strings.EqualFold(k, "Expires") || strings.EqualFold(k, "Max-Age") || strings.EqualFold(k, "Secure") || strings.EqualFold(k, "HttpOnly") || strings.EqualFold(k, "SameSite")) {
				continue
			}
			out = append(out, harNameValue{Name: k, Value: v})
		}
	}
	return out
}

func harQueryString(rawURL string) []harNameValue {
	out := []harNameValue{}
	u, err := url.Parse(rawURL)
	if err != nil || u.RawQuery == "" {
		return out
	}
	q := u.Query()
	keys := make([]string, 0, len(q))
	for k := range q {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		for _, v := range q[k] {
			out = append(out, harNameValue{Name: k, Value: v})
		}
	}
	return out
}

// harBodyLen returns the logical body size: BodyLen when set, else the decoded base64 / text length.
func harBodyLen(msg Message) int {
	if msg.BodyLen > 0 {
		return msg.BodyLen
	}
	if msg.BodyText != "" {
		return len(msg.BodyText)
	}
	if msg.BodyBase64 != "" {
		if b, err := base64.StdEncoding.DecodeString(msg.BodyBase64); err == nil {
			return len(b)
		}
		return len(msg.BodyBase64)
	}
	return 0
}

func harFlowURL(f Flow) string {
	if f.URL != "" {
		return f.URL
	}
	f.ensureURL()
	return f.URL
}

func buildFlowsHAR(flows []Flow) ([]byte, error) {
	if flows == nil {
		flows = []Flow{}
	}
	entries := make([]harEntry, 0, len(flows))
	for _, f := range flows {
		httpVersion := f.HTTPVersion
		if httpVersion == "" {
			httpVersion = "HTTP/1.1"
		}
		urlStr := harFlowURL(f)
		req := harRequest{
			Method:      f.Method,
			URL:         urlStr,
			HTTPVersion: httpVersion,
			Cookies:     harCookiePairs(f.Request.Headers, false),
			Headers:     harHeaders(f.Request.Headers),
			QueryString: harQueryString(urlStr),
			HeadersSize: -1,
			BodySize:    harBodyLen(f.Request),
		}
		if req.BodySize > 0 || f.Request.BodyText != "" || f.Request.BodyBase64 != "" {
			mime := harHeaderValue(f.Request.Headers, "Content-Type")
			if mime == "" {
				mime = "application/octet-stream"
			}
			text := f.Request.BodyText
			if text == "" {
				text = f.Request.BodyBase64
			}
			if req.BodySize > 0 || text != "" {
				req.PostData = &harPostData{MimeType: mime, Text: text}
			}
		}
		resp := harResponse{
			HTTPVersion: httpVersion,
			Cookies:     []harNameValue{},
			Headers:     []harNameValue{},
			Content:     harContent{MimeType: f.Mime},
			HeadersSize: -1,
			BodySize:    0,
		}
		if f.HasResponse {
			resp.Status = f.Status
			resp.StatusText = http.StatusText(f.Status)
			resp.Cookies = harCookiePairs(f.Response.Headers, true)
			resp.Headers = harHeaders(f.Response.Headers)
			resp.BodySize = harBodyLen(f.Response)
			mime := f.Mime
			if mime == "" {
				mime = harHeaderValue(f.Response.Headers, "Content-Type")
			}
			resp.Content.MimeType = mime
			resp.Content.Size = harBodyLen(f.Response)
			if f.Response.BodyText != "" {
				resp.Content.Text = f.Response.BodyText
			} else if f.Response.BodyBase64 != "" {
				resp.Content.Encoding = "base64"
				resp.Content.Text = f.Response.BodyBase64
			}
			resp.RedirectURL = harHeaderValue(f.Response.Headers, "Location")
		}
		comment := f.Note
		if f.Error != "" {
			if comment != "" {
				comment += " · "
			}
			comment += "error: " + f.Error
		}
		dur := f.DurationMs
		if dur < 0 {
			dur = 0
		}
		entries = append(entries, harEntry{
			StartedDateTime: time.UnixMilli(f.StartedAt).UTC().Format(time.RFC3339Nano),
			Time:            dur,
			Request:         req,
			Response:        resp,
			Cache:           map[string]any{},
			Timings:         harTimings{Send: 0, Wait: dur, Receive: 0},
			Comment:         comment,
		})
	}
	doc := harDocument{Log: harLog{
		Version: "1.2",
		Creator: harCreator{Name: "dkproxy", Version: appVersion},
		Entries: entries,
	}}
	return json.MarshalIndent(doc, "", "  ")
}
