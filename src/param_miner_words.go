package main

import "strings"

// R79 P24 — Param Miner wordlists.
//
// The upstream burpsuite/param-miner carries a curated multi-thousand-name wordlist scraped from
// real applications and JavaScript. dkproxy embeds a trimmed, hand-checked subset for the three
// guess kinds (params, cookies, headers) and harvests the rest from the project's own traffic —
// every parameter, cookie and header name seen in captured requests is appended to the candidate
// list, which is usually the highest-signal source for the target at hand.

var paramMinerParamWords = []string{
	"debug", "test", "testing", "admin", "administrator", "root", "user", "username", "userid",
	"user_id", "id", "uid", "account", "email", "mail", "password", "passwd", "pwd", "token",
	"access_token", "auth", "authorization", "session", "sessionid", "session_id", "key", "api_key",
	"apikey", "api-key", "secret", "client_id", "client_secret", "redirect", "redirect_uri",
	"redirect_url", "redir", "url", "uri", "next", "return", "returnto", "return_url", "goto",
	"dest", "destination", "target", "callback", "callback_url", "jsonp", "cb", "format", "output",
	"type", "mode", "view", "action", "do", "op", "operation", "cmd", "command", "exec", "execute",
	"shell", "file", "filename", "path", "dir", "directory", "folder", "page", "pageno", "page_num",
	"page_size", "per_page", "limit", "offset", "start", "count", "size", "sort", "order", "orderby",
	"order_by", "q", "query", "s", "search", "keyword", "keywords", "filter", "fields", "include",
	"exclude", "expand", "lang", "language", "locale", "country", "region", "currency", "template",
	"theme", "style", "css", "js", "script", "src", "source", "from", "to", "v", "ver", "version",
	"api_version", "rev", "revision", "build", "env", "environment", "stage", "instance", "tenant",
	"org", "organization", "company", "team", "project", "app", "application", "module", "controller",
	"method", "func", "function", "class", "object", "entity", "model", "resource", "collection",
	"item", "node", "ref", "reference", "code", "hash", "nonce", "csrf", "csrf_token", "_token",
	"_method", "authenticity_token", "XSRF", "xsrf", "state", "scope", "response_type", "grant_type",
	"code_challenge", "assertion", "ticket", "signature", "sig", "hmac", "timestamp", "ts", "time",
	"date", "expires", "expiry", "ttl", "cache", "cachebuster", "cache_buster", "nocache", "cbk",
	"callbackUrl", "webhook", "notify", "notification", "channel", "topic", "event", "events",
	"subscribe", "unsubscribe", "list", "all", "full", "pretty", "raw", "download", "export",
	"import", "upload", "attachment", "inline", "print", "preview", "draft", "status", "active",
	"enabled", "disabled", "hidden", "private", "public", "internal", "external", "beta", "alpha",
	"dev", "staging", "prod", "production", "sandbox", "verbose", "trace", "dump", "log", "logs",
	"loglevel", "level", "timeout", "retry", "retries", "async", "parallel", "callback_type",
	"with", "without", "fields[]", "ids", "names", "values", "params", "options", "flags", "config",
	"settings", "prefs", "attributes", "metadata", "meta", "extra", "additional", "custom", "x", "y",
}

var paramMinerCookieWords = []string{
	"admin", "debug", "test", "testing", "dev", "beta", "internal", "session", "sessionid",
	"sessid", "auth", "authorized", "authenticated", "user", "username", "userid", "user_id", "uid",
	"account", "email", "role", "admin_role", "is_admin", "isadmin", "adminuser", "level",
	"access_level", "tier", "plan", "premium", "paid", "subscription", "trial", "token",
	"access_token", "refresh_token", "csrf", "csrftoken", "xsrf", "nonce", "lang", "locale",
	"country", "timezone", "tz", "theme", "consent", "cookies_accepted", "gdpr", "tracking",
	"analytics", "referral", "ref", "affiliate", "campaign", "source", "device", "platform",
	"version", "app_version", "build", "env", "environment", "tenant", "org", "organization",
	"company", "workspace", "project", "context", "impersonate", "impersonation", "sudo",
	"as_user", "act_as", "preview", "draft", "staging", "debug_mode", "dev_mode", "maintenance",
	"cache", "cached", "remember", "remember_me", "persistent", "trusted", "verified", "superuser",
}

var paramMinerHeaderWords = []string{
	"X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Forwarded-Port",
	"X-Forwarded-Server", "X-Forwarded-Prefix", "X-Forwarded-Uri", "X-Forwarded-Path",
	"X-Forwarded-Original", "X-Original-URL", "X-Original-Host", "X-Original-IP",
	"X-Rewrite-URL", "X-HTTP-Method-Override", "X-Method-Override", "X-HTTP-Method",
	"X-Custom-IP-Authorization", "X-Real-IP", "X-Client-IP", "X-Remote-IP", "X-Remote-Addr",
	"X-Originating-IP", "X-Cluster-Client-IP", "X-True-IP", "X-ProxyUser-Ip", "Client-IP",
	"Forwarded", "Forwarded-For", "X-Host", "X-Hostname", "X-Server-Name", "X-Backend-Server",
	"X-Origin-Server", "X-Upstream", "X-Upstream-Host", "X-Served-By", "X-Cache", "X-Cache-Key",
	"X-Cache-Hits", "X-Cacheable", "X-CDN", "X-Varnish", "X-Accel-Redirect", "X-Powered-By",
	"X-AspNet-Version", "X-Debug", "X-Debug-Token", "X-Debug-Mode", "X-Trace", "X-Trace-Id",
	"X-Request-Id", "X-Correlation-Id", "X-B3-TraceId", "X-Amzn-Trace-Id", "X-Api-Version",
	"X-Api-Key", "X-Auth-Token", "X-Access-Token", "X-User", "X-User-Id", "X-Account", "X-Role",
	"X-Admin", "X-Internal", "X-Environment", "X-Tenant", "X-Tenant-Id", "X-Org", "X-Original-Request",
	"X-Requested-With", "X-Request-Type", "X-Content-Type-Options", "X-HTTP-Host-Override",
	"X-Forwarded-Scheme", "X-Scheme", "X-Url-Scheme", "X-Original-Scheme", "Front-End-Https",
	"X-WAF-Bypass", "X-Bypass", "X-Skip-Cache", "X-No-Cache", "X-Cache-Buster", "X-Desync",
	"X-Forwarded-Client-Cert", "X-Amz-Meta-User", "X-Worker", "X-Upstream-Addr",
}

// paramMinerCandidates returns the deduplicated candidate names for one kind: the embedded list
// first, then every name harvested from the project's traffic that the embedded list lacks.
func paramMinerCandidates(kind string, harvested []string) []string {
	var base []string
	switch kind {
	case "cookies":
		base = paramMinerCookieWords
	case "headers":
		base = paramMinerHeaderWords
	default:
		base = paramMinerParamWords
	}
	seen := make(map[string]bool, len(base)+len(harvested))
	out := make([]string, 0, len(base)+len(harvested))
	add := func(n string) {
		n = strings.TrimSpace(n)
		if n == "" || len(n) > 64 {
			return
		}
		k := strings.ToLower(n)
		if seen[k] {
			return
		}
		seen[k] = true
		out = append(out, n)
	}
	for _, n := range base {
		add(n)
	}
	for _, n := range harvested {
		add(n)
	}
	return out
}
