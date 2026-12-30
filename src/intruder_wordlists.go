package main

import (
	"embed"
	"fmt"
	"strings"
	"sync"
)

// R79 P29 — Burp Suite's built-in Intruder payload lists (the "Add from list..." dropdown).
//
// The 33 lists below are extracted byte-exact from Burp Suite Pro 2026.12.4
// (resources/PayloadStrings/*.pay inside burpsuite.jar): Burp's 14 sample entries, in Burp's order,
// plus every other list that is <= 25 KB. The huge generated ones (4-12 letter words, path
// traversal, interesting files and directories, user agents) are not embedded — see README §R79 P29.
// Two deliberately invalid-UTF-8 payloads in "Fuzzing - SQL injection" are dropped: a JS string
// cannot carry them through JSON (the file says so in the README).
//
//go:embed intruder_wordlists/*.txt
var intruderWordlistFS embed.FS

// IntruderWordlist is one entry of the "Add from list..." dropdown.
type IntruderWordlist struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	File  string `json:"file"`
	Count int    `json:"count"`
	Group string `json:"group"` // "sample" = Burp's dropdown entries, "more" = the rest
}

// intruderWordlistTable is the registry: Burp's display name, the embedded file, and the group.
// The first block is Burp's own dropdown order.
var intruderWordlistTable = []struct{ ID, Name, File string }{
	// Burp's "Add from list..." sample lists (Burp's order)
	{"fuzzing-quick", "Fuzzing - quick", "fuzzing-quick.txt"},
	{"fuzzing-full", "Fuzzing - full", "fuzzing-full.txt"},
	{"usernames", "Usernames", "usernames.txt"},
	{"passwords", "Passwords", "passwords.txt"},
	{"short-words", "Short words", "short-words.txt"},
	{"a-z", "a-z", "a-z.txt"},
	{"a-z-uppercase", "A-Z", "a-z-uppercase.txt"},
	{"0-9", "0-9", "0-9.txt"},
	{"directories-short", "Directories - short", "directories-short.txt"},
	{"directories-long", "Directories - long", "directories-long.txt"},
	{"filenames-short", "Filenames - short", "filenames-short.txt"},
	{"filenames-long", "Filenames - long", "filenames-long.txt"},
	{"extensions-short", "Extensions - short", "extensions-short.txt"},
	{"extensions-long", "Extensions - long", "extensions-long.txt"},
	// Everything else <= 25 KB, alphabetical
	{"3-letter-words", "3 letter words", "3-letter-words.txt"},
	{"cgi-scripts", "CGI scripts", "cgi-scripts.txt"},
	{"form-field-names-short", "Form field names - short", "form-field-names-short.txt"},
	{"form-field-values", "Form field values", "form-field-values.txt"},
	{"format-strings", "Format strings", "format-strings.txt"},
	{"fuzzing-json_xml-injection", "Fuzzing - JSON_XML injection", "fuzzing-json_xml-injection.txt"},
	{"fuzzing-sql-injection", "Fuzzing - SQL injection", "fuzzing-sql-injection.txt"},
	{"fuzzing-xss", "Fuzzing - XSS", "fuzzing-xss.txt"},
	{"fuzzing-email-splitting-attacks", "Fuzzing - email splitting attacks", "fuzzing-email-splitting-attacks.txt"},
	{"fuzzing-out-of-band", "Fuzzing - out-of-band", "fuzzing-out-of-band.txt"},
	{"fuzzing-template-injection", "Fuzzing - template injection", "fuzzing-template-injection.txt"},
	{"http-headers", "HTTP headers", "http-headers.txt"},
	{"http-verbs", "HTTP verbs", "http-verbs.txt"},
	{"iis-files-and-directories", "IIS files and directories", "iis-files-and-directories.txt"},
	{"local-files-java", "Local files - Java", "local-files-java.txt"},
	{"local-files-linux", "Local files - Linux", "local-files-linux.txt"},
	{"local-files-windows", "Local files - Windows", "local-files-windows.txt"},
	{"ssrf-targets", "SSRF targets", "ssrf-targets.txt"},
	{"server-side-variable-names", "Server-side variable names", "server-side-variable-names.txt"},
}

// IntruderWordlistEngine holds the parsed lists: loaded once on first use.
type IntruderWordlistEngine struct {
	once   sync.Once
	meta   []IntruderWordlist
	values map[string][]string
	err    error
}

var intruderWordlists = &IntruderWordlistEngine{}

const intruderWordlistSampleCount = 14

func (e *IntruderWordlistEngine) load() {
	e.once.Do(func() {
		e.values = make(map[string][]string, len(intruderWordlistTable))
		e.meta = make([]IntruderWordlist, 0, len(intruderWordlistTable))
		for i, row := range intruderWordlistTable {
			raw, err := intruderWordlistFS.ReadFile("intruder_wordlists/" + row.File)
			if err != nil {
				// A missing embedded file is a build mistake, not a runtime condition: record it so
				// IntruderWordlists/IntruderWordlistValues report it instead of silently shrinking.
				if e.err == nil {
					e.err = fmt.Errorf("payload list %q: %w", row.Name, err)
				}
				continue
			}
			vals := intruderWordlistSplit(string(raw))
			e.values[row.ID] = vals
			group := "more"
			if i < intruderWordlistSampleCount {
				group = "sample"
			}
			e.meta = append(e.meta, IntruderWordlist{ID: row.ID, Name: row.Name, File: row.File, Count: len(vals), Group: group})
		}
	})
}

// intruderWordlistSplit turns an embedded list file into payload values: one per line, no trailing
// empty entry. Blank lines inside a list are kept (Burp's "Form field values" list has one).
func intruderWordlistSplit(raw string) []string {
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	lines := strings.Split(raw, "\n")
	for len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) == 1 && lines[0] == "" {
		return nil
	}
	return lines
}

// IntruderWordlists returns Burp's built-in payload lists for the "Add from list..." dropdown.
func (a *App) IntruderWordlists() []IntruderWordlist {
	intruderWordlists.load()
	if intruderWordlists.err != nil {
		return nil
	}
	out := make([]IntruderWordlist, len(intruderWordlists.meta))
	copy(out, intruderWordlists.meta)
	return out
}

// IntruderWordlistValues returns every payload of one built-in list.
func (a *App) IntruderWordlistValues(id string) ([]string, error) {
	intruderWordlists.load()
	if intruderWordlists.err != nil {
		return nil, intruderWordlists.err
	}
	key := strings.TrimSpace(id)
	vals, ok := intruderWordlists.values[key]
	if !ok {
		return nil, fmt.Errorf("unknown payload list %q", id)
	}
	out := make([]string, len(vals))
	copy(out, vals)
	return out, nil
}
