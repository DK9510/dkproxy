package main

import (
	"context"
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"fmt"
	"html"
	"regexp"
	"strings"
	"time"
)

// Lean scanner ported from the legacy dkproxy scanner: 14 passive + 14 active checks, deduplicated
// issue storage, scan runs, project-persisted triage status, CSV/HTML reports. Honest scope: not
// Burp parity — no crawling, no JS taint analysis, no OAST/out-of-band checks, no plugins.
// Active probes only run against an explicitly supplied target that passes the configured scope.

var checkCatalog = []CheckDef{
	// ---- passive (14) ----
	{ID: "sec-hsts", Title: "Missing HTTP Strict-Transport-Security", Severity: "low", Confidence: "firm", Kind: "passive", Family: "security-headers", Description: "The HTTPS response has no Strict-Transport-Security header, so browsers are not told to enforce HTTPS for future requests.", Remediation: "Send Strict-Transport-Security with a suitable max-age (includeSubDomains/preload if appropriate).", References: []string{"https://owasp.org/www-project-secure-headers/#http-strict-transport-security"}},
	{ID: "sec-csp", Title: "Missing Content-Security-Policy", Severity: "low", Confidence: "firm", Kind: "passive", Family: "security-headers", Description: "The HTML response has no Content-Security-Policy header, removing a defence-in-depth control against script injection and exfiltration.", Remediation: "Define a restrictive Content-Security-Policy, starting in report-only mode if needed.", References: []string{"https://owasp.org/www-project-secure-headers/#content-security-policy"}},
	{ID: "sec-x-content-type-options", Title: "Missing X-Content-Type-Options: nosniff", Severity: "low", Confidence: "firm", Kind: "passive", Family: "security-headers", Description: "The HTML response does not set X-Content-Type-Options: nosniff, allowing some browsers to MIME-sniff responses.", Remediation: "Add X-Content-Type-Options: nosniff to responses.", References: []string{"https://owasp.org/www-project-secure-headers/#x-content-type-options-nosniff"}},
	{ID: "sec-frame-options", Title: "Missing clickjacking protection", Severity: "low", Confidence: "firm", Kind: "passive", Family: "security-headers", Description: "The HTML response has neither X-Frame-Options nor a CSP frame-ancestors directive.", Remediation: "Set X-Frame-Options: DENY/SAMEORIGIN or CSP frame-ancestors.", References: []string{"https://owasp.org/www-project-secure-headers/#x-frame-options"}},
	{ID: "sec-referrer-policy", Title: "Missing Referrer-Policy", Severity: "info", Confidence: "firm", Kind: "passive", Family: "security-headers", Description: "The HTML response does not set Referrer-Policy; URL data may leak to third parties via Referer.", Remediation: "Set Referrer-Policy: no-referrer or strict-origin-when-cross-origin as appropriate.", References: []string{"https://owasp.org/www-project-secure-headers/#referrer-policy"}},
	{ID: "sec-permissions-policy", Title: "Missing Permissions-Policy", Severity: "info", Confidence: "firm", Kind: "passive", Family: "security-headers", Description: "The HTML response does not set Permissions-Policy, leaving browser feature access unrestricted.", Remediation: "Add a Permissions-Policy restricting unused features (camera, microphone, geolocation, etc.).", References: []string{"https://owasp.org/www-project-secure-headers/#permissions-policy"}},
	{ID: "cookie-flags", Title: "Cookie missing security attributes", Severity: "low", Confidence: "firm", Kind: "passive", Family: "cookies", Description: "A Set-Cookie header omits one or more of Secure, HttpOnly or SameSite, increasing exposure to interception or cross-site script access.", Remediation: "Set Secure and HttpOnly where appropriate, and an explicit SameSite policy.", References: []string{"https://owasp.org/www-community/controls/SecureCookieAttribute"}},
	{ID: "cache-sensitive", Title: "Sensitive response lacks Cache-Control protection", Severity: "low", Confidence: "tentative", Kind: "passive", Family: "cookies", Description: "A response that sets cookies or belongs to an authentication-like path has no Cache-Control no-store/private directive; shared caches may store it.", Remediation: "Use Cache-Control: no-store (and Pragma: no-cache for legacy clients) on sensitive/authenticated responses.", References: []string{"https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html"}},
	{ID: "info-stack-trace", Title: "Error or stack trace disclosed in response", Severity: "medium", Confidence: "firm", Kind: "passive", Family: "info-disclosure", Description: "The response contains signatures of a debug/error stack trace or raw database error, revealing implementation details.", Remediation: "Disable verbose errors in production, return generic error pages, and log details server-side.", References: []string{"https://owasp.org/www-community/Improper_Error_Handling"}},
	{ID: "info-server-banner", Title: "Server version or technology banner disclosed", Severity: "info", Confidence: "firm", Kind: "passive", Family: "info-disclosure", Description: "The Server or X-Powered-By header exposes software/version information useful for fingerprinting.", Remediation: "Remove or genericise Server/X-Powered-By headers at the application or reverse-proxy layer.", References: []string{"https://owasp.org/www-project-secure-headers/"}},
	{ID: "info-directory-listing", Title: "Directory listing exposed", Severity: "medium", Confidence: "firm", Kind: "passive", Family: "info-disclosure", Description: "The response looks like an automatically generated directory index, disclosing file and directory names.", Remediation: "Disable directory listing (Apache Options -Indexes, nginx autoindex off) or restrict access.", References: []string{"https://owasp.org/Top10/A05_2021-Security_Misconfiguration/"}},
	{ID: "info-sourcemap", Title: "JavaScript source map reference exposed", Severity: "info", Confidence: "tentative", Kind: "passive", Family: "info-disclosure", Description: "A response references a sourceMappingURL/.map file, which may allow client-side source recovery.", Remediation: "Do not publish source maps in production, or restrict access to them.", References: []string{"https://owasp.org/Top10/A05_2021-Security_Misconfiguration/"}},
	{ID: "info-sensitive-data", Title: "Potential secret or credential exposed in response", Severity: "high", Confidence: "tentative", Kind: "passive", Family: "info-disclosure", Description: "The response body matches a pattern associated with cloud keys, private keys or API tokens. Verify whether the value is real and sensitive.", Remediation: "Remove secrets from responses and rotate any exposed credentials.", References: []string{"https://owasp.org/Top10/A02_2021-Cryptographic_Failures/"}},
	// ---- JWT (R79 P64) ----
	{ID: "jwt-alg-none", Title: "Unsigned JWT (alg=none)", Severity: "medium", Confidence: "firm", Kind: "passive", Family: "jwt", Description: "A request carries a JWS whose header declares alg none (or whose signature segment is empty). A server that accepts it lets anyone forge any claims.", Remediation: "Reject tokens with alg none; pin the accepted algorithm per verifier."},
	{ID: "jwt-weak-secret", Title: "JWT signed with a weak HMAC secret", Severity: "high", Confidence: "firm", Kind: "passive", Family: "jwt", Description: "The HMAC (HS256/384/512) signing secret of a captured JWT was recovered offline from the wallarm jwt-secrets wordlist (the list JWT Editor bundles). Anyone can mint valid tokens.", Remediation: "Rotate the signing secret to at least 256 bits of random data and reissue the tokens."},
	{ID: "cors-wildcard", Title: "Permissive CORS wildcard", Severity: "low", Confidence: "firm", Kind: "passive", Family: "cors", Description: "Access-Control-Allow-Origin is '*' (possibly with credentials), allowing any origin to read responses in the browser under those conditions.", Remediation: "Use an explicit allow-list of trusted origins; never combine '*' with Access-Control-Allow-Credentials: true.", References: []string{"https://portswigger.net/web-security/cors"}},
	// ---- active (14) ----
	{ID: "cors-origin-reflection", Title: "CORS origin reflection", Severity: "medium", Confidence: "firm", Kind: "active", Family: "cors", Description: "The server reflected a supplied probe Origin in Access-Control-Allow-Origin. With credentials allowed, arbitrary sites can read authenticated responses.", Remediation: "Allow only trusted origins from an explicit allow-list and validate them server-side.", References: []string{"https://portswigger.net/web-security/cors"}},
	{ID: "cors-null-origin", Title: "CORS allows null origin", Severity: "medium", Confidence: "tentative", Kind: "active", Family: "cors", Description: "The server reflected the 'null' Origin. Sandboxed iframes and some redirects produce null origins, so this may enable cross-origin reads.", Remediation: "Do not allow the null origin unless explicitly required.", References: []string{"https://portswigger.net/web-security/cors"}},
	{ID: "exposed-git", Title: "Exposed .git repository metadata", Severity: "high", Confidence: "firm", Kind: "active", Family: "exposed-files", Description: "An exposed .git/HEAD file was reachable; source code and history may be recoverable.", Remediation: "Block access to .git directories at the web server and rotate any secrets found in history.", References: []string{"https://owasp.org/www-project-top-ten/2017/A6_2017-Security_Misconfiguration"}},
	{ID: "exposed-env", Title: "Exposed .env configuration file", Severity: "high", Confidence: "firm", Kind: "active", Family: "exposed-files", Description: "A reachable .env file appears to contain environment configuration/secrets.", Remediation: "Remove .env files from the web root, deny access, and rotate exposed secrets.", References: []string{"https://owasp.org/www-project-top-ten/2017/A6_2017-Security_Misconfiguration"}},
	{ID: "exposed-backup", Title: "Exposed backup or archive file", Severity: "medium", Confidence: "tentative", Kind: "active", Family: "exposed-files", Description: "A common backup/archive path returned content that looks like a backup rather than an error page.", Remediation: "Remove backup/archive files from the web root or protect them with authentication/network controls.", References: []string{"https://owasp.org/www-project-top-ten/2017/A6_2017-Security_Misconfiguration"}},
	{ID: "exposed-api-docs", Title: "Exposed API documentation or actuator endpoint", Severity: "low", Confidence: "tentative", Kind: "active", Family: "exposed-files", Description: "A common API documentation, OpenAPI or actuator endpoint responded with content matching that service.", Remediation: "Restrict documentation/actuator endpoints to trusted networks or require authentication in production.", References: []string{"https://owasp.org/www-project-top-ten/2017/A6_2017-Security_Misconfiguration"}},
	{ID: "reflected-xss", Title: "Reflected HTML injection / XSS", Severity: "medium", Confidence: "tentative", Kind: "active", Family: "injection", Description: "A benign HTML tag probe injected into a query parameter was reflected unencoded in an HTML response. Verify context and exploitability.", Remediation: "Encode output according to context and apply a restrictive Content-Security-Policy.", References: []string{"https://portswigger.net/web-security/cross-site-scripting"}},
	{ID: "sqli-error", Title: "SQL injection (error-based signature)", Severity: "high", Confidence: "tentative", Kind: "active", Family: "injection", Description: "Adding a single quote to a query parameter elicited a database error signature not present in the baseline response. Confirm manually.", Remediation: "Use parameterised queries/prepared statements and suppress database errors.", References: []string{"https://portswigger.net/web-security/sql-injection"}},
	{ID: "open-redirect", Title: "Open redirect", Severity: "medium", Confidence: "firm", Kind: "active", Family: "redirects", Description: "A redirect-like query parameter accepted an external domain and the response redirected there.", Remediation: "Validate redirect targets against an allow-list or restrict to relative paths.", References: []string{"https://portswigger.net/web-security/ssrf"}},
	{ID: "http-methods", Title: "Risky HTTP method advertised", Severity: "info", Confidence: "tentative", Kind: "active", Family: "methods", Description: "An OPTIONS request advertised TRACE (or another risky method) in the Allow header.", Remediation: "Disable unnecessary methods such as TRACE at the server/proxy layer.", References: []string{"https://owasp.org/www-project-top-ten/2017/A6_2017-Security_Misconfiguration"}},
	{ID: "path-traversal", Title: "Path traversal / local file inclusion", Severity: "high", Confidence: "tentative", Kind: "active", Family: "injection", Description: "A query parameter accepted a ../ traversal probe and the response contained contents that look like /etc/passwd. Verify exploitability manually.", Remediation: "Validate and canonicalise file paths; avoid user-controlled filesystem paths and apply least-privilege filesystem access.", References: []string{"https://portswigger.net/web-security/file-path-traversal"}},
	{ID: "crlf-injection", Title: "CRLF / HTTP header injection", Severity: "medium", Confidence: "firm", Kind: "active", Family: "injection", Description: "A query parameter containing CRLF sequences caused an attacker-chosen response header (X-Dkproxy-Crlf) to appear in the HTTP response.", Remediation: "Reject CR/LF in header-bound input and use framework APIs that encode/sanitise headers.", References: []string{"https://portswigger.net/web-security/request-smuggling"}},
	{ID: "host-header-injection", Title: "Host header / forwarded-host reflection", Severity: "medium", Confidence: "tentative", Kind: "active", Family: "headers", Description: "Supplying an X-Forwarded-Host value caused the attacker-controlled host to be reflected in the response (body or Location).", Remediation: "Do not trust X-Forwarded-Host for absolute URL generation; configure trusted hosts/proxies explicitly.", References: []string{"https://portswigger.net/web-security/host-header"}},
	{ID: "jwt-none", Title: "JWT 'none' algorithm accepted", Severity: "high", Confidence: "firm", Kind: "active", Family: "jwt", Description: "The request carries a JWS. Replaying it with alg=none (none/None/NONE) and a stripped signature got the same answer as the original request, while a token with a corrupted signature was rejected — the endpoint accepts unsigned tokens.", Remediation: "Reject alg none and pin the accepted algorithm in the verifier."},
	{ID: "jwt-empty-key", Title: "JWT accepted when signed with an all-zero HMAC key", Severity: "high", Confidence: "firm", Kind: "active", Family: "jwt", Description: "Re-signing the JWS with HS256/384/512 and a 64-byte all-zero HMAC key (the CVE-2019-20933 pattern) got the same answer as the original request while a corrupted signature was rejected.", Remediation: "Never ship a default/zero HMAC secret; fail closed on missing key material."},
	{ID: "jwt-alg-confusion", Title: "JWT algorithm confusion accepted", Severity: "high", Confidence: "firm", Kind: "active", Family: "jwt", Description: "An asymmetric token (RS/PS/ES) re-signed as HS256 with the server's public key PEM bytes as the HMAC secret was accepted — the verifier trusts the alg header instead of pinning the key type.", Remediation: "Pin the algorithm to the key: never let a header choose HS* for an asymmetric key."},
	{ID: "jwt-embedded-jwk", Title: "JWT with an embedded self-signed JWK accepted", Severity: "high", Confidence: "firm", Kind: "active", Family: "jwt", Description: "A token signed with a fresh ES256 key and carrying that key in its jwk header was accepted — the verifier trusts the key the token supplies.", Remediation: "Verify against a configured key only; ignore the jwk/jku/x5u header parameters."},
	{ID: "http-trace", Title: "HTTP TRACE method enabled", Severity: "medium", Confidence: "tentative", Kind: "active", Family: "methods", Description: "A TRACE request returned a 2xx response that echoed TRACE/request data, which can enable cross-site tracing and information disclosure.", Remediation: "Disable TRACE (and other unnecessary methods) at the server or reverse proxy.", References: []string{"https://owasp.org/www-project-top-ten/2017/A6_2017-Security_Misconfiguration"}},
}

