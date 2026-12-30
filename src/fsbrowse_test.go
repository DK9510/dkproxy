package main

// R79 P67 — file browser + payload-file preview tests: the listing order, the fallbacks for a path
// that does not exist or is a file, the home default, the "~" expansion, and the preview agreeing
// with what an attack actually sends (expandPayloadSet).

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func fsBrowseFixture(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "fuzz"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "zeta"), 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(name, body string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("fuzzlist.txt", "admin\nroot\ntest\n")
	write("Empty.txt", "alpha\n\nbeta\n")
	write(".hidden", "x\n")
	if err := os.WriteFile(filepath.Join(dir, "fuzz", "inner.txt"), []byte("one\ntwo\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestBrowseFilesystemListsDirsFirst(t *testing.T) {
	app := &App{}
	dir := fsBrowseFixture(t)
	l := app.BrowseFilesystem(dir)
	if l.Error != "" {
		t.Fatalf("listing error: %s", l.Error)
	}
	abs, _ := filepath.Abs(dir)
	if l.Dir != abs {
		t.Fatalf("dir = %q, want %q", l.Dir, abs)
	}
	if l.Parent != filepath.Dir(abs) {
		t.Fatalf("parent = %q, want %q", l.Parent, filepath.Dir(abs))
	}
	if l.Sep != string(os.PathSeparator) {
		t.Fatalf("sep = %q", l.Sep)
	}
	if len(l.Roots) == 0 {
		t.Fatalf("no roots offered")
	}
	names := []string{}
	for _, e := range l.Entries {
		names = append(names, e.Name)
	}
	// directories first (by name), then files (by name, case-insensitive: .hidden < Empty.txt < fuzzlist.txt)
	want := []string{"fuzz", "zeta", ".hidden", "Empty.txt", "fuzzlist.txt"}
	if strings.Join(names, "|") != strings.Join(want, "|") {
		t.Fatalf("entries = %v, want %v", names, want)
	}
	if !l.Entries[0].IsDir || l.Entries[2].IsDir {
		t.Fatalf("IsDir flags wrong: %+v", l.Entries)
	}
	if !l.Entries[2].Hidden {
		t.Fatalf(".hidden should carry Hidden: %+v", l.Entries[2])
	}
	var size int64 = -1
	for _, e := range l.Entries {
		if e.Name == "fuzzlist.txt" {
			size = e.Size
			if e.Path != filepath.Join(abs, "fuzzlist.txt") {
				t.Fatalf("entry path = %q", e.Path)
			}
		}
	}
	if size != int64(len("admin\nroot\ntest\n")) {
		t.Fatalf("fuzzlist.txt size = %d", size)
	}
	// entering a subdirectory: parent points back
	sub := app.BrowseFilesystem(l.Entries[0].Path)
	if sub.Error != "" || sub.Dir != filepath.Join(abs, "fuzz") || sub.Parent != abs {
		t.Fatalf("subdir listing wrong: %+v", sub)
	}
	if len(sub.Entries) != 1 || sub.Entries[0].Name != "inner.txt" {
		t.Fatalf("subdir entries = %+v", sub.Entries)
	}
}

func TestBrowseFilesystemFallbacks(t *testing.T) {
	app := &App{}
	dir := fsBrowseFixture(t)
	abs, _ := filepath.Abs(dir)

	// a path that does not exist → nearest existing directory + a note
	missing := app.BrowseFilesystem(filepath.Join(abs, "nope", "deeper", "x"))
	if missing.Error != "" {
		t.Fatalf("fallback should not error: %s", missing.Error)
	}
	if missing.Dir != abs {
		t.Fatalf("fallback dir = %q, want %q", missing.Dir, abs)
	}
	if !strings.Contains(missing.Note, "does not exist") {
		t.Fatalf("note = %q", missing.Note)
	}
	if len(missing.Entries) == 0 {
		t.Fatalf("fallback listing has no entries")
	}

	// a file instead of a directory → its directory, and the note says so
	file := app.BrowseFilesystem(filepath.Join(abs, "fuzzlist.txt"))
	if file.Error != "" {
		t.Fatalf("file fallback should not error: %s", file.Error)
	}
	if file.Dir != abs {
		t.Fatalf("file fallback dir = %q, want %q", file.Dir, abs)
	}
	if !strings.Contains(file.Note, "is a file") {
		t.Fatalf("note = %q", file.Note)
	}

	// an empty string opens the home directory
	home, herr := os.UserHomeDir()
	if herr == nil && home != "" {
		h := app.BrowseFilesystem("")
		if h.Error != "" {
			t.Fatalf("home listing error: %s", h.Error)
		}
		if h.Dir != home {
			t.Fatalf("home dir = %q, want %q", h.Dir, home)
		}
		if h.Home != home {
			t.Fatalf("home field = %q", h.Home)
		}
	}
}

func TestExpandHomePath(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		t.Skip("no home directory")
	}
	if got := expandHomePath("~"); got != home {
		t.Fatalf("~ = %q, want %q", got, home)
	}
	if got := expandHomePath("~/payloads/a.txt"); got != filepath.Join(home, "payloads", "a.txt") {
		t.Fatalf("~/payloads/a.txt = %q", got)
	}
	if got := expandHomePath("relative.txt"); got != "relative.txt" {
		t.Fatalf("a relative path must be left alone: %q", got)
	}
	if got := expandHomePath("  "); got != "" {
		t.Fatalf("blank = %q", got)
	}
}

func TestPayloadFilePreview(t *testing.T) {
	app := &App{}
	dir := fsBrowseFixture(t)
	list := filepath.Join(dir, "fuzzlist.txt")
	pv := app.PayloadFilePreview(list)
	if !pv.OK || pv.Error != "" {
		t.Fatalf("preview failed: %+v", pv)
	}
	if pv.Lines != 3 {
		t.Fatalf("lines = %d, want 3", pv.Lines)
	}
	if len(pv.Head) != 3 || pv.Head[0] != "admin" || pv.Head[2] != "test" {
		t.Fatalf("head = %v", pv.Head)
	}
	if pv.Size != int64(len("admin\nroot\ntest\n")) {
		t.Fatalf("size = %d", pv.Size)
	}
	if abs, _ := filepath.Abs(list); pv.Path != abs {
		t.Fatalf("path = %q, want %q", pv.Path, abs)
	}

	// blank lines are not payloads — the same rule expandPayloadSet uses
	blank := app.PayloadFilePreview(filepath.Join(dir, "Empty.txt"))
	if !blank.OK || blank.Lines != 2 {
		t.Fatalf("blank-line file: %+v", blank)
	}

	// an empty file is an error, not a zero-payload success
	emptyPath := filepath.Join(dir, "zero.txt")
	if err := os.WriteFile(emptyPath, []byte("\n\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if z := app.PayloadFilePreview(emptyPath); z.OK || !strings.Contains(z.Error, "no payloads") {
		t.Fatalf("empty file preview: %+v", z)
	}

	// a directory, a missing path and a blank string are errors
	if d := app.PayloadFilePreview(dir); d.OK || !d.IsDir || d.Error == "" {
		t.Fatalf("directory preview: %+v", d)
	}
	if m := app.PayloadFilePreview(filepath.Join(dir, "nope.txt")); m.OK || m.Error == "" {
		t.Fatalf("missing file preview: %+v", m)
	}
	if b := app.PayloadFilePreview("   "); b.OK || b.Error == "" {
		t.Fatalf("blank path preview: %+v", b)
	}

	// R79 P68 — no payload-count limit and no file-size limit: a 250,001-line file previews with the
	// real count (the old cap was 200,000) and a file over the old 10 MiB cap is previewed too.
	many := filepath.Join(dir, "many.txt")
	var mb strings.Builder
	for i := 0; i < 250001; i++ {
		fmt.Fprintf(&mb, "v%d\n", i)
	}
	if err := os.WriteFile(many, []byte(mb.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	mp := app.PayloadFilePreview(many)
	if !mp.OK || mp.Lines != 250001 {
		t.Fatalf("250k-line preview: ok=%v lines=%d err=%q", mp.OK, mp.Lines, mp.Error)
	}
	if len(mp.Head) != fsPreviewHead || mp.Head[0] != "v0" || mp.Head[4] != "v4" {
		t.Fatalf("head = %v", mp.Head)
	}
	huge := filepath.Join(dir, "huge.txt")
	chunk := strings.Repeat("word\n", 1<<16) // 327,680 bytes, 65,536 payloads per chunk
	var hb strings.Builder
	for i := 0; i < 40; i++ { // ~13 MiB
		hb.WriteString(chunk)
	}
	if err := os.WriteFile(huge, []byte(hb.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	hp := app.PayloadFilePreview(huge)
	if !hp.OK || hp.Lines != 40*(1<<16) {
		t.Fatalf("huge-file preview: ok=%v lines=%d size=%d err=%q", hp.OK, hp.Lines, hp.Size, hp.Error)
	}
	if hp.Size <= 10<<20 {
		t.Fatalf("the fixture should be over the old 10 MiB cap: %d bytes", hp.Size)
	}
}

// The preview must agree with what the attack actually sends: the payload count shown in the pane is
// the number of payloads expandPayloadSet produces for the same file.
func TestPayloadFilePreviewMatchesExpandPayloadSet(t *testing.T) {
	app := &App{}
	dir := fsBrowseFixture(t)
	for _, name := range []string{"fuzzlist.txt", "Empty.txt", filepath.Join("fuzz", "inner.txt")} {
		path := filepath.Join(dir, name)
		pv := app.PayloadFilePreview(path)
		vals, err := expandPayloadSet(PayloadSet{Type: "file", Path: path})
		if err != nil {
			t.Fatalf("expandPayloadSet(%s): %v", name, err)
		}
		if len(vals) != pv.Lines {
			t.Fatalf("%s: preview says %d payloads, the attack sends %d", name, pv.Lines, len(vals))
		}
	}
}
