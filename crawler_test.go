package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func crawlFixture(t *testing.T) (*httptest.Server, *int32) {
	t.Helper()
	var hits int32
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<html><body>
			<a href="/a">A</a>
			<a href="/b">B</a>
			<a href="https://other.example/x">external</a>
			<a href="/style.css">css</a>
			<form action="/submit" method="post"><input name="q"></form>
			<script src="/static/app.js"></script>
		</body></html>`)
	})
	mux.HandleFunc("/a", func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<html><body><a href="/a-deep">deep</a></body></html>`)
	})
	mux.HandleFunc("/b", func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		http.Redirect(w, r, "/c", http.StatusFound)
	})
	mux.HandleFunc("/c", func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<html><body>c</body></html>`)
	})
	mux.HandleFunc("/static/app.js", func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		w.Header().Set("Content-Type", "application/javascript")
		fmt.Fprint(w, `const api = "/api/data"; fetch("/api/users?id=1");`)
	})
	mux.HandleFunc("/api/data", func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"ok":true}`)
	})
	mux.HandleFunc("/api/users", func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `[]`)
	})
	mux.HandleFunc("/a-deep", func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<html><body><a href="/way-too-deep">x</a></body></html>`)
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv, &hits
}

func crawlPaths(res CrawlResult) map[string]CrawlURL {
	m := map[string]CrawlURL{}
	for _, u := range res.URLs {
		m[u.Path] = u
	}
	return m
}

// TestCrawlDepthAndDiscovery is the crawl contract: HTML links, a script's quoted paths, a form
// action and a Location redirect are followed to the requested depth, external hosts and static
// assets are left out, and the depth cap stops the walk.
func TestCrawlDepthAndDiscovery(t *testing.T) {
	srv, _ := crawlFixture(t)
	eng, store, _ := testEngine(t, defaultSettings())
	res := eng.Crawl(context.Background(), CrawlRequest{
		Scheme: "http", Host: "127.0.0.1", Port: originPort(srv.URL), Path: "/", MaxDepth: 2, MaxURLs: 30,
	})
	if res.Error != "" {
		t.Fatalf("crawl error: %s", res.Error)
	}
	paths := crawlPaths(res)
	for _, want := range []string{"/", "/a", "/b", "/c", "/submit", "/static/app.js", "/a-deep", "/api/data", "/api/users?id=1"} {
		if _, ok := paths[want]; !ok {
			t.Errorf("crawl missed %q (got %v)", want, keysOfCrawl(paths))
		}
	}
	if _, ok := paths["/way-too-deep"]; ok {
		t.Errorf("crawl went past MaxDepth=2: /way-too-deep was discovered")
	}
	for got := range paths {
		if got == "/style.css" {
			t.Errorf("a static asset (%s) should not be crawled or listed", got)
		}
	}
	if len(res.URLs) != len(paths) {
		t.Errorf("duplicate paths in result: %d urls vs %d distinct", len(res.URLs), len(paths))
	}
	if !paths["/api/data"].Fetched {
		t.Errorf("/api/data should have been fetched at depth 2")
	}
	if paths["/c"].FoundIn[0] != "redirect" {
		t.Errorf("/c should be recorded as found by a redirect, got %v", paths["/c"].FoundIn)
	}
	for _, u := range res.URLs {
		t.Logf("crawl: %-24s depth=%d fetched=%v kind=%v", u.Path, u.Depth, u.Fetched, u.FoundIn)
	}
	if res.Fetched != 9 {
		t.Errorf("fetched %d urls, want 9 ", res.Fetched)
	}
	// Every fetched URL is a flow with source "crawler".
	flows, err := store.AllFlows()
	if err != nil {
		t.Fatal(err)
	}
	crawlerFlows := 0
	for _, f := range flows {
		if f.Source == "crawler" {
			crawlerFlows++
		}
	}
	if crawlerFlows != res.Fetched {
		t.Errorf("persisted %d crawler flows, want %d", crawlerFlows, res.Fetched)
	}
}

func keysOfCrawl(m map[string]CrawlURL) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

// TestCrawlMaxURLsTruncates proves the URL cap stops the walk and says so.
func TestCrawlMaxURLsTruncates(t *testing.T) {
	srv, _ := crawlFixture(t)
	eng, _, _ := testEngine(t, defaultSettings())
	res := eng.Crawl(context.Background(), CrawlRequest{
		Scheme: "http", Host: "127.0.0.1", Port: originPort(srv.URL), Path: "/", MaxDepth: 2, MaxURLs: 2,
	})
	if res.Fetched != 2 {
		t.Errorf("fetched %d, want exactly the cap of 2", res.Fetched)
	}
	if !res.Truncated {
		t.Errorf("Truncated should be true when the URL cap stopped the crawl")
	}
}

// TestCrawlCancel stops a crawl partway and keeps what it already found.
func TestCrawlCancel(t *testing.T) {
	var hits int32
	mux := http.NewServeMux()
	for _, p := range []string{"/", "/p1", "/p2", "/p3"} {
		path := p
		mux.HandleFunc(path, func(w http.ResponseWriter, r *http.Request) {
			atomic.AddInt32(&hits, 1)
			time.Sleep(60 * time.Millisecond)
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, `<html><a href="/p1">1</a><a href="/p2">2</a><a href="/p3">3</a></html>`)
		})
	}
	srv := httptest.NewServer(mux)
	defer srv.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		for atomic.LoadInt32(&hits) < 1 {
			time.Sleep(10 * time.Millisecond)
		}
		time.Sleep(30 * time.Millisecond)
		cancel()
	}()
	res := eng.Crawl(ctx, CrawlRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(srv.URL), Path: "/", MaxDepth: 3, MaxURLs: 50})
	if !res.Canceled {
		t.Fatalf("Canceled should be true")
	}
	if res.Fetched >= 4 {
		t.Errorf("a canceled crawl should not have finished the whole queue (fetched %d)", res.Fetched)
	}
	if len(res.URLs) == 0 {
		t.Errorf("a canceled crawl should still report what it discovered")
	}
}

// TestCrawlCrossHostOffByDefault: an external link is not crawled unless CrossHost is set.
func TestCrawlCrossHostOffByDefault(t *testing.T) {
	srv, _ := crawlFixture(t)
	eng, _, _ := testEngine(t, defaultSettings())
	res := eng.Crawl(context.Background(), CrawlRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(srv.URL), Path: "/", MaxDepth: 1, MaxURLs: 10})
	for _, u := range res.URLs {
		if u.URL != "" && u.Path != "" && jsonHasOtherHost(u) {
			t.Errorf("cross-host URL leaked into a same-host crawl: %s", u.URL)
		}
	}
}

func jsonHasOtherHost(u CrawlURL) bool {
	return len(u.URL) > 0 && !containsSub(u.URL, "127.0.0.1")
}

func containsSub(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}