var checkByID = func() map[string]CheckDef {
	m := map[string]CheckDef{}
	for _, c := range checkCatalog {
		m[c.ID] = c
	}
	return m
}()

func issueFingerprint(checkID, url, parameter, evidence string) string {
	h := sha256.Sum256([]byte(checkID + "|" + url + "|" + parameter + "|" + evidence))
	return hex.EncodeToString(h[:16])
}

func makeIssue(checkID string, flow Flow, parameter, evidence string, sevOverride, confOverride string) Issue {
	def, ok := checkByID[checkID]
	if !ok {
		def = CheckDef{ID: checkID, Title: checkID, Severity: "info", Confidence: "tentative", Kind: "passive"}
	}
	sev := def.Severity
	if sevOverride != "" {
		sev = sevOverride
	}
	conf := def.Confidence
	if confOverride != "" {
		conf = confOverride
	}
	return Issue{
		CheckID: checkID, Title: def.Title, Severity: sev, Confidence: conf, Kind: def.Kind, Family: def.Family,
		FlowID: flow.ID, Host: flow.Host, URL: flow.URL, Method: flow.Method, Path: flow.Path, Parameter: parameter,
		Evidence: evidence, Description: def.Description, Remediation: def.Remediation, References: def.References,
		Status: "New", CreatedAt: nowMs(), Fingerprint: issueFingerprint(checkID, flow.URL, parameter, evidence),
	}
}

