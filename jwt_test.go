package main

// R79 P64 — JWT Editor tests: the crypto round trips, every attack, the weak-secret crack, the App
// bindings (key store + sign + verify), the two passive checks and the four active checks against a
// deliberately vulnerable JWT API and a correct one.

import (
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func jwtTestKey(t *testing.T, kind string, bits int) JWTKey {
	t.Helper()
	k, err := jwtGenerateKey(kind, bits)
	if err != nil {
		t.Fatalf("generate %s/%d: %v", kind, bits, err)
	}
	return k
}

// jwtSignTestToken builds a compact JWS from a key with the given algorithm and claims.
func jwtSignTestToken(t *testing.T, k JWTKey, alg, payload string) string {
	t.Helper()
	hdr := fmt.Sprintf(`{"alg":"%s","typ":"JWT"}`, alg)
	h := jwtB64uEnc([]byte(hdr))
	p := jwtB64uEnc([]byte(payload))
	sig, err := jwtSignRaw(k, alg, []byte(h+"."+p))
	if err != nil {
		t.Fatalf("sign %s with %s: %v", alg, k.Kind, err)
	}
	return h + "." + p + "." + jwtB64uEnc(sig)
}

func TestJWTKeyGenSignVerifyRoundTrip(t *testing.T) {
	cases := []struct {
		kind string
		bits int
		algs []string
	}{
		{"oct", 256, []string{"HS256", "HS384", "HS512"}},
		{"rsa", 2048, []string{"RS256", "RS384", "RS512", "PS256", "PS384", "PS512"}},
		{"ec", 256, []string{"ES256"}},
		{"ec", 384, []string{"ES384"}},
		{"ec", 521, []string{"ES512"}},
		{"ed25519", 0, []string{"EdDSA"}},
	}
	for _, c := range cases {
		k := jwtTestKey(t, c.kind, c.bits)
		if k.Kty == "" || k.Alg == "" {
			t.Fatalf("%s/%d: key has no kty/alg: %+v", c.kind, c.bits, k)
		}
		jwk, err := jwtJWK(k, false)
		if err != nil {
			t.Fatalf("%s/%d: export jwk: %v", c.kind, c.bits, err)
		}
		if jwk["kty"] != k.Kty {
			t.Fatalf("%s/%d: jwk kty %v != %s", c.kind, c.bits, jwk["kty"], k.Kty)
		}
		// JWK round trip (public only: verification must still work from the exported jwk)
		b, _ := json.Marshal(jwk)
		pubOnly, err := jwtKeyFromJWK(string(b))
		if err != nil {
			t.Fatalf("%s/%d: import jwk: %v", c.kind, c.bits, err)
		}
		for _, alg := range c.algs {
			tok := jwtSignTestToken(t, k, alg, `{"sub":"alice","admin":true}`)
			parts := jwtParse(tok)
			if parts.Error != "" || parts.Alg != alg {
				t.Fatalf("%s/%d %s: parse: %+v", c.kind, c.bits, alg, parts)
			}
			if !strings.Contains(parts.PayloadJSON, `"admin":true`) {
				t.Fatalf("%s/%d %s: payload was not preserved: %q", c.kind, c.bits, alg, parts.PayloadJSON)
			}
			input := []byte(parts.HeaderB64 + "." + parts.PayloadB64)
			sig, _ := jwtB64uDec(parts.SignatureB64)
			if err := jwtVerifyRaw(k, alg, input, sig); err != nil {
				t.Fatalf("%s/%d %s: verify with the private key failed: %v", c.kind, c.bits, alg, err)
			}
			if err := jwtVerifyRaw(pubOnly, alg, input, sig); err != nil {
				t.Fatalf("%s/%d %s: verify with the exported public jwk failed: %v", c.kind, c.bits, alg, err)
			}
			// a flipped byte must not verify
			bad := append([]byte{}, sig...)
			bad[len(bad)-1] ^= 0xff
			if err := jwtVerifyRaw(pubOnly, alg, input, bad); err == nil {
				t.Fatalf("%s/%d %s: a corrupted signature verified", c.kind, c.bits, alg)
			}
		}
		// wrong key type must be refused, not silently signed
		other := jwtTestKey(t, "oct", 256)
		if c.kind != "oct" {
			if _, err := jwtSignRaw(other, "RS256", []byte("a.b")); err == nil {
				t.Fatalf("%s: signing RS256 with an oct key should fail", c.kind)
			}
		}
	}
}

func TestJWTPEMAndJWKImportExport(t *testing.T) {
	rsaKey := jwtTestKey(t, "rsa", 2048)
	if rsaKey.PrivatePEM == "" || rsaKey.PublicPEM == "" {
		t.Fatal("rsa key has no PEM material")
	}
	priv, err := jwtKeyFromPEM(rsaKey.PrivatePEM)
	if err != nil || priv.Kind != "rsa" || priv.PublicOnly {
		t.Fatalf("import private PEM: %+v %v", priv, err)
	}
	pub, err := jwtKeyFromPEM(rsaKey.PublicPEM)
	if err != nil || !pub.PublicOnly {
		t.Fatalf("import public PEM: %+v %v", pub, err)
	}
	if pub.PublicPEM != rsaKey.PublicPEM {
		t.Fatal("public PEM changed through the import round trip")
	}
	// signing with a public-only key must fail with a clear error
	if _, err := jwtSignRaw(pub, "RS256", []byte("a.b")); err == nil || !strings.Contains(err.Error(), "public only") {
		t.Fatalf("signing with a public-only key should be refused, got %v", err)
	}
	// private JWK round trip
	privJWK, err := jwtJWK(rsaKey, true)
	if err != nil {
		t.Fatalf("private jwk: %v", err)
	}
	b, _ := json.Marshal(privJWK)
	back, err := jwtKeyFromJWK(string(b))
	if err != nil || back.PublicOnly || back.Kind != "rsa" {
		t.Fatalf("import private jwk: %+v %v", back, err)
	}
	tok := jwtSignTestToken(t, back, "RS256", `{"sub":"bob"}`)
	parts := jwtParse(tok)
	sig, _ := jwtB64uDec(parts.SignatureB64)
	if err := jwtVerifyRaw(rsaKey, "RS256", []byte(parts.HeaderB64+"."+parts.PayloadB64), sig); err != nil {
		t.Fatalf("token signed by the re-imported JWK does not verify with the original key: %v", err)
	}
	// a certificate PEM imports as a public key
	ecKey := jwtTestKey(t, "ec", 256)
	pub2, err := jwtKeyFromPEM(ecKey.PublicPEM)
	if err != nil || pub2.Kind != "ec" || pub2.Crv != "P-256" {
		t.Fatalf("import ec public PEM: %+v %v", pub2, err)
	}
	// garbage is rejected
	if _, err := jwtKeyFromPEM("not a pem"); err == nil {
		t.Fatal("garbage PEM should fail")
	}
	if _, err := jwtKeyFromJWK(`{"kty":"UNKNOWN"}`); err == nil {
		t.Fatal("unknown kty should fail")
	}
}

func TestJWTAttacks(t *testing.T) {
	ecKey := jwtTestKey(t, "ec", 256)
	orig := jwtSignTestToken(t, ecKey, "ES256", `{"user":"alice","role":"user"}`)
	rsaKey := jwtTestKey(t, "rsa", 2048)
	rsTok := jwtSignTestToken(t, rsaKey, "RS256", `{"user":"alice","role":"user"}`)
	keyFn := func(want JWTKey) func(string) (JWTKey, bool) {
		return func(id string) (JWTKey, bool) {
			if id == want.ID {
				return want, true
			}
			return JWTKey{}, false
		}
	}

	// none: alg "none" and an empty signature
	for _, spelling := range []string{"none", "None", "NONE"} {
		r := jwtAttack(JWTAttackInput{Token: orig, Kind: "none", Alg: spelling}, nil)
		if r.Error != "" {
			t.Fatalf("none attack error: %s", r.Error)
		}
		if !strings.HasSuffix(r.Token, ".") || strings.Count(r.Token, ".") != 2 {
			t.Fatalf("none token should end with an empty signature: %q", r.Token)
		}
		p := jwtParse(r.Token)
		if p.Alg != spelling {
			t.Fatalf("none header alg = %q, want %q (%s)", p.Alg, spelling, p.HeaderJSON)
		}
		if p.PayloadB64 != jwtParse(orig).PayloadB64 {
			t.Fatal("none attack changed the payload")
		}
	}
	// strip: two-part token
	if r := jwtAttack(JWTAttackInput{Token: orig, Kind: "strip"}, nil); strings.Count(r.Token, ".") != 1 {
		t.Fatalf("strip should leave two parts: %q", r.Token)
	}
	// empty-key: HS256 signed with 64 zero bytes
	r := jwtAttack(JWTAttackInput{Token: orig, Kind: "empty-key", Alg: "HS256"}, nil)
	if r.Error != "" {
		t.Fatalf("empty-key: %s", r.Error)
	}
	ep := jwtParse(r.Token)
	if ep.Alg != "HS256" {
		t.Fatalf("empty-key header alg = %s", ep.Alg)
	}
	zeroKey, err := jwtKeyFromJWK(`{"kty":"oct","k":"` + jwtB64uEnc(make([]byte, 64)) + `"}`)
	if err != nil {
		t.Fatal(err)
	}
	sig, _ := jwtB64uDec(ep.SignatureB64)
	if err := jwtVerifyRaw(zeroKey, "HS256", []byte(ep.HeaderB64+"."+ep.PayloadB64), sig); err != nil {
		t.Fatalf("empty-key token does not verify with the all-zero key: %v", err)
	}
	// key confusion: RS256 token re-signed HS256 with the public PEM as the secret
	r = jwtAttack(JWTAttackInput{Token: rsTok, Kind: "key-confusion", Alg: "HS256", KeyID: rsaKey.ID}, keyFn(rsaKey))
	if r.Error != "" {
		t.Fatalf("key-confusion: %s", r.Error)
	}
	kp := jwtParse(r.Token)
	if kp.Alg != "HS256" {
		t.Fatalf("key-confusion header alg = %s", kp.Alg)
	}
	pubPEM, _ := jwtPublicPEM(rsaKey)
	pemKey := JWTKey{ID: "pem", Kind: "oct", Kty: "oct", PrivatePEM: string(pemEncodeOctet([]byte(pubPEM)))}
	ksig, _ := jwtB64uDec(kp.SignatureB64)
	if err := jwtVerifyRaw(pemKey, "HS256", []byte(kp.HeaderB64+"."+kp.PayloadB64), ksig); err != nil {
		t.Fatalf("key-confusion token does not verify with the PEM bytes: %v", err)
	}
	// CRLF newline strategy changes the signature
	rCRLF := jwtAttack(JWTAttackInput{Token: rsTok, Kind: "key-confusion", Alg: "HS256", KeyID: rsaKey.ID, Param: "crlf"}, keyFn(rsaKey))
	if rCRLF.Error != "" || rCRLF.Token == r.Token {
		t.Fatalf("key-confusion CRLF variant should differ: err=%s same=%v", rCRLF.Error, rCRLF.Token == r.Token)
	}
	// embedded jwk: the header carries the signing key and the token verifies with it
	r = jwtAttack(JWTAttackInput{Token: orig, Kind: "embedded-jwk", KeyID: ecKey.ID, Alg: "ES256"}, keyFn(ecKey))
	if r.Error != "" {
		t.Fatalf("embedded-jwk: %s", r.Error)
	}
	jwkStr, ok := jwtHeaderString(r.HeaderJSON, "jwk")
	if !ok {
		t.Fatalf("embedded-jwk header has no jwk: %s", r.HeaderJSON)
	}
	emb, err := jwtKeyFromJWK(jwkStr)
	if err != nil {
		t.Fatalf("embedded jwk does not import: %v", err)
	}
	eTok := jwtParse(r.Token)
	esig, _ := jwtB64uDec(eTok.SignatureB64)
	if err := jwtVerifyRaw(emb, "ES256", []byte(eTok.HeaderB64+"."+eTok.PayloadB64), esig); err != nil {
		t.Fatalf("embedded-jwk token does not verify with its own embedded key: %v", err)
	}
	// psychic: 6-byte DER 30 04 02 00 02 00, no key needed
	r = jwtAttack(JWTAttackInput{Token: orig, Kind: "psychic", Alg: "ES256"}, nil)
	if r.Error != "" {
		t.Fatalf("psychic: %s", r.Error)
	}
	pp := jwtParse(r.Token)
	psig, _ := jwtB64uDec(pp.SignatureB64)
	if fmt.Sprintf("%x", psig) != "300402000200" {
		t.Fatalf("psychic signature bytes = %x, want 300402000200", psig)
	}
	// jku / x5u / kid keep the original signature
	r = jwtAttack(JWTAttackInput{Token: orig, Kind: "jku", Param: "collab.example"}, nil)
	if v, _ := jwtHeaderString(r.HeaderJSON, "jku"); v != `"https://collab.example/jwks.json"` {
		t.Fatalf("jku header = %s", v)
	}
	if jwtParse(r.Token).SignatureB64 != jwtParse(orig).SignatureB64 {
		t.Fatal("jku attack changed the signature")
	}
	r = jwtAttack(JWTAttackInput{Token: orig, Kind: "x5u", Param: "collab.example"}, nil)
	if v, _ := jwtHeaderString(r.HeaderJSON, "x5u"); v != `"https://collab.example/cert.pem"` {
		t.Fatalf("x5u header = %s", v)
	}
	r = jwtAttack(JWTAttackInput{Token: orig, Kind: "kid", Param: "../../../../dev/null"}, nil)
	if v, _ := jwtHeaderString(r.HeaderJSON, "kid"); v != `"../../../../dev/null"` {
		t.Fatalf("kid header = %s", v)
	}
	// unknown attack / missing params are errors, never silent no-ops
	if r := jwtAttack(JWTAttackInput{Token: orig, Kind: "bogus"}, nil); r.Error == "" {
		t.Fatal("unknown attack should error")
	}
	if r := jwtAttack(JWTAttackInput{Token: orig, Kind: "embedded-jwk", KeyID: "nope"}, keyFn(ecKey)); r.Error == "" {
		t.Fatal("embedded-jwk without a key should error")
	}
	if r := jwtAttack(JWTAttackInput{Token: orig, Kind: "key-confusion", Alg: "HS256"}, nil); r.Error == "" {
		t.Fatal("key-confusion with no key and no jwk header should error")
	}
}

func pemEncodeOctet(b []byte) []byte {
	return pem.EncodeToMemory(&pem.Block{Type: "OCTET KEY", Bytes: b})
}

func TestJWTBruteWeakSecret(t *testing.T) {
	list := jwtWeakSecrets()
	if len(list) < 100000 {
		t.Fatalf("embedded wallarm wordlist looks truncated: %d entries", len(list))
	}
	// the list is CRLF-terminated upstream; entries must not carry the CR
	for _, s := range list[:200] {
		if strings.ContainsRune(s, '\r') {
			t.Fatalf("wordlist entry carries a CR: %q", s)
		}
	}
	k := jwtTestKey(t, "oct", 256)
	tok := jwtSignTestToken(t, k, "HS256", `{"sub":"admin"}`)
	// sign a token with a secret the list is known to contain
	weak := JWTKey{ID: "weak", Kind: "oct", Kty: "oct", PrivatePEM: string(pemEncodeOctet([]byte("secret")))}
	weakTok := jwtSignTestToken(t, weak, "HS256", `{"sub":"admin"}`)
	r := jwtBruteSecret(weakTok, nil, 0)
	if !r.Found || r.Secret != "secret" {
		t.Fatalf("weak secret not cracked: %+v", r)
	}
	if r.ListLen != len(list) {
		t.Fatalf("brute result list length %d != %d", r.ListLen, len(list))
	}
	// a random 256-bit secret is not in the list
	r2 := jwtBruteSecret(tok, nil, 0)
	if r2.Found {
		t.Fatalf("random secret cracked: %+v", r2)
	}
	// non-HMAC algorithms are refused
	rsaKey := jwtTestKey(t, "rsa", 2048)
	if r3 := jwtBruteSecret(jwtSignTestToken(t, rsaKey, "RS256", `{"a":1}`), nil, 0); r3.Error == "" {
		t.Fatal("brute force should refuse an RS256 token")
	}
	// limit is honoured
	if r4 := jwtBruteSecret(weakTok, nil, 3); r4.Tried > 3 || r4.Found {
		t.Fatalf("limit ignored: %+v", r4)
	}
}

func TestJWTEditorKeysAndSignAPI(t *testing.T) {
	store, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	app := &App{store: store}

	// generate every kind
	views := []JWTKeyView{}
	for _, g := range []struct {
		kind string
		bits int
	}{{"oct", 256}, {"rsa", 2048}, {"ec", 256}, {"ed25519", 0}} {
		v, err := app.JWTKeyGenerate(g.kind, g.bits, "")
		if err != nil {
			t.Fatalf("generate %s: %v", g.kind, err)
		}
		if v.ID == "" || v.JWK == "" || v.Thumbprint == "" {
			t.Fatalf("generated view incomplete: %+v", v)
		}
		if g.kind != "oct" && !v.HasPrivate {
			t.Fatalf("%s key should have private material: %+v", g.kind, v)
		}
		views = append(views, v)
	}
	list, err := app.JWTKeyList()
	if err != nil || len(list) != 4 {
		t.Fatalf("key list: %d %v", len(list), err)
	}
	// the store persists across App instances (project meta)
	app2 := &App{store: store}
	list2, _ := app2.JWTKeyList()
	if len(list2) != 4 {
		t.Fatalf("keys did not persist: %d", len(list2))
	}
	// sign with the EC key from the API, then verify (keyID given and keyID empty)
	ecKey := views[2]
	signed, err := app.JWTSignToken(JWTSignInput{
		HeaderJSON:  `{"typ":"JWT"}`,
		PayloadJSON: `{"sub": "alice", "admin": true}`,
		KeyID:       ecKey.ID,
		Alg:         "ES256",
		Compact:     true,
	})
	if err != nil || signed.Error != "" {
		t.Fatalf("sign: %v %s", err, signed.Error)
	}
	if signed.Alg != "ES256" || signed.SignatureHex == "" || signed.Token == "" {
		t.Fatalf("sign result incomplete: %+v", signed)
	}
	if !strings.Contains(signed.PayloadJSON, `"admin":true`) {
		t.Fatalf("compact did not strip the payload whitespace: %q", signed.PayloadJSON)
	}
	v, _ := app.JWTVerifyToken(signed.Token, "")
	if !v.Valid || v.KeyID != ecKey.ID {
		t.Fatalf("verify with any key: %+v", v)
	}
	if len(v.Checked) == 0 {
		t.Fatalf("verify should report the keys it tried, checked %v", v.Checked)
	}
	v2, _ := app.JWTVerifyToken(signed.Token, views[1].ID) // the RSA key must not verify an ES256 token
	if v2.Valid {
		t.Fatalf("a different key verified the token: %+v", v2)
	}
	// tampering with the payload breaks the signature
	parts := jwtParse(signed.Token)
	tampered := parts.HeaderB64 + "." + jwtB64uEnc([]byte(`{"sub":"alice","admin":true,"x":1}`)) + "." + parts.SignatureB64
	if v3, _ := app.JWTVerifyToken(tampered, ecKey.ID); v3.Valid {
		t.Fatalf("tampered token verified: %+v", v3)
	}
	// unsigned token cannot be verified
	noneTok := jwtAttack(JWTAttackInput{Token: signed.Token, Kind: "none"}, nil).Token
	if v4, _ := app.JWTVerifyToken(noneTok, ""); v4.Valid || !strings.Contains(v4.Reason, "none") {
		t.Fatalf("unsigned token verify result wrong: %+v", v4)
	}
	// sign errors are reported, not returned as empty tokens
	if bad, _ := app.JWTSignToken(JWTSignInput{PayloadJSON: `{"a":1}`, KeyID: "nope"}); bad.Error == "" {
		t.Fatal("signing with an unknown key should report an error")
	}
	if bad, _ := app.JWTSignToken(JWTSignInput{PayloadJSON: `{not json`, KeyID: ecKey.ID}); bad.Error == "" {
		t.Fatal("signing an invalid payload should report an error")
	}
	// export formats
	jwk, err := app.JWTKeyExport(views[1].ID, "jwk")
	if err != nil || !strings.Contains(jwk, `"kty": "RSA"`) || strings.Contains(jwk, `"d"`) {
		t.Fatalf("public JWK export wrong: %v %s", err, jwk)
	}
	privJWK, err := app.JWTKeyExport(views[1].ID, "jwk-private")
	if err != nil || !strings.Contains(privJWK, `"d"`) {
		t.Fatalf("private JWK export wrong: %v", err)
	}
	pemPriv, err := app.JWTKeyExport(views[1].ID, "pem")
	if err != nil || !strings.Contains(pemPriv, "BEGIN PRIVATE KEY") {
		t.Fatalf("PEM export wrong: %v", err)
	}
	if _, err := app.JWTKeyExport(views[3].ID, "pem-public"); err != nil {
		t.Fatalf("ed25519 public PEM export failed: %v", err)
	}
	// export → import round trip yields a second key that verifies the same token
	imp, err := app.JWTKeyImport("jwk", privJWK)
	if err != nil {
		t.Fatalf("import: %v", err)
	}
	rsTok, _ := app.JWTSignToken(JWTSignInput{PayloadJSON: `{"sub":"x"}`, KeyID: imp.ID, Alg: "RS256"})
	if rsTok.Error != "" {
		t.Fatalf("sign with the imported key: %s", rsTok.Error)
	}
	if vv, _ := app.JWTVerifyToken(rsTok.Token, views[1].ID); !vv.Valid {
		t.Fatalf("imported key's token does not verify with the original: %+v", vv)
	}
	// rename + delete
	if rn, err := app.JWTKeyRename(imp.ID, "imported-rsa"); err != nil || rn.Name != "imported-rsa" {
		t.Fatalf("rename: %+v %v", rn, err)
	}
	if err := app.JWTKeyDelete(imp.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if list3, _ := app.JWTKeyList(); len(list3) != 4 {
		t.Fatalf("after delete expected 4 keys, got %d", len(list3))
	}
	if err := app.JWTKeyDelete(imp.ID); err == nil {
		t.Fatal("deleting a missing key should error")
	}
	// decode finds tokens in a whole HTTP message
	msg := "GET /api/me HTTP/1.1\r\nHost: api.example\r\nAuthorization: Bearer " + signed.Token + "\r\nCookie: s=1; jwt=" + rsTok.Token + "\r\n\r\n"
	dec, err := app.JWTDecode(msg)
	if err != nil || dec.Count != 2 {
		t.Fatalf("decode found %d tokens (%v), want 2", dec.Count, err)
	}
	if dec.Tokens[0].Alg != "ES256" || dec.Tokens[0].Kind != "JWS" {
		t.Fatalf("decoded token wrong: %+v", dec.Tokens[0])
	}
	if dec.Tokens[0].SignatureHex == "" {
		t.Fatal("decoded token has no signature hex")
	}
	// the attack API resolves the stored key
	att, _ := app.JWTAttackToken(JWTAttackInput{Token: signed.Token, Kind: "embedded-jwk", KeyID: ecKey.ID})
	if att.Error != "" || att.Token == "" || !strings.Contains(att.HeaderJSON, `"jwk"`) {
		t.Fatalf("attack via the App API: %+v", att)
	}
}

func TestJWTPassiveChecks(t *testing.T) {
	oct := jwtTestKey(t, "oct", 256)
	weak := JWTKey{ID: "weak", Kind: "oct", Kty: "oct", PrivatePEM: string(pemEncodeOctet([]byte("secret")))}
	weakTok := jwtSignTestToken(t, weak, "HS256", `{"sub":"alice"}`)
	noneTok := jwtAttack(JWTAttackInput{Token: weakTok, Kind: "none"}, nil).Token
	mkFlow := func(tok string) Flow {
		return Flow{
			ID: 1, Scheme: "https", Host: "api.example", Port: 443, Method: "GET", Path: "/me", Status: 200, HasResponse: true,
			Request:  Message{Headers: []Header{{Name: "Host", Value: "api.example"}, {Name: "Authorization", Value: "Bearer " + tok}}},
			Response: Message{Headers: []Header{{Name: "Content-Type", Value: "application/json"}}, BodyText: `{"ok":true}`},
		}
	}
	ids := func(flows []Issue) map[string]int {
		m := map[string]int{}
		for _, i := range flows {
			m[i.CheckID]++
		}
		return m
	}
	weakIssues := passiveChecks(mkFlow(weakTok))
	m := ids(weakIssues)
	if m["jwt-weak-secret"] != 1 {
		t.Fatalf("weak HMAC secret not reported: %v", m)
	}
	var ev string
	for _, i := range weakIssues {
		if i.CheckID == "jwt-weak-secret" {
			ev = i.Evidence
			if i.Severity != "high" || i.Confidence != "firm" {
				t.Fatalf("jwt-weak-secret severity/confidence wrong: %+v", i)
			}
		}
	}
	if !strings.Contains(ev, `"secret"`) || !strings.Contains(ev, "jwt-secrets list") {
		t.Fatalf("weak secret evidence does not name the secret: %q", ev)
	}
	// the same secret is cached: a second flow reports it too without re-cracking
	if m2 := ids(passiveChecks(mkFlow(weakTok))); m2["jwt-weak-secret"] != 1 {
		t.Fatalf("cached crack not reported on the second flow: %v", m2)
	}
	// a strong key must not be reported
	strong := jwtSignTestToken(t, oct, "HS256", `{"sub":"alice"}`)
	if m3 := ids(passiveChecks(mkFlow(strong))); m3["jwt-weak-secret"] != 0 || m3["jwt-alg-none"] != 0 {
		t.Fatalf("a strong HMAC token was reported: %v", m3)
	}
	// unsigned token
	m4 := ids(passiveChecks(mkFlow(noneTok)))
	if m4["jwt-alg-none"] != 1 {
		t.Fatalf("unsigned token not reported: %v", m4)
	}
	// a flow without a token never reports JWT issues
	if m5 := ids(passiveChecks(mkFlow(""))); m5["jwt-alg-none"] != 0 || m5["jwt-weak-secret"] != 0 {
		t.Fatalf("flow without a token reported JWT issues: %v", m5)
	}
}

// jwtVulnServer is a deliberately broken JWT API: it trusts the alg header (none accepted), accepts
// an all-zero HMAC key, accepts HS* signed with its own public PEM (key confusion), and trusts a jwk
// embedded in the token header. strict=true is the correct implementation for the negative control.
func jwtVulnServer(t *testing.T, rsaKey JWTKey, strict bool) (*httptest.Server, string) {
	t.Helper()
	goodTok := jwtSignTestToken(t, rsaKey, "RS256", `{"sub":"alice","exp":9999999999}`)
	pub, err := jwtParsePublic(rsaKey)
	if err != nil {
		t.Fatal(err)
	}
	pubPEM, _ := jwtPublicPEM(rsaKey)
	pemKey := JWTKey{ID: "pem", Kind: "oct", Kty: "oct", PrivatePEM: string(pemEncodeOctet([]byte(pubPEM)))}
	zeroKey, _ := jwtKeyFromJWK(`{"kty":"oct","k":"` + jwtB64uEnc(make([]byte, 64)) + `"}`)
	verify := func(tok string) bool {
		p := jwtParse(tok)
		if p.Error != "" {
			return false
		}
		alg := p.Alg
		// the broken server accepts an unsigned token whose header says alg none
		if !strict && strings.EqualFold(alg, "none") {
			return true
		}
		sig, err := jwtB64uDec(p.SignatureB64)
		if err != nil || len(sig) == 0 {
			return false
		}
		input := []byte(p.HeaderB64 + "." + p.PayloadB64)
		if strict {
			// correct: pin RS256 and the configured public key, whatever the header says
			return strings.EqualFold(alg, "RS256") && jwtVerifyRaw(rsaKey, "RS256", input, sig) == nil
		}
		if strings.EqualFold(alg, "RS256") {
			return jwtVerifyRaw(rsaKey, "RS256", input, sig) == nil
		}
		if strings.HasPrefix(strings.ToUpper(alg), "HS") {
			// vulnerable: an asymmetric key used as an HMAC secret, and a zero key accepted
			if jwtVerifyRaw(pemKey, alg, input, sig) == nil || jwtVerifyRaw(zeroKey, alg, input, sig) == nil {
				return true
			}
			if strings.EqualFold(alg, "HS256") {
				alt := JWTKey{ID: "alt", Kind: "oct", Kty: "oct", PrivatePEM: string(pemEncodeOctet([]byte(pubPEM)))}
				if jwtVerifyRaw(alt, alg, input, sig) == nil {
					return true
				}
			}
			return false
		}
		// embedded jwk: trust the key in the header
		if v, ok := jwtHeaderString(p.HeaderJSON, "jwk"); ok {
			if k, err := jwtKeyFromJWK(v); err == nil {
				return jwtVerifyRaw(k, alg, input, sig) == nil
			}
		}
		return false
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/.well-known/jwks.json" {
			jwk, _ := jwtJWK(rsaKey, false)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"keys": []any{jwk}})
			return
		}
		auth := r.Header.Get("Authorization")
		tok := strings.TrimSpace(strings.TrimPrefix(auth, "Bearer "))
		if tok == "" || !verify(tok) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"error":"invalid token"}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"user":"alice","role":"admin","balance":1234}`)
	}))
	_ = pub
	return srv, goodTok
}

func TestJWTActiveChecks(t *testing.T) {
	rsaKey := jwtTestKey(t, "rsa", 2048)
	all := []string{"jwt-none", "jwt-empty-key", "jwt-alg-confusion", "jwt-embedded-jwk"}

	// ---- vulnerable server: every attack lands, the corrupted-signature control is rejected ----
	srv, tok := jwtVulnServer(t, rsaKey, false)
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	eng, store, _ := testEngine(t, defaultSettings())
	defer store.Close()
	target := ActiveTarget{
		Scheme: "http", Host: "127.0.0.1", Port: originPort(srv.URL), Method: "GET", Path: "/api/me",
		Headers: []Header{{Name: "Host", Value: "127.0.0.1"}, {Name: "Authorization", Value: "Bearer " + tok}},
	}
	issues, sent, err := eng.activeChecks(target, all, 200)
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]int{}
	ev := map[string]string{}
	for _, i := range issues {
		ids[i.CheckID]++
		ev[i.CheckID] = i.Evidence
	}
	for _, want := range all {
		if ids[want] == 0 {
			t.Errorf("missing active issue %s on the vulnerable API (got %v); sent=%d", want, ids, sent)
		}
	}
	if ids["jwt-none"] > 1 {
		t.Errorf("jwt-none reported %d times, want 1 (ev: %s)", ids["jwt-none"], ev["jwt-none"])
	}
	for _, i := range issues {
		if strings.HasPrefix(i.CheckID, "jwt-") {
			if i.Severity != "high" || i.Confidence != "firm" || i.Family != "jwt" {
				t.Errorf("%s severity/confidence/family wrong: %+v", i.CheckID, i)
			}
			if !strings.Contains(i.Evidence, "control") || i.Parameter != "Authorization header" {
				t.Errorf("%s evidence/parameter wrong: %q / %q", i.CheckID, i.Evidence, i.Parameter)
			}
		}
	}
	if sent < 8 || sent > 200 {
		t.Errorf("unexpected probe count %d", sent)
	}
	_ = u

	// ---- strict server: no JWT issue fires (the negative control) ----
	strictSrv, strictTok := jwtVulnServer(t, rsaKey, true)
	defer strictSrv.Close()
	target2 := ActiveTarget{
		Scheme: "http", Host: "127.0.0.1", Port: originPort(strictSrv.URL), Method: "GET", Path: "/api/me",
		Headers: []Header{{Name: "Host", Value: "127.0.0.1"}, {Name: "Authorization", Value: "Bearer " + strictTok}},
	}
	issues2, _, err := eng.activeChecks(target2, all, 200)
	if err != nil {
		t.Fatal(err)
	}
	for _, i := range issues2 {
		if strings.HasPrefix(i.CheckID, "jwt-") {
			t.Errorf("strict API produced a JWT issue: %s %q", i.CheckID, i.Evidence)
		}
	}

	// ---- a request without a token: nothing to do, no probes for JWT ----
	target3 := ActiveTarget{Scheme: "http", Host: "127.0.0.1", Port: originPort(strictSrv.URL), Method: "GET", Path: "/api/me"}
	issues3, sent3, err := eng.activeChecks(target3, all, 200)
	if err != nil {
		t.Fatal(err)
	}
	for _, i := range issues3 {
		if strings.HasPrefix(i.CheckID, "jwt-") {
			t.Errorf("tokenless request produced a JWT issue: %s", i.CheckID)
		}
	}
	if sent3 != 0 {
		t.Errorf("tokenless request should not send probes, sent %d", sent3)
	}

	// ---- the check catalogue advertises the family ----
	for _, id := range append(all, "jwt-alg-none", "jwt-weak-secret") {
		def, ok := checkByID[id]
		if !ok {
			t.Fatalf("check %s missing from the catalogue", id)
		}
		if def.Family != "jwt" || def.Title == "" || def.Remediation == "" {
			t.Fatalf("check %s catalogue entry incomplete: %+v", id, def)
		}
	}
}
