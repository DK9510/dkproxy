package main

import (
	"encoding/base64"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func sequencerStatus(tests []SequencerTest, key string) string {
	for _, t := range tests {
		if t.Key == key {
			return t.Status
		}
	}
	return "missing"
}

func TestSequencerValidation(t *testing.T) {
	if r := analyzeSequencer(SequencerRequest{}); !strings.Contains(r.Error, "enter at least one token") {
		t.Fatalf("empty sample error wrong: %q", r.Error)
	}
	if r := analyzeSequencer(SequencerRequest{Tokens: []string{" ", "\t", ""}}); !strings.Contains(r.Error, "enter at least one token") || r.TokenCount != 0 {
		t.Fatalf("blank sample error wrong: %q", r.Error)
	}
	if r := analyzeSequencer(SequencerRequest{Tokens: []string{"abc", "abcdef"}, Options: SequencerOptions{IgnoreLengthDeviation: 5, PadShort: true, PadChar: "xyz"}}); !strings.Contains(r.Error, "pad character") {
		t.Fatalf("bad pad error wrong: %q", r.Error)
	}
	if r := analyzeSequencer(SequencerRequest{Tokens: []string{"abc", "abcdef"}, Options: SequencerOptions{IgnoreLengthDeviation: 5, PadShort: true, PadChar: "001"}}); !strings.Contains(r.Error, "pad character") {
		t.Fatalf("bad hex pad error wrong: %q", r.Error)
	}
}

func randomBase64Tokens(t *testing.T, seed int64, count, bytesPer int) []string {
	t.Helper()
	rng := rand.New(rand.NewSource(seed))
	out := make([]string, count)
	buf := make([]byte, bytesPer)
	for i := range out {
		_, _ = rng.Read(buf)
		out[i] = base64.StdEncoding.EncodeToString(buf)
	}
	return out
}

func TestSequencerAnalysisRandom(t *testing.T) {
	tokens := randomBase64Tokens(t, 20261217, 160, 24)
	res := analyzeSequencer(SequencerRequest{Tokens: tokens, Options: SequencerOptions{DecodeBase64: true, IgnoreLengthDeviation: 5}})
	if res.Error != "" {
		t.Fatalf("unexpected error: %s", res.Error)
	}
	if res.TokenCount != 160 || res.InputCount != 160 || res.FilteredCount != 0 {
		t.Fatalf("counts wrong: %d/%d/%d", res.TokenCount, res.InputCount, res.FilteredCount)
	}
	if res.CommonLength != 24 || res.Shortest != 24 || res.Longest != 24 {
		t.Fatalf("length stats wrong: %d/%d/%d", res.CommonLength, res.Shortest, res.Longest)
	}
	if res.BitCount != 20000 || res.TotalBytes != 160*24 {
		t.Fatalf("bit/byte counts wrong: bits=%d bytes=%d", res.BitCount, res.TotalBytes)
	}
	if res.Failed != 0 || res.VerdictLevel != "good" || !strings.Contains(res.Verdict, "No obvious randomness anomalies") {
		t.Fatalf("random sample verdict wrong: level=%s verdict=%q passed=%d weak=%d failed=%d tests=%+v", res.VerdictLevel, res.Verdict, res.Passed, res.Weak, res.Failed, res.Tests)
	}
	if res.Entropy < 7.5 || res.EntropyRatio < 0.9 || res.UniqueChars < 200 {
		t.Fatalf("entropy stats wrong: H=%.3f ratio=%.3f unique=%d", res.Entropy, res.EntropyRatio, res.UniqueChars)
	}
	if res.Reliability != "very good" {
		t.Fatalf("reliability for 20k bits = %q, want very good", res.Reliability)
	}
	if len(res.Tests) != 10 {
		t.Fatalf("expected 10 tests, got %d", len(res.Tests))
	}
	want := map[string]string{"entropy": "pass", "transitions": "pass", "monobit": "pass", "poker": "pass", "runs": "pass", "long_run": "pass", "chi_square": "pass", "serial": "pass", "spectral": "pass", "compression": "pass"}
	for k, w := range want {
		if got := sequencerStatus(res.Tests, k); got != w {
			t.Fatalf("test %s status = %q, want %q", k, got, w)
		}
	}
	if res.EntropyGrade != "excellent" {
		t.Fatalf("entropy grade = %q, want excellent", res.EntropyGrade)
	}
	if len(res.Chars) == 0 || res.Chars[0].Percent <= 0 {
		t.Fatalf("character frequency table missing")
	}
}

func TestSequencerAnalysisPoorSample(t *testing.T) {
	tokens := make([]string, 80)
	for i := range tokens {
		tokens[i] = strings.Repeat("a", 16)
	}
	res := analyzeSequencer(SequencerRequest{Tokens: tokens, Options: SequencerOptions{IgnoreLengthDeviation: 5}})
	if res.Error != "" {
		t.Fatalf("unexpected error: %s", res.Error)
	}
	if res.UniqueChars != 1 || res.Entropy != 0 || res.EntropyRatio != 0 || res.EntropyGrade != "extremely poor" {
		t.Fatalf("constant sample entropy wrong: unique=%d H=%v ratio=%v grade=%q", res.UniqueChars, res.Entropy, res.EntropyRatio, res.EntropyGrade)
	}
	if res.VerdictLevel != "poor" || !strings.Contains(res.Verdict, "Poor randomness") || res.Failed < 2 {
		t.Fatalf("constant sample verdict wrong: level=%s verdict=%q failed=%d weak=%d", res.VerdictLevel, res.Verdict, res.Failed, res.Weak)
	}
	for _, k := range []string{"entropy", "monobit", "poker", "chi_square", "spectral"} {
		if got := sequencerStatus(res.Tests, k); got != "fail" {
			t.Fatalf("poor sample test %s = %q, want fail", k, got)
		}
	}
	if len(res.Chars) != 1 || res.Chars[0].Display != "a" || res.Chars[0].Percent != 100 {
		t.Fatalf("char table wrong for constant sample: %+v", res.Chars)
	}
}

func TestSequencerTokenHandling(t *testing.T) {
	// Base64 decoding with tolerant URL-safe / missing padding input.
	res := analyzeSequencer(SequencerRequest{Tokens: []string{"YWJj", "ZGVm", "aGk"}, Options: SequencerOptions{DecodeBase64: true, IgnoreLengthDeviation: 5}})
	if res.Error != "" || res.TokenCount != 3 {
		t.Fatalf("base64 decode failed: %q count=%d", res.Error, res.TokenCount)
	}
	if res.TotalBytes != 8 || res.Shortest != 2 || res.Longest != 3 || res.CommonLength != 3 {
		t.Fatalf("decoded lengths wrong: total=%d short=%d long=%d common=%d", res.TotalBytes, res.Shortest, res.Longest, res.CommonLength)
	}
	if len(res.Chars) != 8 || res.Chars[0].Display != "a" || res.Chars[0].Count != 1 {
		t.Fatalf("expected 8 decoded ASCII characters starting with a, got %+v", res.Chars)
	}

	// Invalid Base64 falls back to text with a warning.
	res = analyzeSequencer(SequencerRequest{Tokens: []string{"not-base64!!", "YWJj"}, Options: SequencerOptions{DecodeBase64: true, IgnoreLengthDeviation: 5}})
	if res.Error != "" || len(res.Warnings) == 0 || !strings.Contains(strings.Join(res.Warnings, " "), "not valid Base64") {
		t.Fatalf("invalid base64 fallback warning missing: err=%q warnings=%v", res.Error, res.Warnings)
	}

	// Length deviation filter: 3 x length 4 plus 1 x length 12; deviation 0 keeps the 3 common ones.
	res = analyzeSequencer(SequencerRequest{Tokens: []string{"aaaa", "bbbb", "cccc", "longlonglong"}, Options: SequencerOptions{IgnoreLengthDeviation: 0}})
	if res.Error != "" || res.TokenCount != 3 || res.FilteredCount != 1 || res.InputCount != 4 || res.Longest != 4 {
		t.Fatalf("length filter wrong: err=%q tokens=%d filtered=%d input=%d longest=%d", res.Error, res.TokenCount, res.FilteredCount, res.InputCount, res.Longest)
	}
	if !strings.Contains(strings.Join(res.Warnings, " "), "dropped by the length filter") {
		t.Fatalf("filter warning missing: %v", res.Warnings)
	}

	// Padding with 2-digit hex and with a single char.
	res = analyzeSequencer(SequencerRequest{Tokens: []string{"abc", "abcdef"}, Options: SequencerOptions{IgnoreLengthDeviation: 5, PadShort: true, PadChar: "00"}})
	if res.Error != "" || res.PaddedCount != 1 || res.Shortest != 6 || res.Longest != 6 || res.TokenCount != 2 {
		t.Fatalf("hex padding wrong: err=%q padded=%d short=%d long=%d", res.Error, res.PaddedCount, res.Shortest, res.Longest)
	}
	if !strings.Contains(strings.Join(res.Warnings, " "), "padded to the longest length") {
		t.Fatalf("pad warning missing: %v", res.Warnings)
	}
	res = analyzeSequencer(SequencerRequest{Tokens: []string{"abc", "abcdef"}, Options: SequencerOptions{IgnoreLengthDeviation: 5, PadShort: true, PadChar: "x"}})
	if res.Error != "" || res.PaddedCount != 1 || res.Shortest != 6 {
		t.Fatalf("char padding wrong: err=%q padded=%d short=%d", res.Error, res.PaddedCount, res.Shortest)
	}
	// Negative deviation disables the filter entirely.
	res = analyzeSequencer(SequencerRequest{Tokens: []string{"aaaa", "bbbb", "cccc", "longlonglong"}, Options: SequencerOptions{IgnoreLengthDeviation: -1}})
	if res.Error != "" || res.FilteredCount != 0 || res.TokenCount != 4 {
		t.Fatalf("disabled filter wrong: err=%q filtered=%d tokens=%d", res.Error, res.FilteredCount, res.TokenCount)
	}
}

func TestSequencerCaptureTokens(t *testing.T) {
	want := []string{"9f2a1c", "ab12ef", "012345", "deadbe", "c0ffee"}
	idx := 0
	var lastMethod, lastHeader, lastBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/missing" {
			fmt.Fprint(w, "no token in this body")
			return
		}
		lastMethod = r.Method
		lastHeader = r.Header.Get("X-Test")
		b := make([]byte, 0, 64)
		buf := make([]byte, 512)
		for {
			n, err := r.Body.Read(buf)
			b = append(b, buf[:n]...)
			if err != nil {
				break
			}
		}
		lastBody = string(b)
		tok := want[idx%len(want)]
		idx++
		fmt.Fprintf(w, `{"ok":true,"token":"%s"}`, tok)
	}))
	defer srv.Close()

	res := captureSequencerTokens(SequencerCaptureRequest{URL: srv.URL + "/token", Method: "GET", TokenRegex: `"token":"([a-f0-9]+)"`, Count: 5})
	if res.Error != "" || res.Requests != 5 || res.Failures != 0 || strings.Join(res.Tokens, ",") != strings.Join(want, ",") {
		t.Fatalf("capture wrong: err=%q req=%d fail=%d tokens=%v detail=%q", res.Error, res.Requests, res.Failures, res.Tokens, res.Detail)
	}
	// POST + header/body pass-through; regex without a capture group uses the whole match.
	res = captureSequencerTokens(SequencerCaptureRequest{URL: srv.URL + "/login", Method: "POST", Headers: []Header{{Name: "X-Test", Value: "seq-hdr"}}, Body: "user=demo", TokenRegex: `"token":"[a-f0-9]+"`, Count: 2})
	if res.Error != "" || len(res.Tokens) != 2 || !strings.Contains(res.Tokens[0], `"token"`) {
		t.Fatalf("POST capture wrong: err=%q tokens=%v detail=%q", res.Error, res.Tokens, res.Detail)
	}
	if lastMethod != "POST" || lastHeader != "seq-hdr" || lastBody != "user=demo" {
		t.Fatalf("POST pass-through wrong: method=%q header=%q body=%q", lastMethod, lastHeader, lastBody)
	}
	// Regex that never matches → error with failure detail.
	res = captureSequencerTokens(SequencerCaptureRequest{URL: srv.URL + "/missing", TokenRegex: `token=([a-z0-9]+)`, Count: 3})
	if res.Error == "" || !strings.Contains(res.Error, "No tokens captured") || res.Failures != 3 || len(res.Tokens) != 0 || !strings.Contains(res.Detail, "did not match") {
		t.Fatalf("missing-token capture wrong: err=%q failures=%d tokens=%v detail=%q", res.Error, res.Failures, res.Tokens, res.Detail)
	}
	// Validation errors.
	if r := captureSequencerTokens(SequencerCaptureRequest{URL: "", TokenRegex: "x"}); !strings.Contains(r.Error, "URL is required") {
		t.Fatalf("empty URL error wrong: %q", r.Error)
	}
	if r := captureSequencerTokens(SequencerCaptureRequest{URL: "ftp://x.test/", TokenRegex: "x"}); !strings.Contains(r.Error, "http:// or https://") {
		t.Fatalf("scheme error wrong: %q", r.Error)
	}
	if r := captureSequencerTokens(SequencerCaptureRequest{URL: srv.URL, TokenRegex: ""}); !strings.Contains(r.Error, "Token regex is required") {
		t.Fatalf("missing regex error wrong: %q", r.Error)
	}
	if r := captureSequencerTokens(SequencerCaptureRequest{URL: srv.URL, TokenRegex: "("}); !strings.Contains(r.Error, "Invalid token regex") {
		t.Fatalf("bad regex error wrong: %q", r.Error)
	}
}
