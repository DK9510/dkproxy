package main

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// Sequencer: statistical randomness analysis of session-token samples (see Open Suite parity
// plan P2). Own Go implementation of standard Shannon / FIPS 140-2 / chi-square / serial /
// spectral / compression tests; no Open Suite code is used.

type SequencerOptions struct {
	DecodeBase64          bool   `json:"decodeBase64"`
	IgnoreLengthDeviation int    `json:"ignoreLengthDeviation"`
	PadShort              bool   `json:"padShort"`
	PadChar               string `json:"padChar"`
	// EnabledTests (R64) selects which randomness tests run: nil/empty = the full battery;
	// otherwise only the listed test keys run (the "bits" info row travels with "entropy").
	EnabledTests []string `json:"enabledTests,omitempty"`
}

type SequencerRequest struct {
	Tokens  []string         `json:"tokens"`
	Options SequencerOptions `json:"options"`
}

type SequencerTest struct {
	Key     string `json:"key"`
	Name    string `json:"name"`
	Group   string `json:"group"`  // entropy | fips | additional | structure
	Status  string `json:"status"` // pass | weak | fail | info
	Value   string `json:"value"`
	Summary string `json:"summary"`
	Detail  string `json:"detail"`
}

type SequencerChar struct {
	Byte    int     `json:"byte"`
	Display string  `json:"display"`
	Count   int     `json:"count"`
	Percent float64 `json:"percent"`
}

type SequencerResult struct {
	Error           string          `json:"error"`
	TokenCount      int             `json:"tokenCount"`
	InputCount      int             `json:"inputCount"`
	FilteredCount   int             `json:"filteredCount"`
	PaddedCount     int             `json:"paddedCount"`
	Shortest        int             `json:"shortest"`
	Longest         int             `json:"longest"`
	CommonLength    int             `json:"commonLength"`
	TotalBytes      int             `json:"totalBytes"`
	BitCount        int             `json:"bitCount"`
	UniqueChars     int             `json:"uniqueChars"`
	Entropy         float64         `json:"entropy"`
	MaxEntropy      float64         `json:"maxEntropy"`
	EntropyRatio    float64         `json:"entropyRatio"`
	EntropyPerToken float64         `json:"entropyPerToken"`
	EntropyGrade    string          `json:"entropyGrade"`
	Reliability     string          `json:"reliability"`
	Verdict         string          `json:"verdict"`
	VerdictLevel    string          `json:"verdictLevel"` // good | review | poor
	VerdictDetail   string          `json:"verdictDetail"`
	Passed          int             `json:"passed"`
	Failed          int             `json:"failed"`
	Weak            int             `json:"weak"`
	Info            int             `json:"info"`
	TestsRun        int             `json:"testsRun,omitempty"`   // R64: number of tests that ran
	TestsTotal      int             `json:"testsTotal,omitempty"` // R64: full battery size before filtering
	Warnings        []string        `json:"warnings"`
	Tests           []SequencerTest `json:"tests"`
	Chars           []SequencerChar `json:"chars"`
}

type SequencerCaptureRequest struct {
	URL        string   `json:"url"`
	Method     string   `json:"method"`
	Headers    []Header `json:"headers"`
	Body       string   `json:"body"`
	TokenRegex string   `json:"tokenRegex"`
	Count      int      `json:"count"`
	DelayMs    int      `json:"delayMs"`
	Threads    int      `json:"threads"`    // R64: parallel capture workers (1..16, default 1)
	ThrottleMs int      `json:"throttleMs"` // R64: extra per-request pause in ms (added to DelayMs)
}

type SequencerCaptureResult struct {
	Tokens   []string `json:"tokens"`
	Requests int      `json:"requests"`
	Failures int      `json:"failures"`
	Error    string   `json:"error"`
	Detail   string   `json:"detail"`
}

func seqFmt(v float64) string {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return "n/a"
	}
	return fmt.Sprintf("%.4f", v)
}

func seqPct(v float64) string {
	return fmt.Sprintf("%.1f%%", v*100)
}

func seqPadByte(spec string) (byte, error) {
	spec = strings.TrimSpace(spec)
	if spec == "" {
		return '0', nil
	}
	if len([]rune(spec)) == 1 {
		r := []rune(spec)[0]
		if r > 255 {
			return 0, fmt.Errorf("pad character must be a single byte or 2-digit hex code")
		}
		return byte(r), nil
	}
	if len(spec) == 2 {
		var b byte
		if _, err := fmt.Sscanf(strings.ToLower(spec), "%02x", &b); err == nil {
			return b, nil
		}
	}
	return 0, fmt.Errorf("pad character must be a single character or 2-digit hex code (e.g. 00)")
}

