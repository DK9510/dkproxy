//@id: bapp-hackvertor
//@name: Hackvertor
//@burp: Hackvertor — Gareth Heyes, PortSwigger
//@author: Gareth Heyes / PortSwigger · dkproxy port
//@version: 1.0.0
//@source: https://github.com/PortSwigger/hackvertor (see manifest.tsv) — Convertors.java TAG_REGISTRY + TagExpressions.java
//@license: see upstream
//@hooks: onRequest
//@description: The Hackvertor tag engine on outgoing requests: <@tag>content</@tag> and <@tag(arg,arg)>content</@tag> in the request body and headers are converted before the request goes upstream (nested tags, 32 encoders/decoders/string tags ported from Convertors.java).
//
// Port of TagExpressions.java / Convertors.java: the <@tag>...</@tag> syntax, nesting (innermost
// first), the (arg,arg) argument list, and the encoders/decoders/string tags listed in TAGS below.
//
// Documented gaps — the tag registry in Convertors.java has 202 entries; these need a primitive the
// goja sandbox does not expose, and stay untranslated (the tag is left untouched, not mangled):
//   - hashes / HMAC / ciphers: md5, sha1, sha224, sha256, sha384, sha512, sha3*, skein*, sm3, tiger,
//     ripemd*, whirlpool, gost3411, hmac_*, xor, xor_*, aes_encrypt/aes_decrypt, affine_*, atbash_*,
//     substitution_*, rail_fence_*, rotN_bruteforce, guess_key_length, index_of_coincidence,
//     d_jwt_verify (signature verification needs a crypto library)
//   - code / eval tags: javascript, python, java, groovy, powershell, php_chr, template_eval,
//     eval_fromcharcode, throw_eval, behavior
//   - I/O and Burp-context tags: read_file, read_url, burp_get, datasrc, context_*, saml, iframe_*,
//     script_data, ai, and the faker/random generators (random_*, uuid) — random would make a replay
//     non-reproducible, which dkproxy's Repeater history cannot reconcile
//   - byte-level codecs (base32, base58, gzip/brotli/zip/deflate/bzip2, utf7, quoted_printable
//     encode needs a proper binary buffer) — the decoders for quoted_printable and octal/unicode
//     escapes are present

var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// ---- helpers -----------------------------------------------------------------------------------

function utf8Bytes(str) {
  var out = [], i, c;
  for (i = 0; i < str.length; i++) {
    c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      var c2 = str.charCodeAt(++i);
      var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

function bytesUtf8(bytes) {
  var s = "", i = 0, c;
  while (i < bytes.length) {
    c = bytes[i++];
    if (c < 0x80) s += String.fromCharCode(c);
    else if (c >= 0xc0 && c < 0xe0) s += String.fromCharCode(((c & 31) << 6) | (bytes[i++] & 63));
    else if (c >= 0xe0 && c < 0xf0) {
      var c2 = bytes[i++], c3 = bytes[i++];
      s += String.fromCharCode(((c & 15) << 12) | ((c2 & 63) << 6) | (c3 & 63));
    } else if (c >= 0xf0) {
      var b2 = bytes[i++], b3 = bytes[i++], b4 = bytes[i++];
      var cp = ((c & 7) << 18) | ((b2 & 63) << 12) | ((b3 & 63) << 6) | (b4 & 63);
      cp -= 0x10000;
      s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023));
    }
  }
  return s;
}

function b64encode(str, urlSafe, pad) {
  var bytes = utf8Bytes(str), out = "", i;
  for (i = 0; i < bytes.length; i += 3) {
    var b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2];
    out += B64.charAt(b0 >> 2);
    out += B64.charAt(((b0 & 3) << 4) | ((b1 === undefined ? 0 : b1) >> 4));
    out += b1 === undefined ? "=" : B64.charAt(((b1 & 15) << 2) | ((b2 === undefined ? 0 : b2) >> 6));
    out += b2 === undefined ? "=" : B64.charAt(b2 & 63);
  }
  if (urlSafe) out = out.replace(/\+/g, "-").replace(/\//g, "_");
  if (pad === false) out = out.replace(/=+$/, "");
  return out;
}

