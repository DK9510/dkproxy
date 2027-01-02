package main

import (
	"strings"
	"testing"
)

func TestParseServerArgs(t *testing.T) {
	cases := []struct {
		name string
		args []string
		want ServerModeOptions
		url  string
	}{
		{"no flags", []string{"dkproxy"}, ServerModeOptions{Enabled: false, Host: "127.0.0.1", Port: defaultServerPort}, "http://127.0.0.1:19521/?startup=1"},
		{"server + port", []string{"dkproxy", "--server", "0.0.0.0", "--port", "19521"}, ServerModeOptions{Enabled: true, Host: "0.0.0.0", Port: 19521}, "http://127.0.0.1:19521/?startup=1"},
		{"equals forms", []string{"dkproxy", "--server=0.0.0.0", "--port=20000"}, ServerModeOptions{Enabled: true, Host: "0.0.0.0", Port: 20000}, "http://127.0.0.1:20000/?startup=1"},
		{"bare server keeps loopback and default port", []string{"dkproxy", "--server"}, ServerModeOptions{Enabled: true, Host: "127.0.0.1", Port: defaultServerPort}, "http://127.0.0.1:19521/?startup=1"},
		{"port before server", []string{"dkproxy", "-p", "8081", "--headless"}, ServerModeOptions{Enabled: true, Host: "127.0.0.1", Port: 8081}, "http://127.0.0.1:8081/?startup=1"},
		{"listen form", []string{"dkproxy", "--listen", "0.0.0.0:19521"}, ServerModeOptions{Enabled: true, Host: "0.0.0.0", Port: 19521}, "http://127.0.0.1:19521/?startup=1"},
		{"listen ipv6", []string{"dkproxy", "--listen", "[::]:19530"}, ServerModeOptions{Enabled: true, Host: "::", Port: 19530}, "http://127.0.0.1:19530/?startup=1"},
		{"host flag with server", []string{"dkproxy", "--server", "--host", "10.0.0.5", "--port", "19522"}, ServerModeOptions{Enabled: true, Host: "10.0.0.5", Port: 19522}, "http://10.0.0.5:19522/?startup=1"},
		{"unrelated flags ignored", []string{"dkproxy", "proj.dk", "--version"}, ServerModeOptions{Enabled: false, Host: "127.0.0.1", Port: defaultServerPort}, "http://127.0.0.1:19521/?startup=1"},
	}
	for _, c := range cases {
		got, err := parseServerArgs(c.args)
		if err != nil {
			t.Fatalf("%s: unexpected error %v", c.name, err)
		}
		if got != c.want {
			t.Fatalf("%s: got %+v want %+v", c.name, got, c.want)
		}
		if got.URL() != c.url {
			t.Fatalf("%s: URL %q want %q", c.name, got.URL(), c.url)
		}
	}
}

func TestParseServerArgsRejectsBadPort(t *testing.T) {
	for _, args := range [][]string{
		{"dkproxy", "--port", "abc"},
		{"dkproxy", "--server", "0.0.0.0", "--port", "70000"},
		{"dkproxy", "--port", "0"},
		{"dkproxy", "--port"},
		{"dkproxy", "--listen", "0.0.0.0:notaport"},
		{"dkproxy", "--listen", "0.0.0.0"},
	} {
		if _, err := parseServerArgs(args); err == nil {
			t.Fatalf("expected an error for %v", args)
		}
	}
}

func TestServerModeExposed(t *testing.T) {
	// 0.0.0.0 / :: are reachable from the network and the banner must warn; loopback is not.
	for host, want := range map[string]bool{"0.0.0.0": true, "::": true, "10.0.0.5": true, "127.0.0.1": false, "localhost": false, "::1": false, "": false} {
		if got := (ServerModeOptions{Host: host, Port: 19521}).Exposed(); got != want {
			t.Fatalf("Exposed(%q) = %v want %v", host, got, want)
		}
	}
}

// In `--server` the Chromium-host build must not claim to have OS dialogs, or the UI shows
// Browse… buttons whose click fails with "file dialogs not available in server mode".
func TestNativeDialogsOffInServerMode(t *testing.T) {
	prev := serverModeActive
	defer func() { serverModeActive = prev }()
	a := &App{}
	a.wailsApp = nil
	if a.NativeDialogs() {
		t.Fatal("NativeDialogs must be false without a Wails app")
	}
	serverModeActive = true
	if a.NativeDialogs() {
		t.Fatal("NativeDialogs must be false while --server is active")
	}
	serverModeActive = false
	// chromiumHost is true only in the Chromium-host build; in the plain server harness it is false.
	if a.NativeDialogs() != chromiumHost {
		t.Fatalf("NativeDialogs = %v, want %v (chromiumHost)", a.NativeDialogs(), chromiumHost)
	}
}

// R79 P75: `--help` / `-h` prints the flag list and exits; every documented flag must be one the
// binary really accepts, and a plain server command line must not trigger it.
func TestHelpFlag(t *testing.T) {
	for _, args := range [][]string{
		{"dkproxy", "--help"},
		{"dkproxy", "-h"},
		{"dkproxy", "--usage"},
		{"dkproxy", "--server", "--help"},
	} {
		if !handleHelpFlag(args) {
			t.Fatalf("handleHelpFlag(%v) = false, want true", args)
		}
	}
	if handleHelpFlag([]string{"dkproxy", "--server", "0.0.0.0", "--port", "19521"}) {
		t.Fatal("handleHelpFlag fired on a server command line without a help flag")
	}
	if handleHelpFlag([]string{"dkproxy"}) {
		t.Fatal("handleHelpFlag fired with no arguments")
	}
	for _, want := range []string{"--server", "--port", "--listen", "--host", "--headless", "--version", "--browser", "--untrust-ca", "--open", "--mcp", "--mcp-port", "--mcp-bind", "--mcp-off", "agents.db", "19521"} {
		if !strings.Contains(serverUsage, want) {
			t.Fatalf("usage text does not mention %s", want)
		}
	}
}
