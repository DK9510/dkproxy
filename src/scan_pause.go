package main

// R78 C3 — pause / resume for a running active scan.
//
// An active scan runs as one long call (App.RunActiveScanWithKey) under a runKey, and its probes
// are all issued through one closure in activeChecksGate. A scanGate registered on the engine
// under that runKey sits in front of the closure: while it is paused, every probe waits there
// (ctx-aware, so Cancel still wins) and the request counter does not advance. Nothing else in the
// scan changes: collected issues, the sent count and the run row are the same objects whether the
// run paused or not.

import (
	"context"
	"sync"
)

type scanGate struct {
	mu     sync.Mutex
	paused bool
	ch     chan struct{} // closed when resumed
}

// pause blocks further probes. It reports false when the gate was already paused.
func (g *scanGate) pause() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.paused {
		return false
	}
	g.paused = true
	g.ch = make(chan struct{})
	return true
}

// resume releases waiting probes. It reports false when the gate was not paused.
func (g *scanGate) resume() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.paused {
		return false
	}
	g.paused = false
	close(g.ch)
	g.ch = nil
	return true
}

func (g *scanGate) pausedNow() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.paused
}

// wait returns when the gate is not paused, or with the context error if the run is canceled while
// waiting — a paused scan can always still be canceled.
func (g *scanGate) wait(ctx context.Context) error {
	if g == nil {
		return nil
	}
	for {
		g.mu.Lock()
		if !g.paused {
			g.mu.Unlock()
			return nil
		}
		ch := g.ch
		g.mu.Unlock()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ch:
		}
	}
}

// scanGateFor returns the gate registered for runKey, or nil.
func (p *ProxyEngine) scanGateFor(runKey string) *scanGate {
	if runKey == "" {
		return nil
	}
	p.scanGateMu.Lock()
	defer p.scanGateMu.Unlock()
	return p.scanGates[runKey]
}

// registerScanGate creates and registers a gate for runKey. The caller removes it when the scan
// returns.
func (p *ProxyEngine) registerScanGate(runKey string) *scanGate {
	if runKey == "" {
		return nil
	}
	g := &scanGate{}
	p.scanGateMu.Lock()
	if p.scanGates == nil {
		p.scanGates = map[string]*scanGate{}
	}
	p.scanGates[runKey] = g
	p.scanGateMu.Unlock()
	return g
}

func (p *ProxyEngine) unregisterScanGate(runKey string) {
	if runKey == "" {
		return
	}
	p.scanGateMu.Lock()
	if g, ok := p.scanGates[runKey]; ok {
		g.resume() // never leave a waiter parked
		delete(p.scanGates, runKey)
	}
	p.scanGateMu.Unlock()
}

// ScanPause pauses a running active scan. False when no run is registered under runKey or the run
// is already paused.
func (p *ProxyEngine) ScanPause(runKey string) bool {
	if g := p.scanGateFor(runKey); g != nil {
		return g.pause()
	}
	return false
}

// ScanResume resumes a paused active scan. False when no run is registered under runKey or the run
// is not paused.
func (p *ProxyEngine) ScanResume(runKey string) bool {
	if g := p.scanGateFor(runKey); g != nil {
		return g.resume()
	}
	return false
}

// ScanPaused reports whether the run registered under runKey is paused (false for an unknown run).
func (p *ProxyEngine) ScanPaused(runKey string) bool {
	if g := p.scanGateFor(runKey); g != nil {
		return g.pausedNow()
	}
	return false
}

// resumeAllScanGates releases every paused run — called from ProxyEngine.Stop so a paused scan
// cannot outlive the engine.
func (p *ProxyEngine) resumeAllScanGates() {
	p.scanGateMu.Lock()
	defer p.scanGateMu.Unlock()
	for _, g := range p.scanGates {
		g.resume()
	}
}
