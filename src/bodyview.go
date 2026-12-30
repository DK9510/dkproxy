package main

// R78 C5: message-editor body helpers.
//
// The proxy runs with DisableCompression, so a response body arrives exactly as the server sent it:
// under Content-Encoding: gzip (or br, zstd, deflate) the stored body is compressed bytes, which
// the Pretty tab could only show as garbage. decodeContentEncoding turns those bytes back into the
// text a human wants to read. It is a display helper only — Raw and Hex keep the stored bytes, and
// nothing here touches the flow.

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"encoding/base64"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"

	"github.com/andybalholm/brotli"
	"github.com/klauspost/compress/zstd"
)

// prettyMaxBody bounds what a decode will produce, so a zip bomb cannot take the UI down: past
// this the decode is refused with a message instead of streaming gigabytes into the page.
const prettyMaxBody = 32 << 20

// PrettyBodyResult is what the message editor gets back for a decompressed body.
type PrettyBodyResult struct {
	OK       bool   `json:"ok"`
	Encoding string `json:"encoding"`
	Text     string `json:"text"`
	Note     string `json:"note"`
	InBytes  int    `json:"inBytes"`
	OutBytes int    `json:"outBytes"`
}

// decodeContentEncoding decodes raw according to a Content-Encoding header value. A stacked
// header ("gzip, br") encodes in listed order, so the decode walks it in reverse: undo the last
// applied encoding first. Unknown or empty encodings return the input unchanged with ok=false if
// nothing was decoded, and an unknown encoding reports an error.
func decodeContentEncoding(raw []byte, encoding string) ([]byte, string, error) {
	encs := []string{}
	for _, part := range strings.Split(encoding, ",") {
		e := strings.ToLower(strings.TrimSpace(part))
		e = strings.TrimPrefix(e, "x-")
		if e != "" && e != "identity" {
			encs = append(encs, e)
		}
	}
	if len(encs) == 0 {
		return raw, "", nil
	}
	cur := raw
	applied := []string{}
	for i := len(encs) - 1; i >= 0; i-- {
		out, label, err := decodeOneEncoding(cur, encs[i])
		if err != nil {
			// Hand the bytes back untouched with the name of the layer that failed, so the caller
			// can show the stored body and say why it was not decoded.
			return raw, encs[i], err
		}
		cur = out
		applied = append(applied, label)
	}
	// applied is newest-first; reverse it so the label reads in the header's order.
	for i, j := 0, len(applied)-1; i < j; i, j = i+1, j-1 {
		applied[i], applied[j] = applied[j], applied[i]
	}
	return cur, strings.Join(applied, "+"), nil
}

// decodeOneEncoding undoes a single encoding layer.
func decodeOneEncoding(raw []byte, enc string) ([]byte, string, error) {
	switch enc {
	case "gzip":
		zr, err := gzip.NewReader(bytes.NewReader(raw))
		if err != nil {
			return nil, "gzip", err
		}
		defer zr.Close()
		out, err := readBounded(zr)
		return out, "gzip", err
	case "deflate":
		// Servers disagree on "deflate": some send zlib-wrapped, some raw. Try zlib, then raw.
		if zr, err := zlib.NewReader(bytes.NewReader(raw)); err == nil {
			defer zr.Close()
			if out, err2 := readBounded(zr); err2 == nil {
				return out, "deflate (zlib)", nil
			}
		}
		fr := flate.NewReader(bytes.NewReader(raw))
		defer fr.Close()
		out, err := readBounded(fr)
		return out, "deflate (raw)", err
	case "br":
		out, err := readBounded(brotli.NewReader(bytes.NewReader(raw)))
		return out, "br", err
	case "zstd":
		zr, err := zstd.NewReader(bytes.NewReader(raw))
		if err != nil {
			return nil, "zstd", err
		}
		defer zr.Close()
		out, err := readBounded(zr)
		return out, "zstd", err
	default:
		return raw, enc, fmt.Errorf("unsupported Content-Encoding %q", enc)
	}
}

// readBounded reads at most prettyMaxBody bytes; more than that is an error, not a silent truncation.
func readBounded(r io.Reader) ([]byte, error) {
	out, err := io.ReadAll(io.LimitReader(r, prettyMaxBody+1))
	if err != nil {
		return nil, err
	}
	if len(out) > prettyMaxBody {
		return nil, fmt.Errorf("decoded body is larger than %d MiB — not shown", prettyMaxBody>>20)
	}
	return out, nil
}

// DecodeBodyForPretty is the App binding behind the message editor's Pretty tab: it takes the
// stored body (base64, as the flow carries binary bodies) plus the message's Content-Encoding and
// returns readable text. Nothing is persisted and the flow is not modified.
func (a *App) DecodeBodyForPretty(bodyBase64, encoding string) PrettyBodyResult {
	res := PrettyBodyResult{}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(bodyBase64))
	if err != nil {
		res.Note = "body is not valid Base64"
		return res
	}
	res.InBytes = len(raw)
	out, used, derr := decodeContentEncoding(raw, encoding)
	res.Encoding = used
	if derr != nil {
		res.Note = derr.Error()
		return res
	}
	res.OutBytes = len(out)
	if used == "" {
		res.Note = "no Content-Encoding to undo"
		res.Text = string(out)
		res.OK = utf8.Valid(out)
		return res
	}
	if !utf8.Valid(out) {
		res.Note = "decoded " + used + " but the result is not text — use the Hex tab"
		return res
	}
	res.Text = string(out)
	res.OK = true
	res.Note = "decoded " + used
	return res
}
