package main

// R79 P78 — server mode carries the same global Agents (MCP) setup as the installed app.
//
// The Agents registry (agents, bearer tokens, MCP port/bind, auto-start) is one file per install
// (<config dir>/dkproxy/agents.db — see agents_global.go) and the MCP listener starts with the
// project in BOTH launch modes: the headless `--server` build runs the very same App.boot() ->
// openProjectOpts() -> startAgentServerOnOpen() path. What server mode was missing is the pieces a
// terminal operator needs: `--mcp*` flags to set the global port/bind and switch the listener on or
// off without a browser, and a banner line naming the endpoint the agents connect to.

import (
	"fmt"
	"strconv"
	"strings"
)

// applyAgentCLI applies the --mcp* flags to the global Agents registry, then starts or stops this
// process's MCP listener, and returns the one banner line serveHeadless prints (and server.log
// keeps). Without any --mcp flag it reports whatever the global registry decided — the same
// auto-start the desktop build uses.
func (a *App) applyAgentCLI(opts ServerModeOptions) string {
	reg := agentReg()
	if opts.MCPGiven {
		if opts.MCPOff {
			_ = reg.SetAgentMeta(agentMetaAutoStart, "0")
			a.StopAgentServer()
			return "mcp: off (--mcp-off — saved in the global Agents settings)"
		}
		if opts.MCPOn {
			_ = reg.SetAgentMeta(agentMetaAutoStart, "1")
		}
		if opts.MCPPort > 0 {
			_ = reg.SetAgentMeta("port", strconv.Itoa(opts.MCPPort))
		}
		if b := strings.TrimSpace(opts.MCPBind); b != "" {
			bind, err := normalizeAgentBind(b)
			if err != nil {
				return "mcp: not started — " + err.Error()
			}
			_ = reg.SetAgentMeta("bind", bind)
		}
		// A new port/bind only takes effect on a fresh listener.
		a.StopAgentServer()
		if st := a.StartAgentServer(0, ""); st.Error != "" {
			return "mcp: not started — " + st.Error
		}
		return agentMCPBanner(a.GetAgentsState(), "saved globally")
	}
	st := a.GetAgentsState()
	if st.Running {
		return agentMCPBanner(st, "")
	}
	if st.Error != "" {
		return "mcp: not started — " + st.Error
	}
	return "mcp: off (Agents autoStart is off — turn it on in the Agents tab or with --mcp)"
}

// agentMCPBanner is the single line that tells an operator (and the server.log reader) where the
// MCP endpoint is, how many agents can use it and which registry file holds them.
func agentMCPBanner(st AgentsState, note string) string {
	host := st.Addr
	if st.Bind == "0.0.0.0" && len(st.LANAddrs) > 0 {
		host = st.LANAddrs[0]
	}
	line := fmt.Sprintf("mcp: http://%s/mcp", host)
	parts := []string{}
	if n := len(st.Agents); n > 0 {
		parts = append(parts, fmt.Sprintf("%d agent(s)", n))
	} else {
		parts = append(parts, "no agents yet — create one in the Agents tab")
	}
	if st.RegistryPath != "" {
		parts = append(parts, "registry "+st.RegistryPath)
	}
	if note != "" {
		parts = append(parts, note)
	}
	return line + " (" + strings.Join(parts, ", ") + ")"
}
