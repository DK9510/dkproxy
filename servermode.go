package main

import (
	"fmt"
	"strconv"
	"strings"
)

// R79 P26: headless server mode. `dkproxy --server 0.0.0.0 --port 19521` runs the whole
// workbench without a window: Wails' server build serves the embedded UI over plain HTTP and the
// browser drives the very same backend (bindings, proxy engine, store). The project chooser
// ("Temporary project in memory / New project on disk / Open existing project") is the UI's own
// startup dialog, so `?startup=1` is the URL the server hands out — nothing about starting work
// has to happen on the desktop.
//
// Only builds made with `-tags server` (which includes the Windows shipping build:
// `server,chromiumhost,production`) contain the HTTP platform app; see supportsServerMode.

// serverModeActive is true for the lifetime of a `--server` process: OS file dialogs and the
// Chromium app window do not exist there, even though the binary is the Chromium-host build.
var serverModeActive bool

// defaultServerPort is the port used when `--server` is given without `--port`.
const defaultServerPort = 19521

// ServerModeOptions is the parsed command line for headless mode.
type ServerModeOptions struct {
	Enabled bool
	Host    string // bind address: 127.0.0.1 (default), 0.0.0.0, ::, a LAN address
	Port    int
}

// URL is the address a browser opens: the loopback form is used when the server binds 0.0.0.0
// (or ::) because a wildcard address is not a destination.
func (o ServerModeOptions) URL() string {
	host := o.Host
	switch host {
	case "", "0.0.0.0", "::", "[::]":
		host = "127.0.0.1"
	}
	if strings.Contains(host, ":") && !strings.HasPrefix(host, "[") {
		host = "[" + host + "]"
	}
	return fmt.Sprintf("http://%s:%d/?startup=1", host, o.Port)
}

// Exposed reports whether the bind address can be reached from another machine.
func (o ServerModeOptions) Exposed() bool {
	switch o.Host {
	case "", "127.0.0.1", "localhost", "::1", "[::1]":
		return false
	}
	return true
}

// parseServerArgs reads `--server [addr]` and `--port N` (also `--host`, `--listen host:port`,
// `=`-forms and single-dash forms). `--server` with no address binds 127.0.0.1.
func parseServerArgs(args []string) (ServerModeOptions, error) {
	opts := ServerModeOptions{Host: "127.0.0.1", Port: defaultServerPort}
	value := func(i *int, prefixed string) string {
		if prefixed != "" {
			return prefixed
		}
		if *i+1 < len(args) && !strings.HasPrefix(args[*i+1], "-") {
			*i++
			return args[*i]
		}
		return ""
	}
	for i := 1; i < len(args); i++ {
		a := args[i]
		name, val := a, ""
		if eq := strings.IndexByte(a, '='); eq > 0 {
			name, val = a[:eq], a[eq+1:]
		}
		switch name {
		case "--server", "-server", "--headless", "--serve":
			opts.Enabled = true
			if v := value(&i, val); v != "" {
				opts.Host = v
			}
		case "--host", "-host":
			v := value(&i, val)
			if v == "" {
				return opts, fmt.Errorf("--host needs an address")
			}
			opts.Host = v
		case "--port", "-port", "-p":
			v := value(&i, val)
			if v == "" {
				return opts, fmt.Errorf("--port needs a number")
			}
			n, err := strconv.Atoi(v)
			if err != nil || n < 1 || n > 65535 {
				return opts, fmt.Errorf("--port %q is not a port number (1-65535)", v)
			}
			opts.Port = n
		case "--listen", "-listen":
			v := value(&i, val)
			if v == "" {
				return opts, fmt.Errorf("--listen needs host:port")
			}
			host, port, err := splitListenAddr(v)
			if err != nil {
				return opts, err
			}
			opts.Enabled = true
			opts.Host = host
			opts.Port = port
		}
	}
	return opts, nil
}

// splitListenAddr splits "0.0.0.0:19521", ":19521" or "[::]:19521" into host and port.
func splitListenAddr(s string) (string, int, error) {
	host, portStr := "", s
	if i := strings.LastIndexByte(s, ':'); i >= 0 {
		host, portStr = s[:i], s[i+1:]
	}
	host = strings.Trim(host, "[]")
	if host == "" {
		host = "127.0.0.1"
	}
	n, err := strconv.Atoi(portStr)
	if err != nil || n < 1 || n > 65535 {
		return "", 0, fmt.Errorf("--listen %q: %q is not a port number (1-65535)", s, portStr)
	}
	return host, n, nil
}
