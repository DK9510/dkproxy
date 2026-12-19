package main

import (
	"bytes"
	"mime/multipart"
	"strings"
	"testing"
)

func pocTestFlow(method, path, body string, headers []Header) Flow {
	f := Flow{Source: "proxy", StartedAt: 1700000000000, Scheme: "http", Host: "example.test", Port: 80, Method: method, Path: path, Status: 200, URL: "http://example.test" + path}
	f.Request = messageFromBytes(headers, []byte(body))
	return f
}

func TestCsrfPocForms(t *testing.T) {
	// GET: query parameters become hidden inputs; the action drops the query.
	f := pocTestFlow("GET", "/search?q=hello%20world&x=1", "", nil)
	res := buildCsrfPoc(&f, true)
	if res.Error != "" || res.Mode != "form-get" {
		t.Fatalf("GET mode wrong: %+v", res)
	}
	for _, want := range []string{
		`<body onload="document.forms[0].submit()">`,
		`<form action="http://example.test/search" method="GET">`,
		`name="q" value="hello world"`,
		`name="x" value="1"`,
		`<input type="submit" value="Submit request">`,
	} {
		if !strings.Contains(res.HTML, want) {
			t.Fatalf("GET form missing %q:\n%s", want, res.HTML)
		}
	}
	if strings.Contains(res.HTML, "?q=") {
		t.Fatalf("GET form action should not keep the query: %s", res.HTML)
	}
	manual := buildCsrfPoc(&f, false)
	if manual.Error != "" || strings.Contains(manual.HTML, "onload=") || !strings.Contains(manual.HTML, `<form action="http://example.test/search" method="GET">`) || !strings.Contains(manual.HTML, `type="submit"`) {
		t.Fatalf("manual-submit form wrong: %+v", manual)
	}

	// form-urlencoded POST: body fields become inputs; action keeps the query.
	f = pocTestFlow("POST", "/api/items?src=form", "name=Alice+Smith&role=admin&x=%3Ctag%3E&flag", []Header{{Name: "Content-Type", Value: "application/x-www-form-urlencoded"}})
	res = buildCsrfPoc(&f, true)
	if res.Error != "" || res.Mode != "form-post" {
		t.Fatalf("form POST mode wrong: %+v", res)
	}
	for _, want := range []string{
		`<form action="http://example.test/api/items?src=form" method="POST">`,
		`name="name" value="Alice Smith"`,
		`name="role" value="admin"`,
		`name="x" value="&lt;tag&gt;"`,
		`name="flag" value=""`,
		`onload="document.forms[0].submit()"`,
	} {
		if !strings.Contains(res.HTML, want) {
			t.Fatalf("form POST missing %q:\n%s", want, res.HTML)
		}
	}
	if strings.Contains(res.HTML, "enctype=") {
		t.Fatalf("urlencoded form must not set enctype: %s", res.HTML)
	}
}

func TestCsrfPocMultipart(t *testing.T) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("title", "hello")
	_ = mw.WriteField("note", "line1\nline2 & <x>")
	fw, _ := mw.CreateFormFile("upload", "a.txt")
	_, _ = fw.Write([]byte("hello"))
	_ = mw.Close()
	ct := "multipart/form-data; boundary=" + mw.Boundary()
	f := pocTestFlow("POST", "/upload?src=mp", buf.String(), []Header{{Name: "Content-Type", Value: ct}})
	res := buildCsrfPoc(&f, true)
	if res.Error != "" || res.Mode != "form-multipart" {
		t.Fatalf("multipart mode wrong: %+v", res)
	}
	for _, want := range []string{
		`<form action="http://example.test/upload?src=mp" method="POST" enctype="multipart/form-data">`,
		`name="title" value="hello"`,
		`name="note" value="line1` + "\n" + `line2 &amp; &lt;x&gt;"`,
		`<!-- file field upload (a.txt, 5 bytes) cannot be recreated as a hidden form input -->`,
		`onload="document.forms[0].submit()"`,
	} {
		if !strings.Contains(res.HTML, want) {
			t.Fatalf("multipart form missing %q:\n%s", want, res.HTML)
		}
	}
	if strings.Contains(res.HTML, `value="hello"><input type="submit" value="Submit request">`) && strings.Count(res.HTML, `name="upload"`) > 0 {
		t.Fatalf("file part should not become a text input: %s", res.HTML)
	}
	// Malformed multipart reports an error instead of panicking.
	bad := pocTestFlow("POST", "/upload", "not multipart", []Header{{Name: "Content-Type", Value: "multipart/form-data"}})
	if r := buildCsrfPoc(&bad, true); r.Error == "" || !strings.Contains(r.Error, "multipart") {
		t.Fatalf("bad multipart should error: %+v", r)
	}
}

