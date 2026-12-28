package main

// R79 P64 — the JWT checks. Passive: an unsigned token, and a weak HMAC secret cracked offline
// against the embedded wallarm jwt-secrets list (the same list the JWT Editor extension bundles).
// Active: the JWS attacks from JWT Editor's Attack menu are replayed at the target, with a corrupted
// signature as the control probe — an attack "succeeds" only when the server answers the forged
// token exactly as it answered the original request AND rejects the corrupted one.

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"sync"
)

var jwtDigitsNormRe = regexp.MustCompile(`\d+`)

func jwtNormBody(s string) string {
	s = strings.ToLower(strings.Join(strings.Fields(s), " "))
	return jwtDigitsNormRe.ReplaceAllString(s, "#")
}

// jwtSameResponse reports whether two probes got the same answer (status + normalised body).
func jwtSameResponse(a, b Flow) bool {
	if a.Status == 0 || a.Status != b.Status {
		return false
	}
	ab, bb := flowBodyText(&a), flowBodyText(&b)
	if ab == "" && bb == "" {
		return true
	}
	return jwtNormBody(ab) == jwtNormBody(bb)
}

// jwtRequestHaystack is the request text of a flow: header values, path and body.
func jwtRequestHaystack(flow Flow) []string {
	out := []string{}
	for _, h := range flow.Request.Headers {
		out = append(out, h.Name+": "+h.Value)
	}
	out = append(out, flow.Path)
	if flow.Request.BodyText != "" {
		out = append(out, flow.Request.BodyText)
	}
	return out
}

// jwtTargetToken finds the first JWT a replay target carries — headers first, then the query string,
// then the body — and says where it was found.
func jwtTargetToken(target ActiveTarget, basePath string) (string, string) {
	for _, h := range target.Headers {
		if toks := jwtFindTokens(h.Value); len(toks) > 0 {
			return toks[0], h.Name + " header"
		}
	}
	if toks := jwtFindTokens(basePath); len(toks) > 0 {
		return toks[0], "query string"
	}
	if toks := jwtFindTokens(target.BodyText); len(toks) > 0 {
		return toks[0], "request body"
	}
	return "", ""
}

// jwtSwapToken replaces every occurrence of oldTok with newTok across the replay target.
func jwtSwapToken(target ActiveTarget, basePath, oldTok, newTok string) (path string, headers []Header, body string, ok bool) {
	path = strings.ReplaceAll(basePath, oldTok, newTok)
	changed := path != basePath
	headers = make([]Header, 0, len(target.Headers))
	for _, h := range target.Headers {
		nv := strings.ReplaceAll(h.Value, oldTok, newTok)
		if nv != h.Value {
			changed = true
		}
		headers = append(headers, Header{Name: h.Name, Value: nv})
	}
	body = strings.ReplaceAll(target.BodyText, oldTok, newTok)
	if body != target.BodyText {
		changed = true
	}
	return path, headers, body, changed
}

// jwtCorruptSignature keeps the header and payload and breaks the signature — the control probe.
func jwtCorruptSignature(tok string) string {
	p := jwtParse(tok)
	if p.Error != "" {
		return tok
	}
	sig, err := jwtB64uDec(p.SignatureB64)
	if err != nil || len(sig) == 0 {
		return p.HeaderB64 + "." + p.PayloadB64 + "." + jwtB64uEnc([]byte{0x00})
	}
	bad := append([]byte{}, sig...)
	bad[len(bad)-1] ^= 0x5a
	return p.HeaderB64 + "." + p.PayloadB64 + "." + jwtB64uEnc(bad)
}

// ---- passive ----

var (
	jwtCrackMu    sync.Mutex
	jwtCrackCache = map[string]JWTBruteResult{}
)

func jwtCrackCached(token string) JWTBruteResult {
	jwtCrackMu.Lock()
	if r, ok := jwtCrackCache[token]; ok {
		jwtCrackMu.Unlock()
		return r
	}
	jwtCrackMu.Unlock()
	r := jwtBruteSecret(token, nil, 0)
	jwtCrackMu.Lock()
	jwtCrackCache[token] = r
	jwtCrackMu.Unlock()
	return r
}