func clip(s string, start, maxLen int) string {
	if start < 0 {
		start = 0
	}
	if start > len(s) {
		start = len(s)
	}
	end := start + maxLen
	if end > len(s) {
		end = len(s)
	}
	return strings.ToValidUTF8(s[start:end], "")
}

func safeSlice(s string, a, b int) string {
	if a < 0 {
		a = 0
	}
	if b > len(s) {
		b = len(s)
	}
	if a > b {
		return ""
	}
	return strings.ToValidUTF8(s[a:b], "")
}

func issueSeverityRank(s string) int {
	switch s {
	case "high":
		return 0
	case "medium":
		return 1
	case "low":
		return 2
	}
	return 3
}

func flowRespHeader(flow *Flow, name string) (string, bool) {
	if flow == nil || !flow.HasResponse {
		return "", false
	}
	// distinguish absent header from present-but-empty
	for _, h := range flow.Response.Headers {
		if strings.EqualFold(h.Name, name) {
			return h.Value, true
		}
	}
	return "", false
}

func flowBodyText(flow *Flow) string {
	if flow == nil || !flow.HasResponse {
		return ""
	}
	return string(flow.Response.Bytes())
}

func isHTMLFlow(flow *Flow) bool {
	if flow == nil {
		return false
	}
	if strings.Contains(strings.ToLower(flow.Mime), "text/html") {
		return true
	}
	if v, ok := flowRespHeader(flow, "content-type"); ok && strings.Contains(strings.ToLower(v), "text/html") {
		return true
	}
	return false
}

var (
	scanStackRe  = regexp.MustCompile(`(?i)(Traceback \(most recent call last\)|SQLSTATE\[|You have an error in your SQL syntax|ORA-\d{5}|Microsoft OLE DB|System\.NullReferenceException|Fatal error:|Warning: .+ on line \d+|at [A-Za-z0-9_.$]+\([A-Za-z0-9_.$]+\.java:\d+\)|Whoops, looks like something went wrong|stack trace:)`)
	scanSecretRe = regexp.MustCompile(`(AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|AIza[0-9A-Za-z_\-]{35})`)
	scanSQLRe    = regexp.MustCompile(`(?i)(SQLSTATE\[|You have an error in your SQL syntax|ORA-\d{5}|Microsoft OLE DB|unclosed quotation mark|quoted string not properly terminated|SQLite3?::|syntax error at or near|PostgreSQL.*ERROR)`)
	scanEnvRe    = regexp.MustCompile(`(?m)^[A-Z][A-Z0-9_]{2,}=`)
)

