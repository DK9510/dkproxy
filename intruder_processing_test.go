package main

import (
	"strings"
	"testing"
)

// R79 P14 — Burp's Payload processing rule types. Every kind the rule dialog offers is applied here
// against a literal expectation, so the UI dropdown and the engine cannot drift apart.
func TestApplyProcessingRuleKinds(t *testing.T) {
	cases := []struct {
		name  string
		raw   string
		rules []ProcessingRule
		want  string
	}{
		{"add prefix", "abc", []ProcessingRule{{Kind: "add_prefix", Value: "p_"}}, "p_abc"},
		{"add suffix", "abc", []ProcessingRule{{Kind: "add_suffix", Value: "_s"}}, "abc_s"},
		{"match replace", "id=12&id=34", []ProcessingRule{{Kind: "match_replace", Find: `id=(\d+)`, Replace: `id[$1]`}}, "id[12]&id[34]"},
		{"substring offset+length", "abcdefgh", []ProcessingRule{{Kind: "substring", Start: 2, Length: 3}}, "cde"},
		{"substring to end", "abcdefgh", []ProcessingRule{{Kind: "substring", Start: 5, Length: 0}}, "fgh"},
		{"substring offset past end", "abc", []ProcessingRule{{Kind: "substring", Start: 9, Length: 2}}, ""},
		{"reverse substring", "abcdefgh", []ProcessingRule{{Kind: "reverse_substring", Start: 2, Length: 3}}, "def"},
		{"reverse substring length 0", "abcdefgh", []ProcessingRule{{Kind: "reverse_substring", Start: 1, Length: 0}}, "abcdefg"},
		{"modify case upper", "Abc", []ProcessingRule{{Kind: "modify_case", Mode: "upper"}}, "ABC"},
		{"modify case lower", "AbC", []ProcessingRule{{Kind: "modify_case", Mode: "lower"}}, "abc"},
		{"modify case capitalize", "hello world", []ProcessingRule{{Kind: "modify_case", Mode: "capitalize"}}, "Hello World"},
		{"modify case invert", "aBc", []ProcessingRule{{Kind: "modify_case", Mode: "invert"}}, "AbC"},
		{"encode url", "a/b c", []ProcessingRule{{Kind: "encode", Scheme: "url"}}, "a%2Fb%20c"},
		{"encode html", `<a href="x">&`, []ProcessingRule{{Kind: "encode", Scheme: "html"}}, `&lt;a href=&quot;x&quot;&gt;&amp;`},
		{"encode base64", "abc", []ProcessingRule{{Kind: "encode", Scheme: "base64"}}, "YWJj"},
		{"encode asciihex", "abc", []ProcessingRule{{Kind: "encode", Scheme: "asciihex"}}, "616263"},
		{"decode url", "a%2Fb%20c", []ProcessingRule{{Kind: "decode", Scheme: "url"}}, "a/b c"},
		{"decode html", "&lt;b&gt;&amp;", []ProcessingRule{{Kind: "decode", Scheme: "html"}}, "<b>&"},
		{"decode base64", "YWJj", []ProcessingRule{{Kind: "decode", Scheme: "base64"}}, "abc"},
		{"decode base64 unpadded", "YWJj", []ProcessingRule{{Kind: "decode", Scheme: "base64"}}, "abc"},
		{"decode asciihex", "616263", []ProcessingRule{{Kind: "decode", Scheme: "asciihex"}}, "abc"},
		{"hash sha1", "abc", []ProcessingRule{{Kind: "hash", Algorithm: "sha1"}}, "a9993e364706816aba3e25717850c26c9cd0d89d"},
		{"hash sha256", "abc", []ProcessingRule{{Kind: "hash", Algorithm: "sha256"}}, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"},
		{"hash sha512", "abc", []ProcessingRule{{Kind: "hash", Algorithm: "sha512"}}, "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"},
		{"hash md5", "abc", []ProcessingRule{{Kind: "hash", Algorithm: "md5"}}, "900150983cd24fb0d6963f7d28e17f72"},
		{"add raw before", "abc", []ProcessingRule{{Kind: "add_prefix", Value: "x"}, {Kind: "add_raw", Mode: "before"}},
			"abcxabc"},
		{"add raw after", "abc", []ProcessingRule{{Kind: "modify_case", Mode: "upper"}, {Kind: "add_raw", Mode: "after"}},
			"ABCabc"},
		{"add raw after hash (Burp's raw+hashed payload)", "abc", []ProcessingRule{
			{Kind: "hash", Algorithm: "md5"},
			{Kind: "add_raw", Mode: "after"},
		}, "900150983cd24fb0d6963f7d28e17f72abc"},
		{"sequence: prefix then encode then hash", "abc", []ProcessingRule{
			{Kind: "add_prefix", Value: "x"},
			{Kind: "encode", Scheme: "base64"},
			{Kind: "hash", Algorithm: "md5"},
		}, "491f8759e52718653ac2e26381015af6"},
		// a disabled rule is skipped, an enabled twin applies
		{"disabled rule skipped", "abc", []ProcessingRule{{Kind: "add_prefix", Value: "p_", Enabled: boolPtr(false)}, {Kind: "add_suffix", Value: "_s", Enabled: boolPtr(true)}}, "abc_s"},
		// legacy kinds saved before P14 keep working
		{"legacy prefix", "abc", []ProcessingRule{{Kind: "prefix", Value: "p_"}}, "p_abc"},
		{"legacy upper", "abc", []ProcessingRule{{Kind: "upper"}}, "ABC"},
		{"legacy url_encode", "a b", []ProcessingRule{{Kind: "url_encode"}}, "a%20b"},
		{"legacy base64_encode", "abc", []ProcessingRule{{Kind: "base64_encode"}}, "YWJj"},
		{"legacy trim", "  abc  ", []ProcessingRule{{Kind: "trim"}}, "abc"},
	}
	for _, tc := range cases {
		got, skip, err := applyProcessing(tc.raw, tc.rules)
		if err != nil {
			t.Fatalf("%s: unexpected error: %v", tc.name, err)
		}
		if skip {
			t.Fatalf("%s: payload was unexpectedly skipped", tc.name)
		}
		if got != tc.want {
			t.Fatalf("%s: got %q want %q", tc.name, got, tc.want)
		}
	}
}

// "hash sha256" above is verified against the known digest: guard the sequence case against a
// hand-written value by recomputing it here.
func TestApplyProcessingSequenceDigest(t *testing.T) {
	raw := "abc"
	rules := []ProcessingRule{{Kind: "add_prefix", Value: "x"}, {Kind: "encode", Scheme: "base64"}, {Kind: "hash", Algorithm: "md5"}}
	got, _, err := applyProcessing(raw, rules)
	if err != nil {
		t.Fatal(err)
	}
	mid, _ := encodePayloadScheme("xabc", "base64") // "eGFiYw=="
	want, _ := hashPayload(mid, "md5")
	if got != want {
		t.Fatalf("sequence: got %q want md5(base64(xabc))=%q", got, want)
	}
	if !strings.EqualFold(mid, "eGFiYw==") {
		t.Fatalf("sanity: base64(xabc) = %q", mid)
	}
}

// "Skip if matches regex" removes the payload from the attack rather than blanking it.
func TestApplyProcessingSkipIfMatchesRegex(t *testing.T) {
	rules := []ProcessingRule{{Kind: "skip_regex", Find: `^$|^\d{1,3}$`}}
	got, skip, err := applyProcessing("12", rules)
	if err != nil || !skip || got != "" {
		t.Fatalf("short numeric payload should be skipped: got=%q skip=%v err=%v", got, skip, err)
	}
	got, skip, err = applyProcessing("abcd", rules)
	if err != nil || skip || got != "abcd" {
		t.Fatalf("long payload should pass through: got=%q skip=%v err=%v", got, skip, err)
	}
}

// Error surfaces: an invalid regex, an unknown kind, an unknown scheme/algorithm/mode.
func TestApplyProcessingErrors(t *testing.T) {
	bad := []struct {
		name  string
		rules []ProcessingRule
		want  string
	}{
		{"bad regex", []ProcessingRule{{Kind: "match_replace", Find: "("}}, "invalid regex"},
		{"bad skip regex", []ProcessingRule{{Kind: "skip_regex", Find: "["}}, "invalid regex"},
		{"unknown kind", []ProcessingRule{{Kind: "explode"}}, "unknown processing rule kind"},
		{"unknown scheme", []ProcessingRule{{Kind: "encode", Scheme: "rot13"}}, "unknown encode scheme"},
		{"unknown decode scheme", []ProcessingRule{{Kind: "decode", Scheme: "rot13"}}, "unknown decode scheme"},
		{"unknown hash", []ProcessingRule{{Kind: "hash", Algorithm: "crc32"}}, "unknown hash algorithm"},
		{"unknown case mode", []ProcessingRule{{Kind: "modify_case", Mode: "shout"}}, "unknown modify-case mode"},
		{"bad base64 decode", []ProcessingRule{{Kind: "decode", Scheme: "base64"}}, "Base64-decode failed"},
		{"bad hex decode", []ProcessingRule{{Kind: "decode", Scheme: "asciihex"}}, "ASCII-hex decode failed"},
	}
	for _, tc := range bad {
		if _, _, err := applyProcessing("not-valid!", tc.rules); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Fatalf("%s: want error containing %q, got %v", tc.name, tc.want, err)
		}
	}
}

