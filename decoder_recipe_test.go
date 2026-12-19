package main

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"net/url"
	"strings"
	"testing"
)

// TestDecoderRecipe covers R59: the byte-accurate multi-step Decoder recipe engine
// (Base64 decode → Gzip decode binary chaining, URL → Base64 → upper text chain, step-named
// errors, unknown op, empty recipe, binary final output) and the App.DecodeRecipe binding.
func TestDecoderRecipe(t *testing.T) {
	plain := "recipe works! 123"

	// 1) Base64 decode → Gzip decode: the binary gzip bytes from step 1 must reach step 2.
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	if _, err := zw.Write([]byte(plain)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	b64 := base64.StdEncoding.EncodeToString(gz.Bytes())
	r := (&App{}).DecodeRecipe([]string{"base64_decode", "gzip_decode"}, b64)
	if r.Error != "" || r.Binary || r.Output != plain {
		t.Fatalf("base64→gzip recipe wrong: err=%q binary=%v output=%q", r.Error, r.Binary, r.Output)
	}
	if len(r.Steps) != 2 || !r.Steps[0].Binary || r.Steps[1].Op != "gzip_decode" || r.Steps[1].Output != plain {
		t.Fatalf("base64→gzip step records wrong: %+v", r.Steps)
	}

	// 2) URL decode → Base64 decode → upper (text chain, three steps).
	u := url.QueryEscape(base64.StdEncoding.EncodeToString([]byte("hello")))
	r = RunDecoderRecipe([]string{"url_decode", "base64_decode", "upper"}, u)
	if r.Error != "" || r.Output != "HELLO" || len(r.Steps) != 3 {
		t.Fatalf("url→base64→upper recipe wrong: err=%q output=%q steps=%d", r.Error, r.Output, len(r.Steps))
	}

	// 3) error names the failing step and operation; earlier step outputs are retained.
	r = RunDecoderRecipe([]string{"url_decode", "json_pretty"}, "not json")
	if r.Error == "" || !strings.Contains(r.Error, "step 2 (json_pretty)") || r.Output != "" {
		t.Fatalf("recipe error should name step 2 (json_pretty): err=%q output=%q", r.Error, r.Output)
	}
	if len(r.Steps) != 2 || r.Steps[1].Error == "" || r.Steps[0].Output != "not json" {
		t.Fatalf("recipe step records on error wrong: %+v", r.Steps)
	}

	// 4) unknown operation fails at step 1 with the step number; later steps are not run.
	r = RunDecoderRecipe([]string{"nope", "upper"}, "x")
	if !strings.Contains(r.Error, "step 1 (nope)") || len(r.Steps) != 1 {
		t.Fatalf("unknown op should fail at step 1 only: err=%q steps=%+v", r.Error, r.Steps)
	}

	// 5) empty recipe returns the input unchanged.
	r = RunDecoderRecipe(nil, "abc")
	if r.Error != "" || r.Output != "abc" || r.Binary || len(r.Steps) != 0 {
		t.Fatalf("empty recipe wrong: %+v", r)
	}

	// 6) binary final output stays base64 + Binary flag (same as single-op decoder).
	raw := base64.StdEncoding.EncodeToString([]byte{0xff, 0xfe, 0x00})
	r = RunDecoderRecipe([]string{"base64_decode"}, raw)
	if !r.Binary || r.Output != raw || r.Error != "" {
		t.Fatalf("binary final output wrong: %+v", r)
	}
}
