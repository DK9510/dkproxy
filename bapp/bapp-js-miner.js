//@id: bapp-js-miner
//@name: JS Miner
//@burp: JS Miner — Mina M. Edwar
//@author: Mina M. Edwar · dkproxy port
//@version: 1.0.0
//@source: https://github.com/PortSwigger/js-miner (420c566)
//@license: MIT
//@hooks: scanCheck
//@description: Passive scan of JavaScript / JSON / CSS / source-map responses: API endpoints, hard-coded secrets (Shannon entropy), cloud storage URLs, subdomains, inline source maps and npm dependencies.
//
// Port of burp/core/scanners/*.java (Secrets, CloudURLs, Endpoints, SubDomains,
// InlineSourceMapFiles, DependencyConfusion) and utils/Constants.java. The regexes are upstream's,
// with the literal dots in the host-name alternatives escaped (upstream's unescaped "." matched any
// character). Two upstream behaviours have no counterpart in the Extender API and are recorded as
// gaps in the README:
//   - Dependency-confusion verification against registry.npmjs.org / npmjs.com/org/<scope>
//     (the sandbox cannot send HTTP requests) — the dependency list is still reported.
//   - Dumping static files / decoded source maps to ~/.BurpSuite/JS-Miner/<host>-<ts>/ (the sandbox
//     has no filesystem) — the map's source list is reported in the issue instead.

var MAX_BODY = 400000; // characters of a response body the regex loops look at
var MAX_LIST = 40;     // items listed in one issue's evidence
var MAX_DETAIL = 1800; // characters of evidence kept in one issue

function extOf(url) {
  var p = String(url || "").split("#")[0].split("?")[0];
  var i = p.lastIndexOf(".");
  return i < 0 ? "" : p.substring(i + 1).toLowerCase();
}

function has(list, v) {
  for (var i = 0; i < list.length; i++) if (list[i] === v) return true;
  return false;
}

function pushUnique(list, v) {
  if (!has(list, v)) list.push(v);
}

function shannon(s) {
  var occ = {}, n = s.length, e = 0;
  for (var i = 0; i < n; i++) {
    var c = s.charAt(i);
    occ[c] = (occ[c] || 0) + 1;
  }
  for (var k in occ) {
    if (occ.hasOwnProperty(k)) {
      var p = occ[k] / n;
      e += p * Math.log(p) / Math.LN2;
    }
  }
  return -e;
}

function isHighEntropy(s) { return shannon(s) >= 3.5; } // Utilities.isHighEntropy

function isNotFalsePositive(secret) {
  var s = String(secret).replace(/\s/g, "").replace(/\*/g, "");
  if (s.length <= 4) return false;
  var fp = ["basic", "bearer", "token"];
  for (var i = 0; i < fp.length; i++) if (s.toLowerCase() === fp[i]) return false;
  return true;
}

