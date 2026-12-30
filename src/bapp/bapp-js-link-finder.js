//@id: bapp-js-link-finder
//@name: JS Link Finder
//@burp: JS Link Finder — InitRoot
//@author: InitRoot (Frans Hendrik Botes) · dkproxy port
//@version: 1.0.0
//@source: https://github.com/PortSwigger/js-link-finder (see manifest.tsv) — FransLinkfinder.py
//@license: see upstream
//@hooks: scanCheck
//@description: Passive scan of JavaScript responses: extracts the links (absolute URLs, relative paths, endpoint fragments, file names) with the LinkFinder regex and reports them on one issue.
//
// Port of FransLinkfinder.py: doPassiveScan (only ".js" URLs, not in the exclusion list
// ['jquery','google-analytics','gpt.js'], mime "script"), the LinkFinder verbose regex, the
// de-duplication and the single "Linkfinder Analysed JS files" issue (severity Information).
// The tab/log pane and the Export Log button are not reproduced — the evidence is the link list.

var EXCLUDE = ["jquery", "google-analytics", "gpt.js"];
var MAX_BODY = 300000;

// the Python verbose regex, folded to one line (whitespace/comments removed, \/ escaped for JS)
var LINK_RE = /(?:"|')((?:(?:(?:[a-zA-Z]{1,10}:\/\/|\/\/)[^"'\/]{1,}\.[a-zA-Z]{2,}[^"']{0,})|(?:(?:\/|\.\.\/|\.\/)[^"'><,;| *()(%$^\/\\\[\]][^"'><,;|()]{1,})|(?:[a-zA-Z0-9_\-/]{1,}\/[a-zA-Z0-9_\-/]{1,}\.(?:[a-zA-Z]{1,4}|action)(?:[\?|\/][^"|']{0,}|))|(?:[a-zA-Z0-9_\-]{1,}\.(?:php|asp|aspx|jsp|json|action|html|js|txt|xml)(?:\?[^"|']{0,}|))))(?:"|')/g;

function linksOf(body) {
  var out = [], seen = {}, m, guard = 0;
  var re = new RegExp(LINK_RE.source, "g");
  while ((m = re.exec(body)) !== null && guard++ < 5000) {
    var link = m[1];
    if (!link || seen[link]) { continue; }
    seen[link] = true;
    out.push(link);
  }
  return out;
}

function initialize(api) {
  api.scanCheck(function (request, response) {
    if (!response.hasResponse) return;
    var url = String(request.url || "");
    if (url.indexOf(".js") < 0) return;
    for (var i = 0; i < EXCLUDE.length; i++) {
      if (url.indexOf(EXCLUDE[i]) >= 0) {
        api.log("js-link-finder excluded " + url);
        return;
      }
    }
    var mime = String(response.mime || "").toLowerCase();
    if (mime.indexOf("script") < 0 && mime.indexOf("javascript") < 0) return;
    var body = String(response.body || "");
    if (body.length > MAX_BODY) body = body.substring(0, MAX_BODY);
    var links = linksOf(body);
    if (!links.length) return;
    var ev = "Burp Scanner has analysed the following JS file for links: " + url + "\n\n";
    for (var k = 0; k < links.length && k < 60; k++) ev += "- " + links[k] + "\n";
    if (links.length > 60) ev += "- … " + (links.length - 60) + " more\n";
    if (ev.length > 1800) ev = ev.substring(0, 1800) + "…";
    api.issue("Linkfinder Analysed JS files", "info", ev);
  });
}
