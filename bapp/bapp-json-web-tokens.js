//@id: bapp-json-web-tokens
//@name: JSON Web Tokens
//@burp: JSON Web Tokens — Oussama Zgheb
//@author: Oussama Zgheb · dkproxy port
//@version: 1.0.0
//@source: https://github.com/PortSwigger/json-web-tokens (834a750) — app/tokenposition/*.java, model/CustomJWToken.java
//@license: see upstream
//@hooks: scanCheck
//@description: Finds JWTs in the places JWT4B looks (Authorization-style headers, Cookie / Set-Cookie values, POST and JSON request bodies) and reports the decoded header, claims and lifetime of each token.
//
// Port of tokenposition/AuthorizationBearerHeader.java, Cookie.java, PostBody.java, Body.java and
// CustomJWToken.isValidJWT. JWT4B is an editor/tab; dkproxy has no editor-API hook, so a token found
// in a flow becomes an informational issue carrying the decoded token (the payload is what JWT4B's
// tab shows). Editing, re-signing and the attack tabs are not ported — see the README gaps table.

var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function b64urlBytes(s) {
  s = String(s).replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  while (s.length % 4) s += "=";
  var out = [], i;
  for (i = 0; i < s.length; i += 4) {
    var c1 = B64.indexOf(s.charAt(i)), c2 = B64.indexOf(s.charAt(i + 1));
    var c3 = B64.indexOf(s.charAt(i + 2)), c4 = B64.indexOf(s.charAt(i + 3));
    if (c1 < 0 || c2 < 0) return null;
    out.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) out.push(((c2 & 15) << 4) | (c3 >> 2));
    if (c3 >= 0 && c4 >= 0) out.push(((c3 & 3) << 6) | c4);
  }
  return out;
}

function utf8Of(bytes) {
  var s = "";
  for (var i = 0; i < bytes.length; i++) s += "%" + ("0" + (bytes[i] & 255).toString(16)).slice(-2);
  try { return decodeURIComponent(s); } catch (e) { return ""; }
}

function decodePart(part) {
  var bytes = b64urlBytes(part);
  if (!bytes) return null;
  var text = utf8Of(bytes);
  if (!text) return null;
  try { return JSON.parse(text); } catch (e) { return null; }
}

// CustomJWToken.isValidJWT: exactly two dots and a header/payload that decode to JSON
function parseJwt(token) {
  token = String(token || "").trim();
  if ((token.match(/\./g) || []).length !== 2) return null;
  var parts = token.split(".");
  if (!parts[0] || !parts[1]) return null;
  var header = decodePart(parts[0]);
  if (!header || !header.alg) return null;
  var payload = decodePart(parts[1]);
  if (payload === null) payload = {};
  return { token: token, header: header, payload: payload, signature: parts[2] || "" };
}

function shortJson(o) {
  var keys = Object.keys(o);
  var out = [];
  for (var i = 0; i < keys.length && i < 14; i++) {
    var v = o[keys[i]];
    out.push(keys[i] + "=" + (typeof v === "object" ? "[obj]" : String(v).substring(0, 40)));
  }
  if (keys.length > 14) out.push("… " + (keys.length - 14) + " more");
  return out.join(", ");
}

function describe(j) {
  var p = j.payload || {};
  var line = "alg " + j.header.alg + (j.header.typ ? ", typ " + j.header.typ : "") +
    (j.header.kid ? ", kid " + j.header.kid : "") + (j.signature ? "" : ", empty signature");
  line += "\nclaims: " + shortJson(p);
  if (p.exp) {
    var now = Math.floor(Date.now() / 1000);
    line += "\nexp " + p.exp + (p.exp < now ? " (EXPIRED)" : " (valid for " + (p.exp - now) + "s)");
  }
  return line;
}

// JWT4B's four token positions
function findTokens(request, response) {
  var found = [];
  var hdr = request.headers || {};
  var keys = Object.keys(hdr);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i], v = String(hdr[k] || "");
    if (k === "cookie") continue;
    var m = /^(?:Bearer|bearer|BEARER|Basic|custom\S*)?\s*(\S+)$/.exec(v);
    if (v.indexOf(" ") >= 0) {
      var first = v.split(" ")[0];
      var rest = v.substring(first.length + 1).trim();
      var j = parseJwt(rest);
      if (j) found.push({ where: "header " + k + " (" + first + ")", jwt: j });
    } else {
      var j2 = parseJwt(v);
      if (j2) found.push({ where: "header " + k, jwt: j2 });
    }
  }
  if (hdr.cookie) {
    var cookies = String(hdr.cookie).split(";");
    for (var c = 0; c < cookies.length; c++) {
      var kv = cookies[c].trim().split("=");
      if (kv.length < 2) continue;
      var j3 = parseJwt(kv.slice(1).join("=").replace(/^"|"$/g, ""));
      if (j3) found.push({ where: "cookie " + kv[0], jwt: j3 });
    }
  }
  var rh = response.headers || {};
  if (rh["set-cookie"]) {
    var sc = String(rh["set-cookie"]).split(";");
    for (var s = 0; s < sc.length; s++) {
      var kv2 = sc[s].trim().split("=");
      if (kv2.length < 2) continue;
      var j4 = parseJwt(kv2.slice(1).join("=").replace(/^"|"$/g, ""));
      if (j4) found.push({ where: "Set-Cookie " + kv2[0], jwt: j4 });
    }
  }
  var body = String(request.body || "");
  if (body) {
    var re = /eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]*/g, mm;
    while ((mm = re.exec(body)) !== null) {
      var j5 = parseJwt(mm[0]);
      if (j5) found.push({ where: "request body", jwt: j5 });
      if (re.lastIndex === mm.index) re.lastIndex++;
    }
  }
  var rbody = String(response.body || "");
  if (rbody) {
    var re2 = /eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]*/g, m2;
    while ((m2 = re2.exec(rbody)) !== null && found.length < 12) {
      var j6 = parseJwt(m2[0]);
      if (j6) found.push({ where: "response body", jwt: j6 });
      if (re2.lastIndex === m2.index) re2.lastIndex++;
    }
  }
  return found;
}

function initialize(api) {
  api.scanCheck(function (request, response) {
    var tokens = findTokens(request, response);
    var seen = {};
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      if (seen[t.jwt.token]) continue;
      seen[t.jwt.token] = true;
      api.issue("JSON Web Tokens: JWT in " + t.where, "info",
        t.where + " holds a JWT:\n" + describe(t.jwt) +
        "\n\nEditing, re-signing and the JWT4B attack tabs are not part of this port.");
    }
  });
}