var B64CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function b64decode(s) {
  s = String(s).replace(/[^A-Za-z0-9+\/=]/g, "");
  var out = "", i = 0;
  while (i < s.length) {
    var c1 = B64CHARS.indexOf(s.charAt(i++));
    var c2 = B64CHARS.indexOf(s.charAt(i++));
    var c3 = s.charAt(i) === "=" ? -1 : B64CHARS.indexOf(s.charAt(i));
    i++;
    var c4 = s.charAt(i) === "=" ? -1 : B64CHARS.indexOf(s.charAt(i));
    i++;
    if (c1 < 0 || c2 < 0) break;
    out += String.fromCharCode((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) out += String.fromCharCode(((c2 & 15) << 4) | (c3 >> 2));
    if (c3 >= 0 && c4 >= 0) out += String.fromCharCode(((c3 & 3) << 6) | c4);
  }
  return out;
}

function isValidBase64(s) {
  return /^[A-Za-z0-9+\/]+={0,2}$/.test(String(s)) && String(s).length % 4 === 0;
}

function evidence(list, tail) {
  var out = "";
  for (var i = 0; i < list.length && i < MAX_LIST; i++) out += "- " + list[i] + "\n";
  if (list.length > MAX_LIST) out += "- … " + (list.length - MAX_LIST) + " more\n";
  if (tail) out += "\n" + tail;
  if (out.length > MAX_DETAIL) out = out.substring(0, MAX_DETAIL) + "…";
  return out;
}

// ---- upstream regexes (Constants.java) ---------------------------------------------------------

// CLOUD_URLS_REGEX
function cloudUrlsRe() {
  return new RegExp("([\\w]+[.]){1,10}(s3\\.amazonaws\\.com|rds\\.amazonaws\\.com|cache\\.amazonaws\\.com|" +
    "blob\\.core\\.windows\\.net|onedrive\\.live\\.com|1drv\\.com|" +
    "storage\\.googleapis\\.com|storage\\.cloud\\.google\\.com|storage-download\\.googleapis\\.com|content-storage-upload\\.googleapis\\.com|content-storage-download\\.googleapis\\.com|" +
    "cloudfront\\.net|digitaloceanspaces\\.com|oraclecloud\\.com|aliyuncs\\.com|firebaseio\\.com|rackcdn\\.com|" +
    "objects\\.cdn\\.dream\\.io|objects-us-west-1\\.dream\\.io)", "gi");
}

// SECRETS_REGEX (group 4 is the secret — upstream's group(20))
function secretsRe() {
  return new RegExp("['\"`]?(\\w*)\\s*(secret|token|password|passwd|authorization|bearer|aws_access_key_id|aws_secret_access_key|irc_pass|SLACK_BOT_TOKEN|id_dsa|" +
    "secret[_-]?(key|token|secret)|" +
    "api[_-]?(key|token|secret)|" +
    "access[_-]?(key|token|secret)|" +
    "auth[_-]?(key|token|secret)|" +
    "session[_-]?(key|token|secret)|" +
    "consumer[_-]?(key|token|secret)|" +
    "public[_-]?(key|token|secret)|" +
    "client[_-]?(id|token|key)|" +
    "ssh[_-]?key|" +
    "encrypt[_-]?(secret|key)|" +
    "decrypt[_-]?(secret|key)|" +
    "github[_-]?(key|token|secret)|" +
    "slack[_-]?token)" +
    "(\\w*)\\s*['\"`]?\\s*[:=]+[:=>]?\\s*['\"`]\\s*([\\w\\-\\/~!@#$%^&*+]+)\\s*['\"`]", "gi");
}

var HTTP_BASIC_AUTH_RE = /Authorization.{0,5}Basic(\s*)([A-Za-z0-9+\/=]+)/g;
var B64_SOURCE_MAP_RE = /sourceMappingURL=data(.*)json(.*)base64,((?:[a-z0-9+\/]{4})*(?:[a-z0-9+\/]{2}==|[a-z0-9+\/]{3}=)?)/gi;
var EXTRACT_DEPENDENCIES_RE = /dependencies([a-z-_0-9])*['"`]:\{(.*?)\}/gi;
var FROM_NODE_MODULES_RE = /\/node_modules\/(@?[a-z-_.0-9]+)\//gi;

function endpointsRe(method) {
  return new RegExp("\\.[$]?" + method + "\\(['\"`]?(.*?)['\"`]?\\)", "gi");
}

// ---- scanners ----------------------------------------------------------------------------------

function scanSecrets(body, report) {
  var high = [], low = [], m;
  var re = secretsRe();
  while ((m = re.exec(body)) !== null) {
    // the alternation in the middle owns nested groups, so the captured value is the LAST group
    // (upstream indexes it as group(20); the count only differs because JS numbers from 1)
    var secret = m[m.length - 1];
    var line = m[0].replace(/\s+/g, " ").trim();
    if (isHighEntropy(secret)) pushUnique(high, line);
    else if (isNotFalsePositive(secret)) pushUnique(low, line);
    if (re.lastIndex === m.index) re.lastIndex++; // zero-length safety
  }
  HTTP_BASIC_AUTH_RE.lastIndex = 0;
  while ((m = HTTP_BASIC_AUTH_RE.exec(body)) !== null) {
    var b64 = m[2];
    var line2 = m[0].replace(/\s+/g, " ").trim();
    if (isValidBase64(b64) && isHighEntropy(b64decode(b64))) pushUnique(high, line2);
    else pushUnique(low, line2);
    if (HTTP_BASIC_AUTH_RE.lastIndex === m.index) HTTP_BASIC_AUTH_RE.lastIndex++;
  }
  if (high.length) {
    report("[JS Miner] Secrets / Credentials", "medium",
      evidence(high, "The following secrets (with High entropy) were found in a static file."));
  }
  if (low.length) {
    report("[JS Miner] Secrets / Credentials (low entropy)", "medium",
      evidence(low, "The following secrets (with Low entropy) were found in a static file."));
  }
}

function scanCloudUrls(body, report) {
  var found = [], m, re = cloudUrlsRe();
  while ((m = re.exec(body)) !== null) {
    pushUnique(found, m[0]);
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  if (found.length) {
    report("[JS Miner] Cloud Resources", "info",
      evidence(found, "The following cloud URLs were found in a static file."));
  }
}

function scanEndpoints(body, report) {
  var methods = ["get", "post", "put", "delete", "patch"];
  for (var i = 0; i < methods.length; i++) {
    var method = methods[i];
    var re = endpointsRe(method);
    var found = [], m;
    while ((m = re.exec(body)) !== null) {
      var g = m[1];
      if (g && g.indexOf("/") >= 0 && g.indexOf("<") < 0 && g.indexOf(">") < 0) pushUnique(found, g);
      if (re.lastIndex === m.index) re.lastIndex++;
    }
    if (found.length) {
      report("[JS Miner] API Endpoints (" + method.toUpperCase() + ")", "info",
        evidence(found, "The following API endpoints were found in a static file."));
    }
  }
}

function rootDomainOf(host) {
  var m = /[a-z0-9]+\.[a-z0-9]+$/i.exec(String(host || ""));
  return m ? m[0] : null;
}

function scanSubdomains(request, body, report) {
  var root = null;
  var ref = request.headers && request.headers["referer"];
  if (ref) {
    var h = String(ref).replace(/^[a-z]+:\/\//i, "").split("/")[0].split(":")[0];
    root = rootDomainOf(h);
  }
  if (!root) root = rootDomainOf(request.host);
  if (!root) return;
  var requestDomain = String(request.host || "");
  var re = new RegExp("([a-z\\-0-9]+[.])+" + root.replace(/\./g, "\\."), "gi");
  var found = [], m;
  while ((m = re.exec(body)) !== null) {
    var dom = m[0];
    if (dom !== "www." + requestDomain && dom !== requestDomain && dom !== "www." + root &&
        dom.toLowerCase().slice(-root.length) === root.toLowerCase()) {
      pushUnique(found, dom);
    }
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  if (found.length) {
    report("[JS Miner] Subdomains", "info",
      evidence(found, "The following subdomains were found in a static file."));
  }
}

function scanInlineSourceMaps(body, report) {
  var found = [], m, re = new RegExp(B64_SOURCE_MAP_RE.source, "gi");
  while ((m = re.exec(body)) !== null) {
    var data = m[3] || "";
    var summary = "";
    try {
      var map = JSON.parse(b64decode(data));
      var sources = map && map.sources ? map.sources : [];
      summary = "inline source map, " + sources.length + " source(s), " +
        (map && map.file ? "file " + map.file : "no file field");
      var shown = "";
      for (var i = 0; i < sources.length && i < 12; i++) shown += (shown ? ", " : "") + sources[i];
      if (sources.length > 12) shown += ", … " + (sources.length - 12) + " more";
      if (shown) summary += ": " + shown;
    } catch (e) {
      summary = "inline source map (" + data.length + " base64 chars, not valid JSON)";
    }
    pushUnique(found, summary);
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  if (found.length) {
    report("[JS Miner] Inline Source Maps", "info",
      evidence(found, "JavaScript source maps were embedded in the response body."));
  }
}

function scanDependencies(body, report, allowRegex) {
  var found = [];
  if (allowRegex) {
    var flat = String(body).replace(/\s/g, "");
    var re = new RegExp(EXTRACT_DEPENDENCIES_RE.source, "gi");
    var m;
    while ((m = re.exec(flat)) !== null) {
      var list = String(m[2] || "").split(",");
      for (var i = 0; i < list.length; i++) {
        var dep = list[i].replace(/^['"`]|['"`]$/g, "");
        if (/^@?[a-z0-9][a-z0-9._-]*$/i.test(dep) || /^(@?[a-z0-9][a-z0-9._-]*)@?.*$/i.test(dep)) {
          if (dep.indexOf(":") >= 0) {
            var name = dep.split(":")[0].replace(/['"`]/g, "");
            var ver = dep.split(":").slice(1).join(":").replace(/['"`]/g, "");
            if (/^@?[a-z0-9][a-z0-9._\-/]*$/i.test(name)) pushUnique(found, name + (ver ? "@" + ver : ""));
          }
        }
      }
      if (re.lastIndex === m.index) re.lastIndex++;
    }
  }
  var re2 = new RegExp(FROM_NODE_MODULES_RE.source, "gi");
  var m2;
  while ((m2 = re2.exec(body)) !== null) {
    pushUnique(found, m2[1] + " (from /node_modules/ path)");
    if (re2.lastIndex === m2.index) re2.lastIndex++;
  }
  if (found.length) {
    report("[JS Miner] Dependencies", "info",
      evidence(found, "The following dependencies were found in a static file.\n" +
        "Dependency-confusion verification against the npm registry is not available from the\n" +
        "extension sandbox (no outbound HTTP) — check the listed packages by hand or with Param Miner."));
  }
}

// ---- hooks -------------------------------------------------------------------------------------

function initialize(api) {
  api.scanCheck(function (request, response) {
    if (!response.hasResponse) return;
    var ext = extOf(request.url);
    var mime = String(response.mime || "").toLowerCase();
    var isJSJSON = ext === "js" || ext === "json" || mime.indexOf("javascript") >= 0 || mime.indexOf("json") >= 0;
    var isCSS = ext === "css" || mime.indexOf("css") >= 0;
    if (!isJSJSON && !isCSS) return;

    var body = String(response.body || "");
    var cut = body.length > MAX_BODY;
    if (cut) body = body.substring(0, MAX_BODY);

    function report(title, severity, detail) {
      if (cut) detail += "\n(scanned the first " + MAX_BODY + " of " + response.body.length + " characters)";
      api.issue(title, severity, detail);
    }

    if (isJSJSON) {
      scanEndpoints(body, report);
      scanCloudUrls(body, report);
      scanSubdomains(request, body, report);
      scanSecrets(body, report);
      scanInlineSourceMaps(body, report);
      scanDependencies(body, report, true);
    } else if (isCSS) {
      // upstream runs DependencyConfusion scan 2 on CSS files: node_modules paths only
      scanDependencies(body, report, false);
    }
    api.log("js-miner scanned " + (isJSJSON ? "js/json" : "css") + " " + request.url);
  });
}
