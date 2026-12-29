package main

// R79 P69 — Dashboard multi-select delete: Store.DeleteTasks removes several tasks in one
// transaction and reports how many rows went away; ids that no longer exist are ignored.

import (
	"fmt"
	"testing"
)

func TestDeleteTasksBulk(t *testing.T) {
	store, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ids := make([]int64, 0, 5)
	for i := 0; i < 5; i++ {
		tk := &Task{Kind: "scan", Title: fmt.Sprintf("task %d", i+1), Status: "finished", Detail: "d"}
		if err := store.SaveTask(tk); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, tk.ID)
	}

	// an empty selection is a no-op
	if n, err := store.DeleteTasks(nil); err != nil || n != 0 {
		t.Fatalf("empty ids: n=%d err=%v", n, err)
	}
	if n, err := store.DeleteTasks([]int64{}); err != nil || n != 0 {
		t.Fatalf("empty slice: n=%d err=%v", n, err)
	}

	// select two of five → both go, the other three stay in order
	n, err := store.DeleteTasks([]int64{ids[1], ids[3]})
	if err != nil || n != 2 {
		t.Fatalf("bulk delete: n=%d err=%v", n, err)
	}
	left, err := store.ListTasks(10)
	if err != nil {
		t.Fatal(err)
	}
	// ListTasks is newest-first, so the survivors come back as ids[4], ids[2], ids[0]
	if len(left) != 3 || left[0].ID != ids[4] || left[1].ID != ids[2] || left[2].ID != ids[0] {
		t.Fatalf("tasks left after bulk delete: %+v", left)
	}

	// a stale id in the selection is ignored, a live one in the same call is still deleted
	n, err = store.DeleteTasks([]int64{999999, ids[0]})
	if err != nil || n != 1 {
		t.Fatalf("stale id + live id: n=%d err=%v", n, err)
	}
	left, _ = store.ListTasks(10)
	if len(left) != 2 || left[0].ID != ids[4] || left[1].ID != ids[2] {
		t.Fatalf("tasks left after stale+live delete: %+v", left)
	}

	// deleting the same id twice is harmless (second call reports 0)
	if n, err := store.DeleteTasks([]int64{ids[2], ids[2]}); err != nil || n != 1 {
		t.Fatalf("duplicate id: n=%d err=%v", n, err)
	}
	// the rest go in one call through the App binding
	app := &App{store: store, engine: &ProxyEngine{}, ca: &CertificateAuthority{}} // refs() guards on all three
	n, err = app.DeleteTasks([]int64{ids[4]})
	if err != nil || n != 1 {
		t.Fatalf("App.DeleteTasks: n=%d err=%v", n, err)
	}
	if rest, _ := store.ListTasks(10); len(rest) != 0 {
		t.Fatalf("tasks left: %+v", rest)
	}
	if n, err := app.DeleteTasks(nil); err != nil || n != 0 {
		t.Fatalf("App.DeleteTasks(nil): n=%d err=%v", n, err)
	}
}