func decodeB64Token(t string) ([]byte, bool) {
	clean := strings.TrimSpace(t)
	clean = strings.NewReplacer("-", "+", "_", "/", "\r", "", "\n", "", " ", "", "\t", "").Replace(clean)
	clean = strings.TrimRight(clean, "=")
	if clean == "" {
		return nil, false
	}
	if b, err := base64.RawStdEncoding.DecodeString(clean); err == nil {
		return b, true
	}
	return nil, false
}

// seqPrepare turns raw lines into the byte tokens that are analysed: trim/skip empty lines,
// optional tolerant Base64 decode (fallback: keep original), optional length-deviation filter
// around the most common length (ties prefer the longer length), optional right padding to the
// longest token with a single byte / 2-digit hex pad.
func seqPrepare(raw []string, o SequencerOptions) (tokens [][]byte, inputCount, filtered, padded int, warnings []string, err error) {
	tokens = make([][]byte, 0, len(raw))
	badB64 := 0
	for _, line := range raw {
		t := strings.TrimSpace(line)
		if t == "" {
			continue
		}
		inputCount++
		if o.DecodeBase64 {
			if b, ok := decodeB64Token(t); ok {
				tokens = append(tokens, b)
				continue
			}
			badB64++
		}
		tokens = append(tokens, []byte(t))
	}
	if badB64 > 0 {
		warnings = append(warnings, fmt.Sprintf("%d token(s) were not valid Base64 and were analysed as text", badB64))
	}
	if len(tokens) == 0 {
		return nil, 0, 0, 0, nil, fmt.Errorf("enter at least one token (one per line)")
	}
	if o.IgnoreLengthDeviation >= 0 {
		counts := map[int]int{}
		for _, t := range tokens {
			counts[len(t)]++
		}
		center, most := 0, -1
		for l, c := range counts {
			if c > most || (c == most && l > center) {
				most, center = c, l
			}
		}
		kept := make([][]byte, 0, len(tokens))
		for _, t := range tokens {
			d := len(t) - center
			if d < 0 {
				d = -d
			}
			if d <= o.IgnoreLengthDeviation {
				kept = append(kept, t)
			}
		}
		filtered = len(tokens) - len(kept)
		tokens = kept
		if len(tokens) == 0 {
			return nil, inputCount, filtered, 0, warnings, fmt.Errorf("no tokens remain after length filtering")
		}
	}
	if o.PadShort && len(tokens) > 1 {
		longest := 0
		for _, t := range tokens {
			if len(t) > longest {
				longest = len(t)
			}
		}
		var pb byte
		pb, err = seqPadByte(o.PadChar)
		if err != nil {
			return nil, inputCount, filtered, 0, warnings, err
		}
		for i, t := range tokens {
			if len(t) < longest {
				padded++
				pad := bytes.Repeat([]byte{pb}, longest-len(t))
				nt := make([]byte, 0, longest)
				nt = append(nt, t...)
				nt = append(nt, pad...)
				tokens[i] = nt
			}
		}
	}
	if filtered > 0 {
		warnings = append(warnings, fmt.Sprintf("%d token(s) dropped by the length filter (±%d around the most common length)", filtered, o.IgnoreLengthDeviation))
	}
	if padded > 0 {
		warnings = append(warnings, fmt.Sprintf("%d short token(s) padded to the longest length", padded))
	}
	return tokens, inputCount, filtered, padded, warnings, nil
}

func seqDisplayByte(b int) string {
	if b >= 32 && b <= 126 {
		return string(rune(b))
	}
	return fmt.Sprintf("0x%02X", b)
}

func seqEntropyGrade(bits float64) string {
	switch {
	case bits < 1:
		return "extremely poor"
	case bits < 8:
		return "very poor"
	case bits < 20:
		return "poor"
	case bits < 40:
		return "reasonable"
	case bits < 64:
		return "good"
	case bits < 96:
		return "very good"
	default:
		return "excellent"
	}
}

func seqReliability(bits int) string {
	switch {
	case bits < 1000:
		return "very poor"
	case bits < 4000:
		return "poor"
	case bits < 10000:
		return "reasonable"
	case bits < 20000:
		return "good"
	case bits < 40000:
		return "very good"
	default:
		return "FIPS-scale (20k+ bits)"
	}
}

