package main

// R78 B2 (P1-12) tests: configuration library.

import (
	"encoding/json"
	"strings"
	"testing"
)

func testConfigApp(t *testing.T) (*App, *Store) {
	t.Helper()
	eng, store, ca := testEngine(t, normalizeSettings(defaultSettings()))
	return &App{store: store, engine: eng, ca: ca}, store
}

func TestConfigLibrarySeedIsIdempotentAndReadOnly(t *testing.T) {
	app, store := testConfigApp(t)

	items, err := app.GetConfigLibrary("")
	if err != nil {
		t.Fatalf("GetConfigLibrary: %v", err)
	}
	if len(items) == 0 {
		t.Fatal("no built-in configurations were seeded")
	}
	seedCount := len(items)
	builtins := 0
	for _, it := range items {
		if it.Source == cfgSourceBuiltin {
			builtins++
			if !it.ReadOnly {
				t.Errorf("built-in %q must be read-only", it.Name)
			}
			if !validConfigCategory(it.Category) {
				t.Errorf("built-in %q has bad category %q", it.Name, it.Category)
			}
		}
	}
	if builtins == 0 {
		t.Fatal("no built-in rows found")
	}

	// Every category named in the library actually has at least one built-in.
	for _, cat := range []string{cfgCatLogger, cfgCatDecoder, cfgCatProject, cfgCatSuite} {
		got, err := app.GetConfigLibrary(cat)
		if err != nil {
			t.Fatalf("GetConfigLibrary(%s): %v", cat, err)
		}
		if len(got) == 0 {
			t.Errorf("category %q has no seeded built-in", cat)
		}
	}

	// Seeding again must not duplicate or overwrite anything.
	if err := seedConfigLibrary(store); err != nil {
		t.Fatalf("re-seed: %v", err)
	}
	after, _ := app.GetConfigLibrary("")
	if len(after) != seedCount {
		t.Errorf("re-seed changed the row count: %d -> %d", seedCount, len(after))
	}

	// A built-in cannot be deleted or edited.
	var builtinID int64
	for _, it := range items {
		if it.Source == cfgSourceBuiltin {
			builtinID = it.ID
			break
		}
	}
	if err := app.DeleteConfigLibrary(builtinID); err == nil {
		t.Error("deleting a built-in must fail")
	}
	if _, err := app.SaveConfigLibrary(ConfigLibraryItem{ID: builtinID, Name: "hijack", Category: cfgCatLogger, Payload: "{}"}); err == nil {
		t.Error("editing a built-in must fail")
	}
}