// The plan half: skipped payloads never reach the attack, and a disabled rule leaves the payload alone.
func TestPlanIntruderHonoursDisabledAndSkipRules(t *testing.T) {
	req := IntruderRequest{Scheme: "http", Host: "example.test", Port: 80, Method: "GET", Path: "/~id~"}
	opts := IntruderOptions{
		AttackType:  "sniper",
		PayloadSets: []PayloadSet{{Type: "list", Values: []string{"1", "22", "3333"}}},
		Processing: []ProcessingRule{
			{Kind: "skip_regex", Find: `^\d$`},
			{Kind: "add_prefix", Value: "p_", Enabled: boolPtr(false)},
			{Kind: "add_suffix", Value: "_x", Enabled: boolPtr(true)},
		},
		MaxRequests: 50,
	}
	plan, err := planIntruder(req, opts)
	if err != nil {
		t.Fatal(err)
	}
	// R79 P49: items[0] is the baseline, the 2 surviving payloads follow.
	if len(plan.items) != 3 || !plan.items[0].Baseline {
		t.Fatalf("want baseline + 2 payloads after skipping %q, got %d", "1", len(plan.items))
	}
	first := *plan.items[1].Replacements[0]
	if first != "22_x" {
		t.Fatalf("want %q (disabled prefix not applied, suffix applied), got %q", "22_x", first)
	}
}
