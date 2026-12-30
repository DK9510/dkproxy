package main

// R79 P67 — Intruder → Payloads → Runtime file: browse the filesystem for the wordlist instead of
// typing an absolute path.
//
//	App.BrowseFilesystem(dir)  one directory as the in-app file browser shows it: the resolved path,
//	                           its parent, the roots to jump to (home / desktop / drives) and the
//	                           entries — directories first, then files, both by name. An empty dir
//	                           opens the home directory; a path that does not exist (or is a file)
//	                           falls back to the nearest existing directory and says why in Note.
//	App.PayloadFilePreview(p)  reads the chosen text file: the payload count (non-empty lines, the
//	                           same rule expandPayloadSet uses for type "file"), its size and the
//	                           first payloads — so the pane can show "Payload count: N" like Burp.
//
// Both are read-only and local: nothing is written and no request is made.

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const (
	fsBrowseMaxEntries = 2000 // entries returned for one directory
	fsPreviewHead      = 5    // payload preview lines returned
)

// FsEntry is one row of a directory listing.
type FsEntry struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	IsDir  bool   `json:"isDir"`
	Size   int64  `json:"size"`
	Hidden bool   `json:"hidden,omitempty"`
}

// FsListing is one directory as the file browser shows it.
type FsListing struct {
	Dir       string    `json:"dir"`
	Parent    string    `json:"parent"`
	Sep       string    `json:"sep"`
	Home      string    `json:"home"`
	Desktop   string    `json:"desktop,omitempty"`
	Roots     []string  `json:"roots"`
	Entries   []FsEntry `json:"entries"`
	Truncated bool      `json:"truncated,omitempty"`
	Note      string    `json:"note,omitempty"`
	Error     string    `json:"error"`
}

// PayloadFilePreview is the probe of one payload file.
type PayloadFilePreview struct {
	Path  string   `json:"path"`
	OK    bool     `json:"ok"`
	IsDir bool     `json:"isDir,omitempty"`
	Size  int64    `json:"size"`
	Lines int      `json:"lines"`
	Head  []string `json:"head,omitempty"`
	Error string   `json:"error"`
}

