package main

// R79 P64 — the JWT Editor's key ring and the App-facing operations (the bindings the JWT Editor
// tab and the message editor's JWT tab call). Upstream (PortSwigger/jwt-editor 2.6.2) keeps the keys
// in Burp user options; dkproxy keeps them in the project meta table, so an engagement's keys travel
// with its project.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

const jwtKeysMetaKey = "jwt.keys"

// JWTKeyView is a key as the UI sees it — never the private PEM, only whether it exists.
type JWTKeyView struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Kind       string `json:"kind"`
	Kty        string `json:"kty"`
	Crv        string `json:"crv"`
	Bits       int    `json:"bits"`
	Alg        string `json:"alg"`
	PublicOnly bool   `json:"publicOnly"`
	HasPrivate bool   `json:"hasPrivate"`
	PublicPEM  string `json:"publicPem"`
	JWK        string `json:"jwk"`
	Thumbprint string `json:"thumbprint"`
	CreatedAt  int64  `json:"createdAt"`
}

func jwtKeyView(k JWTKey) JWTKeyView {
	v := JWTKeyView{
		ID: k.ID, Name: k.Name, Kind: k.Kind, Kty: k.Kty, Crv: k.Crv, Bits: k.Bits, Alg: k.Alg,
		PublicOnly: k.PublicOnly, HasPrivate: k.PrivatePEM != "" && !k.PublicOnly,
		PublicPEM: k.PublicPEM, CreatedAt: k.CreatedAt,
	}
	if jwk, err := jwtJWK(k, false); err == nil {
		if b, err := json.Marshal(jwk); err == nil {
			v.JWK = string(b)
			sum := sha256.Sum256(b)
			v.Thumbprint = hex.EncodeToString(sum[:6])
		}
	}
	return v
}

func jwtKeysLoad(s *Store) []JWTKey {
	if s == nil {
		return nil
	}
	raw := strings.TrimSpace(s.GetAgentMeta(jwtKeysMetaKey, ""))
	if raw == "" {
		return nil
	}
	var keys []JWTKey
	if err := json.Unmarshal([]byte(raw), &keys); err != nil {
		return nil
	}
	return keys
}

func jwtKeysSave(s *Store, keys []JWTKey) error {
	if s == nil {
		return fmt.Errorf("no project is open")
	}
	b, err := json.Marshal(keys)
	if err != nil {
		return err
	}
	return s.SetAgentMeta(jwtKeysMetaKey, string(b))
}

func jwtKeyAdd(s *Store, k JWTKey) (JWTKeyView, error) {
	keys := jwtKeysLoad(s)
	for i := range keys {
		if keys[i].ID == k.ID {
			keys[i] = k
			return jwtKeyView(k), jwtKeysSave(s, keys)
		}
	}
	keys = append(keys, k)
	if err := jwtKeysSave(s, keys); err != nil {
		return jwtKeyView(k), err
	}
	return jwtKeyView(k), nil
}

// jwtKeyLookup resolves a stored key by id (used by attacks and by verification).
func jwtKeyLookup(s *Store, id string) (JWTKey, bool) {
	for _, k := range jwtKeysLoad(s) {
		if k.ID == id {
			return k, true
		}
	}
	return JWTKey{}, false
}

// ---- App bindings ----

// JWTKeyList returns the stored keys (newest last).
func (a *App) JWTKeyList() ([]JWTKeyView, error) {
	st, ok := a.jwtStore()
	if !ok {
		return nil, fmt.Errorf("no project is open")
	}
	out := []JWTKeyView{}
	for _, k := range jwtKeysLoad(st) {
		out = append(out, jwtKeyView(k))
	}
	return out, nil
}

func (a *App) jwtStore() (*Store, bool) {
	if a == nil {
		return nil, false
	}
	a.mu.RLock()
	defer a.mu.RUnlock()
	if a.store == nil {
		return nil, false
	}
	return a.store, true
}

