package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const respModFixture = `<html><body>
<form action="https://shop.example.test/login" method="post" onsubmit="return validate()">
  <input type="hidden" name="csrf" value="tok123">
  <input type="text" name="user" maxlength="5" disabled>
  <select name="role" disabled><option value="user" selected>User</option></select>
  <textarea name="bio" maxlength="10"></textarea>
  <button type="submit" onclick="go()">Go</button>
</form>
<script>function validate(){return false}</script>
<a href="https://evil.example.test/next" onclick="steal()">next</a>
<a href="javascript:alert(1)">js</a>
<object data="https://cdn.example.test/x.swf"><param name="a" value="b"></object>
<img src="https://img.example.test/a.png">
</body></html>`

func TestResponseModificationRules(t *testing.T) {
	all := RespModOptions{UnhideFields: true, HighlightFields: true, EnableFields: true, RemoveMaxLength: true, RemoveJSValidation: true, RemoveAllJS: true, RemoveObject: true, HTTPS2HTTP: true}

	// no rules → unchanged
	if got := modifyHTMLBody(respModFixture, RespModOptions{}); got != respModFixture {
		t.Fatalf("no rules should leave HTML unchanged")
	}

	out := modifyHTMLBody(respModFixture, all)
	// Unhide hidden field + highlight marker/style.
	if strings.Contains(out, `type="hidden"`) || !strings.Contains(out, `name="csrf"`) || !strings.Contains(out, `type="text"`) {
		t.Fatalf("hidden field not unhidden: %s", out)
	}
	if !strings.Contains(out, `data-dk-unhidden="1"`) || !strings.Contains(out, "background:#fff3a3") {
		t.Fatalf("unhidden field not highlighted: %s", out)
	}
	// Enable disabled fields / remove maxlength / remove onsubmit (and all on* handlers).
	for _, bad := range []string{"disabled", "maxlength", "onsubmit", "onclick", "<script", "validate()", "<object", "javascript:alert", "https://"} {
		if strings.Contains(strings.ToLower(out), bad) {
			t.Fatalf("rule set should have removed %q from HTML: %s", bad, out)
		}
	}
	for _, want := range []string{`action="http://shop.example.test/login"`, `href="http://evil.example.test/next"`, `src="http://img.example.test/a.png"`, `href="#"`, `name="user"`, `name="bio"`, `name="role"`, `<button type="submit">`} {
		if !strings.Contains(out, want) {
			t.Fatalf("expected %q in modified HTML: %s", want, out)
		}
	}

	// Subset: unhide WITHOUT highlight (no marker/style), and no other rules applied.
	only := modifyHTMLBody(respModFixture, RespModOptions{UnhideFields: true})
	if strings.Contains(only, `type="hidden"`) || strings.Contains(only, "data-dk-unhidden") || !strings.Contains(only, "maxlength") || !strings.Contains(only, "onclick") || !strings.Contains(only, "https://") {
		t.Fatalf("unhide-only transform wrong: %s", only)
	}
	// Subset: JS validation only removes on* from <form>, not from <button>/<a>.
	val := modifyHTMLBody(respModFixture, RespModOptions{RemoveJSValidation: true})
	if strings.Contains(val, "onsubmit") || !strings.Contains(val, `onclick="go()"`) || !strings.Contains(val, "<script>") {
		t.Fatalf("JS validation rule should only strip form handlers: %s", val)
	}
	// Subset: remove all JavaScript keeps <object> and links https.
	nojs := modifyHTMLBody(respModFixture, RespModOptions{RemoveAllJS: true})
	if strings.Contains(nojs, "<script") || strings.Contains(nojs, "onclick") || strings.Contains(nojs, "onsubmit") || !strings.Contains(nojs, "<object") || !strings.Contains(nojs, "https://cdn.example.test/x.swf") {
		t.Fatalf("remove-all-JS transform wrong: %s", nojs)
	}

	// Cookie Secure flag stripping.
	for in, want := range map[string]string{
		"sid=abc; Path=/; Secure; HttpOnly": "sid=abc; Path=/; HttpOnly",
		"theme=dark; secure":                "theme=dark",
		"a=1; SameSite=None; Secure":        "a=1; SameSite=None",
		"plain=1":                           "plain=1",
	} {
		if got := removeCookieSecure(in); got != want {
			t.Fatalf("removeCookieSecure(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestApplyResponseModification(t *testing.T) {
	flow := Flow{HasResponse: true, Mime: "text/html; charset=utf-8", Response: messageFromBytes([]Header{{Name: "Content-Type", Value: "text/html; charset=utf-8"}}, []byte(respModFixture))}
	if applyResponseModification(&flow, defaultSettings()) {
		t.Fatalf("default settings should not modify responses")
	}
	if !applyResponseModification(&flow, Settings{RespModUnhideFields: true}) {
		t.Fatalf("unhide rule should report a change")
	}
	if strings.Contains(flow.Response.BodyText, `type="hidden"`) {
		t.Fatalf("flow response not modified")
	}
	// Non-HTML response: HTML rules ignored, cookie rule still applies.
	jf := Flow{HasResponse: true, Mime: "application/json", Response: messageFromBytes([]Header{{Name: "Content-Type", Value: "application/json"}, {Name: "Set-Cookie", Value: "sid=abc; Path=/; Secure"}}, []byte(`{"html":"<input type=\"hidden\">"}`))}
	if !applyResponseModification(&jf, Settings{RespModUnhideFields: true, RespModUnsecureCookies: true}) {
		t.Fatalf("cookie rule should apply to JSON responses")
	}
	if jf.Response.BodyText != `{"html":"<input type=\"hidden\">"}` {
		t.Fatalf("HTML rules must not touch non-HTML responses: %s", jf.Response.BodyText)
	}
	if strings.Contains(strings.ToLower(jf.Response.Headers[1].Value), "secure") {
		t.Fatalf("Secure flag not removed from JSON response cookie: %q", jf.Response.Headers[1].Value)
	}
}

// TestResponseModificationThroughProxy runs the rules end-to-end: an HTTP client using the proxy
// receives the rewritten HTML and unsecure cookies; the stored flow carries the modified response.
func TestResponseModificationThroughProxy(t *testing.T) {
	eng, store, _ := testEngine(t, defaultSettings())
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		http.SetCookie(w, &http.Cookie{Name: "sid", Value: "abc", Path: "/", Secure: true, HttpOnly: true})
		io.WriteString(w, respModFixture)
	}))
	defer origin.Close()

	// Default settings (all rules off): response passes through untouched.
	client := proxyClient(t, eng.Addr(), nil)
	resp, err := client.Get(origin.URL + "/plain")
	if err != nil {
		t.Fatalf("proxy GET (rules off) failed: %v", err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !strings.Contains(string(raw), `type="hidden"`) || !strings.Contains(string(raw), "<script>") {
		t.Fatalf("rules-off response should be untouched")
	}

	s := eng.Settings()
	s.RespModUnhideFields = true
	s.RespModHighlightFields = true
	s.RespModEnableFields = true
	s.RespModRemoveMaxLength = true
	s.RespModRemoveJSValidation = true
	s.RespModRemoveJS = true
	s.RespModRemoveObject = true
	s.RespModHTTPS2HTTP = true
	s.RespModUnsecureCookies = true
	eng.UpdateSettings(s)

	resp, err = client.Get(origin.URL + "/modified")
	if err != nil {
		t.Fatalf("proxy GET (rules on) failed: %v", err)
	}
	raw, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	body := string(raw)
	if resp.StatusCode != 200 {
		t.Fatalf("status should stay 200, got %d", resp.StatusCode)
	}
	for _, bad := range []string{`type="hidden"`, "disabled", "maxlength", "onsubmit", "onclick", "<script", "<object", "https://"} {
		if strings.Contains(strings.ToLower(body), bad) {
			t.Fatalf("proxied response still contains %q: %s", bad, body)
		}
	}
	if !strings.Contains(body, `data-dk-unhidden="1"`) || !strings.Contains(body, `action="http://shop.example.test/login"`) {
		t.Fatalf("proxied response missing expected modifications: %s", body)
	}
	cookies := resp.Cookies()
	if len(cookies) != 1 || cookies[0].Name != "sid" || cookies[0].Secure {
		t.Fatalf("client cookie should be sid without Secure flag: %+v", cookies)
	}
	// Stored flow / history shows the modified response too.
	flows, _, err := store.ListFlowsBySource("proxy", 10, 0, "/modified")
	if err != nil || len(flows) != 1 {
		t.Fatalf("stored modified flow not found: %v (%d)", err, len(flows))
	}
	if strings.Contains(flows[0].Response.BodyText, `type="hidden"`) || !strings.Contains(flows[0].Response.BodyText, "data-dk-unhidden") {
		t.Fatalf("stored flow response should be the modified HTML: %s", flows[0].Response.BodyText)
	}
}
