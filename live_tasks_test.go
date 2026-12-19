package main

import (
	"strings"
	"testing"
)

func TestLiveDashboardTasks(t *testing.T) {
	a := agentTestApp(t)
	store := a.store

	// A fresh project already lists the two live tasks Open Suite shows in its Tasks rail.
	tasks, err := a.GetTasks(50)
	if err != nil {
		t.Fatal(err)
	}
	if len(tasks) != 2 {
		t.Fatalf("expected 2 live tasks, got %d: %+v", len(tasks), tasks)
	}
	byTitle := map[string]Task{}
	for _, tk := range tasks {
		byTitle[tk.Title] = tk
	}
	audit, ok := byTitle[liveAuditTaskTitle]
	if !ok {
		t.Fatalf("live audit task missing: %+v", tasks)
	}
	crawl, ok := byTitle[liveCrawlTaskTitle]
	if !ok {
		t.Fatalf("live crawl task missing: %+v", tasks)
	}
	for _, tk := range []Task{audit, crawl} {
		if tk.Kind != "live" || tk.Status != "running" || tk.ID == 0 || tk.CreatedAt == 0 || tk.UpdatedAt == 0 {
			t.Fatalf("live task fields wrong: %+v", tk)
		}
		if !strings.Contains(tk.Detail, "0 request(s)") || !strings.Contains(tk.Detail, "0 issue(s)") {
			t.Fatalf("live task detail should start at zero: %+v", tk)
		}
	}
	if !strings.Contains(audit.Detail, "Audit checks") || !strings.Contains(crawl.Detail, "Crawl and audit") {
		t.Fatalf("live task details wrong: %q / %q", audit.Detail, crawl.Detail)
	}

	// Capturing a flow and an issue updates the live tasks in place (same IDs, new detail).
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: "live.test", Port: 80, Method: "GET", Path: "/home", Status: 200, URL: "http://live.test/home", Mime: "text/html"}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: "live.test"}}, nil)
	f.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/html"}}, []byte("<html></html>"))
	f.HasResponse = true
	if err := store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	ins := &Issue{CheckID: "sec-hsts", Title: "Missing Strict-Transport-Security header", Severity: "medium", Confidence: "certain", Kind: "passive", Host: "live.test", URL: "http://live.test/home", Path: "/home", FlowID: f.ID}
	if _, err := store.InsertIssue(ins); err != nil {
		t.Fatal(err)
	}
	tasks2, err := a.GetTasks(50)
	if err != nil || len(tasks2) != 2 {
		t.Fatalf("expected still 2 tasks after sync, got %d err=%v", len(tasks2), err)
	}
	var audit2, crawl2 Task
	for _, tk := range tasks2 {
		switch tk.Title {
		case liveAuditTaskTitle:
			audit2 = tk
		case liveCrawlTaskTitle:
			crawl2 = tk
		}
	}
	if audit2.ID != audit.ID || crawl2.ID != crawl.ID {
		t.Fatalf("live task IDs should not change: %d→%d, %d→%d", audit.ID, audit2.ID, crawl.ID, crawl2.ID)
	}
	if !strings.Contains(audit2.Detail, "1 request(s)") || !strings.Contains(audit2.Detail, "1 issue(s)") {
		t.Fatalf("live audit detail not refreshed: %q", audit2.Detail)
	}
	if !strings.Contains(crawl2.Detail, "1 request(s)") || !strings.Contains(crawl2.Detail, "1 issue(s)") {
		t.Fatalf("live crawl detail not refreshed: %q", crawl2.Detail)
	}
	if audit2.UpdatedAt < audit.UpdatedAt || crawl2.UpdatedAt < crawl.UpdatedAt {
		t.Fatalf("updatedAt should move forward: %d→%d, %d→%d", audit.UpdatedAt, audit2.UpdatedAt, crawl.UpdatedAt, crawl2.UpdatedAt)
	}

	// Polling again without changes must not bump updatedAt (and so must not churn the UI).
	tasks3, _ := a.GetTasks(50)
	for _, tk := range tasks3 {
		if tk.Title == liveAuditTaskTitle && tk.UpdatedAt != audit2.UpdatedAt {
			t.Fatalf("polling bumped live audit updatedAt: %d → %d", audit2.UpdatedAt, tk.UpdatedAt)
		}
		if tk.Title == liveCrawlTaskTitle && tk.UpdatedAt != crawl2.UpdatedAt {
			t.Fatalf("polling bumped live crawl updatedAt: %d → %d", crawl2.UpdatedAt, tk.UpdatedAt)
		}
	}

	// A scan/intruder task sits alongside the live ones and is not touched by the sync.
	scan := Task{Kind: "scan", Title: "Passive scan · 1 flow(s)", Status: "finished", Detail: "1 new issue(s)"}
	if err := store.SaveTask(&scan); err != nil {
		t.Fatal(err)
	}
	tasks4, _ := a.GetTasks(50)
	if len(tasks4) != 3 {
		t.Fatalf("expected live + scan tasks (3), got %d: %+v", len(tasks4), tasks4)
	}
	scanSeen := false
	for _, tk := range tasks4 {
		if tk.ID == scan.ID && tk.Kind == "scan" && tk.Status == "finished" {
			scanSeen = true
		}
	}
	if !scanSeen {
		t.Fatalf("scan task missing from list: %+v", tasks4)
	}

	// Clearing tasks removes the scan task and hides the live tasks; the next read must not
	// resurrect them (deleted live tasks stay deleted). RestoreLiveTasks brings them back.
	if err := a.ClearTasks(); err != nil {
		t.Fatal(err)
	}
	tasks5, _ := a.GetTasks(50)
	if len(tasks5) != 0 {
		t.Fatalf("expected no tasks after clear (live tasks hidden), got %d: %+v", len(tasks5), tasks5)
	}
	if err := a.RestoreLiveTasks(); err != nil {
		t.Fatal(err)
	}
	tasks6, _ := a.GetTasks(50)
	if len(tasks6) != 2 {
		t.Fatalf("expected the 2 live tasks back after restore, got %d: %+v", len(tasks6), tasks6)
	}
	for _, tk := range tasks6 {
		if tk.Kind != "live" {
			t.Fatalf("only live tasks should be restored: %+v", tk)
		}
	}

	// Deleting a single live task hides just that one; deleting an ordinary task removes the row.
	var liveAudit Task
	for _, tk := range tasks6 {
		if tk.Title == liveAuditTaskTitle {
			liveAudit = tk
		}
	}
	if err := a.DeleteTask(liveAudit.ID); err != nil {
		t.Fatal(err)
	}
	tasks7, _ := a.GetTasks(50)
	if len(tasks7) != 1 || tasks7[0].ID == liveAudit.ID {
		t.Fatalf("deleting one live task should hide only it, got %+v", tasks7)
	}
	other := Task{Kind: "intruder", Title: "sniper attack · GET /x", Status: "finished", RefID: 42}
	if err := store.SaveTask(&other); err != nil {
		t.Fatal(err)
	}
	tasks8, _ := a.GetTasks(50)
	if len(tasks8) != 2 {
		t.Fatalf("expected live + intruder task, got %+v", tasks8)
	}
	var withRef *Task
	for i := range tasks8 {
		if tasks8[i].ID == other.ID {
			withRef = &tasks8[i]
		}
	}
	if withRef == nil || withRef.RefID != 42 {
		t.Fatalf("task refId not persisted: %+v", tasks8)
	}
	if err := a.DeleteTask(other.ID); err != nil {
		t.Fatal(err)
	}
	tasks9, _ := a.GetTasks(50)
	if len(tasks9) != 1 {
		t.Fatalf("deleting a normal task should remove it, got %+v", tasks9)
	}
}
