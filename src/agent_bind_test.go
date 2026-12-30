package main

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// lanBindEnv opts in to the wildcard (0.0.0.0) legs of TestAgentServerBindOptions.
//
// On Windows, binding a non-loopback address makes the firewall ask the user to allow the
// executable. A `go test` binary lives in a fresh %TEMP%\go-build*\b001 directory per run, so
// an unconditional wildcard bind asked once per test run about a path that no longer exists by
// the time the dialog is read — and left a dead rule behind on every allow. Loopback assertions
// cover the listener logic without touching the firewall, so the wildcard legs are opt-in:
//
//	DKPROXY_LAN_BIND=1 go test ./... -run TestAgentServerBindOptions
const lanBindEnv = "DKPROXY_LAN_BIND"

// TestAgentServerBindOptions covers the MCP server listen-host option: default loopback,
// explicit loopback, 0.0.0.0 (whole network), saved-bind reuse, invalid values and reachability.
func TestAgentServerBindOptions(t *testing.T) {
	a := agentTestApp(t)
	defer a.StopAgentServer()

	if st := a.GetAgentsState(); st.Bind != "127.0.0.1" {
		t.Fatalf("default bind should be loopback, got %q", st.Bind)
	}
	if bad := a.StartAgentServer(agentFreePort(t), "8.8.8.8"); bad.Error == "" || !strings.Contains(bad.Error, "invalid bind host") {
		t.Fatalf("invalid bind host should be refused, got %+v", bad)
	}
	if bad := a.StartAgentServer(agentFreePort(t), "0.0.0.0; rm -rf"); bad.Error == "" {
		t.Fatalf("garbage bind host should be refused, got %+v", bad)
	}

	// explicit loopback aliases
	port := agentFreePort(t)
	st := a.StartAgentServer(port, "localhost")
	if st.Error != "" || !st.Running || st.Bind != "127.0.0.1" || st.Addr != fmt.Sprintf("127.0.0.1:%d", port) {
		t.Fatalf("localhost bind wrong: %+v", st)
	}
	if len(st.LANAddrs) != 0 {
		t.Fatalf("loopback bind should not advertise LAN addresses: %+v", st.LANAddrs)
	}
	client := &http.Client{Timeout: 2 * time.Second}
	// GET /mcp is 405 by design (POST JSON-RPC only) — reaching it proves the listener is up.
	if resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/mcp", port)); err != nil {
		t.Fatalf("loopback listener unreachable: %v", err)
	} else {
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusMethodNotAllowed {
			t.Fatalf("GET /mcp status = %d", resp.StatusCode)
		}
	}
	a.StopAgentServer()

	// saved bind is reused by an explicit loopback restart with an empty bindHost
	port4 := agentFreePort(t)
	if st = a.StartAgentServer(port4, ""); st.Error != "" || !st.Running || st.Bind != "127.0.0.1" {
		t.Fatalf("empty bindHost should reuse saved loopback bind: %+v", st)
	}
	a.StopAgentServer()

	if os.Getenv(lanBindEnv) != "1" {
		t.Logf("skipped 0.0.0.0 legs (set %s=1 to run them; they trigger a Windows Firewall prompt)", lanBindEnv)
		return
	}

	// all interfaces: reachable on loopback and (when the host has a LAN IPv4) on that address too
	port2 := agentFreePort(t)
	st = a.StartAgentServer(port2, "0.0.0.0")
	if st.Error != "" || !st.Running || st.Bind != "0.0.0.0" || !strings.HasPrefix(st.Addr, "0.0.0.0:") {
		t.Fatalf("0.0.0.0 bind wrong: %+v", st)
	}
	if resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/mcp", port2)); err != nil {
		t.Fatalf("0.0.0.0 listener unreachable on loopback: %v", err)
	} else {
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusMethodNotAllowed {
			t.Fatalf("GET /mcp (all interfaces) status = %d", resp.StatusCode)
		}
	}
	for _, la := range st.LANAddrs {
		if strings.HasPrefix(la, "127.") {
			t.Fatalf("LAN address list must not contain loopback: %v", st.LANAddrs)
		}
		if resp, err := client.Get("http://" + la + "/mcp"); err != nil {
			t.Fatalf("0.0.0.0 listener unreachable on LAN address %s: %v", la, err)
		} else {
			_, _ = io.Copy(io.Discard, resp.Body)
			_ = resp.Body.Close()
		}
	}
	t.Logf("bind=0.0.0.0 addr=%s lanAddrs=%v", st.Addr, st.LANAddrs)

	// bind is persisted: after stop the saved bind is 0.0.0.0, and an empty bindHost reuses it
	a.StopAgentServer()
	if snap := a.GetAgentsState(); snap.Bind != "0.0.0.0" || snap.Running {
		t.Fatalf("saved bind after stop wrong: %+v", snap)
	}
	st = a.StartAgentServer(port2, "")
	if st.Error != "" || !st.Running || st.Bind != "0.0.0.0" {
		t.Fatalf("empty bindHost should reuse saved 0.0.0.0: %+v", st)
	}
	a.StopAgentServer()

	// switching back to loopback persists that choice
	port3 := agentFreePort(t)
	if st = a.StartAgentServer(port3, "127.0.0.1"); st.Error != "" || st.Bind != "127.0.0.1" {
		t.Fatalf("switch back to loopback wrong: %+v", st)
	}
	a.StopAgentServer()
	if snap := a.GetAgentsState(); snap.Bind != "127.0.0.1" {
		t.Fatalf("bind should be loopback after switching back: %q", snap.Bind)
	}
}