// passiveChecks runs all 14 passive checks against one captured flow (no network I/O).
func passiveChecks(flow Flow) []Issue {
	if !flow.HasResponse {
		return []Issue{}
	}
	out := []Issue{}
	// R79 P64 — the JWT passives (unsigned token, weak HMAC secret) run on every flow with a token.
	out = append(out, jwtPassiveChecks(flow)...)
	add := func(id, param, evidence string) { out = append(out, makeIssue(id, flow, param, evidence, "", "")) }
	addOV := func(id, param, evidence, sev, conf string) {
		out = append(out, makeIssue(id, flow, param, evidence, sev, conf))
	}
	htmlFlow := isHTMLFlow(&flow)
	https := strings.EqualFold(flow.Scheme, "https")
	if https {
		if _, ok := flowRespHeader(&flow, "strict-transport-security"); !ok {
			add("sec-hsts", "", "No Strict-Transport-Security header on an HTTPS response")
		}
	}
	if htmlFlow {
		if _, ok := flowRespHeader(&flow, "content-security-policy"); !ok {
			add("sec-csp", "", "No Content-Security-Policy header on an HTML response")
		}
		if v, ok := flowRespHeader(&flow, "x-content-type-options"); !ok || !strings.Contains(strings.ToLower(v), "nosniff") {
			add("sec-x-content-type-options", "", "X-Content-Type-Options missing or not nosniff on an HTML response")
		}
		csp, _ := flowRespHeader(&flow, "content-security-policy")
		_, hasXFO := flowRespHeader(&flow, "x-frame-options")
		if !hasXFO && !strings.Contains(strings.ToLower(csp), "frame-ancestors") {
			add("sec-frame-options", "", "No X-Frame-Options and no CSP frame-ancestors directive on an HTML response")
		}
		if _, ok := flowRespHeader(&flow, "referrer-policy"); !ok {
			add("sec-referrer-policy", "", "No Referrer-Policy header on an HTML response")
		}
		if _, ok := flowRespHeader(&flow, "permissions-policy"); !ok {
			add("sec-permissions-policy", "", "No Permissions-Policy header on an HTML response")
		}
	}
	// cookie flags
	for _, h := range flow.Response.Headers {
		if !strings.EqualFold(h.Name, "set-cookie") {
			continue
		}
		raw := h.Value
		name := strings.TrimSpace(strings.SplitN(raw, "=", 2)[0])
		lower := strings.ToLower(raw)
		missing := []string{}
		if !strings.Contains(lower, "secure") {
			missing = append(missing, "Secure")
		}
		if !strings.Contains(lower, "httponly") {
			missing = append(missing, "HttpOnly")
		}
		if !strings.Contains(lower, "samesite") {
			missing = append(missing, "SameSite")
		}
		if len(missing) > 0 {
			add("cookie-flags", name, fmt.Sprintf("Cookie missing %s — Set-Cookie: %s", strings.Join(missing, ", "), raw))
		}
	}
	// sensitive caching
	lp := strings.ToLower(flow.Path)
	sensitivePath := false
	for _, k := range []string{"login", "auth", "token", "account", "session", "password", "signin"} {
		if strings.Contains(lp, k) {
			sensitivePath = true
			break
		}
	}
	if sensitivePath || len(flow.Response.Headers) > 0 && func() bool { _, ok := flowRespHeader(&flow, "set-cookie"); return ok }() {
		cc, _ := flowRespHeader(&flow, "cache-control")
		lcc := strings.ToLower(cc)
		if !strings.Contains(lcc, "no-store") && !strings.Contains(lcc, "private") {
			ev := "Cache-Control is (missing) on a response that sets cookies or looks authentication-related"
			if cc != "" {
				ev = fmt.Sprintf("Cache-Control is %q on a response that sets cookies or looks authentication-related", cc)
			}
			add("cache-sensitive", "", ev)
		}
	}
	body := flowBodyText(&flow)
	bl := strings.ToLower(body)
	// stack trace / SQL error
	if loc := scanStackRe.FindStringIndex(body); loc != nil {
		snippet := safeSlice(body, loc[0]-60, loc[1]+120)
		add("info-stack-trace", "", fmt.Sprintf("Matched %q in response body: …%s…", scanStackRe.FindString(body), snippet))
	}
	// server banner
	if server, ok := flowRespHeader(&flow, "server"); ok {
		ls := strings.ToLower(server)
		hasDigit := strings.IndexAny(server, "0123456789") >= 0
		if hasDigit || strings.Contains(ls, "apache") || strings.Contains(ls, "nginx") || strings.Contains(ls, "iis") {
			add("info-server-banner", "Server", fmt.Sprintf("Server: %s", server))
		}
	}
	if xp, ok := flowRespHeader(&flow, "x-powered-by"); ok {
		add("info-server-banner", "X-Powered-By", fmt.Sprintf("X-Powered-By: %s", xp))
	}
	// directory listing
	if strings.Contains(body, "<title>Index of /") || strings.Contains(body, "Directory listing for") || strings.Contains(bl, "index of /") {
		add("info-directory-listing", "", "Response body looks like an auto-generated directory index")
	}
	// source map
	if pos := strings.Index(body, "sourceMappingURL="); pos >= 0 {
		snippet := safeSlice(body, pos, pos+160)
		if strings.Contains(snippet, ".map") {
			add("info-sourcemap", "", fmt.Sprintf("Source map reference found: %s", snippet))
		}
	}
	// secrets
	if loc := scanSecretRe.FindStringIndex(body); loc != nil {
		add("info-sensitive-data", "", fmt.Sprintf("Pattern %q matched in body: …%s…", scanSecretRe.FindString(body), safeSlice(body, loc[0]-30, loc[1]+40)))
	}
	// CORS wildcard
	if acao, ok := flowRespHeader(&flow, "access-control-allow-origin"); ok && strings.TrimSpace(acao) == "*" {
		acac, _ := flowRespHeader(&flow, "access-control-allow-credentials")
		creds := strings.EqualFold(strings.TrimSpace(acac), "true")
		sev := "low"
		if creds {
			sev = "medium"
		}
		addOV("cors-wildcard", "", fmt.Sprintf("Access-Control-Allow-Origin: *; Access-Control-Allow-Credentials: %s", map[bool]string{true: "true", false: "absent/false"}[creds]), sev, "firm")
	}
	return out
}

// ---------- active checks ----------

func scannerTargetURL(t ActiveTarget) string {
	scheme := normalizeScheme(t.Scheme)
	port := t.Port
	if port == 0 {
		port = defaultPort(scheme)
	}
	return buildURL(scheme, t.Host, port, t.Path)
}

