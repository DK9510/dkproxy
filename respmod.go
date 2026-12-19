package main

// R62 — Proxy response modification rules (Burp: Settings → Proxy → Response modification rules).
// Rewrites HTML application responses as they pass through the Proxy to remove client-side
// controls (hidden / disabled fields, input length limits, JS validation) or client-side logic
// (all JavaScript, <object> tags), optionally strips TLS from in-page links and the Secure flag
// from Set-Cookie headers. All rules are opt-in project settings (off by default).

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// RespModOptions is the resolved set of response-modification rules.
type RespModOptions struct {
	UnhideFields       bool
	HighlightFields    bool
	EnableFields       bool
	RemoveMaxLength    bool
	RemoveJSValidation bool
	RemoveAllJS        bool
	RemoveObject       bool
	HTTPS2HTTP         bool
	UnsecureCookies    bool
}

func (o RespModOptions) any() bool {
	return o.UnhideFields || o.EnableFields || o.RemoveMaxLength || o.RemoveJSValidation || o.RemoveAllJS || o.RemoveObject || o.HTTPS2HTTP || o.UnsecureCookies
}

func (o RespModOptions) anyHTML() bool {
	return o.UnhideFields || o.EnableFields || o.RemoveMaxLength || o.RemoveJSValidation || o.RemoveAllJS || o.RemoveObject || o.HTTPS2HTTP
}

func respModOptionsOf(s Settings) RespModOptions {
	return RespModOptions{
		UnhideFields:       s.RespModUnhideFields,
		HighlightFields:    s.RespModHighlightFields,
		EnableFields:       s.RespModEnableFields,
		RemoveMaxLength:    s.RespModRemoveMaxLength,
		RemoveJSValidation: s.RespModRemoveJSValidation,
		RemoveAllJS:        s.RespModRemoveJS,
		RemoveObject:       s.RespModRemoveObject,
		HTTPS2HTTP:         s.RespModHTTPS2HTTP,
		UnsecureCookies:    s.RespModUnsecureCookies,
	}
}

func respModIsHTML(mime string) bool {
	m := strings.ToLower(strings.TrimSpace(strings.Split(mime, ";")[0]))
	return m == "text/html" || m == "application/xhtml+xml"
}

var (
	reRMInputTag     = regexp.MustCompile(`(?is)<input\b[^>]*>`)
	reRMFieldTag     = regexp.MustCompile(`(?is)<(input|select|textarea|button|option|fieldset)\b[^>]*>`)
	reRMTypeHidden   = regexp.MustCompile(`(?i)\btype\s*=\s*(?:"hidden"|'hidden'|hidden\b)`)
	reRMDisabledAttr = regexp.MustCompile(`(?i)\sdisabled(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?`)
	reRMMaxLength    = regexp.MustCompile(`(?i)\smaxlength\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)`)
	reRMFormTag      = regexp.MustCompile(`(?is)<form\b[^>]*>`)
	reRMEventAttr    = regexp.MustCompile(`(?i)\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)`)
	reRMTag          = regexp.MustCompile(`(?is)<[a-z][^>]*>`)
	reRMScriptBlock  = regexp.MustCompile(`(?is)<script\b[^>]*>.*?</script\s*>`)
	reRMScriptSelf   = regexp.MustCompile(`(?is)<script\b[^>]*/\s*>`)
	reRMJSURLDouble  = regexp.MustCompile(`(?i)\b(href|src|action|formaction)\s*=\s*"javascript:[^"]*"`)
	reRMJSURLSingle  = regexp.MustCompile(`(?i)\b(href|src|action|formaction)\s*=\s*'javascript:[^']*'`)
	reRMObjectBlock  = regexp.MustCompile(`(?is)<object\b[^>]*>.*?</object\s*>`)
	reRMObjectSelf   = regexp.MustCompile(`(?is)<object\b[^>]*/\s*>`)
	reRMLinkDouble   = regexp.MustCompile(`(?i)\b(href|src|action|formaction|poster|data|srcset)\s*=\s*"https://`)
	reRMLinkSingle   = regexp.MustCompile(`(?i)\b(href|src|action|formaction|poster|data|srcset)\s*=\s*'https://`)
	reRMCSSUrl       = regexp.MustCompile(`(?i)url\(\s*(["']?)https://`)
	reRMCookieSecure = regexp.MustCompile(`(?i);\s*secure\b`)
)

