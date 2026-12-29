package main

// R79 P71 — the Logger's "Clear log" must not delete Proxy → HTTP history / WebSocket history.
// Both views read the same tables (flows / ws_messages); the Logger lists the rows with in_logger=1,
// clearing the log hides the history-owned rows from the Logger instead of deleting them, and
// deletes only the rows the Logger alone showed (repeater, intruder, interactsh, …).

import (
	"testing"
)

func seedP71Flow(t *testing.T, store *Store, source, path string) int64 {
	t.Helper()
	f := &Flow{Source: source, Scheme: "http", Host: "t.test", Port: 80, Method: "GET", Path: path,
		Request: Message{BodyText: "q"}, Response: Message{BodyText: "r"}, HasResponse: true}
	if err := store.InsertFlow(f); err != nil {
		t.Fatalf("insert flow %s %s: %v", source, path, err)
	}
	return f.ID
}

func p71LoggerPaths(t *testing.T, store *Store) []string {
	t.Helper()
	flows, _, err := store.ListLoggerFlows(100, 0, "")
	if err != nil {
		t.Fatal(err)
	}
	out := make([]string, 0, len(flows))
	for _, f := range flows {
		out = append(out, f.Path)
	}
	return out
}

func p71HistoryPaths(t *testing.T, store *Store) []string {
	t.Helper()
	flows, _, err := store.ListFlowsBySource("proxy", 100, 0, "")
	if err != nil {
		t.Fatal(err)
	}
	out := make([]string, 0, len(flows))
	for _, f := range flows {
		out = append(out, f.Path)
	}
	return out
}

func TestClearLoggerKeepsHTTPHistory(t *testing.T) {
	store, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	// 2 proxy (HTTP history) + 2 intruder (Logger only)
	seedP71Flow(t, store, "proxy", "/p1")
	seedP71Flow(t, store, "intruder", "/i1")
	seedP71Flow(t, store, "proxy", "/p2")
	seedP71Flow(t, store, "intruder", "/i2")
	if n, _ := store.CountLoggerRows(); n != 4 {
		t.Fatalf("logger rows before clear = %d, want 4", n)
	}
	if h := p71HistoryPaths(t, store); len(h) != 2 {
		t.Fatalf("HTTP history before clear = %v, want 2 proxy flows", h)
	}

	// keep the newest 2 Logger entries: /i2 and /p2 stay in the Logger, /p1 is hidden (not deleted),
	// /i1 is deleted outright
	cleared, rows, err := store.ClearLoggerFlows(2)
	if err != nil {
		t.Fatalf("ClearLoggerFlows(2): %v", err)
	}
	if cleared != 2 || rows != 1 {
		t.Fatalf("ClearLoggerFlows(2) cleared=%d rowsDeleted=%d, want 2 and 1", cleared, rows)
	}
	if got := p71LoggerPaths(t, store); len(got) != 2 || got[0] != "/i2" || got[1] != "/p2" {
		t.Fatalf("logger after keep-2 = %v, want [/i2 /p2] (newest first)", got)
	}
	if got := p71HistoryPaths(t, store); len(got) != 2 || got[0] != "/p2" || got[1] != "/p1" {
		t.Fatalf("HTTP history after keep-2 = %v, want [/p2 /p1] — a Logger clear must never delete it", got)
	}

	// clear everything: the Logger empties, HTTP history keeps both proxy flows
	cleared, rows, err = store.ClearLoggerFlows(0)
	if err != nil {
		t.Fatalf("ClearLoggerFlows(0): %v", err)
	}
	if cleared != 2 || rows != 1 {
		t.Fatalf("ClearLoggerFlows(0) cleared=%d rowsDeleted=%d, want 2 and 1", cleared, rows)
	}
	if got := p71LoggerPaths(t, store); len(got) != 0 {
		t.Fatalf("logger after clear = %v, want empty", got)
	}
	if n, _ := store.CountLoggerRows(); n != 0 {
		t.Fatalf("CountLoggerRows flows = %d, want 0", n)
	}
	if got := p71HistoryPaths(t, store); len(got) != 2 || got[0] != "/p2" || got[1] != "/p1" {
		t.Fatalf("HTTP history after clear = %v, want [/p2 /p1]", got)
	}

	// a flow captured after the clear shows up in the Logger again (in_logger defaults to 1)
	seedP71Flow(t, store, "proxy", "/p3")
	if got := p71LoggerPaths(t, store); len(got) != 1 || got[0] != "/p3" {
		t.Fatalf("logger after a new capture = %v, want [/p3]", got)
	}
	if got := p71HistoryPaths(t, store); len(got) != 3 || got[0] != "/p3" {
		t.Fatalf("HTTP history after a new capture = %v, want 3 rows newest /p3", got)
	}

	// clearing again hides that last entry (rows deleted = 0: it is an HTTP history row) and a
	// further clear is a no-op
	if c, r, err := store.ClearLoggerFlows(0); err != nil || c != 1 || r != 0 {
		t.Fatalf("second clear: cleared=%d rows=%d err=%v, want 1 and 0", c, r, err)
	}
	if c, r, err := store.ClearLoggerFlows(0); err != nil || c != 0 || r != 0 {
		t.Fatalf("third clear: cleared=%d rows=%d err=%v, want 0 and 0", c, r, err)
	}
	if got := p71HistoryPaths(t, store); len(got) != 3 || got[0] != "/p3" || got[2] != "/p1" {
		t.Fatalf("HTTP history after the extra clears = %v, want [/p3 /p2 /p1]", got)
	}
}

