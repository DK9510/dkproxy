package main

import "fmt"

// R79 P75: `--help` / `-h`. Before this the flag fell through parseServerArgs (unknown flags are
// ignored) and the binary tried to start a window or, headless, a server on whatever default port
// it picked — on a Mac mini that surfaced as `failed to listen on localhost:8080`. Usage text has
// to describe every flag the binary really accepts; keep it in step with parseServerArgs
// (--server/--headless/--serve, --host, --port, --listen), version.go (--version),
// browser_payload.go (--browser), browser_ca.go (--untrust-ca) and bundle.go (--open).
const serverUsage = `dkproxy — desktop interception workbench (headless server build)

usage:
  dkproxy [--server [host]] [--port N]     run headless and serve the UI over HTTP
  dkproxy --listen host:port               one-flag form (e.g. --listen 0.0.0.0:9090)
  dkproxy --headless | --serve             aliases of --server (binds 127.0.0.1)
  dkproxy --open <file.dk> | <file.dk>     open a project bundle
  dkproxy --version                        print the version and exit
  dkproxy --browser                        print which browser "Open browser" launches, exit
  dkproxy --untrust-ca                     remove the dkproxy CA from Chrome's policy, exit
  dkproxy --help | -h                      this text

server mode:
  --server [host]   bind address for the UI; default 127.0.0.1, use 0.0.0.0 to expose it on the LAN
  --port N          TCP port, 1-65535 (default 19521)
  --listen h:p      --server + --port in one flag
  --host addr       bind address without turning server mode on

examples:
  dkproxy --server 127.0.0.1 --port 19245      only this machine: http://127.0.0.1:19245/?startup=1
  dkproxy --server 0.0.0.0 --port 9090         reachable from the network at http://<host>:9090/?startup=1

The headless build carries no window: point a browser at the printed URL and the workbench runs from
there. There is no authentication in server mode — bind 127.0.0.1 or put a reverse proxy in front of
an exposed port.
`

// handleHelpFlag prints the usage text and reports whether a help flag was present.
func handleHelpFlag(args []string) bool {
	for _, a := range args[1:] {
		switch a {
		case "--help", "-help", "-h", "--usage":
			fmt.Print(serverUsage)
			return true
		}
	}
	return false
}