func splitScannerQuery(path string) (string, [][2]string) {
	i := strings.Index(path, "?")
	if i < 0 {
		return path, nil
	}
	base, q := path[:i], path[i+1:]
	pairs := [][2]string{}
	for _, p := range strings.Split(q, "&") {
		if p == "" {
			continue
		}
		kv := strings.SplitN(p, "=", 2)
		if len(kv) == 2 {
			pairs = append(pairs, [2]string{kv[0], kv[1]})
		} else {
			pairs = append(pairs, [2]string{kv[0], ""})
		}
	}
	return base, pairs
}

func scannerBuildPath(base string, pairs [][2]string) string {
	if len(pairs) == 0 {
		return base
	}
	parts := make([]string, 0, len(pairs))
	for _, p := range pairs {
		parts = append(parts, p[0]+"="+p[1])
	}
	return base + "?" + strings.Join(parts, "&")
}

func selectedAllows(selected []string, id string) bool {
	if len(selected) == 0 {
		return true
	}
	for _, s := range selected {
		if s == id {
			return true
		}
	}
	return false
}

func (p *ProxyEngine) scannerProbe(target ActiveTarget, method, path string, headers []Header, body string) Flow {
	return p.scannerProbeCtx(context.Background(), target, method, path, headers, body)
}

func (p *ProxyEngine) scannerProbeCtx(ctx context.Context, target ActiveTarget, method, path string, headers []Header, body string) Flow {
	scheme := normalizeScheme(target.Scheme)
	port := target.Port
	if port == 0 {
		port = defaultPort(scheme)
	}
	rr := RepeaterRequest{Scheme: scheme, Host: target.Host, Port: port, Method: method, Path: path, Headers: headers, BodyText: body}
	return p.sendRepeaterFlowCtx(ctx, rr, "scanner", false)
}

// activeChecks runs the 14 light-active probes against one explicit target (must pass scope).
func (p *ProxyEngine) activeChecks(target ActiveTarget, selected []string, maxRequests int) ([]Issue, int, error) {
	return p.activeChecksCtx(context.Background(), target, selected, maxRequests)
}

// activeChecksCtx is activeChecks with cancellation. When ctx is canceled, probes in flight are
// aborted and no further probes are sent; already-collected issues and the request count are
// returned (the caller marks the run canceled).
func (p *ProxyEngine) activeChecksCtx(ctx context.Context, target ActiveTarget, selected []string, maxRequests int) ([]Issue, int, error) {
	return p.activeChecksGate(ctx, nil, target, selected, maxRequests)
}

