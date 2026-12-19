package main

import (
	"encoding/csv"
	"encoding/json"
	"strings"
	"testing"
)

func TestBuildFlowsExportCSVAndJSON(t *testing.T) {
	flows := []Flow{
		{
			ID: 7, Source: "proxy", StartedAt: 1700000000123, Scheme: "http", Host: "example.test", Port: 80, Method: "POST", Path: "/api?q=1,2", URL: "http://example.test/api?q=1,2", Status: 200, Mime: "application/json", DurationMs: 42, InScope: true, Edited: false,
			Note: "line1, \"quoted\"\nline2", Request: messageFromBytes([]Header{{Name: "X-Test", Value: "a,b"}, {Name: "Content-Type", Value: "text/plain"}}, []byte("body,with,\"quotes\"\nand newline")),
			Response: messageFromBytes([]Header{{Name: "Content-Type", Value: "application/json"}}, []byte(`{"ok":true,"s":"a,b"}`)), HasResponse: true,
		},
		{ID: 8, Source: "repeater", StartedAt: 1700000001000, Method: "GET", URL: "http://example.test/x", Path: "/x", Status: 0, Error: "boom", Request: messageFromBytes(nil, nil)},
	}
	csvBytes, err := buildFlowsExport(flows, "CSV")
	if err != nil {
		t.Fatal(err)
	}
	r := csv.NewReader(strings.NewReader(string(csvBytes)))
	recs, err := r.ReadAll()
	if err != nil {
		t.Fatalf("CSV not parseable: %v", err)
	}
	if len(recs) != 3 {
		t.Fatalf("expected header + 2 rows, got %d", len(recs))
	}
	header := recs[0]
	if len(header) != 16 || header[0] != "id" || header[4] != "url" || header[13] != "request_body" || header[15] != "response_body" {
		t.Fatalf("CSV header wrong: %v", header)
	}
	row := recs[1]
	if row[0] != "7" || row[2] != "proxy" || row[3] != "POST" || row[4] != "http://example.test/api?q=1,2" || row[5] != "200" || row[7] != "42" || row[8] != "true" || row[9] != "false" {
		t.Fatalf("CSV row basics wrong: %v", row)
	}
	if !strings.Contains(row[1], "2023-11-14T") || !strings.HasSuffix(row[1], "Z") {
		t.Fatalf("CSV time not RFC3339 UTC: %q", row[1])
	}
	if row[10] != "line1, \"quoted\"\nline2" {
		t.Fatalf("note roundtrip wrong: %q", row[10])
	}
	if row[12] != "X-Test: a,b\nContent-Type: text/plain" {
		t.Fatalf("request headers text wrong: %q", row[12])
	}
	if row[13] != "body,with,\"quotes\"\nand newline" {
		t.Fatalf("request body roundtrip wrong: %q", row[13])
	}
	if row[15] != `{"ok":true,"s":"a,b"}` || row[6] != "application/json" {
		t.Fatalf("response fields wrong: %q %q", row[15], row[6])
	}
	if recs[2][0] != "8" || recs[2][11] != "boom" || recs[2][5] != "" || recs[2][15] != "" {
		t.Fatalf("second flow row wrong: %v", recs[2])
	}

	jsonBytes, err := buildFlowsExport(flows, "json")
	if err != nil {
		t.Fatal(err)
	}
	var env struct {
		ExportedAt int64  `json:"exportedAt"`
		Kind       string `json:"kind"`
		Count      int    `json:"count"`
		Flows      []Flow `json:"flows"`
	}
	if err := json.Unmarshal(jsonBytes, &env); err != nil {
		t.Fatal(err)
	}
	if env.Kind != "http" || env.Count != 2 || len(env.Flows) != 2 || env.ExportedAt == 0 || env.Flows[0].ID != 7 || env.Flows[0].Request.BodyText != flows[0].Request.BodyText || env.Flows[0].Response.BodyText != flows[0].Response.BodyText {
		t.Fatalf("JSON export wrong: kind=%q count=%d flows=%d", env.Kind, env.Count, len(env.Flows))
	}
	emptyCSV, err := buildFlowsExport(nil, "csv")
	if err != nil || strings.Count(strings.TrimSpace(string(emptyCSV)), "\n") != 0 {
		t.Fatalf("empty CSV should be header only: %q err=%v", emptyCSV, err)
	}
	emptyJSON, err := buildFlowsExport(nil, "json")
	if err != nil || !strings.Contains(string(emptyJSON), `"flows": []`) || !strings.Contains(string(emptyJSON), `"count": 0`) {
		t.Fatalf("empty JSON wrong: %s err=%v", emptyJSON, err)
	}
	if _, err := buildFlowsExport(flows, "xml"); err == nil || !strings.Contains(err.Error(), "unsupported export format") {
		t.Fatalf("bad format should error, got %v", err)
	}
}

func TestBuildWSMessagesExportCSVAndJSON(t *testing.T) {
	msgs := []WSMessage{
		{ID: 3, URL: "ws://127.0.0.1:9001/ws?x=1,2", Direction: "to_server", Opcode: "text", PayloadText: "hello, \"world\"\nline2", Length: 19, Notes: "note, with comma", StartedAt: 1700000000000},
		{ID: 4, URL: "ws://127.0.0.1:9001/ws", Direction: "to_client", Opcode: "binary", PayloadBase64: "AAEC/w==", Length: 4, Edited: true, StartedAt: 1700000000500},
	}
	csvBytes, err := buildWSMessagesExport(msgs, "csv")
	if err != nil {
		t.Fatal(err)
	}
	recs, err := csv.NewReader(strings.NewReader(string(csvBytes))).ReadAll()
	if err != nil || len(recs) != 3 {
		t.Fatalf("WS CSV parse wrong: recs=%d err=%v", len(recs), err)
	}
	if len(recs[0]) != 10 || recs[0][0] != "id" || recs[0][8] != "payload_text" || recs[0][9] != "payload_base64" {
		t.Fatalf("WS CSV header wrong: %v", recs[0])
	}
	if recs[1][0] != "3" || recs[1][2] != msgs[0].URL || recs[1][3] != "to_server" || recs[1][6] != "false" || recs[1][7] != "note, with comma" || recs[1][8] != "hello, \"world\"\nline2" {
		t.Fatalf("WS CSV text row wrong: %v", recs[1])
	}
	if recs[2][4] != "binary" || recs[2][6] != "true" || recs[2][9] != "AAEC/w==" || recs[2][8] != "" {
		t.Fatalf("WS CSV binary row wrong: %v", recs[2])
	}
	jsonBytes, err := buildWSMessagesExport(msgs, "json")
	if err != nil {
		t.Fatal(err)
	}
	var env struct {
		ExportedAt int64       `json:"exportedAt"`
		Kind       string      `json:"kind"`
		Count      int         `json:"count"`
		Messages   []WSMessage `json:"messages"`
	}
	if err := json.Unmarshal(jsonBytes, &env); err != nil {
		t.Fatal(err)
	}
	if env.Kind != "websocket" || env.Count != 2 || len(env.Messages) != 2 || env.Messages[1].PayloadBase64 != "AAEC/w==" || !env.Messages[1].Edited || env.Messages[0].PayloadText != msgs[0].PayloadText {
		t.Fatalf("WS JSON export wrong: %+v", env)
	}
	if _, err := buildWSMessagesExport(msgs, "txt"); err == nil {
		t.Fatal("bad WS format should error")
	}
}
