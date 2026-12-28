package main

// R79 P62 — BApp Store ports.
//
// The Extensions → Store catalogue used to be a hand-written list inside extensions.go. This file
// adds the ported Burp extensions: one real .js file per extension under bapp/, embedded into the
// binary at build time and appended to extensionStoreCatalog(). Nothing is downloaded at runtime
// (the store toolbar still says so) — the upstream source was cloned once into analysis/bapp/repos
// and the port lives beside this file.
//
// File header (parsed, never executed):
//
//	//@id: bapp-js-miner
//	//@name: JS Miner
//	//@burp: JS Miner — Mina M. Edwar          (the BApp Store row this port answers)
//	//@author: Mina M. Edwar · dkproxy port
//	//@version: 1.0.0
//	//@source: https://github.com/PortSwigger/js-miner (420c566)
//	//@license: MIT
//	//@hooks: scanCheck
//	//@description: one line, shown on the store card
//
// A missing name or description keeps the file out of the catalogue (a store card with no name is a
// bug, not a fallback), so TestBappPortHeaders fails loudly instead of shipping a blank entry.

import (
	"embed"
	"sort"
	"strings"
)

//go:embed bapp/*.js
var bappPortFS embed.FS

const bappPortDir = "bapp"

// BappPortMeta is the parsed //@ header of one ported extension.
type BappPortMeta struct {
	File        string
	ID          string
	Name        string
	Burp        string
	Author      string
	Version     string
	Source      string
	License     string
	Hooks       string
	Description string
}

// parseBappHeader reads the //@key: value lines from the top of a port file. Only the first 40 lines
// are considered, so a //@ inside the code can never rewrite the card.
func parseBappHeader(file, body string) BappPortMeta {
	m := BappPortMeta{File: file}
	lines := strings.Split(body, "\n")
	if len(lines) > 40 {
		lines = lines[:40]
	}
	for _, raw := range lines {
		line := strings.TrimSpace(strings.TrimRight(raw, "\r"))
		if !strings.HasPrefix(line, "//@") {
			continue
		}
		rest := strings.TrimPrefix(line, "//@")
		i := strings.Index(rest, ":")
		if i < 0 {
			continue
		}
		key := strings.ToLower(strings.TrimSpace(rest[:i]))
		val := strings.TrimSpace(rest[i+1:])
		switch key {
		case "id":
			m.ID = val
		case "name":
			m.Name = val
		case "burp":
			m.Burp = val
		case "author":
			m.Author = val
		case "version":
			m.Version = val
		case "source":
			m.Source = val
		case "license":
			m.License = val
		case "hooks":
			m.Hooks = val
		case "description":
			m.Description = val
		}
	}
	if m.ID == "" {
		m.ID = "bapp-" + strings.TrimSuffix(file, ".js")
	}
	return m
}

// bappPortMetas lists every embedded port, sorted by the BApp Store name so the catalogue order is
// stable across runs (ReadDir sorts by filename, which is the slug).
func bappPortMetas() []BappPortMeta {
	entries, err := bappPortFS.ReadDir(bappPortDir)
	if err != nil {
		return nil
	}
	out := []BappPortMeta{}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".js") {
			continue
		}
		b, err := bappPortFS.ReadFile(bappPortDir + "/" + e.Name())
		if err != nil {
			continue
		}
		m := parseBappHeader(e.Name(), string(b))
		if strings.TrimSpace(m.Name) == "" || strings.TrimSpace(m.Description) == "" {
			continue
		}
		out = append(out, m)
	}
	sort.SliceStable(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out
}

// bappStoreCatalog turns the embedded ports into Store catalogue entries: kind script, language
// javascript (the goja Extender API), body = the .js file verbatim.
func bappStoreCatalog() []ExtensionStoreItem {
	metas := bappPortMetas()
	out := make([]ExtensionStoreItem, 0, len(metas))
	for _, m := range metas {
		b, err := bappPortFS.ReadFile(bappPortDir + "/" + m.File)
		if err != nil {
			continue
		}
		author := m.Author
		if author == "" {
			author = "dkproxy"
		}
		out = append(out, ExtensionStoreItem{
			ID:          m.ID,
			Name:        m.Name,
			Kind:        "script",
			Language:    "javascript",
			Description: m.Description,
			Author:      author,
			Version:     m.Version,
			Body:        string(b),
		})
	}
	return out
}

// bappPortByID returns the metadata of one port (used by the README table and the tests).
func bappPortByID(id string) (BappPortMeta, bool) {
	for _, m := range bappPortMetas() {
		if m.ID == id {
			return m, true
		}
	}
	return BappPortMeta{}, false
}
