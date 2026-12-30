package main

import (
	"fmt"
	"testing"
)

// TestFlowLimitPrunesOldest: with a limit set, the store keeps only the newest flows and the oldest
// rows are deleted. Issues are not touched — an issue stays readable without its flow.
func TestFlowLimitPrunesOldest(t *testing.T) {
	a := agentTestApp(t)
	store, _, _, err := a.refs()
	if err != nil {
		t.Fatal(err)
	}
	store.SetFlowLimit(0) // start unlimited
	for i := 0; i < 12; i++ {
		f := Flow{Source: "proxy", Scheme: "http", Host: "limit.example", Port: 80, Method: "GET", Path: fmt.Sprintf("/p%d", i), Status: 200}
		if err := store.InsertFlow(&f); err != nil {
			t.Fatalf("insert %d: %v", i, err)
		}
	}
	all, err := store.AllFlows()
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 12 {
		t.Fatalf("unlimited should keep 12 flows, got %d", len(all))
	}
	// Lowering the cap prunes straight away.
	store.SetFlowLimit(5)
	deleted, err := store.PruneFlowsTo(5)
	if err != nil {
		t.Fatal(err)
	}
	if deleted != 7 {
		t.Fatalf("pruned %d flows, want 7", deleted)
	}
	left, err := store.AllFlows()
	if err != nil {
		t.Fatal(err)
	}
	if len(left) != 5 {
		t.Fatalf("kept %d flows, want 5", len(left))
	}
	// the survivors are the NEWEST ones
	for _, f := range left {
		var n int
		if _, err := fmt.Sscanf(f.Path, "/p%d", &n); err != nil {
			t.Fatalf("unexpected path %q", f.Path)
		}
		if n < 7 {
			t.Errorf("an old flow survived the prune: %s", f.Path)
		}
	}
}

// TestFlowLimitAppliesOnInsert: with a limit already in force, new inserts keep the store at the cap.
func TestFlowLimitAppliesOnInsert(t *testing.T) {
	a := agentTestApp(t)
	store, _, _, err := a.refs()
	if err != nil {
		t.Fatal(err)
	}
	store.SetFlowLimit(3)
	for i := 0; i < 40; i++ {
		f := Flow{Source: "proxy", Scheme: "http", Host: "cap.example", Port: 80, Method: "GET", Path: fmt.Sprintf("/c%d", i), Status: 200}
		if err := store.InsertFlow(&f); err != nil {
			t.Fatalf("insert %d: %v", i, err)
		}
	}
	left, err := store.AllFlows()
	if err != nil {
		t.Fatal(err)
	}
	if len(left) > 3 {
		t.Fatalf("cap of 3 exceeded: %d flows kept", len(left))
	}
	if len(left) == 0 {
		t.Fatalf("the cap deleted everything")
	}
}

// TestFlowLimitZeroIsUnlimited: 0 means no cap (the default), and pruning with 0 deletes nothing.
func TestFlowLimitZeroIsUnlimited(t *testing.T) {
	a := agentTestApp(t)
	store, _, _, err := a.refs()
	if err != nil {
		t.Fatal(err)
	}
	store.SetFlowLimit(0)
	for i := 0; i < 6; i++ {
		f := Flow{Source: "proxy", Scheme: "http", Host: "free.example", Port: 80, Method: "GET", Path: fmt.Sprintf("/f%d", i), Status: 200}
		if err := store.InsertFlow(&f); err != nil {
			t.Fatalf("insert: %v", err)
		}
	}
	if d, err := store.PruneFlowsTo(0); err != nil || d != 0 {
		t.Errorf("PruneFlowsTo(0) deleted %d (err %v), want 0", d, err)
	}
	left, _ := store.AllFlows()
	if len(left) != 6 {
		t.Fatalf("unlimited store kept %d flows, want 6", len(left))
	}
}