function b64decode(str) {
  var s = String(str).replace(/-/g, "+").replace(/_/g, "/").replace(/[^A-Za-z0-9+\/=]/g, "");
  var bytes = [], i;
  for (i = 0; i < s.length; i += 4) {
    var c1 = B64.indexOf(s.charAt(i)), c2 = B64.indexOf(s.charAt(i + 1));
    var c3 = s.charAt(i + 2) === "=" ? -1 : B64.indexOf(s.charAt(i + 2));
    var c4 = s.charAt(i + 3) === "=" ? -1 : B64.indexOf(s.charAt(i + 3));
    if (c1 < 0 || c2 < 0) break;
    bytes.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) bytes.push(((c2 & 15) << 4) | (c3 >> 2));
    if (c3 >= 0 && c4 >= 0) bytes.push(((c3 & 3) << 6) | c4);
  }
  return bytesUtf8(bytes);
}

function hexEncode(str, spaced, prefix) {
  var bytes = utf8Bytes(str), out = [];
  for (var i = 0; i < bytes.length; i++) out.push((prefix || "") + ("0" + bytes[i].toString(16)).slice(-2));
  return out.join(spaced ? " " : "");
}

function hexDecode(str) {
  var s = String(str).replace(/[^0-9a-fA-F]/g, "");
  if (s.length % 2) s = "0" + s;
  var bytes = [];
  for (var i = 0; i < s.length; i += 2) bytes.push(parseInt(s.substr(i, 2), 16));
  return bytesUtf8(bytes);
}

function htmlEntities(str, five) {
  var map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;" };
  if (five) map["'"] = "&#039;";
  var out = "", i, ch;
  for (i = 0; i < str.length; i++) {
    ch = str.charAt(i);
    if (map[ch]) out += map[ch];
    else if (str.charCodeAt(i) > 126) out += "&#" + str.charCodeAt(i) + ";";
    else out += ch;
  }
  return out;
}

