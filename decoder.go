package main

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Decoder: stateless encode/decode/transform operations ported from the legacy Rust tools
// (url/html/base64/base64url/hex/gzip/deflate/zlib/sha256/sha512/jwt/upper/lower/reverse) plus
// json_pretty. Wails binding: App.Decode.

type DecoderOp struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Group string `json:"group"`
}

type DecodeResult struct {
	Operation string `json:"operation"`
	Output    string `json:"output"`
	Error     string `json:"error"`
	Binary    bool   `json:"binary"` // true -> Output is base64 of non-UTF8 bytes
}

func DecoderOperations() []DecoderOp {
	return []DecoderOp{
		{"url_decode", "URL decode", "Encode / decode"},
		{"url_encode", "URL encode", "Encode / decode"},
		{"html_decode", "HTML decode", "Encode / decode"},
		{"html_encode", "HTML encode", "Encode / decode"},
		{"base64_decode", "Base64 decode", "Encode / decode"},
		{"base64_encode", "Base64 encode", "Encode / decode"},
		{"base64url_decode", "Base64URL decode", "Encode / decode"},
		{"base64url_encode", "Base64URL encode", "Encode / decode"},
		{"hex_decode", "Hex decode", "Encode / decode"},
		{"hex_encode", "Hex encode", "Encode / decode"},
		{"gzip_decode", "Gzip decode", "Compression"},
		{"gzip_encode", "Gzip encode", "Compression"},
		{"deflate_decode", "Deflate decode (raw)", "Compression"},
		{"zlib_decode", "Zlib decode", "Compression"},
		{"jwt_decode", "JWT decode", "Structured"},
		{"json_pretty", "JSON pretty print", "Structured"},
		{"sha256", "SHA-256", "Hash"},
		{"sha512", "SHA-512", "Hash"},
		{"upper", "Upper case", "Transform"},
		{"lower", "Lower case", "Transform"},
		{"reverse", "Reverse text", "Transform"},
	}
}

func percentEncode(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func decodeBase64Flexible(s string, urlSafe bool) ([]byte, error) {
	s = strings.TrimSpace(s)
	s = strings.Join(strings.Fields(s), "")
	encs := []*base64.Encoding{}
	if urlSafe {
		encs = []*base64.Encoding{base64.RawURLEncoding, base64.URLEncoding}
	} else {
		encs = []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding}
	}
	var lastErr error
	for _, enc := range encs {
		if b, err := enc.DecodeString(s); err == nil {
			return b, nil
		} else {
			lastErr = err
		}
	}
	return nil, lastErr
}

func decodeHexFlexible(s string) ([]byte, error) {
	s = strings.TrimSpace(s)
	s = strings.TrimPrefix(strings.TrimPrefix(s, "0x"), "0X")
	repl := strings.NewReplacer(" ", "", "\n", "", "\r", "", "\t", "", ":", "", "-", "", ",", "")
	s = repl.Replace(s)
	return hex.DecodeString(s)
}

func decodeJWT(input string) ([]byte, error) {
	parts := strings.Split(strings.TrimSpace(input), ".")
	if len(parts) < 2 {
		return nil, fmt.Errorf("not a JWT: expected at least header.payload")
	}
	decodePart := func(p string) (string, error) {
		b, err := decodeBase64Flexible(p, true)
		if err != nil {
			return "", err
		}
		var buf bytes.Buffer
		if err := json.Indent(&buf, b, "", "  "); err != nil {
			return string(b), nil // not JSON: show decoded text
		}
		return buf.String(), nil
	}
	header, err := decodePart(parts[0])
	if err != nil {
		return nil, fmt.Errorf("JWT header: %w", err)
	}
	payload, err := decodePart(parts[1])
	if err != nil {
		return nil, fmt.Errorf("JWT payload: %w", err)
	}
	var b strings.Builder
	b.WriteString("header:\n" + header + "\n\npayload:\n" + payload + "\n")
	if len(parts) >= 3 {
		b.WriteString("\nsignature: " + parts[2] + " (decoded only — not verified)")
	}
	return []byte(b.String()), nil
}