// activeChecksGate is activeChecksCtx with an optional pause gate: while the gate is paused every
// probe waits in the closure below, so no request is sent and the sent counter does not move.
func (p *ProxyEngine) activeChecksGate(ctx context.Context, gate *scanGate, target ActiveTarget, selected []string, maxRequests int) ([]Issue, int, error) {
	scheme := normalizeScheme(target.Scheme)
	if strings.TrimSpace(target.Host) == "" {
		return nil, 0, fmt.Errorf("active scan target host is required")
	}
	if target.Port == 0 {
		target.Port = defaultPort(scheme)
	}
	target.Scheme = scheme
	url := scannerTargetURL(target)
	if !scopeAllows(p.Settings(), url) {
		return nil, 0, fmt.Errorf("active scan target %s is not in scope — add it to Target → Scope include rules first", url)
	}
	if maxRequests <= 0 {
		maxRequests = 80
	}
	if maxRequests > 200 {
		maxRequests = 200
	}
	baseHeaders := append([]Header{}, target.Headers...)
	method := strings.ToUpper(strings.TrimSpace(target.Method))
	if method == "" {
		method = "GET"
	}
	basePath, pairs := splitScannerQuery(target.Path)
	if basePath == "" {
		basePath = "/"
	}
	sent := 0
	out := []Issue{}
	addIssue := func(checkID string, flow Flow, param, evidence, sev, conf string) {
		out = append(out, makeIssue(checkID, flow, param, evidence, sev, conf))
	}
	probe := func(m, path string, hs []Header, body string) Flow {
		if ctx.Err() != nil {
			return Flow{}
		}
		// R78 C3: a paused run parks here until it is resumed (or canceled).
		if gate != nil {
			if gerr := gate.wait(ctx); gerr != nil {
				return Flow{}
			}
		}
		sent++
		f := p.scannerProbeCtx(ctx, target, m, path, hs, body)
		if f.Canceled || ctx.Err() != nil {
			return Flow{}
		}
		return f
	}
	// 1) CORS reflection + null origin
	for _, origin := range []string{"https://evil.example", "null"} {
		if sent >= maxRequests {
			break
		}
		checkID := "cors-origin-reflection"
		if origin == "null" {
			checkID = "cors-null-origin"
		}
		if !selectedAllows(selected, checkID) {
			continue
		}
		hs := []Header{}
		for _, h := range baseHeaders {
			if !strings.EqualFold(h.Name, "origin") {
				hs = append(hs, h)
			}
		}
		hs = append(hs, Header{Name: "Origin", Value: origin})
		flow := probe(method, target.Path, hs, target.BodyText)
		acao, _ := flowRespHeader(&flow, "access-control-allow-origin")
		acao = strings.TrimSpace(acao)
		acac, _ := flowRespHeader(&flow, "access-control-allow-credentials")
		acacTrue := strings.EqualFold(strings.TrimSpace(acac), "true")
		if acao == origin && acao != "" {
			sev, conf := "low", "firm"
			if acacTrue {
				sev = "medium"
			}
			if origin == "null" {
				conf = "tentative"
			}
			addIssue(checkID, flow, "Origin", fmt.Sprintf("Probe Origin: %s -> Access-Control-Allow-Origin: %s; Access-Control-Allow-Credentials: %s", origin, acao, map[bool]string{true: "true", false: "absent/false"}[acacTrue]), sev, conf)
		}
	}
	// 1b) Host-header reflection
	if sent < maxRequests && selectedAllows(selected, "host-header-injection") {
		hs := []Header{}
		for _, h := range baseHeaders {
			if !strings.EqualFold(h.Name, "x-forwarded-host") {
				hs = append(hs, h)
			}
		}
		hs = append(hs, Header{Name: "X-Forwarded-Host", Value: "evil.example"})
		flow := probe(method, target.Path, hs, target.BodyText)
		body := flowBodyText(&flow)
		loc, _ := flowRespHeader(&flow, "location")
		if strings.Contains(strings.ToLower(body), "evil.example") || strings.Contains(strings.ToLower(loc), "evil.example") {
			where := "the response body"
			if strings.Contains(strings.ToLower(loc), "evil.example") {
				where = "Location: " + loc
			}
			addIssue("host-header-injection", flow, "X-Forwarded-Host", "Probe X-Forwarded-Host: evil.example was reflected in "+where, "medium", "tentative")
		}
	}
	// 2) Exposed files / docs at host root
	fileProbes := [][2]string{
		{"/.git/HEAD", "exposed-git"}, {"/.env", "exposed-env"}, {"/backup.zip", "exposed-backup"}, {"/index.php.bak", "exposed-backup"},
		{"/swagger-ui.html", "exposed-api-docs"}, {"/v3/api-docs", "exposed-api-docs"}, {"/openapi.json", "exposed-api-docs"}, {"/actuator/health", "exposed-api-docs"},
	}
	for _, fp := range fileProbes {
		if sent >= maxRequests {
			break
		}
		path, checkID := fp[0], fp[1]
		if !selectedAllows(selected, checkID) {
			continue
		}
		flow := probe("GET", path, []Header{{Name: "Accept", Value: "*/*"}}, "")
		status := flow.Status
		if status != 200 && status != 206 {
			continue
		}
		body := flowBodyText(&flow)
		ct, _ := flowRespHeader(&flow, "content-type")
		lct := strings.ToLower(ct)
		switch checkID {
		case "exposed-git":
			if strings.Contains(body, "ref: refs/") || strings.Contains(body, "[core]") {
				addIssue(checkID, flow, path, fmt.Sprintf("GET %s -> %d; body starts %q", path, status, clip(body, 0, 120)), "high", "firm")
			}
		case "exposed-env":
			if scanEnvRe.MatchString(body) && containsAny(body, []string{"APP_KEY", "DB_", "SECRET", "PASSWORD", "API_KEY", "TOKEN="}) {
				addIssue(checkID, flow, path, fmt.Sprintf("GET %s -> %d; body starts %q", path, status, clip(body, 0, 160)), "high", "firm")
			}
		case "exposed-backup":
			looksZip := strings.HasPrefix(body, "PK") || strings.Contains(lct, "zip")
			looksBak := strings.HasSuffix(path, ".bak") && (strings.Contains(body, "<?php") || (!strings.Contains(lct, "text/html") && len(body) > 20))
			if looksZip || looksBak {
				addIssue(checkID, flow, path, fmt.Sprintf("GET %s -> %d; content-type %s; body %d bytes", path, status, ct, len(body)), "", "tentative")
			}
		case "exposed-api-docs":
			bl := strings.ToLower(body)
			if containsAny(bl, []string{`"openapi"`, `"swagger"`, `"paths"`, `"status":"up"`, "swagger ui"}) {
				addIssue(checkID, flow, path, fmt.Sprintf("GET %s -> %d; content-type %s; body snippet %q", path, status, ct, clip(body, 0, 140)), "", "tentative")
			}
		}
	}
	// 3) Parameter-bound checks
	if len(pairs) > 0 {
		needParamChecks := selectedAllows(selected, "reflected-xss") || selectedAllows(selected, "sqli-error") ||
			selectedAllows(selected, "path-traversal") || selectedAllows(selected, "crlf-injection") || selectedAllows(selected, "open-redirect")
		baselineBody := ""
		if needParamChecks {
			baseline := probe(method, target.Path, baseHeaders, target.BodyText)
			baselineBody = flowBodyText(&baseline)
		}
		maxPairs := len(pairs)
		if maxPairs > 5 {
			maxPairs = 5
		}
		// reflected HTML injection
		if selectedAllows(selected, "reflected-xss") {
			for i := 0; i < maxPairs && i < 3; i++ {
				if sent >= maxRequests {
					break
				}
				p2 := append([][2]string{}, pairs...)
				p2[i][1] = urlEncodePayload("<dkpx7xq>")
				path := scannerBuildPath(basePath, p2)
				flow := probe(method, path, baseHeaders, target.BodyText)
				body := flowBodyText(&flow)
				if isHTMLFlow(&flow) && strings.Contains(body, "<dkpx7xq>") {
					key := pairs[i][0]
					addIssue("reflected-xss", flow, key, fmt.Sprintf("Parameter %s with probe <dkpx7xq> was reflected unencoded in an HTML response (GET %s); snippet: %q", key, flow.Path, clip(body, 0, 200)), "", "tentative")
					break
				}
			}
		}
		// SQLi error-based
		if selectedAllows(selected, "sqli-error") {
			for i := 0; i < maxPairs && i < 3; i++ {
				if sent >= maxRequests {
					break
				}
				p2 := append([][2]string{}, pairs...)
				p2[i][1] = pairs[i][1] + "%27"
				path := scannerBuildPath(basePath, p2)
				flow := probe(method, path, baseHeaders, target.BodyText)
				body := flowBodyText(&flow)
				if loc := scanSQLRe.FindStringIndex(body); loc != nil && !scanSQLRe.MatchString(baselineBody) {
					key := pairs[i][0]
					addIssue("sqli-error", flow, key, fmt.Sprintf("Parameter %s + %%27 produced SQL error signature %q: …%s…", key, scanSQLRe.FindString(body), safeSlice(body, loc[0]-60, loc[1]+80)), "high", "tentative")
					break
				}
			}
		}
		// path traversal
		if selectedAllows(selected, "path-traversal") {
			for i := 0; i < maxPairs && i < 3; i++ {
				if sent >= maxRequests {
					break
				}
				p2 := append([][2]string{}, pairs...)
				p2[i][1] = urlEncodePayload("../../../../etc/passwd")
				path := scannerBuildPath(basePath, p2)
				flow := probe(method, path, baseHeaders, target.BodyText)
				body := flowBodyText(&flow)
				if strings.Contains(body, "root:x:0:0:") || strings.Contains(body, "root:*:0:0:") || strings.Contains(body, "daemon:x:1:1:") {
					key := pairs[i][0]
					start := strings.Index(body, "root:")
					if start < 0 {
						start = 0
					}
					addIssue("path-traversal", flow, key, fmt.Sprintf("Parameter %s = ../../../../etc/passwd returned passwd-like content: %q", key, clip(body, start, 100)), "high", "tentative")
					break
				}
			}
		}
		// CRLF header injection
		if selectedAllows(selected, "crlf-injection") {
			for i := 0; i < maxPairs && i < 3; i++ {
				if sent >= maxRequests {
					break
				}
				p2 := append([][2]string{}, pairs...)
				p2[i][1] = urlEncodePayload("hello\r\nX-Dkproxy-Crlf: yes")
				path := scannerBuildPath(basePath, p2)
				flow := probe(method, path, baseHeaders, target.BodyText)
				if v, ok := flowRespHeader(&flow, "x-dkproxy-crlf"); ok {
					key := pairs[i][0]
					addIssue("crlf-injection", flow, key, fmt.Sprintf("Parameter %s with CRLF payload injected response header X-Dkproxy-Crlf: %s", key, v), "medium", "firm")
					break
				}
			}
		}
		// open redirect
		if selectedAllows(selected, "open-redirect") {
			redirectKeys := map[string]bool{"next": true, "url": true, "redirect": true, "redirect_uri": true, "return": true, "returnurl": true, "dest": true, "target": true, "continue": true, "callback": true}
			for i := 0; i < maxPairs; i++ {
				if sent >= maxRequests {
					break
				}
				if !redirectKeys[strings.ToLower(pairs[i][0])] {
					continue
				}
				p2 := append([][2]string{}, pairs...)
				p2[i][1] = urlEncodePayload("https://evil.example/dkpx")
				path := scannerBuildPath(basePath, p2)
				flow := probe(method, path, baseHeaders, target.BodyText)
				loc, _ := flowRespHeader(&flow, "location")
				loc = strings.TrimSpace(loc)
				if flow.Status >= 300 && flow.Status < 400 && (strings.HasPrefix(strings.ToLower(loc), "https://evil.example") || strings.HasPrefix(loc, "//evil.example")) {
					key := pairs[i][0]
					addIssue("open-redirect", flow, key, fmt.Sprintf("Parameter %s=https://evil.example/dkpx -> %d Location: %s", key, flow.Status, loc), "medium", "firm")
					break
				}
			}
		}
	}
	// 3b) TRACE method
	if selectedAllows(selected, "http-trace") && sent < maxRequests {
		hs := []Header{}
		for _, h := range baseHeaders {
			if !strings.EqualFold(h.Name, "content-type") && !strings.EqualFold(h.Name, "content-length") {
				hs = append(hs, h)
			}
		}
		flow := probe("TRACE", basePath, hs, "")
		body := flowBodyText(&flow)
		if flow.Status >= 200 && flow.Status < 300 && strings.Contains(strings.ToUpper(body), "TRACE") {
			addIssue("http-trace", flow, "TRACE", fmt.Sprintf("TRACE %s -> %d; body echoes TRACE: %q", basePath, flow.Status, clip(body, 0, 140)), "medium", "tentative")
		}
	}
	// 4) OPTIONS / risky methods
	if selectedAllows(selected, "http-methods") && sent < maxRequests {
		hs := []Header{}
		for _, h := range baseHeaders {
			if !strings.EqualFold(h.Name, "content-type") && !strings.EqualFold(h.Name, "content-length") {
				hs = append(hs, h)
			}
		}
		flow := probe("OPTIONS", basePath, hs, "")
		allow, _ := flowRespHeader(&flow, "allow")
		au := strings.ToUpper(allow)
		if flow.Status >= 200 && flow.Status < 300 && strings.Contains(au, "TRACE") {
			addIssue("http-methods", flow, "Allow", fmt.Sprintf("OPTIONS %s -> %d; Allow: %s", basePath, flow.Status, allow), "", "tentative")
		}
	}
	// 5) JWT (R79 P64) — replay the JWT Editor attacks at a token the request carries.
	if jwtActiveRequested(selected) {
		fs, sent2 := jwtActiveChecks(target, basePath, method, baseHeaders, selected, maxRequests, sent, probe)
		sent = sent2
		for _, f := range fs {
			addIssue(f.CheckID, f.Flow, f.Param, f.Evidence, f.Sev, f.Conf)
		}
	}
	return out, sent, nil
}