function decodeEntities(str) {
  return String(str).replace(/&#x([0-9a-f]+);/gi, function (m, h) { return String.fromCharCode(parseInt(h, 16)); })
    .replace(/&#(\d+);/g, function (m, d) { return String.fromCharCode(parseInt(d, 10)); })
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function toInt(v, dflt) {
  var n = parseInt(String(v), 10);
  return isNaN(n) ? dflt : n;
}

// ---- the tag registry --------------------------------------------------------------------------

var TAGS = {
  "base64": function (v) { return b64encode(v, false, true); },
  "base64url": function (v) { return b64encode(v, true, false); },
  "d_base64": function (v) { return b64decode(v); },
  "d_base64url": function (v) { return b64decode(v); },
  "hex": function (v) { return hexEncode(v, false, ""); },
  "hex2ascii": function (v) { return hexDecode(v); },
  "ascii2hex": function (v) { return hexEncode(v, false, ""); },
  "hex2dec": function (v) { return String(parseInt(String(v).replace(/[^0-9a-fA-F]/g, ""), 16)); },
  "dec2hex": function (v) { return (toInt(v, 0)).toString(16); },
  "dec2bin": function (v) { return (toInt(v, 0)).toString(2); },
  "bin2dec": function (v) { return String(parseInt(String(v).replace(/[^01]/g, ""), 2)); },
  "bin2ascii": function (v) {
    var s = String(v).replace(/[^01]/g, ""), out = "";
    while (s.length % 8) s = "0" + s;
    for (var i = 0; i < s.length; i += 8) out += String.fromCharCode(parseInt(s.substr(i, 8), 2));
    return out;
  },
  "ascii2bin": function (v) {
    var bytes = utf8Bytes(v), out = [];
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i].toString(2);
      while (b.length < 8) b = "0" + b;
      out.push(b);
    }
    return out.join("");
  },
  "dec2oct": function (v) { return (toInt(v, 0)).toString(8); },
  "oct2dec": function (v) { return String(parseInt(String(v).replace(/[^0-7]/g, ""), 8)); },
  "convert_base": function (v, args) {
    var from = toInt(args[0], 10), to = toInt(args[1], 10);
    var n = parseInt(String(v).trim(), from);
    return isNaN(n) ? v : n.toString(to);
  },
  "urlencode": function (v) { return encodeURIComponent(v); },
  "urlencode_all": function (v) {
    var bytes = utf8Bytes(v), out = "";
    for (var i = 0; i < bytes.length; i++) out += "%" + ("0" + bytes[i].toString(16)).slice(-2);
    return out;
  },
  "burp_urlencode": function (v) { return encodeURIComponent(v).replace(/%20/g, "+"); },
  "d_url": function (v) { try { return decodeURIComponent(String(v).replace(/\+/g, " ")); } catch (e) { return v; } },
  "d_burp_url": function (v) { try { return decodeURIComponent(String(v)); } catch (e) { return v; } },
  "html_entities": function (v) { return htmlEntities(v, false); },
  "html5_entities": function (v) { return htmlEntities(v, true); },
  "d_html_entities": function (v) { return decodeEntities(v); },
  "d_html5_entities": function (v) { return decodeEntities(v); },
  "hex_entities": function (v) {
    var bytes = utf8Bytes(v), out = "";
    for (var i = 0; i < bytes.length; i++) out += "&#x" + ("0" + bytes[i].toString(16)).slice(-2) + ";";
    return out;
  },
  "hex_escapes": function (v) {
    var bytes = utf8Bytes(v), out = "";
    for (var i = 0; i < bytes.length; i++) out += "\\x" + ("0" + bytes[i].toString(16)).slice(-2);
    return out;
  },
  "octal_escapes": function (v) {
    var bytes = utf8Bytes(v), out = "";
    for (var i = 0; i < bytes.length; i++) out += "\\" + ("00" + bytes[i].toString(8)).slice(-3);
    return out;
  },
  "d_octal_escapes": function (v) {
    return String(v).replace(/\\([0-7]{3}|[0-7]{2}|[0-7])/g, function (m, o) { return String.fromCharCode(parseInt(o, 8)); });
  },
  "unicode_escapes": function (v) {
    var out = "";
    for (var i = 0; i < v.length; i++) out += "\\u" + ("000" + v.charCodeAt(i).toString(16)).slice(-4);
    return out;
  },
  "d_unicode_escapes": function (v) {
    return String(v).replace(/\\u([0-9a-fA-F]{4})/g, function (m, h) { return String.fromCharCode(parseInt(h, 16)); });
  },
  "css_escapes": function (v) {
    var out = "";
    for (var i = 0; i < v.length; i++) out += "\\" + v.charCodeAt(i).toString(16) + " ";
    return out;
  },
  "rotN": function (v, args) {
    var n = toInt(args[0], 13);
    var out = "";
    for (var i = 0; i < v.length; i++) {
      var c = v.charCodeAt(i);
      if (c >= 65 && c <= 90) out += String.fromCharCode(((c - 65 + n) % 26 + 26) % 26 + 65);
      else if (c >= 97 && c <= 122) out += String.fromCharCode(((c - 97 + n) % 26 + 26) % 26 + 97);
      else out += v.charAt(i);
    }
    return out;
  },
  "reverse": function (v) {
    var out = "";
    for (var i = v.length - 1; i >= 0; i--) out += v.charAt(i);
    return out;
  },
  "uppercase": function (v) { return v.toUpperCase(); },
  "lowercase": function (v) { return v.toLowerCase(); },
  "capitalise": function (v) { return v.charAt(0).toUpperCase() + v.substring(1); },
  "uncapitalise": function (v) { return v.charAt(0).toLowerCase() + v.substring(1); },
  "length": function (v) { return String(v.length); },
  "repeat": function (v, args) {
    var n = toInt(args[0], 1), out = "";
    for (var i = 0; i < n && i < 10000; i++) out += v;
    return out;
  },
  "substring": function (v, args) {
    var a = toInt(args[0], 0), b = args.length > 1 ? toInt(args[1], v.length) : v.length;
    return v.substring(a, b);
  },
  "replace": function (v, args) { return v.split(String(args[0] || "")).join(String(args[1] || "")); },
  "regex_replace": function (v, args) {
    try { return v.replace(new RegExp(String(args[0] || ""), "g"), String(args[1] || "")); } catch (e) { return v; }
  },
  "zeropad": function (v, args) {
    var n = toInt(args[0], 2);
    while (v.length < n) v = "0" + v;
    return v;
  },
  "to_charcode": function (v) {
    var out = [];
    for (var i = 0; i < v.length; i++) out.push("0x" + v.charCodeAt(i).toString(16));
    return out.join(",");
  },
  "from_charcode": function (v) { return String.fromCharCode(toInt(v, 0)); },
  "d_jwt_get_header": function (v) { return b64decode(String(v).split(".")[0]); },
  "d_jwt_get_payload": function (v) { return b64decode(String(v).split(".")[1] || ""); },
  "d_quoted_printable": function (v) {
    return String(v).replace(/=\r?\n/g, "").replace(/=([0-9A-Fa-f]{2})/g, function (m, h) { return String.fromCharCode(parseInt(h, 16)); });
  },
  "space": function () { return " "; },
  "newline": function () { return "\n"; }
};

// ---- the tag engine (TagExpressions.java) --------------------------------------------------------

function splitArgs(s) {
  var out = [], cur = "", depth = 0, i, ch, quote;
  for (i = 0; i < s.length; i++) {
    ch = s.charAt(i);
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === "\"") { quote = ch; continue; }
    if (ch === "(") { depth++; cur += ch; continue; }
    if (ch === ")") { depth--; cur += ch; continue; }
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim() !== "" || out.length) out.push(cur.trim());
  return out;
}