func binaryOrText(b []byte) (string, bool) {
	if utf8.Valid(b) {
		return string(b), false
	}
	return base64.StdEncoding.EncodeToString(b), true
}

// ApplyDecoder runs one decoder operation on input. It never panics on malformed input.
func ApplyDecoder(op, input string) (res DecodeResult) {
	res.Operation = op
	defer func() {
		if r := recover(); r != nil {
			res.Error = fmt.Sprintf("decoder error: %v", r)
			res.Output = ""
		}
	}()
	op = strings.ToLower(strings.TrimSpace(op))
	textOut := func(s string) DecodeResult { res.Output = s; return res }
	bytesOut := func(b []byte) DecodeResult {
		s, bin := binaryOrText(b)
		res.Output = s
		res.Binary = bin
		return res
	}
	fail := func(err error) DecodeResult {
		res.Error = err.Error()
		res.Output = ""
		return res
	}
	switch op {
	case "url_decode":
		s, err := url.QueryUnescape(input)
		if err != nil {
			return fail(err)
		}
		return textOut(s)
	case "url_encode":
		return textOut(percentEncode(input))
	case "html_decode":
		return textOut(html.UnescapeString(input))
	case "html_encode":
		return textOut(html.EscapeString(input))
	case "base64_encode":
		return textOut(base64.StdEncoding.EncodeToString([]byte(input)))
	case "base64_decode":
		b, err := decodeBase64Flexible(input, false)
		if err != nil {
			return fail(err)
		}
		return bytesOut(b)
	case "base64url_encode":
		return textOut(base64.RawURLEncoding.EncodeToString([]byte(input)))
	case "base64url_decode":
		b, err := decodeBase64Flexible(input, true)
		if err != nil {
			return fail(err)
		}
		return bytesOut(b)
	case "hex_encode":
		return textOut(hex.EncodeToString([]byte(input)))
	case "hex_decode":
		b, err := decodeHexFlexible(input)
		if err != nil {
			return fail(err)
		}
		return bytesOut(b)
	case "gzip_encode":
		var buf bytes.Buffer
		zw := gzip.NewWriter(&buf)
		if _, err := zw.Write([]byte(input)); err != nil {
			return fail(err)
		}
		if err := zw.Close(); err != nil {
			return fail(err)
		}
		return bytesOut(buf.Bytes())
	case "gzip_decode":
		zr, err := gzip.NewReader(strings.NewReader(input))
		if err != nil {
			return fail(err)
		}
		defer zr.Close()
		b, err := io.ReadAll(io.LimitReader(zr, 32<<20))
		if err != nil {
			return fail(err)
		}
		return bytesOut(b)
	case "deflate_decode":
		fr := flate.NewReader(strings.NewReader(input))
		defer fr.Close()
		b, err := io.ReadAll(io.LimitReader(fr, 32<<20))
		if err != nil {
			return fail(err)
		}
		return bytesOut(b)
	case "zlib_decode":
		zr, err := zlib.NewReader(strings.NewReader(input))
		if err != nil {
			return fail(err)
		}
		defer zr.Close()
		b, err := io.ReadAll(io.LimitReader(zr, 32<<20))
		if err != nil {
			return fail(err)
		}
		return bytesOut(b)
	case "jwt_decode":
		b, err := decodeJWT(input)
		if err != nil {
			return fail(err)
		}
		return textOut(string(b))
	case "json_pretty":
		var buf bytes.Buffer
		if err := json.Indent(&buf, []byte(strings.TrimSpace(input)), "", "  "); err != nil {
			return fail(err)
		}
		return textOut(buf.String())
	case "sha256":
		h := sha256.Sum256([]byte(input))
		return textOut(hex.EncodeToString(h[:]))
	case "sha512":
		h := sha512.Sum512([]byte(input))
		return textOut(hex.EncodeToString(h[:]))
	case "upper":
		return textOut(strings.ToUpper(input))
	case "lower":
		return textOut(strings.ToLower(input))
	case "reverse":
		r := []rune(input)
		for i, j := 0, len(r)-1; i < j; i, j = i+1, j-1 {
			r[i], r[j] = r[j], r[i]
		}
		return textOut(string(r))
	default:
		return fail(fmt.Errorf("unknown decoder operation: %s", op))
	}
}

