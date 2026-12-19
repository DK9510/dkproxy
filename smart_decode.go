package main

// Smart decode — Open Suite's Decoder "Smart decode" button: detect the most likely encoding of
// the input and apply one decoding layer. Pure Go, deterministic heuristics; falls back to a
// clear error when nothing matches so the user can pick an operation explicitly.

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"regexp"
	"strings"
	"unicode/utf8"
)

type SmartDecodeResult struct {
	Operation string   `json:"operation"`
	Label     string   `json:"label"`
	Output    string   `json:"output"`
	Error     string   `json:"error"`
	Binary    bool     `json:"binary"`
	Tried     []string `json:"tried"`
}

var smartPercentEscape = regexp.MustCompile(`%[0-9A-Fa-f]{2}`)
var smartHTMLRef = regexp.MustCompile(`&(?:[A-Za-z][A-Za-z0-9]{1,15}|#[0-9]{1,6}|#[xX][0-9A-Fa-f]{1,5});`)

func smartOpLabel(id string) string {
	for _, o := range DecoderOperations() {
		if o.ID == id {
			return o.Label
		}
	}
	return id
}

// smartTextish reports whether b looks like readable text (valid UTF-8, no NUL, mostly
// printable) so Smart decode does not "helpfully" turn arbitrary text into binary garbage.
func smartTextish(b []byte) bool {
	if len(b) == 0 || !utf8.Valid(b) {
		return false
	}
	bad := 0
	for _, r := range string(b) {
		if r == 0 {
			return false
		}
		if r < 0x20 && r != '\n' && r != '\r' && r != '\t' {
			bad++
		}
	}
	return bad*10 < len(b)
}

func smartBase64Charset(s string) bool {
	if len(s) < 8 {
		return false
	}
	for _, r := range s {
		if !((r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '+' || r == '/' || r == '=' || r == '-' || r == '_') {
			return false
		}
	}
	return true
}

// SmartDecode detects JWT, URL-encoding, HTML entities, JSON, hex and Base64 (standard or
// URL-safe) input and decodes one layer. It is exposed to the UI as App.SmartDecode.
func (a *App) SmartDecode(input string) SmartDecodeResult {
	res := SmartDecodeResult{}
	t := strings.TrimSpace(input)
	if t == "" {
		res.Error = "Paste text or a token to smart decode"
		return res
	}
	try := func(op string) bool {
		res.Tried = append(res.Tried, op)
		r := ApplyDecoder(op, t)
		if r.Error != "" || r.Output == "" {
			return false
		}
		res.Operation = op
		res.Label = smartOpLabel(op)
		res.Output = r.Output
		res.Binary = r.Binary
		return true
	}

	// 1. JWT — three base64url segments; decode header + payload.
	if parts := strings.Split(t, "."); len(parts) == 3 && len(parts[0]) >= 8 && len(parts[1]) >= 8 &&
		smartBase64Charset(parts[0]) && smartBase64Charset(parts[1]) && !strings.ContainsAny(parts[0]+parts[1], "+/=") {
		if try("jwt_decode") {
			return res
		}
	}

	// 2. JSON — pretty-print one layer (the most useful transform for a JSON body).
	if strings.HasPrefix(t, "{") || strings.HasPrefix(t, "[") {
		if json.Valid([]byte(t)) {
			if try("json_pretty") {
				return res
			}
		}
	}

	// 3. URL-encoded text (must contain a real percent escape).
	if smartPercentEscape.MatchString(t) {
		if try("url_decode") {
			return res
		}
	}

	// 4. HTML entities.
	if smartHTMLRef.MatchString(t) {
		if try("html_decode") {
			return res
		}
	}

	// 5. Hex — strip spaces/newlines first; decoded bytes must still look like text.
	cleanHex := strings.NewReplacer(" ", "", "\n", "", "\r", "", "\t", "").Replace(t)
	if len(cleanHex) >= 8 && len(cleanHex)%2 == 0 && len(cleanHex) <= 64*1024 {
		if b, err := hex.DecodeString(cleanHex); err == nil && smartTextish(b) {
			res.Tried = append(res.Tried, "hex_decode")
			res.Operation = "hex_decode"
			res.Label = smartOpLabel("hex_decode")
			res.Output = string(b)
			return res
		}
	}

	// 6. Base64 / Base64URL — only if the decoded bytes are readable text.
	if smartBase64Charset(t) && len(t) <= 1024*1024 {
		urlSafe := strings.ContainsAny(t, "-_")
		op := "base64_decode"
		if urlSafe {
			op = "base64url_decode"
		}
		res.Tried = append(res.Tried, op)
		if r := ApplyDecoder(op, t); r.Error == "" && r.Output != "" && !r.Binary && smartTextish([]byte(r.Output)) {
			res.Operation = op
			res.Label = smartOpLabel(op)
			res.Output = r.Output
			return res
		}
		// Try the sibling alphabet as a fallback (some tokens omit padding or mix alphabets).
		alt := "base64url_decode"
		if urlSafe {
			alt = "base64_decode"
		}
		res.Tried = append(res.Tried, alt)
		if r := ApplyDecoder(alt, t); r.Error == "" && r.Output != "" && !r.Binary && smartTextish([]byte(r.Output)) {
			res.Operation = alt
			res.Label = smartOpLabel(alt)
			res.Output = r.Output
			return res
		}
	}

	res.Error = "Could not detect an encoding — try choosing an operation manually"
	return res
}

// smartDecodeSanity is used by tests to ensure the reference base64/hex packages behave as the
// heuristics assume for tricky inputs.
var _ = base64.StdEncoding
