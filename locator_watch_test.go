package main

import (
	"strings"
	"testing"
)

func sampleLocatorWatch() LocatorWatchState {
	return LocatorWatchState{
		Active: true, Paused: false,
		Params:     LocatorRequest{Type: "text", Text: "WATCH-NEEDLE", MatchCase: true, RequestHeaders: true, RequestBody: true, ResponseHeaders: true, ResponseBody: true, Limit: 200},
		InitialIDs: []int64{1},
		Hits: []LocatorHit{
			{FlowID: 1, Count: 2, Preview: "watch needle page /one", Kind: "text", Matches: []string{"WATCH-NEEDLE"}, Method: "GET", URL: "http://127.0.0.1:8080/one", Host: "127.0.0.1", Path: "/one", Source: "proxy", Status: 200, StartedAt: 1700000000000, InScope: true},
			{FlowID: 2, Count: 1, Preview: "watch needle page /two — café 🔍", Kind: "text", Matches: []string{"WATCH-NEEDLE"}, Method: "GET", URL: "http://127.0.0.1:8080/two", Host: "127.0.0.1", Path: "/two", Source: "proxy", Status: 200, StartedAt: 1700000001000},
		},
		NewCount: 99, // stale on purpose: Save recomputes from InitialIDs
		Sig:      "1:2|2:1", StartedAt: 1000, LastCheck: 2000,
	}
}

func TestLocatorWatchPersists(t *testing.T) {
	a := agentTestApp(t)
	if w, err := a.GetLocatorWatch(); err != nil || w != nil {
		t.Fatalf("fresh project should have no watch, got %+v err=%v", w, err)
	}

	st := sampleLocatorWatch()
	if err := a.SaveLocatorWatch(st); err != nil {
		t.Fatal(err)
	}
	w, err := a.GetLocatorWatch()
	if err != nil || w == nil {
		t.Fatalf("saved watch missing: %v", err)
	}
	if !w.Active || w.Paused || w.Params.Type != "text" || w.Params.Text != "WATCH-NEEDLE" || !w.Params.MatchCase || !w.Params.RequestHeaders || !w.Params.ResponseBody || w.Params.Limit != 200 {
		t.Fatalf("params roundtrip wrong: %+v", w)
	}
	if len(w.InitialIDs) != 1 || w.InitialIDs[0] != 1 || len(w.Hits) != 2 {
		t.Fatalf("ids/hits wrong: %+v", w)
	}
	if w.NewCount != 1 {
		t.Fatalf("new count should be recomputed from initial ids (1), got %d", w.NewCount)
	}
	if w.Hits[0].FlowID != 1 || w.Hits[0].Count != 2 || w.Hits[0].Preview != "watch needle page /one" || w.Hits[0].Path != "/one" || w.Hits[0].Status != 200 || w.Hits[0].StartedAt != 1700000000000 || !w.Hits[0].InScope || len(w.Hits[0].Matches) != 1 {
		t.Fatalf("hit 0 roundtrip wrong: %+v", w.Hits[0])
	}
	if !strings.Contains(w.Hits[1].Preview, "café 🔍") {
		t.Fatalf("unicode preview should survive JSON: %q", w.Hits[1].Preview)
	}
	if w.Sig != "1:2|2:1" || w.StartedAt != 1000 || w.LastCheck != 2000 {
		t.Fatalf("meta wrong: sig=%q started=%d last=%d", w.Sig, w.StartedAt, w.LastCheck)
	}

	// Pause flag and later hits overwrite the single stored watch.
	w.Paused = true
	w.Hits = append(w.Hits, LocatorHit{FlowID: 3, Count: 1, Preview: "third", Kind: "text"})
	if err := a.SaveLocatorWatch(*w); err != nil {
		t.Fatal(err)
	}
	w2, _ := a.GetLocatorWatch()
	if w2 == nil || !w2.Paused || len(w2.Hits) != 3 || w2.NewCount != 2 {
		t.Fatalf("overwrite/pause wrong: %+v", w2)
	}

	// A watch whose initial ids cover every hit has newCount 0.
	w3 := LocatorWatchState{Active: true, Params: LocatorRequest{Type: "text", Text: "x", Limit: 9999}, InitialIDs: []int64{5}, Hits: []LocatorHit{{FlowID: 5}}}
	if err := a.SaveLocatorWatch(w3); err != nil {
		t.Fatal(err)
	}
	got, _ := a.GetLocatorWatch()
	if got.NewCount != 0 || got.Params.Limit != 500 || got.Hits == nil || got.InitialIDs == nil {
		t.Fatalf("limit clamp / newCount zero wrong: %+v", got)
	}

	if err := a.DeleteLocatorWatch(); err != nil {
		t.Fatal(err)
	}
	if got, err := a.GetLocatorWatch(); err != nil || got != nil {
		t.Fatalf("delete should clear the watch, got %+v err=%v", got, err)
	}
	// Saving an inactive state also clears it.
	if err := a.SaveLocatorWatch(st); err != nil {
		t.Fatal(err)
	}
	if err := a.SaveLocatorWatch(LocatorWatchState{Active: false}); err != nil {
		t.Fatal(err)
	}
	if got, _ := a.GetLocatorWatch(); got != nil {
		t.Fatalf("inactive save should clear the watch: %+v", got)
	}
}

func TestLocatorWatchValidation(t *testing.T) {
	a := agentTestApp(t)
	if err := a.SaveLocatorWatch(LocatorWatchState{Active: true, Params: LocatorRequest{Type: "frobnicate", Text: "x"}}); err == nil || !strings.Contains(err.Error(), "unsupported") {
		t.Fatalf("unknown type should error: %v", err)
	}
	if err := a.SaveLocatorWatch(LocatorWatchState{Active: true, Params: LocatorRequest{Type: "text", Text: "  "}}); err == nil || !strings.Contains(err.Error(), "pattern") {
		t.Fatalf("empty text pattern should error: %v", err)
	}
	// Non-text types do not need a pattern; limit 0 defaults to 200.
	if err := a.SaveLocatorWatch(LocatorWatchState{Active: true, Params: LocatorRequest{Type: "parameters"}}); err != nil {
		t.Fatalf("parameters watch without text failed: %v", err)
	}
	got, _ := a.GetLocatorWatch()
	if got == nil || got.Params.Limit != 200 {
		t.Fatalf("default limit wrong: %+v", got)
	}
	many := make([]LocatorHit, 0, locatorWatchMaxHits+1)
	for i := 0; i < locatorWatchMaxHits+1; i++ {
		many = append(many, LocatorHit{FlowID: int64(i + 1)})
	}
	if err := a.SaveLocatorWatch(LocatorWatchState{Active: true, Params: LocatorRequest{Type: "text", Text: "x"}, Hits: many}); err == nil || !strings.Contains(err.Error(), "too many hits") {
		t.Fatalf("oversize hit list should error: %v", err)
	}
	if got, _ := a.GetLocatorWatch(); got == nil || len(got.Hits) != 0 {
		t.Fatalf("rejected save must not overwrite the stored watch: %+v", got)
	}
}
