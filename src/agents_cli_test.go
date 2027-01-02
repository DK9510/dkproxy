package main

// R79 P78 — server-mode Agents (MCP): the CLI flags that set the global MCP port/bind/autoStart and
// the banner line the headless server prints for them.

import (
	"strconv"
	"strings"
	"testing"
)

func TestParseServerArgsMCPFlags(t *testing.T) {
	cases := []struct {
		name  string
		args  []string
		check func(o ServerModeOptions) bool
	}{
		{"--mcp alone turns it on", []string{"dkproxy", "--server", "--mcp"}, func(o ServerModeOptions) bool {
			return o.MCPGiven && o.MCPOn && !o.MCPOff && o.MCPPort == 0 && o.MCPBind == ""
		}},
		{"--mcp host:port", []string{"dkproxy", "--server", "--mcp", "0.0.0.0:9444"}, func(o ServerModeOptions) bool {
			return o.MCPOn && o.MCPBind == "0.0.0.0" && o.MCPPort == 9444
		}},
		{"--mcp bare port", []string{"dkproxy", "--server", "--mcp", "9445"}, func(o ServerModeOptions) bool {
			return o.MCPOn && o.MCPPort == 9445 && o.MCPBind == ""
		}},
		{"--mcp bare host", []string{"dkproxy", "--server", "--mcp", "127.0.0.1"}, func(o ServerModeOptions) bool {
			return o.MCPOn && o.MCPBind == "127.0.0.1" && o.MCPPort == 0
		}},
		{"--mcp-port and --mcp-bind", []string{"dkproxy", "--server", "--mcp-port", "9446", "--mcp-bind", "127.0.0.1"}, func(o ServerModeOptions) bool {
			return o.MCPGiven && o.MCPPort == 9446 && o.MCPBind == "127.0.0.1" && !o.MCPOn && !o.MCPOff
		}},
		{"--mcp-off", []string{"dkproxy", "--server", "--mcp-off"}, func(o ServerModeOptions) bool {
			return o.MCPGiven && o.MCPOff && !o.MCPOn
		}},
		{"equals form", []string{"dkproxy", "--server", "--mcp-port=9447", "--mcp-off=1"}, func(o ServerModeOptions) bool {
			return o.MCPPort == 9447 && o.MCPOff
		}},
		{"server flags unaffected", []string{"dkproxy", "--server", "127.0.0.1", "--port", "19245", "--mcp-port", "9448"}, func(o ServerModeOptions) bool {
			return o.Enabled && o.Host == "127.0.0.1" && o.Port == 19245 && o.MCPPort == 9448
		}},
	}
	for _, c := range cases {
		got, err := parseServerArgs(c.args)
		if err != nil {
			t.Fatalf("%s: unexpected error %v", c.name, err)
		}
		if !c.check(got) {
			t.Fatalf("%s: %+v", c.name, got)
		}
	}
	for _, args := range [][]string{
		{"dkproxy", "--mcp-port", "abc"},
		{"dkproxy", "--mcp-port"},
		{"dkproxy", "--mcp-port", "70000"},
		{"dkproxy", "--mcp", "70000"},
		{"dkproxy", "--mcp-bind"},
		{"dkproxy", "--mcp", "0.0.0.0:notaport"},
	} {
		if _, err := parseServerArgs(args); err == nil {
			t.Fatalf("expected an error for %v", args)
		}
	}
}

func TestApplyAgentCLISetsGlobalMCPAndStartsServer(t *testing.T) {
	isolateAgentsRegistry(t)
	a := agentTestApp(t)
	port := agentFreePort(t)

	// --mcp host:port: saved to the global registry and the listener comes up on that port.
	line := a.applyAgentCLI(ServerModeOptions{MCPGiven: true, MCPOn: true, MCPPort: port, MCPBind: "127.0.0.1"})
	t.Cleanup(func() { a.StopAgentServer() })
	if !strings.Contains(line, "mcp: http://127.0.0.1:"+strconv.Itoa(port)+"/mcp") {
		t.Fatalf("banner line wrong: %q", line)
	}
	if !strings.Contains(line, "agents.db") {
		t.Fatalf("banner line does not name the global registry: %q", line)
	}
	st := a.GetAgentsState()
	if !st.Running || st.Port != port || st.Bind != "127.0.0.1" {
		t.Fatalf("server state after --mcp: %+v", st)
	}
	reg := agentReg()
	if got := reg.GetAgentMeta("port", ""); got != strconv.Itoa(port) {
		t.Fatalf("global port meta = %q, want %d", got, port)
	}
	if got := reg.GetAgentMeta("bind", ""); got != "127.0.0.1" {
		t.Fatalf("global bind meta = %q", got)
	}
	if !agentAutoStart() {
		t.Fatal("autoStart should be on after --mcp")
	}

	// An invalid bind is reported, not silently ignored.
	if line := a.applyAgentCLI(ServerModeOptions{MCPGiven: true, MCPOn: true, MCPBind: "nonsense.example"}); !strings.Contains(line, "mcp: not started") {
		t.Fatalf("bad bind should be reported: %q", line)
	}

	// --mcp-off: nothing is running and the global auto-start is off.
	off := a.applyAgentCLI(ServerModeOptions{MCPGiven: true, MCPOff: true})
	if !strings.Contains(off, "mcp: off") {
		t.Fatalf("off line wrong: %q", off)
	}
	if a.GetAgentsState().Running {
		t.Fatal("server still running after --mcp-off")
	}
	if agentAutoStart() {
		t.Fatal("autoStart should be off after --mcp-off")
	}

	// No flags and autoStart off: the plain line says so instead of claiming an endpoint.
	if line := a.applyAgentCLI(ServerModeOptions{}); !strings.Contains(line, "mcp: off") {
		t.Fatalf("default line with autoStart off: %q", line)
	}
}

func TestApplyAgentCLIDefaultReportsAutoStartedServer(t *testing.T) {
	isolateAgentsRegistry(t)
	a := agentTestApp(t)
	port := agentFreePort(t)
	if err := a.store.SetAgentMeta("port", strconv.Itoa(port)); err != nil {
		t.Fatal(err)
	}
	if err := a.store.SetAgentMeta("bind", "127.0.0.1"); err != nil {
		t.Fatal(err)
	}
	// The project-open path (same one server mode takes) auto-starts the listener...
	a.startAgentServerOnOpen()
	t.Cleanup(func() { a.StopAgentServer() })
	// ... and with no --mcp flag the banner reports exactly that server.
	line := a.applyAgentCLI(ServerModeOptions{})
	if !strings.Contains(line, "mcp: http://127.0.0.1:"+strconv.Itoa(port)+"/mcp") {
		t.Fatalf("banner line wrong: %q", line)
	}
	if !strings.Contains(line, "no agents yet") && !strings.Contains(line, "agent(s)") {
		t.Fatalf("banner line has no agent count: %q", line)
	}
}