// seqToBits builds the bit stream used by the FIPS/bit tests: bytes of the tokens, MSB first,
// capped at 20,000 bits (as in a typical FIPS 140-2 20k-bit sample).
func seqToBits(tokens [][]byte, capBits int) []bool {
	out := make([]bool, 0, capBits)
outer:
	for _, t := range tokens {
		for _, b := range t {
			for bit := 7; bit >= 0; bit-- {
				out = append(out, (b>>uint(bit))&1 == 1)
				if len(out) >= capBits {
					break outer
				}
			}
		}
	}
	return out
}

func seqFFT(re, im []float64) {
	n := len(re)
	for a, b := 1, 0; a < n; a++ {
		bit := n >> 1
		for ; (b & bit) != 0; bit >>= 1 {
			b ^= bit
		}
		b ^= bit
		if a < b {
			re[a], re[b] = re[b], re[a]
		}
	}
	for length := 2; length <= n; length <<= 1 {
		ang := -2 * math.Pi / float64(length)
		wr, wi := math.Cos(ang), math.Sin(ang)
		for a := 0; a < n; a += length {
			cr, ci := 1.0, 0.0
			for k := 0; k < length/2; k++ {
				u, v := a+k, a+k+length/2
				xr := re[v]*cr - im[v]*ci
				xi := re[v]*ci + im[v]*cr
				re[v] = re[u] - xr
				im[v] = im[u] - xi
				re[u] += xr
				im[u] += xi
				nr := cr*wr - ci*wi
				ci = cr*wi + ci*wr
				cr = nr
			}
		}
	}
}

