package main

import (
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// Extra Intruder payload generators (screenshot parity for the payload-type list).
// Implemented: case_modification, character_frobber, character_blocks, dates, brute_forcer,
// null_payloads. Recursive grep / Custom iterator / Illegal Unicode / Character substitution /
// Username generator are not yet implemented (the UI shows them disabled).

func titleCaseWords(s string) string {
	words := strings.FieldsFunc(s, func(r rune) bool { return unicode.IsSpace(r) })
	for i, w := range words {
		r := []rune(strings.ToLower(w))
		if len(r) > 0 {
			r[0] = unicode.ToUpper(r[0])
		}
		words[i] = string(r)
	}
	// preserve simple single-space joining; sufficient for username/word lists
	return strings.Join(words, " ")
}

func invertCase(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case unicode.IsUpper(r):
			b.WriteRune(unicode.ToLower(r))
		case unicode.IsLower(r):
			b.WriteRune(unicode.ToUpper(r))
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func genCaseModification(spec PayloadSet) ([]string, error) {
	if len(spec.Values) == 0 {
		return nil, fmt.Errorf("Case modification: provide one or more base values")
	}
	mode := strings.ToLower(strings.TrimSpace(spec.CaseMode))
	if mode == "" {
		mode = "upper"
	}
	out := make([]string, 0, len(spec.Values))
	for _, v := range spec.Values {
		switch mode {
		case "upper":
			out = append(out, strings.ToUpper(v))
		case "lower":
			out = append(out, strings.ToLower(v))
		case "capitalize", "title":
			out = append(out, titleCaseWords(v))
		case "invert", "swap":
			out = append(out, invertCase(v))
		default:
			return nil, fmt.Errorf("unknown case modification mode: %s", spec.CaseMode)
		}
	}
	return out, nil
}

func genCharacterFrobber(spec PayloadSet) ([]string, error) {
	if len(spec.Values) == 0 {
		return nil, fmt.Errorf("Character frobber: provide one or more base values")
	}
	charset := spec.Charset
	if charset == "" {
		charset = "aA0!"
	}
	alts := []rune(charset)
	out := []string{}
	for _, v := range spec.Values {
		base := []rune(v)
		for pos := range base {
			for _, ch := range alts {
				mut := append([]rune(nil), base...)
				mut[pos] = ch
				out = append(out, string(mut))
				if len(out) > payloadMaterialiseLimit {
					return nil, fmt.Errorf("Character frobber would build more than %d payloads — that is more than one set can hold in memory", payloadMaterialiseLimit)
				}
			}
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("Character frobber produced no payloads — provide non-empty base values")
	}
	return out, nil
}

func genCharacterBlocks(spec PayloadSet) ([]string, error) {
	charset := spec.Charset
	if charset == "" {
		charset = "a"
	}
	minLen, maxLen := spec.MinLen, spec.MaxLen
	if minLen <= 0 {
		minLen = 1
	}
	if maxLen <= 0 {
		maxLen = minLen
	}
	if maxLen < minLen {
		return nil, fmt.Errorf("Character blocks: max length must be >= min length")
	}
	if maxLen > 10000 {
		return nil, fmt.Errorf("Character blocks: max length is too large")
	}
	seen := map[rune]bool{}
	out := []string{}
	for _, r := range charset {
		if seen[r] {
			continue
		}
		seen[r] = true
		for l := minLen; l <= maxLen; l++ {
			out = append(out, strings.Repeat(string(r), l))
			if len(out) > payloadMaterialiseLimit {
				return nil, fmt.Errorf("Character blocks would build more than %d payloads — that is more than one set can hold in memory", payloadMaterialiseLimit)
			}
		}
	}
	return out, nil
}

func genDates(spec PayloadSet) ([]string, error) {
	fromStr, toStr := strings.TrimSpace(spec.FromDate), strings.TrimSpace(spec.ToDate)
	if fromStr == "" {
		fromStr = "2026-01-01"
	}
	if toStr == "" {
		toStr = "2026-01-05"
	}
	from, err := time.Parse("2006-01-02", fromStr)
	if err != nil {
		return nil, fmt.Errorf("Dates: invalid from date %q (use YYYY-MM-DD)", spec.FromDate)
	}
	to, err := time.Parse("2006-01-02", toStr)
	if err != nil {
		return nil, fmt.Errorf("Dates: invalid to date %q (use YYYY-MM-DD)", spec.ToDate)
	}
	if to.Before(from) {
		return nil, fmt.Errorf("Dates: to date must not be before from date")
	}
	step := spec.Step
	if step <= 0 {
		step = 1
	}
	format := spec.DateFormat
	if format == "" {
		format = "yyyy-MM-dd"
	}
	layouts := map[string]string{
		"yyyy-MM-dd":          "2006-01-02",
		"dd/MM/yyyy":          "02/01/2006",
		"MM/dd/yyyy":          "01/02/2006",
		"yyyyMMdd":            "20060102",
		"yyyy-MM-dd HH:mm:ss": "2006-01-02 15:04:05",
	}
	out := []string{}
	for d := from; !d.After(to); d = d.AddDate(0, 0, step) {
		switch format {
		case "unix":
			out = append(out, strconv.FormatInt(d.Unix(), 10))
		case "iso":
			out = append(out, d.Format(time.RFC3339))
		default:
			layout, ok := layouts[format]
			if !ok {
				return nil, fmt.Errorf("Dates: unsupported date format %q", spec.DateFormat)
			}
			out = append(out, d.Format(layout))
		}
		if len(out) > payloadMaterialiseLimit {
			return nil, fmt.Errorf("Dates: range produces more than %d payloads — that is more than one set can hold in memory", payloadMaterialiseLimit)
		}
	}
	return out, nil
}

func genBruteForcer(spec PayloadSet) ([]string, error) {
	charset := spec.Charset
	if charset == "" {
		charset = "abcdefghijklmnopqrstuvwxyz0123456789"
	}
	alts := []rune(charset)
	minLen, maxLen := spec.MinLen, spec.MaxLen
	if minLen <= 0 {
		minLen = 1
	}
	if maxLen <= 0 {
		maxLen = minLen
	}
	if maxLen < minLen {
		return nil, fmt.Errorf("Brute forcer: max length must be >= min length")
	}
	out := []string{}
	buf := make([]rune, maxLen)
	var fill func(length, depth int) error
	fill = func(length, depth int) error {
		if depth == length {
			out = append(out, string(buf[:length]))
			if len(out) > payloadMaterialiseLimit {
				return fmt.Errorf("Brute forcer would build more than %d payloads — that is more than one set can hold in memory", payloadMaterialiseLimit)
			}
			return nil
		}
		for _, r := range alts {
			buf[depth] = r
			if err := fill(length, depth+1); err != nil {
				return err
			}
		}
		return nil
	}
	for l := minLen; l <= maxLen; l++ {
		if err := fill(l, 0); err != nil {
			return nil, err
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("Brute forcer: charset is empty")
	}
	return out, nil
}

func genNullPayloads(spec PayloadSet) ([]string, error) {
	count := spec.Count
	if count <= 0 {
		count = 1
	}
	if count > payloadMaterialiseLimit {
		return nil, fmt.Errorf("Null payloads: %d payloads is more than one set can hold in memory (%d)", count, payloadMaterialiseLimit)
	}
	out := make([]string, count)
	return out, nil
}