// jwtPassiveChecks runs the two offline JWT checks over a flow's request.
func jwtPassiveChecks(flow Flow) []Issue {
	out := []Issue{}
	seen := map[string]bool{}
	tokens := 0
	for _, part := range jwtRequestHaystack(flow) {
		for _, tok := range jwtFindTokens(part) {
			if seen[tok] || tokens >= 4 {
				continue
			}
			seen[tok] = true
			tokens++
			p := jwtParse(tok)
			if p.Error != "" || p.Kind != "JWS" {
				continue
			}
			alg := strings.ToUpper(strings.TrimSpace(p.Alg))
			if alg == "NONE" || strings.TrimSpace(p.SignatureB64) == "" {
				out = append(out, makeIssue("jwt-alg-none", flow, "Authorization/"+alg,
					fmt.Sprintf("JWT declares alg %q with no signature (%d-byte token, %s...)", p.Alg, len(tok), clip(tok, 0, 40)), "", ""))
				continue
			}
			if strings.HasPrefix(alg, "HS") {
				if r := jwtCrackCached(tok); r.Found {
					ev := fmt.Sprintf("HMAC secret %q cracks token %s... (attempt %d of %d in the embedded jwt-secrets list)", r.Secret, clip(tok, 0, 32), r.Tried, r.ListLen)
					out = append(out, makeIssue("jwt-weak-secret", flow, alg, ev, "", ""))
				}
			}
		}
	}
	return out
}

// ---- active ----

// jwtTokenPublicKeys returns candidate verification keys for an asymmetric token: the jwk header if
// present, the x5c chain if present, else whatever a JWKS endpoint at the host serves.
func jwtTokenPublicKeys(parts JWTParts, probe func(method, path string) Flow) []JWTKey {
	out := []JWTKey{}
	if v, ok := jwtHeaderString(parts.HeaderJSON, "jwk"); ok {
		if k, err := jwtKeyFromJWK(v); err == nil {
			out = append(out, k)
		}
	}
	if v, ok := jwtHeaderString(parts.HeaderJSON, "x5c"); ok {
		var chain []string
		if err := jsonUnmarshalString(v, &chain); err == nil && len(chain) > 0 {
			pemText := "-----BEGIN CERTIFICATE-----\n" + chain[0] + "\n-----END CERTIFICATE-----\n"
			if k, err := jwtKeyFromPEM(pemText); err == nil {
				out = append(out, k)
			}
		}
	}
	if len(out) == 0 {
		f := probe("GET", "/.well-known/jwks.json")
		if f.Status == 200 {
			if keys := jwtKeysFromJWKS(flowBodyText(&f)); len(keys) > 0 {
				out = append(out, keys...)
			}
		}
	}
	return out
}

func jsonUnmarshalString(s string, v any) error {
	return json.Unmarshal([]byte(s), v)
}

// jwtKeysFromJWKS reads a JWKS document ({keys:[...]}) into keys.
func jwtKeysFromJWKS(body string) []JWTKey {
	var doc struct {
		Keys []json.RawMessage `json:"keys"`
	}
	if err := json.Unmarshal([]byte(body), &doc); err != nil || len(doc.Keys) == 0 {
		return nil
	}
	out := []JWTKey{}
	for _, raw := range doc.Keys {
		if k, err := jwtKeyFromJWK(string(raw)); err == nil {
			out = append(out, k)
		}
	}
	return out
}

// jwtActiveRequested reports whether any JWT active check is selected.
func jwtActiveRequested(selected []string) bool {
	for _, id := range []string{"jwt-none", "jwt-empty-key", "jwt-alg-confusion", "jwt-embedded-jwk"} {
		if selectedAllows(selected, id) {
			return true
		}
	}
	return false
}

// jwtFinding is one active JWT issue, ready for the scanner's addIssue.
type jwtFinding struct {
	CheckID  string
	Flow     Flow
	Param    string
	Evidence string
	Sev      string
	Conf     string
}

