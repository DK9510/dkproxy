package main

// R78 C5 tests: content-encoding decoding for the Pretty tab, and per-message notes.

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/andybalholm/brotli"
	"github.com/klauspost/compress/zstd"
)

func TestDecodeContentEncodingGzipDeflateBrotliZstd(t *testing.T) {
	plain := []byte(`{"hello":"compressed world","n":42}`)

	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	_, _ = zw.Write(plain)
	_ = zw.Close()
	if out, used, err := decodeContentEncoding(gz.Bytes(), "gzip"); err != nil || string(out) != string(plain) || used != "gzip" {
		t.Fatalf("gzip: used=%q err=%v out=%q", used, err, out)
	}
	// x-gzip is the legacy spelling.
	if out, _, err := decodeContentEncoding(gz.Bytes(), "x-gzip"); err != nil || string(out) != string(plain) {
		t.Fatalf("x-gzip: err=%v", err)
	}

	var zlb bytes.Buffer
	zlw := zlib.NewWriter(&zlb)
	_, _ = zlw.Write(plain)
	_ = zlw.Close()
	if out, used, err := decodeContentEncoding(zlb.Bytes(), "deflate"); err != nil || string(out) != string(plain) || used != "deflate (zlib)" {
		t.Fatalf("deflate zlib: used=%q err=%v out=%q", used, err, out)
	}

	var rawf bytes.Buffer
	fw, _ := flate.NewWriter(&rawf, flate.DefaultCompression)
	_, _ = fw.Write(plain)
	_ = fw.Close()
	if out, used, err := decodeContentEncoding(rawf.Bytes(), "deflate"); err != nil || string(out) != string(plain) || used != "deflate (raw)" {
		t.Fatalf("deflate raw: used=%q err=%v out=%q", used, err, out)
	}

	var br bytes.Buffer
	bw := brotli.NewWriter(&br)
	_, _ = bw.Write(plain)
	_ = bw.Close()
	if out, used, err := decodeContentEncoding(br.Bytes(), "br"); err != nil || string(out) != string(plain) || used != "br" {
		t.Fatalf("br: used=%q err=%v out=%q", used, err, out)
	}

	var zs bytes.Buffer
	zsw, err := zstd.NewWriter(&zs)
	if err != nil {
		t.Fatalf("zstd writer: %v", err)
	}
	_, _ = zsw.Write(plain)
	_ = zsw.Close()
	if out, used, err := decodeContentEncoding(zs.Bytes(), "zstd"); err != nil || string(out) != string(plain) || used != "zstd" {
		t.Fatalf("zstd: used=%q err=%v out=%q", used, err, out)
	}
}

func TestDecodeContentEncodingEdgeCases(t *testing.T) {
	// No encoding / identity: unchanged, and the caller is told nothing was undone.
	if out, used, err := decodeContentEncoding([]byte("plain"), ""); err != nil || string(out) != "plain" || used != "" {
		t.Fatalf("empty encoding: used=%q err=%v", used, err)
	}
	if out, used, err := decodeContentEncoding([]byte("plain"), "identity"); err != nil || string(out) != "plain" || used != "" {
		t.Fatalf("identity: used=%q err=%v", used, err)
	}
	// A stacked header ("gzip, br" = gzip applied first, then br) is undone in reverse order.
	var gz2 bytes.Buffer
	zw2 := gzip.NewWriter(&gz2)
	_, _ = zw2.Write([]byte("stacked"))
	_ = zw2.Close()
	var stacked bytes.Buffer
	bw2 := brotli.NewWriter(&stacked)
	_, _ = bw2.Write(gz2.Bytes())
	_ = bw2.Close()
	if out, used, err := decodeContentEncoding(stacked.Bytes(), "gzip, br"); err != nil || string(out) != "stacked" {
		t.Fatalf("stacked: %q used=%q err=%v", out, used, err)
	} else if used != "gzip+br" {
		t.Errorf("stacked label wrong: %q", used)
	}
	// Garbage under a gzip header is an error, not a panic or a partial body.
	if _, _, err := decodeContentEncoding([]byte("not gzip"), "gzip"); err == nil {
		t.Errorf("expected an error decoding garbage as gzip")
	}
	// An unknown encoding is reported, and the bytes are handed back untouched.
	out, used, err := decodeContentEncoding([]byte("raw"), "compress")
	if err == nil || string(out) != "raw" || used != "compress" {
		t.Errorf("unknown encoding: out=%q used=%q err=%v", out, used, err)
	}
}

