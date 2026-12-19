package main

// R78 B3 (P1-13): Intruder payload lists, generators and result options.
//
// (a) directory payload lists — a payload set of type directory_file reads one file out of a
//     chosen directory; ListPayloadDirectory exposes the files (name/size/lines) to the UI. Every
//     path is resolved server-side: a bare file name, an existing directory, a size cap and a
//     containment check, so a traversal attempt ("../../etc/passwd", "..\\x", "a/b") is refused
//     rather than silently resolved.
// (b) extra generators — custom_iterator, character_substitution, illegal_unicode,
//     username_generator, bit_flipper and recursive_grep. Every one has a deterministic count so a
//     plan can be sized before anything is sent.
// (c) results options — ResultOrder and ResultColumns live on IntruderOptions (so they round-trip
//     inside a saved attack), and a followed redirect records FinalURL/Redirected on the result.

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

const (
	payloadMaxValues    = 200000
	payloadMaxFileBytes = 10 << 20 // 10 MiB per payload file
	payloadMaxDirFiles  = 500      // files exposed from one directory
)

// PayloadFile is one file inside a payload directory, as offered to the UI.
type PayloadFile struct {
	Name  string `json:"name"`
	Path  string `json:"path"`
	Size  int64  `json:"size"`
	Lines int    `json:"lines"`
}