const respModHighlightStyle = ` data-dk-unhidden="1" style="background:#fff3a3 !important;outline:2px solid #e8a400 !important;color:#111 !important;"`

// modifyHTMLBody applies the enabled HTML transforms to body and returns the new body.
func modifyHTMLBody(body string, o RespModOptions) string {
	if body == "" {
		return body
	}
	if o.RemoveAllJS {
		body = reRMScriptBlock.ReplaceAllString(body, "")
		body = reRMScriptSelf.ReplaceAllString(body, "")
		body = reRMJSURLDouble.ReplaceAllString(body, `$1="#"`)
		body = reRMJSURLSingle.ReplaceAllString(body, `$1='#'`)
		body = reRMTag.ReplaceAllStringFunc(body, func(tag string) string { return reRMEventAttr.ReplaceAllString(tag, "") })
	}
	if o.UnhideFields {
		body = reRMInputTag.ReplaceAllStringFunc(body, func(tag string) string {
			if !reRMTypeHidden.MatchString(tag) {
				return tag
			}
			nt := reRMTypeHidden.ReplaceAllString(tag, `type="text"`)
			if o.HighlightFields && !strings.Contains(nt, "data-dk-unhidden") {
				if i := strings.LastIndex(nt, "/>"); i >= 0 && i >= len(nt)-3 {
					nt = nt[:i] + respModHighlightStyle + "/>"
				} else if i := strings.LastIndex(nt, ">"); i >= 0 {
					nt = nt[:i] + respModHighlightStyle + nt[i:]
				}
			}
			return nt
		})
	}
	if o.EnableFields {
		body = reRMFieldTag.ReplaceAllStringFunc(body, func(tag string) string { return reRMDisabledAttr.ReplaceAllString(tag, "") })
	}
	if o.RemoveMaxLength {
		body = reRMFieldTag.ReplaceAllStringFunc(body, func(tag string) string { return reRMMaxLength.ReplaceAllString(tag, "") })
	}
	if o.RemoveJSValidation {
		body = reRMFormTag.ReplaceAllStringFunc(body, func(tag string) string { return reRMEventAttr.ReplaceAllString(tag, "") })
	}
	if o.RemoveObject {
		body = reRMObjectBlock.ReplaceAllString(body, "")
		body = reRMObjectSelf.ReplaceAllString(body, "")
	}
	if o.HTTPS2HTTP {
		body = reRMLinkDouble.ReplaceAllString(body, `${1}="http://`)
		body = reRMLinkSingle.ReplaceAllString(body, `${1}='http://`)
		body = reRMCSSUrl.ReplaceAllString(body, `url(${1}http://`)
	}
	return body
}

// removeCookieSecure strips the "; Secure" attribute from one Set-Cookie header value.
func removeCookieSecure(v string) string {
	return reRMCookieSecure.ReplaceAllString(v, "")
}

// applyResponseModification applies the enabled response-modification rules to a captured flow.
// HTML transforms run only for HTML/XHTML responses (Content-Type from flow.Mime or the response
// headers); the cookie rule runs on Set-Cookie headers of any response. Returns true when the
// response was changed. The caller (forward) then delivers/serves the modified flow.
func applyResponseModification(flow *Flow, settings Settings) bool {
	if flow == nil || !flow.HasResponse {
		return false
	}
	o := respModOptionsOf(settings)
	if !o.any() {
		return false
	}
	changed := false
	mime := flow.Mime
	if strings.TrimSpace(mime) == "" {
		mime = headerValue(flow.Response.Headers, "Content-Type")
	}
	if o.anyHTML() && respModIsHTML(mime) {
		body := flow.Response.BodyText
		if body == "" && flow.Response.BodyLen > 0 {
			body = string(flow.Response.Bytes())
		}
		if utf8.ValidString(body) {
			if nb := modifyHTMLBody(body, o); nb != body {
				flow.Response = messageFromBytes(flow.Response.Headers, []byte(nb))
				changed = true
			}
		}
	}
	if o.UnsecureCookies {
		hs := flow.Response.Headers
		any := false
		for i := range hs {
			if strings.EqualFold(strings.TrimSpace(hs[i].Name), "Set-Cookie") {
				if nv := removeCookieSecure(hs[i].Value); nv != hs[i].Value {
					hs[i].Value = nv
					any = true
				}
			}
		}
		if any {
			flow.Response.Headers = hs
			changed = true
		}
	}
	return changed
}
