package main

import (
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
)

// R79 P13 — Burp's resource pool panel is editable while an attack is running. A run therefore
// reads its concurrency, its request delays and its throttle list from this live state on every
// request (and the worker count follows the live concurrency), instead of only from the options the
// attack was started with. `App.AdjustIntruderPool(runKey, …)` writes to it from the results window.

// intruderLivePool is the atomic, per-run copy of the pool settings a running attack reads.
type intruderLivePool struct {
	conc        atomic.Int64 // workers allowed to run requests right now (1..64)
	delayMs     atomic.Int64
	randomMs    atomic.Int64
	incrementMs atomic.Int64 // "Increase delay in increments of" — the back-off step for throttled codes
	mu          sync.Mutex
	codes       map[int]bool
}

func newIntruderLivePool(concurrency, delayMs, randomMs, incrementMs int, throttleCodes string) *intruderLivePool {
	l := &intruderLivePool{codes: map[int]bool{}}
	l.conc.Store(int64(clampIntruderConcurrency(concurrency)))
	l.delayMs.Store(int64(maxInt(delayMs, 0)))
	l.randomMs.Store(int64(maxInt(randomMs, 0)))
	if incrementMs <= 0 {
		incrementMs = 1000
	}
	l.incrementMs.Store(int64(incrementMs))
	l.setThrottleCodes(throttleCodes)
	return l
}

func clampIntruderConcurrency(n int) int {
	if n <= 0 {
		return 8
	}
	if n > 64 {
		return 64
	}
	return n
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// setThrottleCodes replaces the throttled status-code list (CSV, e.g. "429,503").
func (l *intruderLivePool) setThrottleCodes(csv string) {
	codes := map[int]bool{}
	for _, part := range strings.Split(csv, ",") {
		if n, err := strconv.Atoi(strings.TrimSpace(part)); err == nil && n > 0 {
			codes[n] = true
		}
	}
	l.mu.Lock()
	l.codes = codes
	l.mu.Unlock()
}

// throttled reports whether a status code is on the live throttle list.
func (l *intruderLivePool) throttled(status int) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.codes[status]
}

// joinThrottleCodes renders a status-code set back to the CSV form the live pool stores.
func joinThrottleCodes(codes map[int]bool) string {
	if len(codes) == 0 {
		return ""
	}
	keys := make([]int, 0, len(codes))
	for k := range codes {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, strconv.Itoa(k))
	}
	return strings.Join(parts, ",")
}

// apply copies a live-pool update into the atomics.
func (l *intruderLivePool) apply(o IntruderLivePool) {
	if o.Concurrency > 0 {
		l.conc.Store(int64(clampIntruderConcurrency(o.Concurrency)))
	}
	if o.DelayMs >= 0 {
		l.delayMs.Store(int64(o.DelayMs))
	}
	if o.RandomDelayMs >= 0 {
		l.randomMs.Store(int64(o.RandomDelayMs))
	}
	if o.DelayIncrementMs > 0 {
		l.incrementMs.Store(int64(o.DelayIncrementMs))
	}
	l.setThrottleCodes(o.ThrottleCodes)
}

// registerIntruderLive stores the live pool for a run key so the UI can adjust it mid-run.
func (p *ProxyEngine) registerIntruderLive(runKey string, live *intruderLivePool) {
	if runKey == "" || live == nil {
		return
	}
	p.intruderLiveMu.Lock()
	if p.intruderLive == nil {
		p.intruderLive = map[string]*intruderLivePool{}
	}
	p.intruderLive[runKey] = live
	p.intruderLiveMu.Unlock()
}

func (p *ProxyEngine) unregisterIntruderLive(runKey string) {
	if runKey == "" {
		return
	}
	p.intruderLiveMu.Lock()
	delete(p.intruderLive, runKey)
	p.intruderLiveMu.Unlock()
}

// AdjustIntruderPool applies live resource-pool edits (concurrency, delays, throttle codes) to a
// running attack. It reports false when no attack is running under that key.
func (p *ProxyEngine) AdjustIntruderPool(runKey string, live IntruderLivePool) bool {
	p.intruderLiveMu.Lock()
	l := p.intruderLive[runKey]
	p.intruderLiveMu.Unlock()
	if l == nil {
		return false
	}
	l.apply(live)
	return true
}

// urlEncodeChars percent-encodes only the characters listed in chars (Burp's "URL-encode these
// characters" payload encoding setting) and leaves everything else in the payload as written.
func urlEncodeChars(v, chars string) string {
	if chars == "" || v == "" {
		return v
	}
	set := map[rune]bool{}
	for _, r := range chars {
		set[r] = true
	}
	var b strings.Builder
	b.Grow(len(v) + 8)
	for _, r := range v {
		if !set[r] {
			b.WriteRune(r)
			continue
		}
		for _, c := range []byte(string(r)) {
			const hex = "0123456789ABCDEF"
			b.WriteByte('%')
			b.WriteByte(hex[c>>4])
			b.WriteByte(hex[c&0x0f])
		}
	}
	return b.String()
}
