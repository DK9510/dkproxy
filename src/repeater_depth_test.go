package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestRepeaterCancelInFlight(t *testing.T) {
	started := make(chan struct{}, 1)
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/slow":
			select {
			case started <- struct{}{}:
			default:
			}
			// Wait until the client cancels or 3s elapse.
			select {
			case <-r.Context().Done():
				return
			case <-time.After(3 * time.Second):
				fmt.Fprint(w, "too late")
			}
		case "/fast":
			fmt.Fprint(w, "fast ok")
		default:
			http.NotFound(w, r)
		}
	}))
	defer origin.Close()
	eng, store, _ := testEngine(t, defaultSettings())
	u, _ := url.Parse(origin.URL)
	host, port := u.Hostname(), originPort(origin.URL)
	req := RepeaterRequest{Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/slow"}

	// Cancel an in-flight send: it returns promptly as canceled and is not persisted.
	type result struct {
		flow Flow
		err  error
	}
	done := make(chan result, 1)
	go func() {
		f, err := eng.SendRepeaterCancelable(req, "cancel-key-1")
		done <- result{f, err}
	}()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("slow request never reached origin")
	}
	if !eng.CancelRepeater("cancel-key-1") {
		t.Fatal("CancelRepeater should find the in-flight key")
	}
	select {
	case res := <-done:
		if res.err != nil {
			t.Fatalf("cancelable send returned error: %v", res.err)
		}
		if !res.flow.Canceled {
			t.Fatalf("flow.Canceled = false; flow=%+v", res.flow)
		}
		if res.flow.HasResponse || res.flow.Status != 0 {
			t.Fatalf("canceled flow should not have a response/status: %+v", res.flow)
		}
		if !strings.Contains(res.flow.Error, "canceled") {
			t.Fatalf("canceled flow error = %q", res.flow.Error)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("cancel did not abort the in-flight request promptly")
	}
	if eng.CancelRepeater("cancel-key-1") {
		t.Fatal("canceling an already-finished key should return false")
	}
	if _, total, _ := store.ListFlows(10, 0, ""); total != 0 {
		t.Fatalf("canceled Repeater request should not be persisted; flows=%d", total)
	}

	// A normal cancelable send succeeds, is persisted and cleans its key.
	fast := req
	fast.Path = "/fast"
	flow, err := eng.SendRepeaterCancelable(fast, "cancel-key-2")
	if err != nil {
		t.Fatal(err)
	}
	if flow.Canceled || flow.Status != 200 || !strings.Contains(string(flow.Response.Bytes()), "fast ok") {
		t.Fatalf("fast cancelable send wrong: %+v", flow)
	}
	if eng.CancelRepeater("cancel-key-2") {
		t.Fatal("completed key should not remain cancelable")
	}
	if _, total, _ := store.ListFlows(10, 0, ""); total != 1 {
		t.Fatalf("successful cancelable Repeater send should persist exactly one flow; got %d", total)
	}
	// Unknown key returns false.
	if eng.CancelRepeater("no-such-key") {
		t.Fatal("unknown cancel key should return false")
	}
}

func TestRepeaterTabNotesPersist(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	req := RepeaterRequest{Scheme: "http", Host: "example.test", Port: 80, Method: "GET", Path: "/login", Headers: []Header{{Name: "X-Test", Value: "1"}}}
	tab := RepeaterTab{Title: "Login flow", Group: "Auth", Notes: "check session cookie rotation", Request: req}
	if err := store.SaveRepeaterTab(&tab); err != nil {
		t.Fatal(err)
	}
	if tab.ID == 0 {
		t.Fatal("saved tab has no id")
	}
	list, err := store.ListRepeaterTabs()
	if err != nil || len(list) != 1 {
		t.Fatalf("ListRepeaterTabs: %v %+v", err, list)
	}
	if list[0].Notes != "check session cookie rotation" || list[0].Group != "Auth" || list[0].Title != "Login flow" {
		t.Fatalf("notes/group/title not round-tripped: %+v", list[0])
	}
	// update notes only
	tab.Notes = "note v2 — check CSRF too"
	if err := store.SaveRepeaterTab(&tab); err != nil {
		t.Fatal(err)
	}
	store.Close()
	// reopen the project DB and verify persistence
	store2, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store2.Close()
	list2, err := store2.ListRepeaterTabs()
	if err != nil || len(list2) != 1 {
		t.Fatalf("reopened ListRepeaterTabs: %v %+v", err, list2)
	}
	if list2[0].Notes != "note v2 — check CSRF too" {
		t.Fatalf("notes not persisted across reopen: %q", list2[0].Notes)
	}
	if list2[0].Request.Host != "example.test" || list2[0].Request.Path != "/login" || len(list2[0].Request.Headers) != 1 {
		t.Fatalf("request not persisted: %+v", list2[0].Request)
	}
}

func TestRepeaterFlowCanceledJSONShape(t *testing.T) {
	// Ensure the Wails binding JSON exposes canceled=false on normal flows and canceled=true on canceled ones.
	normal := Flow{Status: 200, HasResponse: true}
	b, _ := json.Marshal(normal)
	if !strings.Contains(string(b), `"canceled":false`) {
		t.Fatalf("normal flow JSON missing canceled:false: %s", b)
	}
	canceled := Flow{Canceled: true, Error: "request canceled by user"}
	b2, _ := json.Marshal(canceled)
	if !strings.Contains(string(b2), `"canceled":true`) {
		t.Fatalf("canceled flow JSON missing canceled:true: %s", b2)
	}
}