// analyzeSequencer runs the complete analysis. Validation and arithmetic problems are returned
// in Result.Error (not a Go error) so the UI can show them inline without a rejected binding.
func analyzeSequencer(req SequencerRequest) SequencerResult {
	res := SequencerResult{Tests: []SequencerTest{}, Chars: []SequencerChar{}, Warnings: []string{}}
	tokens, inputCount, filtered, padded, warnings, err := seqPrepare(req.Tokens, req.Options)
	res.InputCount = inputCount
	res.FilteredCount = filtered
	res.PaddedCount = padded
	res.Warnings = append(res.Warnings, warnings...)
	if err != nil {
		res.Error = err.Error()
		return res
	}
	res.TokenCount = len(tokens)
	res.Shortest, res.Longest = 1<<30, 0
	res.TotalBytes = 0
	totalChars := 0
	for _, t := range tokens {
		if len(t) < res.Shortest {
			res.Shortest = len(t)
		}
		if len(t) > res.Longest {
			res.Longest = len(t)
		}
		res.TotalBytes += len(t)
		totalChars += len(t)
	}
	lengths := map[int]int{}
	for _, t := range tokens {
		lengths[len(t)]++
	}
	center, most := 0, -1
	for l, c := range lengths {
		if c > most || (c == most && l > center) {
			most, center = c, l
		}
	}
	res.CommonLength = center
	if len(tokens) == 0 || totalChars == 0 {
		res.Error = "the sample has no bytes to analyse"
		return res
	}
	var charCounts [256]int
	unique := map[byte]bool{}
	for _, t := range tokens {
		for _, b := range t {
			charCounts[b]++
			unique[b] = true
		}
	}
	res.UniqueChars = len(unique)
	// Shannon entropy per byte across all token bytes.
	h := 0.0
	for _, c := range charCounts {
		if c == 0 {
			continue
		}
		p := float64(c) / float64(totalChars)
		h -= p * math.Log2(p)
	}
	res.Entropy = h
	if res.UniqueChars > 1 {
		res.MaxEntropy = math.Log2(float64(res.UniqueChars))
		res.EntropyRatio = h / res.MaxEntropy
	}
	avgLen := float64(totalChars) / float64(len(tokens))
	res.EntropyPerToken = h * avgLen
	res.EntropyGrade = seqEntropyGrade(res.EntropyPerToken)

	chars := make([]SequencerChar, 0, 256)
	for b, c := range charCounts {
		if c == 0 {
			continue
		}
		chars = append(chars, SequencerChar{Byte: b, Display: seqDisplayByte(b), Count: c, Percent: float64(c) * 100 / float64(totalChars)})
	}
	sort.Slice(chars, func(i, j int) bool {
		if chars[i].Count != chars[j].Count {
			return chars[i].Count > chars[j].Count
		}
		return chars[i].Byte < chars[j].Byte
	})
	res.Chars = chars
	if len(tokens) < 100 {
		res.Warnings = append(res.Warnings, fmt.Sprintf("Small sample (%d tokens): statistical verdicts are indicative; a reliable FIPS-style sample is 20,000 bits (~100+ typical tokens).", len(tokens)))
	}

	tests := make([]SequencerTest, 0, 12)
	add := func(t SequencerTest) { tests = append(tests, t) }

	// ---- Shannon entropy ----
	entStatus := "fail"
	entSummary := "observed character distribution is far below its maximum entropy"
	switch {
	case res.EntropyRatio >= 0.90:
		entStatus = "pass"
		entSummary = "character frequencies are close to uniform for the observed alphabet"
	case res.EntropyRatio >= 0.75:
		entStatus = "weak"
		entSummary = "some characters dominate; the distribution is noticeably uneven"
	}
	entDetail := "Shannon entropy over the frequency of every byte in the sample.\n" +
		fmt.Sprintf("  tokens analysed          : %d\n", len(tokens)) +
		fmt.Sprintf("  bytes analysed           : %d\n", totalChars) +
		fmt.Sprintf("  distinct byte values     : %d\n", res.UniqueChars) +
		fmt.Sprintf("  entropy                  : %s bits/char\n", seqFmt(h)) +
		fmt.Sprintf("  maximum for this alphabet: %s bits/char\n", seqFmt(res.MaxEntropy)) +
		fmt.Sprintf("  normalised ratio         : %s\n", seqPct(res.EntropyRatio)) +
		fmt.Sprintf("  estimated bits per token : %s  (%s)\n", seqFmt(res.EntropyPerToken), res.EntropyGrade)
	add(SequencerTest{Key: "entropy", Name: "Shannon entropy (per character)", Group: "entropy", Status: entStatus, Value: fmt.Sprintf("%s bits/char · %s of max", seqFmt(h), seqPct(res.EntropyRatio)), Summary: entSummary, Detail: entDetail})

	// ---- bit stream ----
	bits := seqToBits(tokens, 20000)
	n := len(bits)
	res.BitCount = n
	res.Reliability = seqReliability(n)
	ones := 0
	for _, b := range bits {
		if b {
			ones++
		}
	}
	zeros := n - ones

	if n == 0 {
		add(SequencerTest{Key: "bits", Name: "Bit stream", Group: "structure", Status: "info", Value: "0 bits", Summary: "no bytes to convert to bits", Detail: "No tokens with bytes were available."})
	} else {
		// transitions
		trans := 0
		for i := 1; i < n; i++ {
			if bits[i] != bits[i-1] {
				trans++
			}
		}
		tr := 0.0
		if n > 1 {
			tr = float64(trans) / float64(n-1)
		}
		st := "fail"
		sm := "bit transitions are far from the 50% expected in random data"
		switch {
		case math.Abs(tr-0.5) <= 0.05:
			st = "pass"
			sm = "adjacent bits change about as often as random data predicts (~50%)"
		case math.Abs(tr-0.5) <= 0.10:
			st = "weak"
			sm = "transition rate drifts from the expected 50%"
		}
		add(SequencerTest{Key: "transitions", Name: "Transitions", Group: "structure", Status: st, Value: fmt.Sprintf("%s (%d of %d)", seqPct(tr), trans, n-1),
			Summary: sm,
			Detail:  fmt.Sprintf("Counts how often a bit differs from the one before it in the bit stream (bytes of the tokens, MSB first, capped at 20,000 bits).\n  bits              : %d\n  transitions       : %d\n  transition rate   : %s (expected 50%%)\n  expected count    : %s\n", n, trans, seqPct(tr), seqFmt(float64(n-1)/2))})

		// FIPS 140-2 monobit
		mean := float64(n) / 2
		sd := math.Sqrt(float64(n)) / 2
		z := 0.0
		if sd != 0 {
			z = (float64(ones) - mean) / sd
		}
		mPass := math.Abs(z) < 3.9
		mst := "fail"
		if mPass {
			mst = "pass"
		}
		add(SequencerTest{Key: "monobit", Name: "FIPS 140-2 monobit", Group: "fips", Status: mst, Value: fmt.Sprintf("z = %s", seqFmt(z)),
			Summary: func() string {
				if mPass {
					return "the number of 1 bits is consistent with a fair coin"
				}
				return "the number of 1 bits is far from the expected half"
			}(),
			Detail: fmt.Sprintf("FIPS 140-2 monobit test: counts 1 bits in the bit stream (expected n/2; pass when |z| < 3.9).\n  ones        : %d of %d (%s)\n  zeros       : %d (%s)\n  z-score     : %s\n  FIPS result : %s\n", ones, n, seqPct(float64(ones)/float64(n)), zeros, seqPct(float64(zeros)/float64(n)), seqFmt(z), strings.ToUpper(mst))})

		// FIPS 140-2 poker (16 four-bit patterns)
		m := n / 4
		var freq [16]int
		for i := 0; i < m; i++ {
			v := 0
			for j := 0; j < 4; j++ {
				v = v<<1 | seqBitInt(bits[i*4+j])
			}
			freq[v]++
		}
		sumSq := 0.0
		for _, f := range freq {
			sumSq += float64(f) * float64(f)
		}
		x := 0.0
		if m > 0 {
			x = (16.0/float64(m))*sumSq - float64(m)
		}
		pPass := m > 0 && x > 2.16 && x < 46.17
		pst := "fail"
		if pPass {
			pst = "pass"
		}
		add(SequencerTest{Key: "poker", Name: "FIPS 140-2 poker", Group: "fips", Status: pst, Value: fmt.Sprintf("X = %s", seqFmt(x)),
			Summary: func() string {
				if pPass {
					return "four-bit patterns occur within the FIPS interval"
				}
				return "four-bit pattern counts fall outside the FIPS interval (2.16 .. 46.17)"
			}(),
			Detail: fmt.Sprintf("FIPS 140-2 poker test: chi-square over the sixteen 4-bit patterns.\n  groups            : %d\n  X                 : %s\n  FIPS interval     : 2.16 .. 46.17\n  FIPS result       : %s\n\npattern counts (0..15): %v\n", m, seqFmt(x), strings.ToUpper(pst), freq[:])})

		// FIPS runs by length
		var runs0, runs1 [7]int
		maxRun := 0
		for i := 0; i < n; {
			v := bits[i]
			length := 1
			for i+length < n && bits[i+length] == v {
				length++
			}
			bucket := length
			if bucket > 6 {
				bucket = 6
			}
			if v {
				runs1[bucket]++
			} else {
				runs0[bucket]++
			}
			if length > maxRun {
				maxRun = length
			}
			i += length
		}
		intervals := [][2]int{{2315, 2685}, {1114, 1386}, {527, 723}, {240, 384}, {103, 209}, {103, 209}}
		checkIntervals := n >= 18000 && n <= 22000
		rPass := true
		var runRows []string
		for l := 1; l <= 6; l++ {
			flag := ""
			ok := true
			if checkIntervals {
				iv := intervals[l-1]
				ok = runs0[l] >= iv[0] && runs0[l] <= iv[1] && runs1[l] >= iv[0] && runs1[l] <= iv[1]
				if !ok {
					rPass = false
					flag = fmt.Sprintf("  <-- outside %d..%d", iv[0], iv[1])
				}
			}
			label := fmt.Sprintf("%d", l)
			if l == 6 {
				label = "6+"
			}
			runRows = append(runRows, fmt.Sprintf("  length %-3s runs-0=%5d runs-1=%5d%s", label, runs0[l], runs1[l], flag))
		}
		rst := "info"
		if checkIntervals {
			if rPass {
				rst = "pass"
			} else {
				rst = "fail"
			}
		}
		runValue := "n/a (not 18k–22k bits)"
		if checkIntervals {
			runValue = map[bool]string{true: "within FIPS intervals", false: "outside FIPS intervals"}[rPass]
		}
		add(SequencerTest{Key: "runs", Name: "FIPS 140-2 runs", Group: "fips", Status: rst, Value: runValue,
			Summary: func() string {
				if !checkIntervals {
					return "counts per run length shown; FIPS pass/fail intervals apply to a ~20,000-bit stream"
				}
				if rPass {
					return "runs of 0s and 1s of each length are within the FIPS intervals"
				}
				return "at least one run-length count falls outside the FIPS intervals"
			}(),
			Detail: fmt.Sprintf("FIPS 140-2 runs test: counts runs of consecutive identical bits by length (6+ groups lengths ≥6).\n  bits tested       : %d\n  intervals applied : %v\n\n  %-8s %8s %8s\n%s\n", n, checkIntervals, "length", "runs-0", "runs-1", strings.Join(runRows, "\n"))})

		// FIPS long run
		lPass := maxRun < 26
		lst := "fail"
		if lPass {
			lst = "pass"
		}
		add(SequencerTest{Key: "long_run", Name: "FIPS 140-2 long run", Group: "fips", Status: lst, Value: fmt.Sprintf("longest run = %d bits", maxRun),
			Summary: func() string {
				if lPass {
					return "no run of 26 or more identical bits was found"
				}
				return "a run of 26 or more identical bits was found"
			}(),
			Detail: fmt.Sprintf("FIPS 140-2 long-run test: no run of length 26 or greater is permitted in a 20,000-bit sample.\n  bits tested           : %d\n  longest run observed  : %d\n  FIPS result           : %s\n", n, maxRun, strings.ToUpper(lst))})

		// Chi-square bit uniformity
		expected := float64(n) / 2
		chi := math.Pow(float64(ones)-expected, 2)/expected + math.Pow(float64(zeros)-expected, 2)/expected
		p := math.Erfc(math.Sqrt(chi / 2))
		cPass := p >= 0.01
		cst := "fail"
		if cPass {
			cst = "pass"
		}
		add(SequencerTest{Key: "chi_square", Name: "Chi-square (bit uniformity)", Group: "additional", Status: cst, Value: fmt.Sprintf("χ² = %s · p = %s", seqFmt(chi), seqFmt(p)),
			Summary: func() string {
				if cPass {
					return "0/1 counts are consistent with uniform bits (p ≥ 0.01)"
				}
				return "0/1 counts deviate from uniformity (p < 0.01)"
			}(),
			Detail: fmt.Sprintf("Chi-square goodness-of-fit for the 0/1 bit distribution (1 degree of freedom; pass when p ≥ 0.01).\n  ones        : %d\n  zeros       : %d\n  chi-square  : %s\n  p-value     : %s\n  result      : %s\n", ones, zeros, seqFmt(chi), seqFmt(p), strings.ToUpper(cst))})

		// Lag-1 serial correlation (circular)
		sst := "info"
		sval := "insufficient data"
		sdetail := "Lag-1 serial correlation needs at least 2 bits.\n"
		if n >= 2 {
			sum, sumSq, prod := 0.0, 0.0, 0.0
			for i := 0; i < n; i++ {
				xi := 0.0
				if bits[i] {
					xi = 1
				}
				xn := 0.0
				if bits[(i+1)%n] {
					xn = 1
				}
				sum += xi
				sumSq += xi * xi
				prod += xi * xn
			}
			den := float64(n)*sumSq - sum*sum
			scc := 0.0
			if den != 0 {
				scc = (float64(n)*prod - sum*sum) / den
			}
			sst = "weak"
			ssum := "linear dependence between neighbours is worth reviewing (|r| ≥ 0.10)"
			if math.Abs(scc) < 0.10 {
				sst = "pass"
				ssum = "neighbouring bits show no strong linear dependence (|r| < 0.10)"
			}
			sval = fmt.Sprintf("r = %s", seqFmt(scc))
			sdetail = fmt.Sprintf("Lag-1 serial correlation of the bit stream (circular). Near 0 is ideal; pass when |r| < 0.10.\n  bits        : %d\n  coefficient : %s\n  result      : %s\n", n, seqFmt(scc), strings.ToUpper(map[bool]string{true: "pass", false: "review"}[sst == "pass"]))
			add(SequencerTest{Key: "serial", Name: "Serial correlation (lag-1)", Group: "additional", Status: sst, Value: sval, Summary: ssum, Detail: sdetail})
		} else {
			add(SequencerTest{Key: "serial", Name: "Serial correlation (lag-1)", Group: "additional", Status: sst, Value: sval, Summary: "not enough bits for a lag-1 correlation", Detail: sdetail})
		}

		// Spectral test (FFT) when there are enough bits
		if n < 64 {
			add(SequencerTest{Key: "spectral", Name: "Spectral test (FFT)", Group: "additional", Status: "info", Value: "insufficient bits", Summary: "needs at least 64 bits", Detail: fmt.Sprintf("At least 64 bits are required for the spectral test; sample has %d bits.\n", n)})
		} else {
			size := 1
			for size*2 <= n && size*2 <= 16384 {
				size *= 2
			}
			re := make([]float64, size)
			im := make([]float64, size)
			for k := 0; k < size; k++ {
				if bits[k] {
					re[k] = 1
				} else {
					re[k] = -1
				}
			}
			seqFFT(re, im)
			threshold := math.Sqrt(math.Log(1/0.05) * float64(size))
			expect := 0.95 * float64(size) / 2.0
			under := 0
			for k := 0; k < size/2; k++ {
				if math.Hypot(re[k], im[k]) < threshold {
					under++
				}
			}
			d := (float64(under) - expect) / math.Sqrt(float64(size)*0.95*0.05/4.0)
			pv := math.Erfc(math.Abs(d) / math.Sqrt(2))
			spPass := pv >= 0.01
			sps := "fail"
			if spPass {
				sps = "pass"
			}
			add(SequencerTest{Key: "spectral", Name: "Spectral test (FFT)", Group: "additional", Status: sps, Value: fmt.Sprintf("%d of %d peaks under threshold", under, size/2),
				Summary: func() string {
					if spPass {
						return "no periodic pattern detected by the spectral test (p ≥ 0.01)"
					}
					return "periodic structure raises spectral peaks (p < 0.01)"
				}(),
				Detail: fmt.Sprintf("Spectral (monobit) test: DFT of the bit stream as ±1; about 95%% of the independent peaks should lie under threshold = sqrt(ln(1/0.05)·n).\n  bits tested           : %d\n  peaks under threshold : %d of %d (expected %s)\n  p-value               : %s\n  result                : %s\n", size, under, size/2, seqFmt(expect), seqFmt(pv), strings.ToUpper(sps))})
		}
	}

	// Compression test on the concatenated token bytes.
	rawBytes := make([]byte, 0, totalChars)
	for _, t := range tokens {
		rawBytes = append(rawBytes, t...)
	}
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	_, _ = zw.Write(rawBytes)
	_ = zw.Close()
	ratio := float64(gz.Len()) / float64(len(rawBytes))
	cPass := ratio >= 0.95
	compSt := "weak"
	compSummary := "the sample compresses noticeably (ratio < 0.95), suggesting patterns or low entropy"
	if cPass {
		compSt = "pass"
		compSummary = "the sample is essentially incompressible, as expected for random data"
	}
	add(SequencerTest{Key: "compression", Name: "Compression (gzip ratio)", Group: "additional", Status: compSt, Value: fmt.Sprintf("ratio = %s", seqFmt(ratio)),
		Summary: compSummary,
		Detail:  fmt.Sprintf("Gzip-compresses the concatenated token bytes; a ratio near or above 1.0 means the data does not compress.\n  original : %d bytes\n  gzipped  : %d bytes\n  ratio    : %s (pass ≥ 0.95)\n", len(rawBytes), gz.Len(), seqFmt(ratio))})

	// R64 — per-test toggles: when EnabledTests is non-empty only the listed test keys run.
	res.TestsTotal = len(tests)
	if len(req.Options.EnabledTests) > 0 {
		allowed := map[string]bool{}
		for _, k := range req.Options.EnabledTests {
			if s := strings.TrimSpace(k); s != "" {
				allowed[s] = true
			}
		}
		if allowed["entropy"] {
			allowed["bits"] = true // the bit-stream info row is part of the Count (frequency) test
		}
		kept := tests[:0]
		for _, t := range tests {
			if allowed[t.Key] {
				kept = append(kept, t)
			}
		}
		tests = kept
	}
	res.TestsRun = len(tests)

	// Count statuses and derive the verdict.
	for _, t := range tests {
		switch t.Status {
		case "pass":
			res.Passed++
		case "fail":
			res.Failed++
		case "weak":
			res.Weak++
		default:
			res.Info++
		}
	}
	res.Tests = tests
	switch {
	case res.Failed >= 2:
		res.Verdict = "Poor randomness signals"
		res.VerdictLevel = "poor"
		res.VerdictDetail = fmt.Sprintf("%d test(s) failed. The tokens show strong statistical patterns and should not be trusted as unpredictable.", res.Failed)
	case res.Failed == 1:
		res.Verdict = "Weak randomness signals"
		res.VerdictLevel = "poor"
		res.VerdictDetail = "One test failed — review the failed test below; the sample is unlikely to be truly random."
	case res.Weak > 0:
		res.Verdict = "Mostly random — review flagged tests"
		res.VerdictLevel = "review"
		res.VerdictDetail = fmt.Sprintf("%d test(s) passed and %d need review. No hard failure, but the sample has soft warning signs.", res.Passed, res.Weak)
	default:
		res.Verdict = "No obvious randomness anomalies"
		res.VerdictLevel = "good"
		res.VerdictDetail = "Every applicable test passed. Statistical tests cannot prove randomness — they only fail to find patterns in this sample."
	}
	if len(tokens) < 100 {
		res.Warnings = append(res.Warnings, "Reliability is low with fewer than 100 tokens; collect more samples for a meaningful verdict.")
	}
	return res
}