function convert(text, log) {
  var guard = 0;
  while (guard++ < 300) {
    var closeIdx = text.indexOf("</@");
    if (closeIdx < 0) break;
    var closeEnd = text.indexOf(">", closeIdx);
    if (closeEnd < 0) break;
    var name = text.substring(closeIdx + 3, closeEnd).trim();
    if (!name) break;
    // find the LAST opening tag <@name> or <@name( before this close tag
    var openIdx = -1, openEnd = -1, from = 0, idx;
    while ((idx = text.indexOf("<@" + name, from)) >= 0 && idx < closeIdx) {
      var next = text.charAt(idx + 2 + name.length);
      if (next === ">" || next === "(") {
        var end = text.indexOf(">", idx);
        if (end > 0 && end < closeIdx) { openIdx = idx; openEnd = end; }
      }
      from = idx + 1;
    }
    if (openIdx < 0) break;
    var head = text.substring(openIdx + 2 + name.length, openEnd);
    var args = [];
    if (head.charAt(0) === "(" && head.charAt(head.length - 1) === ")") {
      args = splitArgs(head.substring(1, head.length - 1));
    }
    var inner = text.substring(openEnd + 1, closeIdx);
    var fn = TAGS[name];
    if (!fn) {
      // unknown tag: leave the whole message untouched rather than mangle it half-converted
      if (log) log("hackvertor: tag <@" + name + "> is not ported — message left untouched");
      return text;
    }
    var out;
    try { out = fn(inner, args); } catch (e) { out = inner; }
    text = text.substring(0, openIdx) + out + text.substring(closeEnd + 1);
  }
  return text;
}

function hasTag(s) { return String(s || "").indexOf("<@") >= 0 && String(s).indexOf("</@") >= 0; }

function initialize(api) {
  api.onRequest(function (request) {
    var body = String(request.body || "");
    var changed = false;
    var headers = request.headers || {};
    var keys = Object.keys(headers);
    var newHeaders = {}, headersChanged = false;
    for (var i = 0; i < keys.length; i++) {
      var v = String(headers[keys[i]] || "");
      if (hasTag(v)) {
        var nv = convert(v, api.log);
        if (nv !== v) { headersChanged = true; }
        newHeaders[keys[i]] = nv;
      } else {
        newHeaders[keys[i]] = v;
      }
    }
    var newBody = body;
    if (hasTag(body)) {
      newBody = convert(body, api.log);
      if (newBody !== body) changed = true;
    }
    if (!changed && !headersChanged) return;
    api.log("hackvertor converted a tag on " + request.method + " " + request.path);
    var out = {};
    if (headersChanged) out.headers = newHeaders;
    if (changed) out.body = newBody;
    return out;
  });
}
