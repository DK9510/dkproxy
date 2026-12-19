package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

// Comparer: line/word/semantic/hex text comparison for the Comparer tab (ported from the legacy
// Rust comparer, with an added JSON-aware semantic mode and side-by-side-friendly DiffLine data).

type DiffLine struct {
	Tag   string `json:"tag"` // equal | insert | delete
	Value string `json:"value"`
}

type DiffResult struct {
	Mode        string     `json:"mode"`
	Lines       []DiffLine `json:"lines"`
	Added       int        `json:"added"`
	Removed     int        `json:"removed"`
	Unchanged   int        `json:"unchanged"`
	LeftLen     int        `json:"leftLen"`
	RightLen    int        `json:"rightLen"`
	Differences int        `json:"differences"`
	Normalized  bool       `json:"normalized"` // semantic mode: JSON was pretty-normalized first
	Note        string     `json:"note"`
	Error       string     `json:"error"`
}

type ByteRange struct {
	Offset int    `json:"offset"`
	Left   string `json:"left"`
	Right  string `json:"right"`
}

type HexDiffResult struct {
	LeftLen         int         `json:"leftLen"`
	RightLen        int         `json:"rightLen"`
	FirstDifference int         `json:"firstDifference"` // -1 when identical
	DifferingBytes  int         `json:"differingBytes"`
	LeftHex         string      `json:"leftHex"`
	RightHex        string      `json:"rightHex"`
	Ranges          []ByteRange `json:"ranges"`
}

const maxDiffTokens = 1500

var wordRe = regexp.MustCompile(`\s+|[[:alnum:]_]+|[^[:alnum:]_[:space:]]`)

func lcsDiff(a, b []string) ([]DiffLine, error) {
	if len(a) > maxDiffTokens || len(b) > maxDiffTokens {
		return nil, fmt.Errorf("too many items to diff (%d vs %d; limit %d each) — compare a smaller excerpt or use Hex mode", len(a), len(b), maxDiffTokens)
	}
	n, m := len(a), len(b)
	// DP table of LCS lengths: (n+1) x (m+1), flattened.
	dp := make([]int32, (n+1)*(m+1))
	idx := func(i, j int) int { return i*(m+1) + j }
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			if a[i] == b[j] {
				dp[idx(i, j)] = dp[idx(i+1, j+1)] + 1
			} else if dp[idx(i+1, j)] >= dp[idx(i, j+1)] {
				dp[idx(i, j)] = dp[idx(i+1, j)]
			} else {
				dp[idx(i, j)] = dp[idx(i, j+1)]
			}
		}
	}
	out := make([]DiffLine, 0, n+m)
	i, j := 0, 0
	for i < n && j < m {
		if a[i] == b[j] {
			out = append(out, DiffLine{Tag: "equal", Value: a[i]})
			i++
			j++
		} else if dp[idx(i+1, j)] >= dp[idx(i, j+1)] {
			out = append(out, DiffLine{Tag: "delete", Value: a[i]})
			i++
		} else {
			out = append(out, DiffLine{Tag: "insert", Value: b[j]})
			j++
		}
	}
	for ; i < n; i++ {
		out = append(out, DiffLine{Tag: "delete", Value: a[i]})
	}
	for ; j < m; j++ {
		out = append(out, DiffLine{Tag: "insert", Value: b[j]})
	}
	return out, nil
}

func summarizeDiff(mode string, left, right string, items []DiffLine, normalized bool, note string) DiffResult {
	r := DiffResult{Mode: mode, Lines: items, LeftLen: len(left), RightLen: len(right), Normalized: normalized, Note: note}
	if r.Lines == nil {
		r.Lines = []DiffLine{}
	}
	for _, it := range items {
		switch it.Tag {
		case "insert":
			r.Added++
		case "delete":
			r.Removed++
		default:
			r.Unchanged++
		}
	}
	r.Differences = r.Added + r.Removed
	return r
}

func prettyJSONIfValid(s string) (string, bool) {
	var v any
	if err := json.Unmarshal([]byte(s), &v); err != nil {
		return s, false
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetIndent("", "  ")
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return s, false
	}
	return strings.TrimRight(buf.String(), "\n"), true
}

// CompareText compares two texts in lines / words / semantic / hex-ish text modes.
func CompareText(left, right, mode string) DiffResult {
	mode = strings.ToLower(strings.TrimSpace(mode))
	if mode == "" {
		mode = "lines"
	}
	switch mode {
	case "words":
		aw := wordRe.FindAllString(left, -1)
		bw := wordRe.FindAllString(right, -1)
		items, err := lcsDiff(aw, bw)
		if err != nil {
			return DiffResult{Mode: mode, Lines: []DiffLine{}, LeftLen: len(left), RightLen: len(right), Error: err.Error()}
		}
		return summarizeDiff("words", left, right, items, false, "Word-level diff; whitespace tokens are preserved.")
	case "semantic":
		nl, nlOK := prettyJSONIfValid(left)
		nr, nrOK := prettyJSONIfValid(right)
		note := ""
		if !nlOK || !nrOK {
			note = "One or both inputs are not valid JSON — compared as plain lines."
		} else {
			note = "JSON pretty-normalized: whitespace and key order are preserved as written; formatting differences are ignored."
		}
		items, err := lcsDiff(strings.Split(nl, "\n"), strings.Split(nr, "\n"))
		if err != nil {
			return DiffResult{Mode: "semantic", Lines: []DiffLine{}, LeftLen: len(left), RightLen: len(right), Error: err.Error()}
		}
		return summarizeDiff("semantic", left, right, items, nlOK && nrOK, note)
	default: // lines
		items, err := lcsDiff(strings.Split(left, "\n"), strings.Split(right, "\n"))
		if err != nil {
			return DiffResult{Mode: "lines", Lines: []DiffLine{}, LeftLen: len(left), RightLen: len(right), Error: err.Error()}
		}
		return summarizeDiff("lines", left, right, items, false, "Line-level diff.")
	}
}

// CompareHex reports byte-level differences for two text inputs (UTF-8 bytes).
func CompareHex(left, right string) HexDiffResult {
	l := []byte(left)
	r := []byte(right)
	res := HexDiffResult{LeftLen: len(l), RightLen: len(r), FirstDifference: -1, Ranges: []ByteRange{}}
	res.LeftHex = fmt.Sprintf("%x", l[:minInt(len(l), 256)])
	res.RightHex = fmt.Sprintf("%x", r[:minInt(len(r), 256)])
	n := len(l)
	if len(r) > n {
		n = len(r)
	}
	for i := 0; i < n; i++ {
		var lb, rb byte
		var lok, rok bool
		if i < len(l) {
			lb, lok = l[i], true
		}
		if i < len(r) {
			rb, rok = r[i], true
		}
		if lok == rok && (!lok || lb == rb) {
			continue
		}
		if res.FirstDifference < 0 {
			res.FirstDifference = i
		}
		start := i
		for i < n {
			var a, b byte
			var aok, bok bool
			if i < len(l) {
				a, aok = l[i], true
			}
			if i < len(r) {
				b, bok = r[i], true
			}
			if aok == bok && (!aok || a == b) {
				break
			}
			res.DifferingBytes++
			i++
		}
		end := i
		if len(res.Ranges) < 50 {
			res.Ranges = append(res.Ranges, ByteRange{
				Offset: start,
				Left:   fmt.Sprintf("%x", l[minInt(start, len(l)):minInt(end, len(l))]),
				Right:  fmt.Sprintf("%x", r[minInt(start, len(r)):minInt(end, len(r))]),
			})
		}
	}
	return res
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