// jwtActiveChecks replays the JWT Editor attacks at the target. The control probe (the same token
// with a corrupted signature) must be rejected, otherwise an "accepted" attack token proves nothing.
func jwtActiveChecks(target ActiveTarget, basePath, method string, baseHeaders []Header, selected []string, maxRequests, sent int,
	probe func(m, path string, hs []Header, body string) Flow) ([]jwtFinding, int) {
	out := []jwtFinding{}
	tok, where := jwtTargetToken(target, basePath)
	if tok == "" {
		return out, sent
	}
	p := jwtParse(tok)
	if p.Error != "" || p.Kind != "JWS" {
		return out, sent
	}
	alg := strings.ToUpper(strings.TrimSpace(p.Alg))
	if alg == "NONE" || strings.TrimSpace(p.SignatureB64) == "" {
		return out, sent // an unsigned token is the passive jwt-alg-none check's business
	}
	if sent >= maxRequests {
		return out, sent
	}
	base := probe(method, basePath, baseHeaders, target.BodyText)
	sent++
	if base.Canceled || base.Status == 0 {
		return out, sent
	}
	baseBody := flowBodyText(&base)
	// Control: corrupt the signature. If the server answers that exactly like the real request, the
	// endpoint is not checking signatures at all and every attack below would be a false positive.
	ctrlAccepted := false
	if sent < maxRequests {
		if np, nh, nb, ok := jwtSwapToken(target, basePath, tok, jwtCorruptSignature(tok)); ok {
			ctrl := probe(method, np, nh, nb)
			sent++
			ctrlAccepted = jwtSameResponse(base, ctrl)
		}
	}
	if ctrlAccepted {
		return out, sent
	}
	tryAttack := func(checkID, label, newTok, sev string) bool {
		if newTok == "" || newTok == tok || sent >= maxRequests {
			return false
		}
		np, nh, nb, ok := jwtSwapToken(target, basePath, tok, newTok)
		if !ok {
			return false
		}
		f := probe(method, np, nh, nb)
		sent++
		if f.Canceled || jwtSameResponse(base, f) == false {
			return false
		}
		out = append(out, jwtFinding{
			CheckID: checkID, Flow: f, Param: where, Sev: sev, Conf: "firm",
			Evidence: fmt.Sprintf("token in %s: %s — the server answered %d with the same body as the original request (%q); a token with a corrupted signature was rejected (control)",
				where, label, f.Status, clip(baseBody, 0, 90)),
		})
		return true
	}
	if selectedAllows(selected, "jwt-none") {
		// one finding per check: the first spelling the server accepts ends the probe sequence
		for _, spelling := range []string{"none", "None", "NONE"} {
			r := jwtAttack(JWTAttackInput{Token: tok, Kind: "none", Alg: spelling}, nil)
			if tryAttack("jwt-none", "alg=\""+spelling+"\" with the signature stripped", r.Token, "high") {
				break
			}
		}
	}
	if selectedAllows(selected, "jwt-empty-key") {
		for _, a := range []string{"HS256", "HS384", "HS512"} {
			r := jwtAttack(JWTAttackInput{Token: tok, Kind: "empty-key", Alg: a}, nil)
			tryAttack("jwt-empty-key", a+" signed with the 64-byte all-zero HMAC key", r.Token, "high")
		}
	}
	if selectedAllows(selected, "jwt-alg-confusion") && (strings.HasPrefix(p.Alg, "RS") || strings.HasPrefix(p.Alg, "PS") || strings.HasPrefix(p.Alg, "ES")) {
		cands := jwtTokenPublicKeys(p, func(m, path string) Flow {
			if sent >= maxRequests {
				return Flow{}
			}
			f := probe(m, path, baseHeaders, "")
			sent++
			return f
		})
		for _, c := range cands {
			if sent >= maxRequests {
				break
			}
			keyFn := func(id string) (JWTKey, bool) {
				if id == c.ID {
					return c, true
				}
				return JWTKey{}, false
			}
			r := jwtAttack(JWTAttackInput{Token: tok, Kind: "key-confusion", Alg: "HS256", KeyID: c.ID}, keyFn)
			tryAttack("jwt-alg-confusion", "alg changed from "+p.Alg+" to HS256 and signed with the "+c.Kind+" public key PEM as the HMAC secret", r.Token, "high")
		}
	}
	if selectedAllows(selected, "jwt-embedded-jwk") && sent < maxRequests {
		if gen, err := jwtGenerateKey("ec", 256); err == nil {
			keyFn := func(id string) (JWTKey, bool) {
				if id == gen.ID {
					return gen, true
				}
				return JWTKey{}, false
			}
			r := jwtAttack(JWTAttackInput{Token: tok, Kind: "embedded-jwk", KeyID: gen.ID, Alg: "ES256"}, keyFn)
			tryAttack("jwt-embedded-jwk", "self-signed with a fresh ES256 key embedded in the jwk header", r.Token, "high")
		}
	}
	return out, sent
}
