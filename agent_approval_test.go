package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

// agentPostRaw is agentPost without t.Fatalf so it can be used from goroutines.
func agentPostRaw(addr, token string, body any) (map[string]any, error) {
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest(http.MethodPost, "http://"+addr+"/mcp", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return out, nil
}

func agentResultText(out map[string]any) (string, bool) {
	res, _ := out["result"].(map[string]any)
	content, _ := res["content"].([]any)
	text := ""
	if len(content) > 0 {
		text, _ = content[0].(map[string]any)["text"].(string)
	}
	isErr, _ := res["isError"].(bool)
	return text, isErr
}

func TestAgentApprovalWorkflow(t *testing.T) {
	a := agentTestApp(t)
	st := a.CreateAgent("approval-agent")
	token := st.NewToken
	id := st.Agents[0].ID
	if st.Agents[0].Approval {
		t.Fatalf("approval should default off: %+v", st.Agents[0])
	}
	port := agentFreePort(t)
	st = a.StartAgentServer(port, "")
	if st.Error != "" || !st.Running {
		t.Fatalf("agent server not running: %+v", st)
	}
	addr := st.Addr
	defer a.StopAgentServer()

	st = a.SetAgentApproval(id, true)
	if st.Error != "" || len(st.Agents) != 1 || !st.Agents[0].Approval {
		t.Fatalf("SetAgentApproval true wrong: %+v", st)
	}
	if na := a.SetAgentApproval(99999, true); !strings.Contains(na.Error, "not found") {
		t.Fatalf("unknown agent should error: %+v", na)
	}

	type callRes struct {
		text  string
		isErr bool
		err   error
	}
	call := func(name string, args map[string]any) callRes {
		out, err := agentPostRaw(addr, token, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}})
		if err != nil {
			return callRes{err: err}
		}
		txt, isErr := agentResultText(out)
		return callRes{text: txt, isErr: isErr}
	}
	waitPending := func() AgentApprovalInfo {
		deadline := time.Now().Add(4 * time.Second)
		for {
			aps := a.GetAgentApprovals()
			if len(aps) > 0 {
				return aps[0]
			}
			if time.Now().After(deadline) {
				t.Fatalf("no pending approval appeared within 4s")
			}
			time.Sleep(20 * time.Millisecond)
		}
	}

	// ---- approve: the tools/call blocks until the decision, then runs ----
	ch := make(chan callRes, 1)
	go func() { ch <- call("dkproxy_status", map[string]any{}) }()
	ap := waitPending()
	if ap.AgentID != id || ap.AgentName != "approval-agent" || ap.Tool != "dkproxy_status" || ap.Status != "pending" || ap.At == 0 || ap.ID == 0 {
		t.Fatalf("pending approval fields wrong: %+v", ap)
	}
	if ap.Args == "" {
		t.Fatalf("pending approval should record args")
	}
	if gs := a.GetAgentsState(); len(gs.Approvals) != 1 || gs.Approvals[0].ID != ap.ID {
		t.Fatalf("state should list pending approvals: %+v", gs.Approvals)
	}
	dec := a.DecideAgentApproval(ap.ID, true)
	if dec.Error != "" || len(dec.Approvals) != 0 {
		t.Fatalf("approve failed: %+v", dec)
	}
	r := <-ch
	if r.err != nil || r.isErr || !strings.Contains(r.text, `"project"`) {
		t.Fatalf("approved call should succeed: %+v (isErr=%v)", r, r.isErr)
	}
	if bad := a.DecideAgentApproval(ap.ID, true); !strings.Contains(bad.Error, "not found or already decided") {
		t.Fatalf("deciding again should error: %+v", bad)
	}

	// ---- deny: isError result and failed call record ----
	ch = make(chan callRes, 1)
	go func() { ch <- call("dkproxy_status", map[string]any{}) }()
	ap = waitPending()
	if dec = a.DecideAgentApproval(ap.ID, false); dec.Error != "" || len(dec.Approvals) != 0 {
		t.Fatalf("deny failed: %+v", dec)
	}
	r = <-ch
	if r.err != nil || !r.isErr || !strings.Contains(r.text, "denied by the operator") {
		t.Fatalf("denied call should be an isError result: %+v (isErr=%v)", r, r.isErr)
	}

	// ---- timeout: no decision → timed-out isError result, pending cleared ----
	oldWait := agentApprovalWait
	agentApprovalWait = 250 * time.Millisecond
	r = call("dkproxy_decode", map[string]any{"input": "aGVsbG8="})
	agentApprovalWait = oldWait
	if r.err != nil || !r.isErr || !strings.Contains(r.text, "not approved in time") {
		t.Fatalf("timed-out call should be an isError result: %+v (isErr=%v)", r, r.isErr)
	}
	if aps := a.GetAgentApprovals(); len(aps) != 0 {
		t.Fatalf("timed-out approval should no longer be pending: %+v", aps)
	}
	if bad := a.DecideAgentApproval(999999, true); !strings.Contains(bad.Error, "not found or already decided") {
		t.Fatalf("deciding unknown approval should error: %+v", bad)
	}

	// ---- call record: approved OK, denied + timeout recorded as failed with reasons ----
	deadline := time.Now().Add(2 * time.Second)
	for {
		gs := a.GetAgentsState()
		approved, denied, timedOut := 0, 0, 0
		for _, c := range gs.Calls {
			if c.Tool == "dkproxy_status" && c.OK {
				approved++
			}
			if c.Tool == "dkproxy_status" && !c.OK && strings.Contains(c.Error, "denied by operator") {
				denied++
			}
			if c.Tool == "dkproxy_decode" && !c.OK && strings.Contains(c.Error, "approval timed out") {
				timedOut++
			}
		}
		if approved == 1 && denied == 1 && timedOut == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("call records wrong: approved=%d denied=%d timedOut=%d calls=%+v", approved, denied, timedOut, gs.Calls)
		}
		time.Sleep(30 * time.Millisecond)
	}

	// ---- approval off: calls run immediately without a prompt ----
	st = a.SetAgentApproval(id, false)
	if st.Error != "" || st.Agents[0].Approval {
		t.Fatalf("SetAgentApproval false wrong: %+v", st)
	}
	r = call("dkproxy_status", map[string]any{})
	if r.err != nil || r.isErr {
		t.Fatalf("call with approval off should succeed: %+v", r)
	}
	if aps := a.GetAgentApprovals(); len(aps) != 0 {
		t.Fatalf("no approvals should be pending when approval is off: %+v", aps)
	}
}
