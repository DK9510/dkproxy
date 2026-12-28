package main

import (
	"strings"
	"testing"
)

func TestExtensionsStoreAndSettings(t *testing.T) {
	a := agentTestApp(t)
	st := a.GetExtensionsState()
	if st.Error != "" {
		t.Fatal(st.Error)
	}
	if len(st.Store) < 8 {
		t.Fatalf("store should ship at least 8 catalogue templates, got %d", len(st.Store))
	}
	for _, s := range st.Store {
		if s.Installed || s.ID == "" || s.Name == "" || s.Kind == "" || s.Description == "" || s.Body == "" {
			t.Fatalf("store item malformed: %+v", s)
		}
	}
	// R79 P63: 10 extension points — the 4 hooks + editorTab + contextMenu + sendRequest + history +
	// settings, plus the library entry row.
	if len(st.Hooks) != 10 || len(st.Items) != 0 {
		t.Fatalf("initial extensions state wrong: items=%d hooks=%d", len(st.Items), len(st.Hooks))
	}
	if st.Settings.DefaultLanguage != "javascript" || !st.Settings.AutoEnable {
		t.Fatalf("default extension settings wrong: %+v", st.Settings)
	}

	// Install from the Store.
	st = a.InstallExtensionTemplate("check-missing-nosniff")
	if st.Error != "" || len(st.Items) != 1 {
		t.Fatalf("install failed: %q items=%d", st.Error, len(st.Items))
	}
	it := st.Items[0]
	if it.Name != "Missing X-Content-Type-Options check" || it.Kind != "check" || it.Language != "json" || !it.Enabled || it.Body == "" {
		t.Fatalf("installed item wrong: %+v", it)
	}
	installed := 0
	for _, s := range st.Store {
		if s.Installed {
			installed++
			if s.ID != "check-missing-nosniff" {
				t.Fatalf("wrong store item marked installed: %+v", s)
			}
		}
	}
	if installed != 1 {
		t.Fatalf("store should mark exactly 1 item installed, got %d", installed)
	}
	// Installing twice does not duplicate.
	st = a.InstallExtensionTemplate("check-missing-nosniff")
	if st.Error == "" || !strings.Contains(st.Error, "already installed") || len(st.Items) != 1 {
		t.Fatalf("duplicate install should be rejected: %q items=%d", st.Error, len(st.Items))
	}
	// Unknown store id.
	if st = a.InstallExtensionTemplate("does-not-exist"); st.Error == "" || !strings.Contains(st.Error, "unknown store item") {
		t.Fatalf("unknown store item error wrong: %q", st.Error)
	}

	// Settings: change default language + auto-enable; validation.
	st = a.SaveExtensionSettings("go", false)
	if st.Error != "" || st.Settings.DefaultLanguage != "go" || st.Settings.AutoEnable {
		t.Fatalf("saving settings failed: %q %+v", st.Error, st.Settings)
	}
	st = a.SaveExtensionSettings("ruby", true)
	if st.Error == "" || !strings.Contains(st.Error, "invalid default language") {
		t.Fatalf("invalid language should error: %q", st.Error)
	}
	if st.Settings.DefaultLanguage != "go" || st.Settings.AutoEnable {
		t.Fatalf("invalid save must not change settings: %+v", st.Settings)
	}
	// New entries pick up the default language and auto-enable=false.
	st = a.SaveExtension(ExtensionItem{Name: "Go note", Description: "note", Body: "// body", Enabled: true})
	if st.Error != "" || len(st.Items) != 2 {
		t.Fatalf("save with defaults wrong: %q items=%d", st.Error, len(st.Items))
	}
	var goNote ExtensionItem
	for _, x := range st.Items {
		if x.Name == "Go note" {
			goNote = x
		}
	}
	if goNote.Language != "go" || goNote.Enabled {
		t.Fatalf("new entry should use default language+autoEnable: %+v", goNote)
	}

	// Persistence over a fresh App on the same store.
	a2 := &App{store: a.store, engine: a.engine, ca: a.ca}
	st2 := a2.GetExtensionsState()
	if st2.Settings.DefaultLanguage != "go" || st2.Settings.AutoEnable {
		t.Fatalf("settings not persisted: %+v", st2.Settings)
	}
	if len(st2.Items) != 2 || len(st2.Store) < 8 {
		t.Fatalf("library/store not persisted: items=%d store=%d", len(st2.Items), len(st2.Store))
	}
	// Deleting the installed template frees it in the Store again.
	st2 = a2.DeleteExtension(it.ID)
	if st2.Error != "" {
		t.Fatal(st2.Error)
	}
	for _, s := range st2.Store {
		if s.ID == "check-missing-nosniff" && s.Installed {
			t.Fatalf("deleted entry still marked installed in store")
		}
	}
	// Install a different template now allowed again; autoEnable=false → new entry disabled.
	st2 = a2.InstallExtensionTemplate("check-missing-nosniff")
	if st2.Error != "" || len(st2.Items) != 2 {
		t.Fatalf("reinstall after delete failed: %q items=%d", st2.Error, len(st2.Items))
	}
	for _, x := range st2.Items {
		if x.Name == "Missing X-Content-Type-Options check" && x.Enabled {
			t.Fatalf("install with autoEnable=false should be disabled: %+v", x)
		}
	}
	// Installing a script and template works too; kinds preserved.
	st2 = a2.InstallExtensionTemplate("script-jwt-decode")
	if st2.Error != "" || len(st2.Items) != 3 {
		t.Fatalf("script install failed: %q items=%d", st2.Error, len(st2.Items))
	}
	st2 = a2.InstallExtensionTemplate("template-engagement-note")
	if st2.Error != "" || len(st2.Items) != 4 {
		t.Fatalf("template install failed: %q items=%d", st2.Error, len(st2.Items))
	}
	kinds := map[string]int{}
	for _, x := range st2.Items {
		kinds[x.Kind]++
	}
	if kinds["check"] != 1 || kinds["script"] != 1 || kinds["template"] != 1 || kinds["go"] != 1 {
		// "Go note" uses kind script by default, so script should be 2.
		if kinds["script"] != 2 || kinds["check"] != 1 || kinds["template"] != 1 {
			t.Fatalf("installed kinds wrong: %v", kinds)
		}
	}
	// No project.
	if s := (&App{}).InstallExtensionTemplate("check-missing-nosniff"); s.Error != "no project is open" {
		t.Fatalf("no-project install error wrong: %q", s.Error)
	}
	if s := (&App{}).SaveExtensionSettings("go", true); s.Error != "no project is open" {
		t.Fatalf("no-project settings error wrong: %q", s.Error)
	}
}