func TestDecodeBodyForPrettyBinding(t *testing.T) {
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	_, _ = zw.Write([]byte("decoded text"))
	_ = zw.Close()
	a := &App{}
	res := a.DecodeBodyForPretty(base64.StdEncoding.EncodeToString(gz.Bytes()), "gzip")
	if !res.OK || res.Text != "decoded text" || res.Encoding != "gzip" {
		t.Fatalf("binding failed: %+v", res)
	}
	if res.InBytes == 0 || res.OutBytes != len("decoded text") {
		t.Errorf("byte counts wrong: %+v", res)
	}
	// Not base64 at all.
	if bad := a.DecodeBodyForPretty("!!!not base64!!!", "gzip"); bad.OK || bad.Note == "" {
		t.Errorf("invalid base64 should be reported: %+v", bad)
	}
	// Gzip that decompresses to binary: OK stays false and the note points at the Hex tab.
	var bingz bytes.Buffer
	zw2 := gzip.NewWriter(&bingz)
	_, _ = zw2.Write([]byte{0xff, 0xfe, 0x00, 0x80})
	_ = zw2.Close()
	bin := a.DecodeBodyForPretty(base64.StdEncoding.EncodeToString(bingz.Bytes()), "gzip")
	if bin.OK || !strings.Contains(bin.Note, "Hex") {
		t.Errorf("binary payload should not be reported as text: %+v", bin)
	}
}

func TestPerMessageNotesRoundTrip(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	f := &Flow{
		Scheme: "https", Host: "app.example.test", Port: 443, Method: "GET", Path: "/x",
		URL: "https://app.example.test/x", HasResponse: true, Status: 200,
		Request:     Message{Headers: []Header{{Name: "Host", Value: "app.example.test"}}, BodyText: ""},
		Response:    Message{Headers: []Header{}, BodyText: "ok"},
		RequestNote: "check this later", ResponseNote: "echoes the token",
	}
	if err := store.InsertFlow(f); err != nil {
		t.Fatalf("insert: %v", err)
	}
	got, err := store.GetFlow(f.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if got.RequestNote != "check this later" || got.ResponseNote != "echoes the token" {
		t.Fatalf("notes not persisted: request=%q response=%q", got.RequestNote, got.ResponseNote)
	}
	if got.Note != "" {
		t.Errorf("the flow-level note must stay separate from the message notes: %q", got.Note)
	}
	// UpdateFlow keeps them, and the flow-level note is untouched by a message-note edit.
	got.Note = "whole flow note"
	got.RequestNote = "edited request note"
	if err := store.UpdateFlow(&got); err != nil {
		t.Fatalf("update: %v", err)
	}
	again, _ := store.GetFlow(f.ID)
	if again.RequestNote != "edited request note" || again.ResponseNote != "echoes the token" || again.Note != "whole flow note" {
		t.Fatalf("update lost fields: %+v", again)
	}
	store.Close()
}

// TestRepeaterBinaryBody sends a Base64 binary body through SendRepeater and checks the origin got
// exactly those bytes (R78 C5: binary bodies survive the Repeater round-trip).
func TestRepeaterBinaryBody(t *testing.T) {
	got := make(chan []byte, 1)
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got <- b
		w.WriteHeader(200)
		_, _ = w.Write([]byte("ok"))
	}))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	want := []byte{0xde, 0xad, 0xbe, 0xef, 0x00, 0xff}
	req := RepeaterRequest{
		Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "POST", Path: "/bin",
		Headers:    []Header{{Name: "Content-Type", Value: "application/octet-stream"}},
		BodyBase64: base64.StdEncoding.EncodeToString(want),
	}
	flow, err := eng.SendRepeater(req)
	if err != nil {
		t.Fatalf("send: %v", err)
	}
	if flow.Error != "" {
		t.Fatalf("flow error: %s", flow.Error)
	}
	select {
	case b := <-got:
		if !bytes.Equal(b, want) {
			t.Fatalf("origin got %v, want %v", b, want)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("origin never received the request")
	}
	// A malformed Base64 body is reported, not silently sent as empty.
	bad := RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "POST", Path: "/bin",
		Headers: []Header{{Name: "Content-Type", Value: "application/octet-stream"}}, BodyBase64: "!!!not-base64!!!"}
	bf, err := eng.SendRepeater(bad)
	if err == nil && bf.Error == "" {
		t.Errorf("a malformed Base64 body should be reported as an error")
	}
}