// JWTKeyGenerate creates a key: kind = oct | rsa | ec | ed25519, bits per kind.
func (a *App) JWTKeyGenerate(kind string, bits int, name string) (JWTKeyView, error) {
	st, ok := a.jwtStore()
	if !ok {
		return JWTKeyView{}, fmt.Errorf("no project is open")
	}
	k, err := jwtGenerateKey(kind, bits)
	if err != nil {
		return JWTKeyView{}, err
	}
	if n := strings.TrimSpace(name); n != "" {
		k.Name = n
	}
	if k.CreatedAt == 0 {
		k.CreatedAt = time.Now().Unix()
	}
	return jwtKeyAdd(st, k)
}

// JWTKeyImport adds a key from PEM or JWK text.
func (a *App) JWTKeyImport(format, data string) (JWTKeyView, error) {
	st, ok := a.jwtStore()
	if !ok {
		return JWTKeyView{}, fmt.Errorf("no project is open")
	}
	format = strings.ToLower(strings.TrimSpace(format))
	var k JWTKey
	var err error
	switch format {
	case "", "auto", "pem":
		if strings.HasPrefix(strings.TrimSpace(data), "{") {
			k, err = jwtKeyFromJWK(data)
		} else {
			k, err = jwtKeyFromPEM(data)
		}
	case "jwk":
		k, err = jwtKeyFromJWK(data)
	default:
		return JWTKeyView{}, fmt.Errorf("unknown key format %q — use pem or jwk", format)
	}
	if err != nil {
		return JWTKeyView{}, err
	}
	if k.CreatedAt == 0 {
		k.CreatedAt = time.Now().Unix()
	}
	// a JWK carries its kid: never let an import overwrite the key that already owns that id
	if _, exists := jwtKeyLookup(st, k.ID); exists {
		k.ID = jwtRandomID()
	}
	return jwtKeyAdd(st, k)
}

// JWTKeyExport renders a stored key as PEM (private or public) or JWK.
func (a *App) JWTKeyExport(id, format string) (string, error) {
	st, ok := a.jwtStore()
	if !ok {
		return "", fmt.Errorf("no project is open")
	}
	k, found := jwtKeyLookup(st, strings.TrimSpace(id))
	if !found {
		return "", fmt.Errorf("key %q not found", id)
	}
	switch strings.ToLower(strings.TrimSpace(format)) {
	case "jwk", "jwk-public", "":
		// public JWK — private parameters only on an explicit "jwk-private" export (a symmetric key
		// has no public half, so oct always renders k)
		jwk, err := jwtJWK(k, k.Kty == "oct")
		if err != nil {
			return "", err
		}
		b, err := json.MarshalIndent(jwk, "", "  ")
		if err != nil {
			return "", err
		}
		return string(b), nil
	case "jwk-private":
		jwk, err := jwtJWK(k, true)
		if err != nil {
			return "", err
		}
		b, err := json.MarshalIndent(jwk, "", "  ")
		if err != nil {
			return "", err
		}
		return string(b), nil
	case "pem", "pem-private":
		if k.PrivatePEM == "" || k.PublicOnly {
			return "", fmt.Errorf("key %s has no private material — export it as jwk-public or pem-public", k.ID)
		}
		return k.PrivatePEM, nil
	case "pem-public":
		p, err := jwtPublicPEM(k)
		if err != nil {
			return "", err
		}
		return p, nil
	default:
		return "", fmt.Errorf("unknown export format %q — use pem, pem-public, jwk or jwk-private", format)
	}
}

// JWTKeyDelete removes a stored key.
func (a *App) JWTKeyDelete(id string) error {
	st, ok := a.jwtStore()
	if !ok {
		return fmt.Errorf("no project is open")
	}
	keys := jwtKeysLoad(st)
	out := make([]JWTKey, 0, len(keys))
	removed := false
	for _, k := range keys {
		if k.ID == strings.TrimSpace(id) {
			removed = true
			continue
		}
		out = append(out, k)
	}
	if !removed {
		return fmt.Errorf("key %q not found", id)
	}
	return jwtKeysSave(st, out)
}

