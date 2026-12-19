package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestFetchCrawlPathPersistsCrawlerFlow(t *testing.T) {
	var seen []string
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.URL.RequestURI())
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"path":%q}`, r.URL.RequestURI())
	}))
	defer origin.Close()
	eng, store, _ := testEngine(t, defaultSettings())
	u, _ := url.Parse(origin.URL)
	req := RepeaterRequest{Scheme: "http", Host: u.Hostname(), Port: originPort(origin.URL), Method: "GET", Path: "/api/items?limit=2"}
	flow, err := eng.FetchCrawl(req)
	if err != nil {
		t.Fatal(err)
	}
	if flow.Source != "crawler" || flow.Status != 200 || flow.Path != "/api/items?limit=2" || !flow.HasResponse {
		t.Fatalf("crawler flow wrong: %+v", flow)
	}
	if len(seen) != 1 || seen[0] != "/api/items?limit=2" {
		t.Fatalf("origin saw %v", seen)
	}
	if _, total, _ := store.ListFlows(10, 0, ""); total != 1 {
		t.Fatalf("crawler flow not persisted, total=%d", total)
	}
	flows, total, err := store.ListFlowsBySource("crawler", 10, 0, "")
	if err != nil || total != 1 || len(flows) != 1 || flows[0].Source != "crawler" || flows[0].Path != "/api/items?limit=2" {
		t.Fatalf("ListFlowsBySource(crawler) wrong: total=%d flows=%+v err=%v", total, flows, err)
	}
	if _, err := eng.FetchCrawl(RepeaterRequest{Scheme: "http", Host: ""}); err == nil {
		t.Fatal("host-less crawl fetch should error")
	}
}
