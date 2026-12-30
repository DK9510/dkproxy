package main

import "testing"

// TestOpenExternalURLValidation checks the "Open response in browser" context-menu binding only
// accepts http/https URLs with a host and never launches a browser for anything else.
func TestOpenExternalURLValidation(t *testing.T) {
	a := &App{}
	for _, bad := range []string{"", "   ", "ftp://example.test/x", "javascript:alert(1)", "not a url", "file:///etc/passwd", "http://", "//example.test/no-scheme"} {
		if err := a.OpenExternalURL(bad); err == nil {
			t.Fatalf("expected error for %q", bad)
		}
	}
}