func TestConfigLibraryCRUDAndDuplicateNames(t *testing.T) {
	app, _ := testConfigApp(t)

	saved, err := app.SaveConfigLibrary(ConfigLibraryItem{Name: "My preset", Category: cfgCatLogger, Payload: `{"name":"My preset","mode":"http","method":"PUT"}`})
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if saved.ID == 0 || saved.Source != cfgSourceUser || saved.ReadOnly {
		t.Fatalf("unexpected saved item: %+v", saved)
	}

	// Same name in the same category is refused.
	if _, err := app.SaveConfigLibrary(ConfigLibraryItem{Name: "My preset", Category: cfgCatLogger, Payload: "{}"}); err == nil {
		t.Error("duplicate name in the same category must be refused")
	}
	// Same name in a different category is fine.
	if _, err := app.SaveConfigLibrary(ConfigLibraryItem{Name: "My preset", Category: cfgCatProject, Payload: `{"interceptRequests":false}`}); err != nil {
		t.Errorf("same name in another category must be allowed: %v", err)
	}

	// Update in place.
	upd, err := app.SaveConfigLibrary(ConfigLibraryItem{ID: saved.ID, Name: "My preset", Category: cfgCatLogger, Payload: `{"name":"My preset","mode":"ws"}`})
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if !strings.Contains(upd.Payload, `"ws"`) {
		t.Errorf("update did not change the payload: %s", upd.Payload)
	}

	// Delete, then it is gone.
	if err := app.DeleteConfigLibrary(saved.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	list, _ := app.GetConfigLibrary(cfgCatLogger)
	for _, it := range list {
		if it.ID == saved.ID {
			t.Fatal("deleted item still listed")
		}
	}
}

func TestConfigLibraryImportExportRoundTrip(t *testing.T) {
	app, _ := testConfigApp(t)

	src, err := app.SaveConfigLibrary(ConfigLibraryItem{Name: "Roundtrip", Category: cfgCatDecoder, Payload: `{"ops":["base64_decode"]}`})
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	envJSON, err := app.ExportConfigLibrary(src.ID)
	if err != nil {
		t.Fatalf("export: %v", err)
	}
	var env configLibraryEnvelope
	if err := json.Unmarshal([]byte(envJSON), &env); err != nil {
		t.Fatalf("export envelope is not JSON: %v", err)
	}
	if env.Version != configLibraryVersion || env.Name != "Roundtrip" || env.Category != cfgCatDecoder {
		t.Fatalf("unexpected envelope: %+v", env)
	}

	// Importing it again must refuse (name already exists) ...
	if _, err := app.ImportConfigLibrary(envJSON, ""); err == nil {
		t.Error("import of an existing name must be refused by default")
	}
	// ... rename makes a second copy ...
	renamed, err := app.ImportConfigLibrary(envJSON, "rename")
	if err != nil {
		t.Fatalf("import rename: %v", err)
	}
	if renamed.Name == "Roundtrip" || renamed.Source != cfgSourceImported {
		t.Errorf("unexpected renamed item: %+v", renamed)
	}
	// ... and overwrite updates the original.
	changed := env
	changed.Payload = `{"ops":["hex_decode"]}`
	b, _ := json.Marshal(changed)
	over, err := app.ImportConfigLibrary(string(b), "overwrite")
	if err != nil {
		t.Fatalf("import overwrite: %v", err)
	}
	if over.ID != src.ID || !strings.Contains(over.Payload, "hex_decode") {
		t.Errorf("overwrite did not update the original: %+v", over)
	}

	// Round-trip through delete + import recreates it.
	if err := app.DeleteConfigLibrary(renamed.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	again, err := app.ImportConfigLibrary(envJSON, "rename")
	if err != nil {
		t.Fatalf("re-import: %v", err)
	}
	if again.Payload != `{"ops":["base64_decode"]}` {
		t.Errorf("re-imported payload changed: %s", again.Payload)
	}
}

func TestConfigLibraryImportValidation(t *testing.T) {
	app, _ := testConfigApp(t)

	if _, err := app.ImportConfigLibrary(`not json`, ""); err == nil {
		t.Error("invalid JSON must be refused")
	}
	if _, err := app.ImportConfigLibrary(`{"version":99,"name":"x","category":"logger-preset","payload":"{}"}`, ""); err == nil {
		t.Error("unsupported version must be refused")
	}
	if _, err := app.ImportConfigLibrary(`{"version":1,"name":"x","category":"nonsense","payload":"{}"}`, ""); err == nil {
		t.Error("unknown category must be refused")
	}
	if _, err := app.ImportConfigLibrary(`{"version":1,"name":"","category":"logger-preset","payload":"{}"}`, ""); err == nil {
		t.Error("empty name must be refused")
	}

	// Oversize envelope refusal.
	huge := strings.Repeat("A", configLibraryMaxBytes+16)
	if _, err := app.ImportConfigLibrary(`{"version":1,"name":"big","category":"logger-preset","payload":"`+huge+`"}`, ""); err == nil {
		t.Error("oversize import must be refused")
	}
	// Oversize payload on save.
	if _, err := app.SaveConfigLibrary(ConfigLibraryItem{Name: "big", Category: cfgCatLogger, Payload: huge}); err == nil {
		t.Error("oversize payload must be refused on save")
	}
	// Bad category on save.
	if _, err := app.SaveConfigLibrary(ConfigLibraryItem{Name: "x", Category: "nope", Payload: "{}"}); err == nil {
		t.Error("unknown category must be refused on save")
	}
	// Empty name on save.
	if _, err := app.SaveConfigLibrary(ConfigLibraryItem{Name: "   ", Category: cfgCatLogger, Payload: "{}"}); err == nil {
		t.Error("empty name must be refused on save")
	}
}

func TestConfigLibraryApplyMutatesSettings(t *testing.T) {
	app, _ := testConfigApp(t)

	// Turn interception on so the built-in "Stop intercepting traffic" has something to change.
	cur, err := app.SaveSettings(normalizeSettings(defaultSettings()))
	if err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	cur.InterceptRequests = true
	cur.InterceptResponses = true
	if _, err := app.SaveSettings(cur); err != nil {
		t.Fatalf("SaveSettings(intercept on): %v", err)
	}

	var projectItemID int64
	list, _ := app.GetConfigLibrary(cfgCatProject)
	for _, it := range list {
		if it.Source == cfgSourceBuiltin {
			projectItemID = it.ID
			break
		}
	}
	if projectItemID == 0 {
		t.Fatal("no built-in project-settings item to apply")
	}
	applied, err := app.ApplyConfigLibrary(projectItemID)
	if err != nil {
		t.Fatalf("ApplyConfigLibrary(project-settings): %v", err)
	}
	if applied.InterceptRequests || applied.InterceptResponses {
		t.Errorf("apply did not clear interception: %+v", applied)
	}
	// Other settings must be untouched by a partial payload.
	if applied.ProxyPort != cur.ProxyPort {
		t.Errorf("apply changed an unrelated setting: proxyPort %d -> %d", cur.ProxyPort, applied.ProxyPort)
	}
	// And it persisted: engine settings are the applied ones.
	if got := app.engine.Settings(); got.InterceptRequests {
		t.Error("engine settings not updated by apply")
	}

	// Applying a logger preset appends it to LoggerPresets.
	var loggerItemID int64
	lg, _ := app.GetConfigLibrary(cfgCatLogger)
	for _, it := range lg {
		if it.Source == cfgSourceBuiltin {
			loggerItemID = it.ID
			break
		}
	}
	if loggerItemID == 0 {
		t.Fatal("no built-in logger-preset item")
	}
	before := len(normalizeSettings(app.engine.Settings()).LoggerPresets)
	if _, err := app.ApplyConfigLibrary(loggerItemID); err != nil {
		t.Fatalf("ApplyConfigLibrary(logger-preset): %v", err)
	}
	after := len(normalizeSettings(app.engine.Settings()).LoggerPresets)
	if after != before+1 {
		t.Errorf("logger preset apply did not add a preset: %d -> %d", before, after)
	}

	// A decoder-recipe apply is refused with a clear message (no persisted state to write into).
	de, _ := app.GetConfigLibrary(cfgCatDecoder)
	if len(de) == 0 {
		t.Fatal("no built-in decoder recipe")
	}
	if _, err := app.ApplyConfigLibrary(de[0].ID); err == nil || !strings.Contains(err.Error(), "not supported yet") {
		t.Errorf("decoder-recipe apply should report not supported, got %v", err)
	}
}

func TestConfigLibrarySurvivesReopen(t *testing.T) {
	eng, store, ca := testEngine(t, normalizeSettings(defaultSettings()))
	app := &App{store: store, engine: eng, ca: ca}
	saved, err := app.SaveConfigLibrary(ConfigLibraryItem{Name: "Persisted", Category: cfgCatSuite, Payload: `{"loggingEnabled":true}`})
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	dir := store.Dir()
	if err := store.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	reopened, err := OpenStore(dir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer reopened.Close()
	list, err := reopened.ListConfigLibrary(cfgCatSuite)
	if err != nil {
		t.Fatalf("list after reopen: %v", err)
	}
	found := false
	builtins := 0
	for _, it := range list {
		if it.ID == saved.ID && it.Name == "Persisted" && it.Source == cfgSourceUser {
			found = true
		}
		if it.Source == cfgSourceBuiltin {
			builtins++
		}
	}
	if !found {
		t.Error("user configuration did not survive reopen")
	}
	if builtins == 0 {
		t.Error("built-ins missing after reopen")
	}
}