// captureSequencerTokens sends the same HTTP request repeatedly (directly, not through the
// proxy and not recorded as a flow) and extracts a token from each response body with a regex
// (capture group 1 if present, otherwise the whole match). Failures are reported per request in
// Detail; it stops silently after the requested count (max 500).
func captureSequencerTokens(req SequencerCaptureRequest) SequencerCaptureResult {
	res := SequencerCaptureResult{Tokens: []string{}}
	rawURL := strings.TrimSpace(req.URL)
	if rawURL == "" {
		res.Error = "URL is required"
		return res
	}
	u, err := url.Parse(rawURL)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		res.Error = "Enter an http:// or https:// URL"
		return res
	}
	if strings.TrimSpace(req.TokenRegex) == "" {
		res.Error = "Token regex is required"
		return res
	}
	re, err := regexp.Compile(req.TokenRegex)
	if err != nil {
		res.Error = "Invalid token regex: " + err.Error()
		return res
	}
	count := req.Count
	if count <= 0 {
		count = 20
	}
	if count > 500 {
		count = 500
	}
	method := strings.ToUpper(strings.TrimSpace(req.Method))
	if method == "" {
		method = "GET"
	}
	delay := time.Duration(req.DelayMs) * time.Millisecond
	if delay < 0 {
		delay = 0
	}
	if delay > 10*time.Second {
		delay = 10 * time.Second
	}
	client := &http.Client{Timeout: 20 * time.Second, Transport: &http.Transport{Proxy: nil}}
	var details []string
	var detailMu sync.Mutex
	addDetail := func(s string) {
		detailMu.Lock()
		defer detailMu.Unlock()
		if len(details) < 3 {
			details = append(details, s)
		}
	}
	// R64 — concurrency: Threads parallel workers (1..16, default 1) and an extra per-request
	// ThrottleMs pause (added to DelayMs) for polite live capture. Tokens stay in request order.
	threads := req.Threads
	if threads <= 0 {
		threads = 1
	}
	if threads > 16 {
		threads = 16
	}
	throttle := time.Duration(req.ThrottleMs) * time.Millisecond
	if throttle < 0 {
		throttle = 0
	}
	if throttle > 10*time.Second {
		throttle = 10 * time.Second
	}
	effDelay := delay + throttle
	tokens := make([]string, count)
	errs := make([]string, count)
	attempts := make([]bool, count)
	doOne := func(i int) {
		bodyReader := io.Reader(nil)
		if req.Body != "" {
			bodyReader = strings.NewReader(req.Body)
		}
		r, rerr := http.NewRequest(method, rawURL, bodyReader)
		if rerr != nil {
			errs[i] = rerr.Error()
			return
		}
		for _, h := range req.Headers {
			if strings.TrimSpace(h.Name) != "" {
				r.Header.Add(h.Name, h.Value)
			}
		}
		if r.Header.Get("User-Agent") == "" {
			r.Header.Set("User-Agent", "dkproxy-sequencer/0.1")
		}
		if req.Body != "" && r.Header.Get("Content-Type") == "" {
			r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		}
		attempts[i] = true
		resp, derr := client.Do(r)
		if derr != nil {
			errs[i] = derr.Error()
			return
		}
		body, rerr := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		resp.Body.Close()
		if rerr != nil {
			errs[i] = rerr.Error()
			return
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 400 {
			errs[i] = fmt.Sprintf("HTTP %d", resp.StatusCode)
			return
		}
		m := re.FindSubmatch(body)
		if m == nil {
			errs[i] = "regex did not match the response body"
			return
		}
		val := m[0]
		if len(m) > 1 {
			val = m[1]
		}
		s := strings.TrimSpace(string(val))
		if s == "" {
			errs[i] = "regex matched an empty token"
			return
		}
		tokens[i] = s
	}
	if threads <= 1 {
		for i := 0; i < count; i++ {
			if i > 0 && effDelay > 0 {
				time.Sleep(effDelay)
			}
			doOne(i)
		}
	} else {
		jobs := make(chan int)
		var wg sync.WaitGroup
		for w := 0; w < threads; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for i := range jobs {
					if effDelay > 0 {
						time.Sleep(effDelay)
					}
					doOne(i)
				}
			}()
		}
		for i := 0; i < count; i++ {
			jobs <- i
		}
		close(jobs)
		wg.Wait()
	}
	for i := 0; i < count; i++ {
		if attempts[i] {
			res.Requests++
		}
		if tokens[i] != "" {
			res.Tokens = append(res.Tokens, tokens[i])
			continue
		}
		res.Failures++
		if errs[i] != "" {
			addDetail(errs[i])
		}
	}
	if len(details) > 0 {
		res.Detail = strings.Join(details, "; ")
	}
	if len(res.Tokens) == 0 && res.Error == "" {
		if res.Detail != "" {
			res.Error = "No tokens captured: " + res.Detail
		} else {
			res.Error = "No tokens captured"
		}
	}
	return res
}
func seqBitInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