func TestClearLoggerKeepsWebSocketHistory(t *testing.T) {
	store, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	for _, body := range []string{"one", "two"} {
		if err := store.InsertWSMessage(&WSMessage{URL: "ws://t.test/s", Host: "t.test", Port: 80, Direction: "to_server", Opcode: "text", PayloadText: body, Length: len(body)}); err != nil {
			t.Fatal(err)
		}
	}
	// keep the newest 1 Logger entry: the older one is hidden, both stay in the history list
	cleared, err := store.ClearLoggerWSMessages(1)
	if err != nil || cleared != 1 {
		t.Fatalf("ClearLoggerWSMessages(1) = %d, %v; want 1", cleared, err)
	}
	msgs, total, err := store.ListLoggerWSMessages(100, 0, "")
	if err != nil || total != 1 || len(msgs) != 1 || msgs[0].PayloadText != "two" {
		t.Fatalf("logger ws after keep-1: total=%d msgs=%v err=%v", total, msgs, err)
	}
	all, allTotal, err := store.ListWSMessages(100, 0, "")
	if err != nil || allTotal != 2 || len(all) != 2 {
		t.Fatalf("WebSocket history after keep-1: total=%d len=%d err=%v, want both messages", allTotal, len(all), err)
	}
	// clear everything
	if cleared, err := store.ClearLoggerWSMessages(0); err != nil || cleared != 1 {
		t.Fatalf("ClearLoggerWSMessages(0) = %d, %v; want 1", cleared, err)
	}
	if _, total, _ := store.ListLoggerWSMessages(100, 0, ""); total != 0 {
		t.Fatalf("logger ws after clear: total=%d, want 0", total)
	}
	if _, total, _ := store.ListWSMessages(100, 0, ""); total != 2 {
		t.Fatalf("WebSocket history after clear: total=%d, want 2 (never touched by a Logger clear)", total)
	}
}

func TestAppClearLoggerKeepsHistory(t *testing.T) {
	store, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	app := &App{store: store, engine: &ProxyEngine{}, ca: &CertificateAuthority{}}
	seedP71Flow(t, store, "proxy", "/a")
	seedP71Flow(t, store, "repeater", "/b")
	res, err := app.ClearLogger("http", 0)
	if err != nil {
		t.Fatalf("ClearLogger: %v", err)
	}
	if res.Deleted != 2 || res.RowsDeleted != 1 || res.Remaining != 0 {
		t.Fatalf("ClearLogger result = %+v, want Deleted 2, RowsDeleted 1, Remaining 0", res)
	}
	lr, err := app.GetLoggerFlows(100, 0, "")
	if err != nil || len(lr.Flows) != 0 || lr.Total != 0 {
		t.Fatalf("GetLoggerFlows after clear = %+v err=%v, want empty", lr, err)
	}
	hr, err := app.GetFlowsBySource("proxy", 100, 0, "")
	if err != nil || len(hr.Flows) != 1 || hr.Flows[0].Path != "/a" {
		t.Fatalf("HTTP history after ClearLogger = %+v err=%v, want the /a proxy flow", hr, err)
	}
}