// DecodeRecipeStep is the intermediate result of one decoder recipe step (R59).
type DecodeRecipeStep struct {
	Op     string `json:"op"`
	Output string `json:"output"`
	Binary bool   `json:"binary"`
	Error  string `json:"error"`
}

// DecodeRecipeResult is the outcome of a multi-step decoder recipe.
type DecodeRecipeResult struct {
	Output string             `json:"output"`
	Error  string             `json:"error"`
	Binary bool               `json:"binary"`
	Steps  []DecodeRecipeStep `json:"steps"`
}

// RunDecoderRecipe applies ops in order to input (R59 — Burp-style Decoder recipe). Raw bytes are
// carried between steps: a step whose output is non-UTF8 (Binary=true, rendered as Base64 text) is
// base64-decoded back to bytes before the next operation, so chains such as Base64 decode → Gzip
// decode work. Errors name the failing step and operation.
func RunDecoderRecipe(ops []string, input string) DecodeRecipeResult {
	out := DecodeRecipeResult{Steps: make([]DecodeRecipeStep, 0, len(ops))}
	cur := []byte(input)
	for i, op := range ops {
		op = strings.TrimSpace(op)
		res := ApplyDecoder(op, string(cur))
		step := DecodeRecipeStep{Op: op, Output: res.Output, Binary: res.Binary, Error: res.Error}
		if res.Error != "" {
			out.Error = fmt.Sprintf("step %d (%s): %s", i+1, op, res.Error)
			out.Steps = append(out.Steps, step)
			return out
		}
		if res.Binary {
			raw, err := base64.StdEncoding.DecodeString(res.Output)
			if err != nil {
				out.Error = fmt.Sprintf("step %d (%s): binary output could not be carried to the next step: %v", i+1, op, err)
				out.Steps = append(out.Steps, step)
				return out
			}
			cur = raw
		} else {
			cur = []byte(res.Output)
		}
		out.Steps = append(out.Steps, step)
	}
	s, bin := binaryOrText(cur)
	out.Output = s
	out.Binary = bin
	return out
}

// DecodeRecipe is the Wails binding for a multi-step decoder recipe.
func (a *App) DecodeRecipe(ops []string, input string) DecodeRecipeResult {
	return RunDecoderRecipe(ops, input)
}

// DecoderHint suggests decoders for common input patterns (used by the UI for quick actions).
func DecoderHint(input string) []string {
	t := strings.TrimSpace(input)
	if t == "" {
		return []string{}
	}
	hints := []string{}
	if len(strings.Split(t, ".")) == 3 {
		hints = append(hints, "jwt_decode")
	}
	if strings.HasPrefix(t, "eyJ") {
		hints = append(hints, "base64url_decode")
	}
	clean := strings.ReplaceAll(strings.ReplaceAll(t, " ", ""), "\n", "")
	if len(clean) >= 8 && len(clean)%2 == 0 {
		if _, err := hex.DecodeString(clean); err == nil {
			hints = append(hints, "hex_decode")
		}
	}
	if _, err := base64.StdEncoding.DecodeString(t); err == nil && len(t) >= 8 {
		hints = append(hints, "base64_decode")
	}
	if strings.Contains(t, "%") {
		hints = append(hints, "url_decode")
	}
	if strings.Contains(t, "&lt;") || strings.Contains(t, "&amp;") {
		hints = append(hints, "html_decode")
	}
	_ = unicode.IsLetter
	return hints
}
