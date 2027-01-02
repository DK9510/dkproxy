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
  dkproxy --mcp [host:port]                start the Agents (MCP) server and save port/bind globally
  dkproxy --mcp-port N --mcp-bind addr     global MCP port / bind (127.0.0.1 or 0.0.0.0)
  dkproxy --mcp-off                        turn the Agents (MCP) server off (saved globally)
  dkproxy --version                        print the version and exit
  dkproxy --browser                        print which browser "Open browser" launches, exit
  dkproxy --untrust-ca                     remove the dkproxy CA from Chrome's policy, exit
  dkproxy --help | -h                      this text

server mode:
  --server [host]   bind address for the UI; default 127.0.0.1, use 0.0.0.0 to expose it on the LAN
  --port N          TCP port, 1-65535 (default 19521)
  --listen h:p      --server + --port in one flag
  --host addr       bind address without turning server mode on

agents (mcp) server — same in desktop and server mode:
  Agents, their bearer tokens and the MCP port are ONE registry for the whole install
  (<config dir>/dkproxy/agents.db: %APPDATA%\dkproxy\agents.db on Windows,
  "~/Library/Application Support/dkproxy/agents.db" on macOS, ~/.config/dkproxy/agents.db on Linux).
  The server starts by itself when a project opens; the same endpoint (printed in the banner below)
  answers for whichever project is open, so one agent config works in every project.
  --mcp [host:port]   start it now and save the global port/bind (host:port, port, or host)
  --mcp-port N        global MCP port (default 9333)
  --mcp-bind addr     127.0.0.1 (this machine) or 0.0.0.0 (whole network — tokens still required)
  --mcp-off           do not start the MCP server (saved in the global Agents settings)

examples:
  dkproxy --server 127.0.0.1 --port 19245      only this machine: http://127.0.0.1:19245/?startup=1
  dkproxy --server 0.0.0.0 --port 9090         reachable from the network at http://<host>:9090/?startup=1
  dkproxy --server 127.0.0.1 --port 19245 --mcp 0.0.0.0:9333   headless + MCP for the LAN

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