func containsAny(s string, subs []string) bool {
	for _, sub := range subs {
		if strings.Contains(s, sub) {
			return true
		}
	}
	return false
}

// ---------- orchestration / persistence ----------

// scanPassive runs passive checks over all supplied flows, inserts new issues (deduped by
// fingerprint), creates a scan run + Dashboard task and returns the outcome.
func scanPassive(store *Store, flows []Flow, targetLabel string, ext *ExtRuntime) (ScanOutcome, error) {
	started := nowMs()
	run := ScanRun{Kind: "passive", Target: targetLabel, Status: "finished", StartedAt: started}
	if err := store.InsertScanRun(&run); err != nil {
		return ScanOutcome{}, err
	}
	newCount := 0
	scanned := 0
	pol := store.scanRulePolicy()
	customExts, _ := store.ListExtensions()
	for _, f := range flows {
		if !f.HasResponse {
			continue
		}
		scanned++
		issued := passiveChecks(f)
		if len(customExts) > 0 {
			issued = append(issued, customPassiveIssues(store, customExts, f)...)
		}
		// R79 P25: scanCheck hooks contributed by JavaScript extensions.
		if ext != nil && ext.HasHooks() {
			issued = append(issued, ext.ScanChecks(store, f)...)
		}
		for _, is := range issued {
			if !pol.allowsIssue(is.CheckID, is.Severity) {
				continue
			}
			is.ScanRunID = run.ID
			inserted, err := store.InsertIssue(&is)
			if err != nil {
				return ScanOutcome{}, err
			}
			if inserted {
				newCount++
			}
		}
	}
	total, _ := store.CountIssues()
	run.IssuesCount = newCount
	run.FinishedAt = nowMs()
	_ = store.UpdateScanRun(&run)
	_ = store.SaveTask(&Task{Kind: "scan", Title: fmt.Sprintf("Passive scan · %d flow(s)", scanned), Status: "finished", Detail: fmt.Sprintf("%d new issue(s) · %d total in project", newCount, total)})
	return ScanOutcome{Run: run, NewIssues: newCount, TotalIssues: total, FlowsScanned: scanned}, nil
}

// scanActive runs active probes against one explicit in-scope target, persists new issues and a
// scan run + Dashboard task.
func scanActive(p *ProxyEngine, target ActiveTarget, selected []string, maxRequests int) (ScanOutcome, error) {
	return scanActiveCtx(context.Background(), p, target, selected, maxRequests)
}

func scanActiveCtx(ctx context.Context, p *ProxyEngine, target ActiveTarget, selected []string, maxRequests int) (ScanOutcome, error) {
	return scanActiveGate(ctx, p, nil, target, selected, maxRequests)
}

