//@id: bapp-jwt-editor
//@name: JWT Editor
//@burp: JWT Editor — Dolph Flynn, Fraser Winterborn
//@author: Dolph Flynn, Fraser Winterborn · dkproxy port
//@version: 1.0.0
//@source: https://github.com/PortSwigger/jwt-editor (bde3e4d) — model/jose/JOSEObjectFinder, Header, JWS, ClaimsType
//@license: see upstream
//@hooks: scanCheck
//@description: Finds the JOSE objects (JWS / JWT) a flow carries — headers, cookies, bodies — decodes header and claims, and flags an unsigned alg=none token.
//
// Port of model/jose/JOSEObjectFinder.java + Information.java. JWT Editor is an editor/attacker
// (Sign, Encrypt, Verify, the keys store and the Intruder payload processor); the Extender API has no
// message-editor or crypto hook, so this port is the read half: it finds the token, decodes it and
// reports what the extension's editor pane would show. Signing with alg none / embedded JWK, key
// generation, encryption and the attack tabs are recorded as gaps in the README.

var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
var JOSE_RE = /eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}(?:\.[A-Za-z0-9_\-]*)?/g;

function b64urlDecode(s) {
  s = String(s).replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  while (s.length % 4) s += "=";
  var bytes = [], i;
  for (i = 0; i < s.length; i += 4) {
    var c1 = B64.indexOf(s.charAt(i)), c2 = B64.indexOf(s.charAt(i + 1));
    var c3 = B64.indexOf(s.charAt(i + 2)), c4 = B64.indexOf(s.charAt(i + 3));
    if (c1 < 0 || c2 < 0) return null;
    bytes.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) bytes.push(((c2 & 15) << 4) | (c3 >> 2));
    if (c3 >= 0 && c4 >= 0) bytes.push(((c3 & 3) << 6) | c4);
  }
  var out = "";
  for (i = 0; i < bytes.length; i++) out += "%" + ("0" + (bytes[i] & 255).toString(16)).slice(-2);
  try { return decodeURIComponent(out); } catch (e) { return ""; }
}

function partJson(part) {
  var t = b64urlDecode(part);
  if (!t) return null;
  try { return JSON.parse(t); } catch (e) { return null; }
}

function scanText(text, where, out) {
  if (!text) return;
  var re = new RegExp(JOSE_RE.source, "g");
  var m, guard = 0;
  while ((m = re.exec(text)) !== null && guard++ < 40) {
    var tok = m[0];
    var parts = tok.split(".");
    var header = partJson(parts[0]);
    var claims = partJson(parts[1]);
    if (!header || !header.alg) { if (re.lastIndex === m.index) re.lastIndex++; continue; }
    out.push({ where: where, token: tok, header: header, claims: claims || {}, signed: !!(parts[2] && parts[2].length) });
    if (re.lastIndex === m.index) re.lastIndex++;
  }
}

function summarize(o) {
  var ks = Object.keys(o), parts = [];
  for (var i = 0; i < ks.length && i < 16; i++) {
    var v = o[ks[i]];
    parts.push(ks[i] + ": " + (v && typeof v === "object" ? JSON.stringify(v) : String(v)).substring(0, 60));
  }
  return "{" + parts.join(", ") + (ks.length > 16 ? ", …" : "") + "}";
}

function initialize(api) {
  api.scanCheck(function (request, response) {
    var found = [];
    var h = request.headers || {};
    var keys = Object.keys(h);
    for (var i = 0; i < keys.length; i++) scanText(String(h[keys[i]] || ""), "request header " + keys[i], found);
    scanText(String(request.body || ""), "request body", found);
    var rh = response.headers || {};
    var rkeys = Object.keys(rh);
    for (var j = 0; j < rkeys.length; j++) scanText(String(rh[rkeys[j]] || ""), "response header " + rkeys[j], found);
    scanText(String(response.body || ""), "response body", found);

    var seen = {};
    for (var k = 0; k < found.length; k++) {
      var f = found[k];
      if (seen[f.token]) continue;
      seen[f.token] = true;
      var alg = String(f.header.alg || "");
      var evidence = f.where + "\nheader: " + summarize(f.header) + "\nclaims: " + summarize(f.claims);
      if (alg.toLowerCase() === "none") {
        api.issue("JWT Editor: unsigned token (alg none)", "high",
          "A JOSE object with alg=none was sent" + (f.signed ? " with a signature part.\n" : " with an empty signature.\n") + evidence);
      } else if (!f.signed) {
        api.issue("JWT Editor: JWS without a signature", "medium", evidence);
      } else {
        api.issue("JWT Editor: JWS (alg " + alg + ")", "info", evidence);
      }
    }
  });
}
