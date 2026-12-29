package main

// R79 P70 (measurement, not a feature) — how the Dashboard / HTTP-history queries scale with a large
// project. Not run by a plain `go test`; run it explicitly:
//
//	go test . -run '^$' -bench BenchmarkLargeProject -benchtime 3x -v

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func seedFlows(b *testing.B, store *Store, n int) (perInsert time.Duration, bytes int) {
	b.Helper()
	body := strings.Repeat("A", 2048)
	t0 := time.Now()
	for i := 0; i < n; i++ {
		f := &Flow{
			Source: "proxy", Scheme: "https", Host: fmt.Sprintf("api%d.example.test", i%50), Port: 443,
			Method: "GET", Path: fmt.Sprintf("/v1/items/%d?q=%d", i, i), HTTPVersion: "HTTP/1.1",
			Status: 200, Mime: "application/json",
			Request:     Message{Headers: []Header{{Name: "Host", Value: "api.example.test"}}, BodyText: body, BodyLen: len(body)},
			Response:    Message{Headers: []Header{{Name: "Content-Type", Value: "application/json"}}, BodyText: body, BodyLen: len(body)},
			HasResponse: true,
		}
		if err := store.InsertFlow(f); err != nil {
			b.Fatal(err)
		}
		if i == 0 {
			bytes = len(body)
		}
	}
	return time.Since(t0) / time.Duration(n), bytes
}

func BenchmarkLargeProject(b *testing.B) {
	cases := []struct {
		name  string
		flows int
		limit int
		query string
		label string
	}{
		{"5k-history1000", 5000, 1000, "", "HTTP history page (1000 rows, no filter)"},
		{"20k-history1000", 20000, 1000, "", "HTTP history page (1000 rows, no filter)"},
		{"20k-history1000-filter", 20000, 1000, "items/1234", "HTTP history page + text filter (LIKE on url/host/path/body JSON)"},
		{"20k-count-only", 20000, 1, "", "COUNT(*) over the flows table + 1 row (what every poll pays)"},
	}
	for _, c := range cases {
		b.Run(c.name, func(b *testing.B) {
			store, err := OpenStore(b.TempDir())
			if err != nil {
				b.Fatal(err)
			}
			defer store.Close()
			per, bodyBytes := seedFlows(b, store, c.flows)
			b.ReportMetric(float64(per.Microseconds()), "us/insert")
			var total int
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				flows, t, err := store.ListFlowsBySource("proxy", c.limit, 0, c.query)
				if err != nil {
					b.Fatal(err)
				}
				total = t
				if len(flows) == 0 && c.flows > 0 {
					b.Fatalf("no rows returned")
				}
			}
			b.StopTimer()
			// the JSON the UI would receive for the page: rows × (request + response body)
			b.ReportMetric(float64(bodyBytes*2*c.limit)/1024/1024, "pageMB(2KB-body)")
			b.ReportMetric(float64(total), "total-rows")
		})
	}
}
