package main

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
)

func harTestFlow() Flow {
	reqBody := `{"user":"alice"}`
	return Flow{
		ID: 7, Source: "proxy", StartedAt: 1800000000000, DurationMs: 42,
		Scheme: "https", Host: "example.test", Port: 443, Method: "POST",
		Path: "/api/items?tag=a&tag=b&q=hello%20world", URL: "https://example.test/api/items?tag=a&tag=b&q=hello%20world",
		HTTPVersion: "HTTP/1.1", Status: 200, Mime: "application/json", Note: "saved",
		Request: Message{
			Headers:  []Header{{Name: "Host", Value: "example.test"}, {Name: "Cookie", Value: "sid=alpha; theme=dark"}, {Name: "Content-Type", Value: "application/json"}},
			BodyText: reqBody, BodyLen: len(reqBody),
		},
		Response: Message{
			Headers:  []Header{{Name: "Content-Type", Value: "application/json"}, {Name: "Set-Cookie", Value: "sid=beta; Path=/; HttpOnly"}},
			BodyText: `{"ok":true}`, BodyBase64: base64.StdEncoding.EncodeToString([]byte(`{"ok":true}`)), BodyLen: 11,
		},
		HasResponse: true,
	}
}

func TestBuildFlowsHAR(t *testing.T) {
	flows := []Flow{harTestFlow()}
	// A flow with no URL gets one derived from scheme/host/port/path.
	flows = append(flows, Flow{ID: 8, Source: "repeater", StartedAt: 1800000001000, DurationMs: 5, Scheme: "https", Host: "example.test", Port: 443, Method: "GET", Path: "/x"})
	// A redirecting login POST.
	loginBody := `{"user":"alice"}`
	flows = append(flows, Flow{
		ID: 9, Source: "proxy", StartedAt: 1800000002000, DurationMs: 12, Scheme: "http", Host: "127.0.0.1", Port: 8080,
		Method: "POST", Path: "/login", URL: "http://127.0.0.1:8080/login", Status: 302, Mime: "text/html",
		Request:     Message{Headers: []Header{{Name: "Content-Type", Value: "application/json"}, {Name: "Cookie", Value: "a=1"}}, BodyText: loginBody, BodyLen: len(loginBody)},
		Response:    Message{Headers: []Header{{Name: "Location", Value: "/home"}, {Name: "Set-Cookie", Value: "session=abc; Path=/"}}},
		HasResponse: true,
	})
	// A binary response (no UTF-8 text) → base64 in the HAR content.
	png := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}
	flows = append(flows, Flow{
		ID: 10, Source: "proxy", StartedAt: 1800000003000, DurationMs: 7, Scheme: "https", Host: "cdn.test", Port: 443,
		Method: "GET", Path: "/pixel.png", URL: "https://cdn.test/pixel.png", Status: 200, Mime: "image/png",
		Response:    Message{Headers: []Header{{Name: "Content-Type", Value: "image/png"}}, BodyBase64: base64.StdEncoding.EncodeToString(png), BodyLen: len(png)},
		HasResponse: true,
	})
	// A failed flow with no response.
	flows = append(flows, Flow{ID: 11, Source: "proxy", StartedAt: 1800000004000, DurationMs: 100, Scheme: "https", Host: "down.test", Port: 443, Method: "GET", Path: "/", URL: "https://down.test/", Error: "dial tcp: timeout"})

	raw, err := buildFlowsHAR(flows)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Log struct {
			Version string `json:"version"`
			Creator struct {
				Name    string `json:"name"`
				Version string `json:"version"`
			} `json:"creator"`
			Entries []map[string]json.RawMessage `json:"entries"`
		} `json:"log"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("invalid HAR JSON: %v", err)
	}
	if doc.Log.Version != "1.2" || doc.Log.Creator.Name != "dkproxy" || doc.Log.Creator.Version != appVersion {
		t.Fatalf("HAR header wrong: %+v", doc.Log)
	}
	if len(doc.Log.Entries) != 5 {
		t.Fatalf("expected 5 entries, got %d", len(doc.Log.Entries))
	}

	// Entry 0 — full request/response with query string, cookies, post data, JSON body.
	var typed struct {
		Log struct {
			Entries []harEntry `json:"entries"`
		} `json:"log"`
	}
	if err := json.Unmarshal(raw, &typed); err != nil {
		t.Fatal(err)
	}
	e0 := typed.Log.Entries[0]
	if e0.Request.Method != "POST" || e0.Request.URL != "https://example.test/api/items?tag=a&tag=b&q=hello%20world" {
		t.Fatalf("request line wrong: %+v", e0.Request)
	}
	if e0.StartedDateTime != "2027-01-15T08:00:00Z" || e0.Time != 42 {
		t.Fatalf("timing/date wrong: %s %d", e0.StartedDateTime, e0.Time)
	}
	if e0.Timings.Wait != 42 || e0.Timings.Send != 0 || e0.Timings.Receive != 0 {
		t.Fatalf("timings wrong: %+v", e0.Timings)
	}
	if len(e0.Request.QueryString) != 3 || e0.Request.QueryString[0].Name != "q" || e0.Request.QueryString[0].Value != "hello world" || e0.Request.QueryString[1].Name != "tag" || e0.Request.QueryString[2].Value != "b" {
		t.Fatalf("query string wrong: %+v", e0.Request.QueryString)
	}
	if len(e0.Request.Cookies) != 2 || e0.Request.Cookies[0].Name != "sid" || e0.Request.Cookies[0].Value != "alpha" || e0.Request.Cookies[1].Name != "theme" {
		t.Fatalf("request cookies wrong: %+v", e0.Request.Cookies)
	}
	if e0.Request.PostData == nil || e0.Request.PostData.MimeType != "application/json" || e0.Request.PostData.Text != `{"user":"alice"}` {
		t.Fatalf("postData wrong: %+v", e0.Request.PostData)
	}
	if e0.Request.BodySize != len(`{"user":"alice"}`) || len(e0.Request.Headers) != 3 {
		t.Fatalf("request size/headers wrong: %d %v", e0.Request.BodySize, e0.Request.Headers)
	}
	if e0.Response.Status != 200 || e0.Response.StatusText != "OK" {
		t.Fatalf("response status wrong: %+v", e0.Response)
	}
	if e0.Response.Content.Text != `{"ok":true}` || e0.Response.Content.Size != 11 || e0.Response.Content.MimeType != "application/json" || e0.Response.Content.Encoding != "" {
		t.Fatalf("response content wrong: %+v", e0.Response.Content)
	}
	if len(e0.Response.Cookies) != 1 || e0.Response.Cookies[0].Name != "sid" || e0.Response.Cookies[0].Value != "beta" {
		t.Fatalf("response cookies wrong (attributes must be skipped): %+v", e0.Response.Cookies)
	}
	if e0.Comment != "saved" {
		t.Fatalf("comment wrong: %q", e0.Comment)
	}

	// Entry 1 — URL derived from scheme/host/port/path; GET with no body has no postData.
	e1 := typed.Log.Entries[1]
	if e1.Request.URL != "https://example.test/x" || e1.Request.PostData != nil || e1.Response.Status != 0 || e1.Response.Content.Size != 0 {
		t.Fatalf("derived URL / no-response entry wrong: %+v", e1)
	}

	// Entry 2 — redirect: Location → redirectURL, response cookies, request post data.
	e2 := typed.Log.Entries[2]
	if e2.Response.Status != 302 || e2.Response.StatusText != "Found" || e2.Response.RedirectURL != "/home" {
		t.Fatalf("redirect entry wrong: %+v", e2.Response)
	}
	if len(e2.Response.Cookies) != 1 || e2.Response.Cookies[0].Value != "abc" {
		t.Fatalf("redirect cookies wrong: %+v", e2.Response.Cookies)
	}
	if e2.Request.PostData == nil || e2.Request.PostData.Text != loginBody {
		t.Fatalf("login postData wrong: %+v", e2.Request.PostData)
	}

	// Entry 3 — binary body base64.
	e3 := typed.Log.Entries[3]
	if e3.Response.Content.Encoding != "base64" || e3.Response.Content.Text != base64.StdEncoding.EncodeToString(png) || e3.Response.Content.Size != 8 || e3.Response.Content.MimeType != "image/png" {
		t.Fatalf("binary content wrong: %+v", e3.Response.Content)
	}

	// Entry 4 — error is in the comment; no response.
	e4 := typed.Log.Entries[4]
	if !strings.Contains(e4.Comment, "error: dial tcp: timeout") || e4.Response.Status != 0 || e4.Time != 100 {
		t.Fatalf("error entry wrong: %+v", e4)
	}
}

func TestBuildFlowsHAREmptyAndRejectsWS(t *testing.T) {
	raw, err := buildFlowsHAR(nil)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Log struct {
			Version string            `json:"version"`
			Entries []json.RawMessage `json:"entries"`
		} `json:"log"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	if doc.Log.Version != "1.2" || len(doc.Log.Entries) != 0 {
		t.Fatalf("empty HAR wrong: %s", string(raw))
	}
	// The format dispatch through buildFlowsExport accepts har too.
	if _, err := buildFlowsExport(nil, "har"); err != nil {
		t.Fatalf("buildFlowsExport har failed: %v", err)
	}
	// WebSocket messages have no HAR form.
	if _, err := buildWSMessagesExport([]WSMessage{}, "har"); err == nil || !strings.Contains(err.Error(), "csv or json") {
		t.Fatalf("websocket HAR export should be refused: %v", err)
	}
}