// expandHomePath resolves a leading "~" against the user's home directory; every other path is
// returned unchanged (so a relative path still resolves against the working directory).
func expandHomePath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return ""
	}
	if p != "~" && !strings.HasPrefix(p, "~/") && !strings.HasPrefix(p, `~\`) {
		return p
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return p
	}
	if p == "~" {
		return home
	}
	rest := p[2:]
	if rest == "" {
		return home
	}
	return filepath.Join(home, rest)
}

// fsRoots lists the places the browser offers as one-click jumps: on Windows every drive letter that
// exists, elsewhere just "/".
func fsRoots() []string {
	if os.PathSeparator != '\\' {
		return []string{"/"}
	}
	out := []string{}
	for c := 'A'; c <= 'Z'; c++ {
		root := string(c) + `:\`
		if st, err := os.Stat(root); err == nil && st.IsDir() {
			out = append(out, root)
		}
	}
	if len(out) == 0 {
		out = append(out, `C:\`)
	}
	return out
}

// BrowseFilesystem returns one directory for the in-app file browser.
func (a *App) BrowseFilesystem(dir string) FsListing {
	sep := string(os.PathSeparator)
	out := FsListing{Sep: sep, Roots: fsRoots(), Entries: []FsEntry{}}
	if home, err := os.UserHomeDir(); err == nil {
		out.Home = home
		if st, serr := os.Stat(filepath.Join(home, "Desktop")); serr == nil && st.IsDir() {
			out.Desktop = filepath.Join(home, "Desktop")
		}
	}
	report := strings.TrimSpace(dir)
	if report == "" {
		report = out.Home
	}
	if report == "" {
		report = "."
	}
	report = expandHomePath(report)
	abs, aerr := filepath.Abs(report)
	if aerr != nil {
		out.Error = aerr.Error()
		return out
	}
	// Walk up to the nearest existing directory; remember why we moved.
	probe := abs
	note := ""
	for {
		st, serr := os.Stat(probe)
		if serr == nil && st.IsDir() {
			break
		}
		if serr == nil && !st.IsDir() {
			note = fmt.Sprintf("%s is a file — showing its directory", probe)
		}
		parent := filepath.Dir(probe)
		if parent == probe {
			out.Error = fmt.Sprintf("cannot open %s: no existing directory above it", abs)
			return out
		}
		probe = parent
	}
	if probe != abs && note == "" {
		note = fmt.Sprintf("%s does not exist — showing the nearest directory", abs)
	}
	out.Dir = probe
	out.Note = note
	if parent := filepath.Dir(probe); parent != probe {
		out.Parent = parent
	}
	entries, rerr := os.ReadDir(probe)
	if rerr != nil {
		out.Error = rerr.Error()
		return out
	}
	dirs := []FsEntry{}
	files := []FsEntry{}
	for _, e := range entries {
		name := e.Name()
		ent := FsEntry{Name: name, Path: filepath.Join(probe, name), IsDir: e.IsDir(), Hidden: strings.HasPrefix(name, ".")}
		if info, ierr := e.Info(); ierr == nil {
			ent.Size = info.Size()
			if info.Mode()&os.ModeSymlink != 0 {
				// a symlink: follow it to decide dir vs file so the browser can open it
				if st, serr := os.Stat(ent.Path); serr == nil {
					ent.IsDir = st.IsDir()
					ent.Size = st.Size()
				}
			}
		}
		if ent.IsDir {
			dirs = append(dirs, ent)
		} else {
			files = append(files, ent)
		}
	}
	byName := func(list []FsEntry) {
		sort.SliceStable(list, func(i, j int) bool {
			a, b := strings.ToLower(list[i].Name), strings.ToLower(list[j].Name)
			if a == b {
				return list[i].Name < list[j].Name
			}
			return a < b
		})
	}
	byName(dirs)
	byName(files)
	out.Entries = append(dirs, files...)
	if len(out.Entries) > fsBrowseMaxEntries {
		out.Entries = out.Entries[:fsBrowseMaxEntries]
		out.Truncated = true
	}
	return out
}

// PayloadFilePreview probes a payload file: is it readable, how many payloads does it hold (non-empty
// lines, the same rule expandPayloadSet applies to type "file") and what are the first few.
func (a *App) PayloadFilePreview(path string) PayloadFilePreview {
	p := strings.TrimSpace(path)
	out := PayloadFilePreview{Path: p}
	if p == "" {
		out.Error = "no file chosen"
		return out
	}
	p = expandHomePath(p)
	abs, err := filepath.Abs(p)
	if err != nil {
		out.Error = err.Error()
		return out
	}
	out.Path = abs
	st, err := os.Stat(abs)
	if err != nil {
		out.Error = fmt.Sprintf("cannot read %s: %v", abs, err)
		return out
	}
	if st.IsDir() {
		out.IsDir = true
		out.Error = fmt.Sprintf("%s is a directory — choose the payload file inside it", abs)
		return out
	}
	out.Size = st.Size()
	// R79 P68 — no payload-count limit and no file-size limit: the file is streamed line by line with
	// the same reader the attack uses, so a wordlist of any length is counted without loading it as
	// one string, and only the first payloads are kept for the preview.
	f, oerr := os.Open(abs)
	if oerr != nil {
		out.Error = fmt.Sprintf("cannot read %s: %v", abs, oerr)
		return out
	}
	defer f.Close()
	head := make([]string, 0, fsPreviewHead)
	n := 0
	rd := bufio.NewReaderSize(f, 1<<20)
	for {
		line, rerr := rd.ReadString('\n')
		if line != "" {
			line = strings.TrimRight(line, "\r\n")
			if line != "" {
				n++
				if len(head) < fsPreviewHead {
					head = append(head, line)
				}
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			out.Error = fmt.Sprintf("cannot read %s: %v", abs, rerr)
			out.Lines = n
			return out
		}
	}
	out.Lines = n
	out.Head = head
	if n == 0 {
		out.Error = "the file has no payloads — every line is empty"
		return out
	}
	out.OK = true
	return out
}