// resolvePayloadFile validates a directory + bare file name and returns the absolute file path.
func resolvePayloadFile(dir, file string) (string, error) {
	dir = strings.TrimSpace(dir)
	file = strings.TrimSpace(file)
	if dir == "" {
		return "", errors.New("payload directory is empty")
	}
	if file == "" {
		return "", errors.New("payload file is empty")
	}
	if file != filepath.Base(file) || strings.ContainsAny(file, `/\`) || file == "." || file == ".." {
		return "", fmt.Errorf("payload file %q must be a bare file name inside the directory (path traversal is not allowed)", file)
	}
	absDir, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	st, err := os.Stat(absDir)
	if err != nil {
		return "", fmt.Errorf("payload directory %s: %w", absDir, err)
	}
	if !st.IsDir() {
		return "", fmt.Errorf("payload directory %s is not a directory", absDir)
	}
	full := filepath.Join(absDir, file)
	fst, err := os.Stat(full)
	if err != nil {
		return "", fmt.Errorf("payload file %s: %w", full, err)
	}
	if fst.IsDir() {
		return "", fmt.Errorf("payload file %s is a directory", full)
	}
	if fst.Size() > payloadMaxFileBytes {
		return "", fmt.Errorf("payload file %s is %d bytes, the limit is %d", file, fst.Size(), payloadMaxFileBytes)
	}
	// Defence in depth: the resolved path must still sit inside the directory.
	if rel, rerr := filepath.Rel(absDir, full); rerr != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return "", fmt.Errorf("payload file %q escapes the payload directory", file)
	}
	return full, nil
}

func readPayloadFileLines(path string) ([]string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	vals := make([]string, 0, 64)
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimRight(line, "\r")
		if line != "" {
			vals = append(vals, line)
		}
		if len(vals) > payloadMaxValues {
			return nil, fmt.Errorf("payload file has more than %d values", payloadMaxValues)
		}
	}
	return vals, nil
}

// ListPayloadDirectory returns the files in a directory that can be used as payload lists.
// Directories, hidden files and anything unreadable are skipped; the list is sorted by name.
func (a *App) ListPayloadDirectory(dir string) ([]PayloadFile, error) {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return nil, errors.New("payload directory is empty")
	}
	absDir, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	st, err := os.Stat(absDir)
	if err != nil {
		return nil, fmt.Errorf("payload directory %s: %w", absDir, err)
	}
	if !st.IsDir() {
		return nil, fmt.Errorf("payload directory %s is not a directory", absDir)
	}
	entries, err := os.ReadDir(absDir)
	if err != nil {
		return nil, err
	}
	out := make([]PayloadFile, 0, len(entries))
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || strings.HasPrefix(name, ".") {
			continue
		}
		info, ierr := e.Info()
		if ierr != nil || !info.Mode().IsRegular() {
			continue
		}
		if info.Size() > payloadMaxFileBytes {
			continue // too big to be a payload list, do not offer it
		}
		lines := 0
		if b, rerr := os.ReadFile(filepath.Join(absDir, name)); rerr == nil {
			for _, line := range strings.Split(string(b), "\n") {
				if strings.TrimRight(line, "\r") != "" {
					lines++
				}
			}
		} else {
			continue // unreadable
		}
		out = append(out, PayloadFile{Name: name, Path: filepath.Join(absDir, name), Size: info.Size(), Lines: lines})
		if len(out) > payloadMaxDirFiles {
			return nil, fmt.Errorf("payload directory has more than %d usable files", payloadMaxDirFiles)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func genDirectoryFile(spec PayloadSet) ([]string, error) {
	full, err := resolvePayloadFile(spec.Dir, spec.File)
	if err != nil {
		return nil, err
	}
	return readPayloadFileLines(full)
}

// genCustomIterator builds the cartesian product of the parts, formatted with the template
// ("{0}", "{1}", ... — default concatenates every part in order).
func genCustomIterator(spec PayloadSet) ([]string, error) {
	if len(spec.Parts) == 0 {
		return nil, errors.New("custom iterator needs at least one part")
	}
	columns := make([][]string, len(spec.Parts))
	for i, p := range spec.Parts {
		vals := make([]string, 0, len(p.Values))
		for _, v := range p.Values {
			vals = append(vals, v)
		}
		if len(vals) == 0 {
			from, to, step, pad := p.From, p.To, p.Step, p.Pad
			if step == 0 {
				step = 1
			}
			if from == 0 && to == 0 && pad == 0 {
				return nil, fmt.Errorf("custom iterator part %d is empty: give values or a from/to range", i+1)
			}
			if step > 0 && from > to {
				return nil, fmt.Errorf("custom iterator part %d has from %d > to %d with a positive step", i+1, from, to)
			}
			if step < 0 && from < to {
				return nil, fmt.Errorf("custom iterator part %d has from %d < to %d with a negative step", i+1, from, to)
			}
			for v := from; (step > 0 && v <= to) || (step < 0 && v >= to); v += step {
				if pad > 0 {
					vals = append(vals, fmt.Sprintf("%0*d", pad, v))
				} else {
					vals = append(vals, fmt.Sprintf("%d", v))
				}
				if len(vals) > payloadMaxValues {
					return nil, fmt.Errorf("custom iterator part %d has more than %d values", i+1, payloadMaxValues)
				}
			}
			if len(vals) == 0 {
				return nil, fmt.Errorf("custom iterator part %d produced no values", i+1)
			}
		}
		columns[i] = vals
	}
	template := spec.Template
	if template == "" {
		var b strings.Builder
		for i := range columns {
			fmt.Fprintf(&b, "{%d}", i)
		}
		template = b.String()
	}
	total := 1
	for _, c := range columns {
		if total > payloadMaxValues/len(c) {
			return nil, fmt.Errorf("custom iterator would produce more than %d payloads", payloadMaxValues)
		}
		total *= len(c)
	}
	out := make([]string, 0, total)
	idx := make([]int, len(columns))
	for {
		s := template
		for i, col := range columns {
			s = strings.ReplaceAll(s, fmt.Sprintf("{%d}", i), col[idx[i]])
		}
		out = append(out, s)
		// odometer: last position varies fastest
		pos := len(columns) - 1
		for pos >= 0 {
			idx[pos]++
			if idx[pos] < len(columns[pos]) {
				break
			}
			idx[pos] = 0
			pos--
		}
		if pos < 0 {
			break
		}
	}
	return out, nil
}

// genCharacterSubstitution replaces each character of Base in turn with every character in Subs.
func genCharacterSubstitution(spec PayloadSet) ([]string, error) {
	base := spec.Base
	if base == "" && len(spec.Values) > 0 {
		base = spec.Values[0]
	}
	if base == "" {
		return nil, errors.New("character substitution needs a base string")
	}
	subs := spec.Subs
	if subs == "" {
		return nil, errors.New("character substitution needs replacement characters (subs)")
	}
	runes := []rune(base)
	subRunes := []rune(subs)
	if len(runes)*len(subRunes) > payloadMaxValues {
		return nil, fmt.Errorf("character substitution would produce %d payloads, the limit is %d", len(runes)*len(subRunes), payloadMaxValues)
	}
	out := make([]string, 0, len(runes)*len(subRunes))
	for i := range runes {
		for _, r := range subRunes {
			cp := make([]rune, len(runes))
			copy(cp, runes)
			cp[i] = r
			out = append(out, string(cp))
		}
	}
	return out, nil
}

// illegalUnicodePayloads is a fixed, deterministic set of malformed/ambiguous encodings: overlong
// UTF-8 forms of '/' and '.', a surrogate, a codepoint above U+10FFFF, percent-encoded variants,
// and bidi/fullwidth lookalikes. Same list every run so the plan count is stable.
var illegalUnicodePayloads = []string{
	"\x00",
	"\xc0\xaf",
	"\xe0\x80\xaf",
	"\xf0\x80\x80\xaf",
	"\xc0\xae",
	"\xc0\x81",
	"\xed\xa0\x80",
	"\xf4\x90\x80\x80",
	"\xfe\xff",
	"%C0%AF",
	"%E0%80%AF",
	"%c0%ae",
	"%ed%a0%80",
	"..%c0%af",
	"..%ef%bc%8f",
	"\u202e",
	"\uff0e",
	"\uff0f",
}

func genIllegalUnicode(spec PayloadSet) ([]string, error) {
	n := spec.Count
	if n <= 0 || n > len(illegalUnicodePayloads) {
		n = len(illegalUnicodePayloads)
	}
	out := make([]string, n)
	copy(out, illegalUnicodePayloads[:n])
	return out, nil
}

// genUsername splits each name into first/last and emits first.last, flast, f.last, first_last and
// firstlast, each with an optional numeric suffix range (1..NumericSuffix).
func genUsername(spec PayloadSet) ([]string, error) {
	if len(spec.Names) == 0 {
		return nil, errors.New("username generator needs at least one name")
	}
	out := make([]string, 0, len(spec.Names)*5)
	for _, raw := range spec.Names {
		name := strings.TrimSpace(raw)
		if name == "" {
			continue
		}
		var first, last string
		switch {
		case strings.Contains(name, "."):
			parts := strings.SplitN(name, ".", 2)
			first, last = parts[0], parts[1]
		case strings.ContainsAny(name, " \t_"):
			fields := strings.Fields(strings.ReplaceAll(name, "_", " "))
			first = fields[0]
			if len(fields) > 1 {
				last = fields[len(fields)-1]
			}
		default:
			first = name
		}
		first = strings.ToLower(first)
		last = strings.ToLower(last)
		forms := []string{}
		if last == "" {
			forms = append(forms, first)
		} else {
			forms = append(forms,
				first+"."+last,
				string(first[0])+last,
				string(first[0])+"."+last,
				first+"_"+last,
				first+last,
			)
		}
		for _, f := range forms {
			if f == "" {
				continue
			}
			out = append(out, f)
			for n := 1; n < spec.NumericSuffix; n++ {
				out = append(out, fmt.Sprintf("%s%d", f, n))
			}
			if len(out) > payloadMaxValues {
				return nil, fmt.Errorf("username generator produced more than %d payloads", payloadMaxValues)
			}
		}
	}
	if len(out) == 0 {
		return nil, errors.New("username generator produced no payloads")
	}
	return out, nil
}

// genBitFlipper flips each bit of every byte of Base, position by position.
func genBitFlipper(spec PayloadSet) ([]string, error) {
	base := spec.Base
	if base == "" && len(spec.Values) > 0 {
		base = spec.Values[0]
	}
	if base == "" {
		return nil, errors.New("bit flipper needs a base string")
	}
	if len(base)*8 > payloadMaxValues {
		return nil, fmt.Errorf("bit flipper would produce %d payloads, the limit is %d", len(base)*8, payloadMaxValues)
	}
	out := make([]string, 0, len(base)*8)
	for i := 0; i < len(base); i++ {
		for b := 0; b < 8; b++ {
			buf := []byte(base)
			buf[i] ^= 1 << uint(b)
			out = append(out, string(buf))
		}
	}
	return out, nil
}

// genRecursiveGrep returns the seed values; more payloads are extracted from responses while the
// attack runs (see extractRecursivePayloads).
func genRecursiveGrep(spec PayloadSet) ([]string, error) {
	seeds := spec.Seed
	if len(seeds) == 0 {
		seeds = spec.Values
	}
	if len(seeds) == 0 {
		return nil, errors.New("recursive grep needs at least one seed value")
	}
	if strings.TrimSpace(spec.Pattern) == "" {
		return nil, errors.New("recursive grep needs a pattern")
	}
	if _, err := regexp.Compile(spec.Pattern); err != nil {
		return nil, fmt.Errorf("recursive grep pattern is not a valid regular expression: %v", err)
	}
	return seeds, nil
}

// extractRecursivePayloads returns the matches of pattern in body that are not already in seen.
func extractRecursivePayloads(pattern, body string, seen map[string]bool) []string {
	if strings.TrimSpace(pattern) == "" || body == "" {
		return nil
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return nil
	}
	var out []string
	for _, m := range re.FindAllString(body, 200) {
		m = strings.TrimSpace(m)
		if m == "" || seen[m] {
			continue
		}
		seen[m] = true
		out = append(out, m)
		if len(out) >= 100 {
			break
		}
	}
	return out
}

// SortIntruderResults returns a copy of results in the requested order. "plan" and "" keep the
// original plan order; the others sort by that field with the plan index as a stable tie-break.
func SortIntruderResults(results []IntruderResult, order string) []IntruderResult {
	out := make([]IntruderResult, len(results))
	copy(out, results)
	switch strings.ToLower(strings.TrimSpace(order)) {
	case "status":
		sort.SliceStable(out, func(i, j int) bool { return out[i].Status < out[j].Status })
	case "length":
		sort.SliceStable(out, func(i, j int) bool { return out[i].BodyLen < out[j].BodyLen })
	case "duration":
		sort.SliceStable(out, func(i, j int) bool { return out[i].DurationMs < out[j].DurationMs })
	}
	return out
}
