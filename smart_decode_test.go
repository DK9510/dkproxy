package main

import (
	"encoding/base64"
	"encoding/hex"
	"strings"
	"testing"
)

func TestSmartDecodeDetectsCommonEncodings(t *testing.T) {
	a := agentTestApp(t)
	// Base64 (standard, padded).
	plain := "hello smart decode — plain text"
	b64 := base64.StdEncoding.EncodeToString([]byte(plain))
	r := a.SmartDecode(b64)
	if r.Error != "" || r.Operation != "base64_decode" || r.Output != plain || r.Label == "" || r.Binary {
		t.Fatalf("base64 smart decode wrong: %+v", r)
	}
	// Base64URL without padding.
	urlSafe := base64.RawURLEncoding.EncodeToString([]byte("url safe smart decode value"))
	r = a.SmartDecode(urlSafe)
	if r.Error != "" || r.Output != "url safe smart decode value" || (r.Operation != "base64url_decode" && r.Operation != "base64_decode") {
		t.Fatalf("base64url smart decode wrong: %+v", r)
	}
	// Hex (with spaces).
	hx := hex.EncodeToString([]byte("hello smart"))
	spaced := hx[:6] + " " + hx[6:]
	r = a.SmartDecode(spaced)
	if r.Error != "" || r.Operation != "hex_decode" || r.Output != "hello smart" {
		t.Fatalf("hex smart decode wrong: %+v", r)
	}
	// URL-encoded.
	r = a.SmartDecode("hello%20world%21%3F")
	if r.Error != "" || r.Operation != "url_decode" || r.Output != "hello world!?" {
		t.Fatalf("url smart decode wrong: %+v", r)
	}
	// HTML entities.
	r = a.SmartDecode("&lt;b&gt;hi &amp; bye&lt;/b&gt;")
	if r.Error != "" || r.Operation != "html_decode" || r.Output != "<b>hi & bye</b>" {
		t.Fatalf("html smart decode wrong: %+v", r)
	}
	// JSON pretty-print.
	r = a.SmartDecode(`{"b":2,"a":[1,2]}`)
	if r.Error != "" || r.Operation != "json_pretty" || !strings.Contains(r.Output, "\n") || !strings.Contains(r.Output, `"b": 2`) {
		t.Fatalf("json smart decode wrong: %+v", r)
	}
	// JWT.
	head := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	payload := base64.RawURLEncoding.EncodeToString([]byte(`{"sub":"123","name":"Alice"}`))
	jwt := head + "." + payload + ".c2lnbmF0dXJl"
	r = a.SmartDecode(jwt)
	if r.Error != "" || r.Operation != "jwt_decode" || !strings.Contains(r.Output, "HS256") || !strings.Contains(r.Output, "Alice") {
		t.Fatalf("jwt smart decode wrong: %+v", r)
	}
}

func TestSmartDecodeRejectsNonEncodedInput(t *testing.T) {
	a := agentTestApp(t)
	if r := a.SmartDecode("   "); r.Error == "" {
		t.Fatalf("blank input should error")
	}
	// Ordinary prose, words and a non-text hex string must not be force-decoded.
	for _, in := range []string{"hello world", "password", "deadbeef", "this is just a sentence, not an encoding."} {
		r := a.SmartDecode(in)
		if r.Error == "" || r.Output != "" || r.Operation != "" {
			t.Errorf("plain text %q should not be decoded: %+v", in, r)
		}
	}
	// A SHA-256 hex digest decodes to binary, not text → not "smart decoded".
	digest := "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
	if r := a.SmartDecode(digest); r.Error == "" {
		t.Fatalf("binary hex digest should not be force-decoded: %+v", r)
	}
	// Malformed JWT falls through to base64 attempt then errors instead of panicking.
	if r := a.SmartDecode("aaa.bbb"); r.Error == "" && r.Operation == "jwt_decode" {
		t.Fatalf("two-part token must not be treated as a JWT: %+v", r)
	}
}