// scanActiveGate is scanActiveCtx with a pause gate for the probe pass.
func scanActiveGate(ctx context.Context, p *ProxyEngine, gate *scanGate, target ActiveTarget, selected []string, maxRequests int) (ScanOutcome, error) {
	target.Scheme = normalizeScheme(target.Scheme)
	if target.Port == 0 {
		target.Port = defaultPort(target.Scheme)
	}
	url := scannerTargetURL(target)
	run := ScanRun{Kind: "active", Target: url, Status: "finished", StartedAt: nowMs()}
	if err := p.store.InsertScanRun(&run); err != nil {
		return ScanOutcome{}, err
	}
	pol := p.store.scanRulePolicy()
	effective := pol.effectiveActive(selected)
	if len(effective) == 0 {
		run.Status = "finished"
		run.FinishedAt = nowMs()
		_ = p.store.UpdateScanRun(&run)
		_ = p.store.SaveTask(&Task{Kind: "scan", Title: "Active scan · " + target.Host, Status: "finished", Detail: "0 active rules enabled in Scanner → Active policy"})
		total, _ := p.store.CountIssues()
		return ScanOutcome{Run: run, TotalIssues: total}, nil
	}
	if maxRequests <= 0 {
		maxRequests = 80
	}
	if factor := pol.activeStrengthFactor(effective); factor != 1 {
		scaled := int(float64(maxRequests) * factor)
		if scaled < 1 {
			scaled = 1
		}
		if scaled > 200 {
			scaled = 200
		}
		maxRequests = scaled
	}
	issues, sent, err := p.activeChecksGate(ctx, gate, target, effective, maxRequests)
	if err != nil {
		run.Status = "error"
		run.FinishedAt = nowMs()
		_ = p.store.UpdateScanRun(&run)
		_ = p.store.SaveTask(&Task{Kind: "scan", Title: "Active scan · " + target.Host, Status: "error", Detail: err.Error()})
		return ScanOutcome{Run: run, Error: err.Error()}, err
	}
	newCount := 0
	filtered := issues[:0]
	for _, is := range issues {
		if pol.allowsIssue(is.CheckID, is.Severity) {
			filtered = append(filtered, is)
		}
	}
	issues = filtered
	for _, is := range issues {
		is.ScanRunID = run.ID
		inserted, ierr := p.store.InsertIssue(&is)
		if ierr != nil {
			return ScanOutcome{}, ierr
		}
		if inserted {
			newCount++
		}
	}
	total, _ := p.store.CountIssues()
	run.IssuesCount = newCount
	run.RequestsSent = sent
	run.FinishedAt = nowMs()
	canceled := ctx.Err() != nil
	status := "finished"
	taskStatus := "finished"
	detailSuffix := ""
	if canceled {
		status = "canceled"
		taskStatus = "canceled"
		detailSuffix = " · canceled"
	}
	run.Status = status
	_ = p.store.UpdateScanRun(&run)
	_ = p.store.SaveTask(&Task{Kind: "scan", Title: "Active scan · " + target.Host + target.Path, Status: taskStatus, Detail: fmt.Sprintf("%d new issue(s) · %d request(s) · %d total in project%s", newCount, sent, total, detailSuffix)})
	return ScanOutcome{Run: run, NewIssues: newCount, TotalIssues: total, RequestsSent: sent, Canceled: canceled}, nil
}

// buildIssuesReport returns (content, extension, error) for "csv" or "html".
func buildIssuesReport(store *Store, format string) (string, string, error) {
	return buildIssuesReportFiltered(store, format, IssueFilter{})
}

// buildIssuesReportFiltered returns a CSV/HTML report of issues matching filter (severity,
// check id, search query) — the same filters as the Issues view.
func buildIssuesReportFiltered(store *Store, format string, filter IssueFilter) (string, string, error) {
	issues, total, err := store.ListIssues(filter)
	if err != nil {
		return "", "", err
	}
	filterDesc := ""
	var fp []string
	if strings.TrimSpace(filter.Severity) != "" {
		fp = append(fp, "severity="+filter.Severity)
	}
	if strings.TrimSpace(filter.CheckID) != "" {
		fp = append(fp, "check="+filter.CheckID)
	}
	if strings.TrimSpace(filter.Query) != "" {
		fp = append(fp, "search="+filter.Query)
	}
	if len(fp) > 0 {
		filterDesc = " · filter: " + strings.Join(fp, ", ")
	}
	format = strings.ToLower(strings.TrimSpace(format))
	if format == "html" {
		var b strings.Builder
		b.WriteString("<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>dkproxy scan report</title><style>body{font-family:Segoe UI,Arial,sans-serif;margin:24px;color:#20262d}h1{font-size:20px}table{border-collapse:collapse;width:100%;font-size:12px}th,td{border:1px solid #ccd2d8;padding:5px 7px;text-align:left;vertical-align:top}th{background:#eef1f4}tr:nth-child(even){background:#fafbfc}.sev-high{color:#a82016;font-weight:700}.sev-medium{color:#a05a00;font-weight:600}.sev-low{color:#35618f}.sev-info{color:#667085}.meta{color:#59636d;font-size:12px;margin-bottom:12px}code{font-family:Consolas,monospace;font-size:11px}</style></head><body>")
		fmt.Fprintf(&b, "<h1>dkproxy scan report</h1><div class=\"meta\">Generated %s · %d issue(s) matched%s</div>", time.Now().Format("2006-01-02 15:04:05"), total, html.EscapeString(filterDesc))
		b.WriteString("<table><thead><tr><th>#</th><th>Severity</th><th>Confidence</th><th>Check</th><th>URL</th><th>Parameter</th><th>Status</th><th>Evidence</th><th>Remediation</th></tr></thead><tbody>")
		for _, is := range issues {
			fmt.Fprintf(&b, "<tr><td>%d</td><td class=\"sev-%s\">%s</td><td>%s</td><td>%s<br><code>%s</code></td><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td></tr>",
				is.ID, html.EscapeString(is.Severity), html.EscapeString(is.Severity), html.EscapeString(is.Confidence), html.EscapeString(is.Title), html.EscapeString(is.CheckID), html.EscapeString(is.URL), html.EscapeString(is.Parameter), html.EscapeString(is.Status), html.EscapeString(is.Evidence), html.EscapeString(is.Remediation))
		}
		b.WriteString("</tbody></table></body></html>")
		return b.String(), "html", nil
	}
	// CSV default
	var b strings.Builder
	w := csv.NewWriter(&b)
	_ = w.Write([]string{"id", "severity", "confidence", "check_id", "title", "url", "method", "parameter", "status", "evidence", "remediation"})
	for _, is := range issues {
		_ = w.Write([]string{fmt.Sprintf("%d", is.ID), is.Severity, is.Confidence, is.CheckID, is.Title, is.URL, is.Method, is.Parameter, is.Status, is.Evidence, is.Remediation})
	}
	w.Flush()
	return b.String(), "csv", w.Error()
}
