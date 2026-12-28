//@id: bapp-csrf-scanner
//@name: CSRF Scanner
//@burp: CSRF Scanner — Adrian Hayter
//@author: Adrian Hayter · dkproxy port
//@version: 1.0.0
//@source: https://github.com/PortSwigger/csrf-scanner (see manifest.tsv) — BurpExtender.java
//@license: see upstream
//@hooks: scanCheck
//@description: Looks for anti-CSRF tokens in request parameters/headers and in HTML response forms, and reports the four cases the extension reports (token found / missing in a form, short token value, token in the request).
//
// Port of BurpExtender.java: the DEFAULT_TOKENS list (literal and regex tokens, case sensitivity),
// DEFAULT_MIN_TOKEN_LENGTH = 16, the <form> / </form> form scanner and the four issue names. The
// configuration UI (add/remove tokens, length, the four check toggles) is not reproduced — the
// defaults are what runs; changing the list means editing TOKENS in this file.

var DEFAULT_MIN_TOKEN_LENGTH = 16;

// DEFAULT_TOKENS from BurpExtender.addTokenList()
var TOKENS = [
  { lit: "token", regex: false, cs: false },
  { lit: "(x|c)srf", regex: true, cs: false },
  { lit: "(x|c)srf(-|_)?token", regex: true, cs: false },
  { lit: "anti((x|c)srf|forgery)(token)?", regex: true, cs: false },
  { lit: "(__)?RequestVerificationToken", regex: true, cs: false },
  { lit: "ViewStateUserKey", regex: false, cs: true },
  { lit: "forgery", regex: false, cs: false },
  { lit: "nonce", regex: false, cs: false },
  { lit: "csrfmiddlewaretoken", regex: false, cs: false },
  { lit: "_wpnonce", regex: false, cs: false },
  { lit: "_token", regex: false, cs: false },
  { lit: "_csrfToken", regex: false, cs: false },
  { lit: "_csrf", regex: false, cs: false },
  { lit: "(X-)?XSRF-TOKEN", regex: true, cs: false }
];

function matchesToken(name) {
  name = String(name || "");
  for (var i = 0; i < TOKENS.length; i++) {
    var t = TOKENS[i];
    if (t.regex) {
      var re = null;
      try { re = new RegExp(t.cs ? t.lit : t.lit, t.cs ? "" : "i"); } catch (e) { re = null; }
      if (re && re.exec(name)) return true;
    } else {
      var a = t.cs ? name : name.toLowerCase();
      var b = t.cs ? t.lit : t.lit.toLowerCase();
      if (a.indexOf(b) >= 0) return true;
    }
  }
  return false;
}

function queryPairs(url) {
  var q = String(url || "").split("#")[0].split("?")[1] || "";
  return pairsOf(q);
}

function pairsOf(body) {
  var out = [], parts = String(body || "").split("&");
  for (var i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    var kv = parts[i].split("=");
    out.push({ name: decodeURIComponent(kv[0] || ""), value: decodeURIComponent(kv.slice(1).join("=") || "") });
  }
  return out;
}

function attr(tag, name) {
  var re = new RegExp(name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i");
  var m = re.exec(tag);
  if (!m) return null;
  return m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]);
}

function formInputs(formHtml) {
  var inputs = [], re = /<input\b[^>]*>/gi, m;
  while ((m = re.exec(formHtml)) !== null) {
    var tag = m[0];
    var name = attr(tag, "name");
    if (!name) continue;
    inputs.push({ name: name, value: attr(tag, "value") || "", type: attr(tag, "type") || "" });
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  return inputs;
}

function initialize(api) {
  api.scanCheck(function (request, response) {
    // ---- request side: parameters and headers
    var reqHits = [];
    var params = queryPairs(request.url).concat(pairsOf(request.body));
    for (var i = 0; i < params.length; i++) {
      if (matchesToken(params[i].name)) reqHits.push({ name: params[i].name, value: params[i].value, where: "parameter" });
    }
    var h = request.headers || {};
    var keys = Object.keys(h);
    for (var k = 0; k < keys.length; k++) {
      if (keys[k] === "cookie") continue;
      if (matchesToken(keys[k])) reqHits.push({ name: keys[k], value: String(h[keys[k]]), where: "header" });
    }
    if (reqHits.length) {
      var names = [];
      var short = [];
      for (var r = 0; r < reqHits.length; r++) {
        names.push(reqHits[r].where + " " + reqHits[r].name + " = " + String(reqHits[r].value).substring(0, 40));
        if (matchesToken(reqHits[r].name) && String(reqHits[r].value).length < DEFAULT_MIN_TOKEN_LENGTH &&
            reqHits[r].value !== "") {
          short.push(reqHits[r].name + " (" + reqHits[r].value.length + " chars)");
        }
      }
      api.issue("Anti-CSRF token detected in request", "info",
        "The request appears to contain an anti-CSRF token:\n- " + names.join("\n- "));
      if (short.length) {
        api.issue("Short Anti-CSRF token value detected", "info",
          "The request contains an anti-CSRF token value shorter than " + DEFAULT_MIN_TOKEN_LENGTH + " characters:\n- " +
          short.join("\n- "));
      }
    }

    // ---- response side: HTML forms
    if (!response.hasResponse) return;
    var mime = String(response.mime || "").toLowerCase();
    var body = String(response.body || "");
    if (mime.indexOf("html") < 0 && body.indexOf("<form") < 0) return;
    var formRe = /<form[^>]*>[\s\S]*?<\/form[^>]*>/gi, fm;
    var noToken = [], shortTokens = [], found = [];
    var guard = 0;
    while ((fm = formRe.exec(body)) !== null && guard++ < 60) {
      var form = fm[0];
      var action = attr(form.substring(0, form.indexOf(">") + 1), "action") || "(no action)";
      var inputs = formInputs(form);
      var tokenInputs = [];
      for (var n = 0; n < inputs.length; n++) if (matchesToken(inputs[n].name)) tokenInputs.push(inputs[n]);
      if (!tokenInputs.length) {
        noToken.push(action + " — " + inputs.length + " input(s): " +
          (function () { var s = []; for (var x = 0; x < inputs.length && x < 8; x++) s.push(inputs[x].name); return s.join(", "); })());
        continue;
      }
      for (var t = 0; t < tokenInputs.length; t++) {
        var ti = tokenInputs[t];
        found.push(action + " — " + ti.name);
        if (ti.value !== "" && ti.value.length < DEFAULT_MIN_TOKEN_LENGTH) {
          shortTokens.push(action + " — " + ti.name + " = " + ti.value + " (" + ti.value.length + " chars)");
        }
      }
      if (formRe.lastIndex === fm.index) formRe.lastIndex++;
    }
    if (noToken.length) {
      api.issue("Form does not contain an anti-CSRF token", "info",
        "The response contains " + noToken.length + " form(s) which do not appear to contain an anti-CSRF token.\n- " +
        noToken.join("\n- "));
    }
    if (shortTokens.length) {
      api.issue("Short Anti-CSRF token value detected (form)", "info",
        "A form carries an anti-CSRF token value shorter than " + DEFAULT_MIN_TOKEN_LENGTH + " characters.\n- " +
        shortTokens.join("\n- "));
    }
    if (found.length) {
      api.issue("Anti-CSRF token detected in form", "info",
        "The response contains a form which appears to contain an anti-CSRF token: " + found.join(", ") +
        "\nIt is suggested that the form be submitted both without and with a modified token.");
    }
  });
}