// JWTKeyRename changes the display name of a stored key.
func (a *App) JWTKeyRename(id, name string) (JWTKeyView, error) {
	st, ok := a.jwtStore()
	if !ok {
		return JWTKeyView{}, fmt.Errorf("no project is open")
	}
	keys := jwtKeysLoad(st)
	for i := range keys {
		if keys[i].ID == strings.TrimSpace(id) {
			keys[i].Name = strings.TrimSpace(name)
			if keys[i].Name == "" {
				keys[i].Name = keys[i].Kind
			}
			if err := jwtKeysSave(st, keys); err != nil {
				return jwtKeyView(keys[i]), err
			}
			return jwtKeyView(keys[i]), nil
		}
	}
	return JWTKeyView{}, fmt.Errorf("key %q not found", id)
}

// JWTScanResult is what decoding a text yields: every compact JWS/JWE in it.
type JWTScanResult struct {
	Tokens []JWTParts `json:"tokens"`
	Count  int        `json:"count"`
}

// JWTDecode finds every JWT in a text (a whole HTTP message, a header, a clipboard blob) and decodes it.
func (a *App) JWTDecode(text string) (JWTScanResult, error) {
	out := JWTScanResult{Tokens: []JWTParts{}}
	for _, raw := range jwtFindTokens(text) {
		out.Tokens = append(out.Tokens, jwtParse(raw))
	}
	out.Count = len(out.Tokens)
	return out, nil
}

// JWTSignInput is what the JWT tab sends when the user presses Sign.
type JWTSignInput struct {
	HeaderJSON  string `json:"headerJson"`
	PayloadJSON string `json:"payloadJson"`
	KeyID       string `json:"keyId"`
	Alg         string `json:"alg"`
	Compact     bool   `json:"compact"`
	BaseToken   string `json:"baseToken"`
}

// JWTSignResult is the signed token plus the exact JSON that was signed.
type JWTSignResult struct {
	Token        string `json:"token"`
	HeaderJSON   string `json:"headerJson"`
	PayloadJSON  string `json:"payloadJson"`
	Alg          string `json:"alg"`
	SignatureHex string `json:"signatureHex"`
	Error        string `json:"error"`
}

// JWTSignToken signs header+payload with a stored key ("Sign" in JWT Editor).
func (a *App) JWTSignToken(in JWTSignInput) (JWTSignResult, error) {
	res := JWTSignResult{}
	st, ok := a.jwtStore()
	if !ok {
		res.Error = "no project is open"
		return res, nil
	}
	k, found := jwtKeyLookup(st, strings.TrimSpace(in.KeyID))
	if !found {
		res.Error = fmt.Sprintf("key %q not found — generate or import one in the JWT Editor tab", in.KeyID)
		return res, nil
	}
	header := strings.TrimSpace(in.HeaderJSON)
	payload := strings.TrimSpace(in.PayloadJSON)
	if header == "" && in.BaseToken != "" {
		header = strings.TrimSpace(jwtParse(in.BaseToken).HeaderJSON)
	}
	if payload == "" && in.BaseToken != "" {
		payload = strings.TrimSpace(jwtParse(in.BaseToken).PayloadJSON)
	}
	if header == "" {
		header = `{"typ":"JWT"}`
	}
	// validate both documents
	var tmp any
	if err := json.Unmarshal([]byte(header), &tmp); err != nil {
		res.Error = "header is not valid JSON: " + err.Error()
		return res, nil
	}
	if err := json.Unmarshal([]byte(payload), &tmp); err != nil {
		res.Error = "payload is not valid JSON: " + err.Error()
		return res, nil
	}
	if in.Compact {
		header = jwtCompactJSON(header)
		payload = jwtCompactJSON(payload)
	}
	alg := strings.TrimSpace(in.Alg)
	if alg == "" {
		alg = k.Alg
	}
	header = jwtBuildHeader(header, map[string]any{"alg": alg})
	h := jwtB64uEnc([]byte(header))
	p := jwtB64uEnc([]byte(payload))
	sig, err := jwtSignRaw(k, alg, []byte(h+"."+p))
	if err != nil {
		res.Error = err.Error()
		return res, nil
	}
	res.Token = h + "." + p + "." + jwtB64uEnc(sig)
	res.HeaderJSON, res.PayloadJSON, res.Alg = header, payload, alg
	res.SignatureHex = hex.EncodeToString(sig)
	return res, nil
}