func TestCsrfPocFetch(t *testing.T) {
	body := `{"user":"bob","note":"</script><b>x</b>"}`
	f := pocTestFlow("POST", "/api/update?src=json", body, []Header{{Name: "Content-Type", Value: "application/json; charset=utf-8"}})
	res := buildCsrfPoc(&f, true)
	if res.Error != "" || res.Mode != "fetch" {
		t.Fatalf("fetch mode wrong: %+v", res)
	}
	for _, want := range []string{
		`fetch("http://example.test/api/update?src=json", {`,
		`method: "POST",`,
		`mode: 'no-cors',`,
		`credentials: 'include',`,
		`headers: { 'Content-Type': "application/json; charset=utf-8" },`,
		`\u003c/script\u003e`,
	} {
		if !strings.Contains(res.HTML, want) {
			t.Fatalf("fetch PoC missing %q:\n%s", want, res.HTML)
		}
	}
	if strings.Count(res.HTML, "</script>") != 1 {
		t.Fatalf("fetch PoC must contain exactly one closing script tag, got %d:\n%s", strings.Count(res.HTML, "</script>"), res.HTML)
	}
	// PUT without a Content-Type falls back to text/plain and keeps the query.
	f = pocTestFlow("PUT", "/api/thing?x=1", "raw-body", nil)
	res = buildCsrfPoc(&f, true)
	if res.Error != "" || res.Mode != "fetch" || !strings.Contains(res.HTML, `method: "PUT",`) || !strings.Contains(res.HTML, `'Content-Type': "text/plain"`) || !strings.Contains(res.HTML, `body: "raw-body"`) || !strings.Contains(res.HTML, `fetch("http://example.test/api/thing?x=1", {`) {
		t.Fatalf("PUT fetch PoC wrong:\n%s", res.HTML)
	}
	// A flow with no usable URL is an error.
	bad := Flow{Method: "GET", URL: "not a url"}
	if r := buildCsrfPoc(&bad, true); r.Error == "" {
		t.Fatalf("flow without absolute URL should error")
	}
}

func TestClickjackPoc(t *testing.T) {
	res := buildClickjackPoc("https://target.example/page?a=1&b=2", 40, 30, -12, "Open <b>prize</b> & win")
	if res.Error != "" || res.TargetURL != "https://target.example/page?a=1&b=2" {
		t.Fatalf("clickjack result wrong: %+v", res)
	}
	for _, want := range []string{
		`<iframe id="target" src="https://target.example/page?a=1&amp;b=2"></iframe>`,
		`#target { position: absolute; top: 0; left: 0; width: 100%; height: 100%; border: 0; z-index: 1; opacity: 0.4; }`,
		`#decoy { position: absolute; top: -12px; left: 30px; z-index: 2;`,
		`<div id="decoy">Open &lt;b&gt;prize&lt;/b&gt; &amp; win</div>`,
		`X-Frame-Options`,
		`frame-ancestors`,
	} {
		if !strings.Contains(res.HTML, want) {
			t.Fatalf("clickjack PoC missing %q:\n%s", want, res.HTML)
		}
	}
	// Opacity and offsets clamp; empty decoy falls back to a default.
	res = buildClickjackPoc("http://target.example/", 150, 5000, -9999, "   ")
	if !strings.Contains(res.HTML, "opacity: 1;") || !strings.Contains(res.HTML, "top: -2000px; left: 2000px;") || !strings.Contains(res.HTML, `<div id="decoy">Click here</div>`) {
		t.Fatalf("clickjack clamping/default wrong:\n%s", res.HTML)
	}
	res = buildClickjackPoc("http://target.example/", -5, 0, 0, "")
	if !strings.Contains(res.HTML, "opacity: 0;") {
		t.Fatalf("opacity lower clamp wrong")
	}
	for _, bad := range []string{"", "ftp://target.example/", "javascript:alert(1)", "not a url", "http://"} {
		if r := buildClickjackPoc(bad, 50, 0, 0, "x"); r.Error == "" || r.HTML != "" {
			t.Fatalf("bad target URL %q should error: %+v", bad, r)
		}
	}
}

func TestPocBindings(t *testing.T) {
	eng, store, ca := testEngine(t, defaultSettings())
	f := pocTestFlow("POST", "/api/update?src=json", `{"user":"bob"}`, []Header{{Name: "Content-Type", Value: "application/json"}})
	if err := store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	a := &App{store: store, engine: eng, ca: ca}
	res := a.GenerateCsrfPoc(f.ID, true)
	if res.Error != "" || res.Mode != "fetch" || !strings.Contains(res.HTML, "fetch(") {
		t.Fatalf("binding CSRF wrong: %+v", res)
	}
	if r := a.GenerateCsrfPoc(99999, true); !strings.Contains(r.Error, "not found") {
		t.Fatalf("missing flow error wrong: %q", r.Error)
	}
	if r := a.GenerateCsrfPoc(0, true); !strings.Contains(r.Error, "no flow selected") {
		t.Fatalf("zero flow error wrong: %q", r.Error)
	}
	cj := a.GenerateClickjackPoc(ClickjackPocRequest{FlowID: f.ID, Opacity: 50})
	if cj.Error != "" || !strings.Contains(cj.HTML, `src="http://example.test/api/update?src=json"`) || !strings.Contains(cj.HTML, "opacity: 0.5;") {
		t.Fatalf("binding clickjack wrong: %+v", cj)
	}
	cj = a.GenerateClickjackPoc(ClickjackPocRequest{FlowID: 0, TargetURL: "https://example.org/x", Opacity: 30})
	if cj.Error != "" || !strings.Contains(cj.HTML, `src="https://example.org/x"`) {
		t.Fatalf("clickjack explicit URL wrong: %+v", cj)
	}
	if cj := a.GenerateClickjackPoc(ClickjackPocRequest{TargetURL: "bad"}); cj.Error == "" {
		t.Fatalf("clickjack bad URL should error")
	}
	if _, err := a.SavePocHTML("csrf", res.HTML); err == nil || !strings.Contains(err.Error(), "native dialog not ready") {
		t.Fatalf("SavePocHTML without app should report native dialog: %v", err)
	}
	empty := &App{}
	if r := empty.GenerateCsrfPoc(1, true); !strings.Contains(r.Error, "no project is open") {
		t.Fatalf("no-project error wrong: %q", r.Error)
	}
	if r := empty.GenerateClickjackPoc(ClickjackPocRequest{FlowID: 1}); !strings.Contains(r.Error, "no project is open") {
		t.Fatalf("no-project clickjack error wrong: %q", r.Error)
	}
}
