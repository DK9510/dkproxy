package main

import (
	"runtime"
	"testing"
)

func TestMemoryUsageMB(t *testing.T) {
	app, total := memoryUsageMB()
	if app <= 0 {
		t.Fatalf("app memory should be > 0 MB, got %d", app)
	}
	if app > 1024*1024 {
		t.Fatalf("app memory implausibly large: %d MB", app)
	}
	if runtime.GOOS == "windows" || runtime.GOOS == "linux" {
		if total <= 0 {
			t.Fatalf("total memory should be > 0 MB on %s, got %d", runtime.GOOS, total)
		}
	}
	if total > 0 && app > total {
		t.Fatalf("app memory %d MB exceeds total %d MB", app, total)
	}
}