// JWTVerifyResult is the answer to "does any stored key verify this token?".
type JWTVerifyResult struct {
	Valid   bool     `json:"valid"`
	Alg     string   `json:"alg"`
	KeyID   string   `json:"keyId"`
	KeyName string   `json:"keyName"`
	Checked []string `json:"checked"`
	Reason  string   `json:"reason"`
}

// JWTVerifyToken verifies a JWS against a specific key (keyID) or, when keyID is empty, against every
// stored key that can verify that algorithm.
func (a *App) JWTVerifyToken(token, keyID string) (JWTVerifyResult, error) {
	res := JWTVerifyResult{Checked: []string{}}
	parts := jwtParse(token)
	if parts.Error != "" {
		res.Reason = parts.Error
		return res, nil
	}
	if parts.Kind != "JWS" {
		res.Reason = "verification applies to JWS tokens (this one is a JWE)"
		return res, nil
	}
	res.Alg = parts.Alg
	if parts.Alg == "" || strings.EqualFold(parts.Alg, "none") {
		res.Reason = "the token declares alg \"" + parts.Alg + "\" — an unsigned token cannot be verified"
		return res, nil
	}
	sig, err := jwtB64uDec(parts.SignatureB64)
	if err != nil || len(sig) == 0 {
		res.Reason = "the token has no signature"
		return res, nil
	}
	input := []byte(parts.HeaderB64 + "." + parts.PayloadB64)
	st, ok := a.jwtStore()
	if !ok {
		res.Reason = "no project is open"
		return res, nil
	}
	candidates := []JWTKey{}
	if strings.TrimSpace(keyID) != "" {
		k, found := jwtKeyLookup(st, strings.TrimSpace(keyID))
		if !found {
			res.Reason = fmt.Sprintf("key %q not found", keyID)
			return res, nil
		}
		candidates = append(candidates, k)
	} else {
		candidates = jwtKeysLoad(st)
	}
	for _, k := range candidates {
		err := jwtVerifyRaw(k, parts.Alg, input, sig)
		res.Checked = append(res.Checked, k.ID+" ("+k.Name+")")
		if err == nil {
			res.Valid, res.KeyID, res.KeyName = true, k.ID, k.Name
			res.Reason = "signature verifies with key " + k.ID + " (" + k.Alg + ")"
			return res, nil
		}
		res.Reason = err.Error()
	}
	if len(candidates) == 0 {
		res.Reason = "no keys in the store — generate or import the signing key in the JWT Editor tab"
	}
	return res, nil
}

// JWTAttackToken runs one of the JWS attacks ("Attack" menu in JWT Editor).
func (a *App) JWTAttackToken(in JWTAttackInput) (JWTAttackResult, error) {
	st, _ := a.jwtStore()
	res := jwtAttack(in, func(id string) (JWTKey, bool) {
		if st == nil {
			return JWTKey{}, false
		}
		return jwtKeyLookup(st, id)
	})
	return res, nil
}

// JWTBruteSecret tries the embedded weak-secret wordlist against an HMAC-signed token.
func (a *App) JWTBruteSecret(token string, limit int) (JWTBruteResult, error) {
	return jwtBruteSecret(token, nil, limit), nil
}

// JWTAlgorithms reports what the Sign dialog may offer for a key kind.
type JWTAlgorithms struct {
	Kind string   `json:"kind"`
	Algs []string `json:"algs"`
}

// JWTAlgorithmList lists the JWS algorithms per key kind.
func (a *App) JWTAlgorithmList() []JWTAlgorithms {
	return []JWTAlgorithms{
		{Kind: "oct", Algs: []string{"HS256", "HS384", "HS512"}},
		{Kind: "rsa", Algs: []string{"RS256", "RS384", "RS512", "PS256", "PS384", "PS512"}},
		{Kind: "ec", Algs: []string{"ES256", "ES384", "ES512"}},
		{Kind: "ed25519", Algs: []string{"EdDSA"}},
	}
}
