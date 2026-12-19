package main

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

func loggerHeadersText(hs []Header) string {
	parts := make([]string, len(hs))
	for i, h := range hs {
		parts[i] = h.Name + ": " + h.Value
	}
	return strings.Join(parts, "\n")
}

func loggerBool(b bool) string {
	if b {
		return "true"
	}
	return "false"
}

// buildFlowsExport serializes selected HTTP flows as CSV (one row per flow, bodies/headers as
// cells) or as a JSON envelope {exportedAt, kind:"http", count, flows}.
func buildFlowsExport(flows []Flow, format string) ([]byte, error) {
	format = strings.ToLower(strings.TrimSpace(format))
	if flows == nil {
		flows = []Flow{}
	}
	switch format {
	case "json":
		env := struct {
			ExportedAt int64  `json:"exportedAt"`
			Kind       string `json:"kind"`
			Count      int    `json:"count"`
			Flows      []Flow `json:"flows"`
		}{nowMs(), "http", len(flows), flows}
		return json.MarshalIndent(env, "", "  ")
	case "har":
		return buildFlowsHAR(flows)
	case "csv":
		var buf bytes.Buffer
		w := csv.NewWriter(&buf)
		header := []string{"id", "time", "source", "method", "url", "status", "mime", "duration_ms", "in_scope", "edited", "note", "error", "request_headers", "request_body", "response_headers", "response_body"}
		if err := w.Write(header); err != nil {
			return nil, err
		}
		for _, f := range flows {
			status := ""
			if f.Status != 0 {
				status = strconv.Itoa(f.Status)
			}
			reqBody := f.Request.BodyText
			if reqBody == "" && f.Request.BodyBase64 != "" {
				reqBody = "[base64]" + f.Request.BodyBase64
			}
			respHeaders, respBody := "", ""
			if f.HasResponse {
				respHeaders = loggerHeadersText(f.Response.Headers)
				respBody = f.Response.BodyText
				if respBody == "" && f.Response.BodyBase64 != "" {
					respBody = "[base64]" + f.Response.BodyBase64
				}
			}
			rec := []string{
				strconv.FormatInt(f.ID, 10), time.UnixMilli(f.StartedAt).UTC().Format(time.RFC3339Nano), f.Source, f.Method, f.URL,
				status, f.Mime, strconv.FormatInt(f.DurationMs, 10), loggerBool(f.InScope), loggerBool(f.Edited), f.Note, f.Error,
				loggerHeadersText(f.Request.Headers), reqBody, respHeaders, respBody,
			}
			if err := w.Write(rec); err != nil {
				return nil, err
			}
		}
		w.Flush()
		if err := w.Error(); err != nil {
			return nil, err
		}
		return buf.Bytes(), nil
	default:
		return nil, fmt.Errorf("unsupported export format %q (use csv, json or har)", format)
	}
}

// buildWSMessagesExport serializes selected WebSocket messages as CSV or JSON
// {exportedAt, kind:"websocket", count, messages}.
func buildWSMessagesExport(msgs []WSMessage, format string) ([]byte, error) {
	format = strings.ToLower(strings.TrimSpace(format))
	if msgs == nil {
		msgs = []WSMessage{}
	}
	switch format {
	case "json":
		env := struct {
			ExportedAt int64       `json:"exportedAt"`
			Kind       string      `json:"kind"`
			Count      int         `json:"count"`
			Messages   []WSMessage `json:"messages"`
		}{nowMs(), "websocket", len(msgs), msgs}
		return json.MarshalIndent(env, "", "  ")
	case "csv":
		var buf bytes.Buffer
		w := csv.NewWriter(&buf)
		if err := w.Write([]string{"id", "time", "url", "direction", "opcode", "length", "edited", "notes", "payload_text", "payload_base64"}); err != nil {
			return nil, err
		}
		for _, m := range msgs {
			rec := []string{
				strconv.FormatInt(m.ID, 10), time.UnixMilli(m.StartedAt).UTC().Format(time.RFC3339Nano), m.URL, m.Direction, m.Opcode,
				strconv.Itoa(m.Length), loggerBool(m.Edited), m.Notes, m.PayloadText, m.PayloadBase64,
			}
			if err := w.Write(rec); err != nil {
				return nil, err
			}
		}
		w.Flush()
		if err := w.Error(); err != nil {
			return nil, err
		}
		return buf.Bytes(), nil
	default:
		return nil, fmt.Errorf("unsupported export format %q (use csv or json)", format)
	}
}

// ExportLogger writes the currently filtered Logger rows (HTTP flows or WebSocket messages,
// chosen by IDs in display order) to CSV or JSON using a native save dialog. Returns the path.
func (a *App) ExportLogger(ids []int64, kind string, format string) (string, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return "", err
	}
	if a.wailsApp == nil {
		return "", errors.New("native dialog not ready")
	}
	kind = strings.ToLower(strings.TrimSpace(kind))
	format = strings.ToLower(strings.TrimSpace(format))
	if format != "csv" && format != "json" && format != "har" {
		return "", fmt.Errorf("unsupported export format %q (use csv, json or har)", format)
	}
	if len(ids) == 0 {
		return "", errors.New("no rows to export")
	}
	var content []byte
	name := "dkproxy-logger." + format
	switch kind {
	case "", "http":
		flows := make([]Flow, 0, len(ids))
		for _, id := range ids {
			f, gerr := store.GetFlow(id)
			if gerr != nil {
				continue
			}
			flows = append(flows, f)
		}
		content, err = buildFlowsExport(flows, format)
		if err != nil {
			return "", err
		}
	case "ws", "websocket":
		if format == "har" {
			return "", errors.New("HAR export is only available for HTTP flows")
		}
		all, _, lerr := store.ListWSMessages(5000, 0, "")
		if lerr != nil {
			return "", lerr
		}
		byID := make(map[int64]WSMessage, len(all))
		for _, m := range all {
			byID[m.ID] = m
		}
		msgs := make([]WSMessage, 0, len(ids))
		for _, id := range ids {
			if m, ok := byID[id]; ok {
				msgs = append(msgs, m)
			}
		}
		content, err = buildWSMessagesExport(msgs, format)
		if err != nil {
			return "", err
		}
		name = "dkproxy-websocket-log." + format
	default:
		return "", fmt.Errorf("unsupported export kind %q", kind)
	}
	dialog := a.wailsApp.Dialog.SaveFile().SetMessage("Export dkproxy Logger rows").SetFilename(name)
	switch format {
	case "csv":
		dialog = dialog.AddFilter("CSV", "*.csv")
	case "har":
		dialog = dialog.AddFilter("HAR", "*.har")
	default:
		dialog = dialog.AddFilter("JSON", "*.json")
	}
	path, derr := dialog.PromptForSingleSelection()
	if derr != nil {
		return "", derr
	}
	if path == "" {
		return "", errors.New("cancelled")
	}
	if err := os.WriteFile(path, content, 0o644); err != nil {
		return "", err
	}
	return path, nil
}
