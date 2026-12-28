//@id: bapp-highlighter-extractor
//@name: Highlighter And Extractor
//@burp: Highlighter And Extractor — gh0stkey
//@author: gh0stkey · dkproxy port
//@version: 1.0.0
//@source: https://github.com/PortSwigger/highlighter-and-extractor 17269eb — sources/src/main/resources/rules/Rules.yml (39 rules)
//@license: see upstream
//@hooks: scanCheck
//@description: The HaE rule pack (39 fingerprint / maybe-vulnerability / basic-information / sensitive-information rules) reported as passive-scan issues, with each rule's scope honoured (request line, request, response header, response body, …).
//
// Port of component/rule/Rules.java + RuleProcessor. HaE paints coloured highlights into Burp's
// message editor; dkproxy's Extender API has no highlighter, so a rule hit becomes an issue whose
// evidence names the rule group, the rule and the matched text ("sensitive" rules are marked).
//
// Documented gaps: the interactive Databoard (message table, dedup, scope filter) and the per-rule
// colour/format templates are not reproduced; a rule whose f_regex has no match is silent.

var RULES = [{"group":"Fingerprint","name":"Shiro","loaded":true,"rx":"(=deleteMe|rememberMe=)","s_regex":"","scope":"any header","sensitive":true,"ci":false},{"group":"Fingerprint","name":"JSON Web Token","loaded":true,"rx":"(eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9._-]{10,}|eyJ[A-Za-z0-9_\\/+-]{10,}\\.[A-Za-z0-9._\\/+-]{10,})","s_regex":"","scope":"any","sensitive":true,"ci":false},{"group":"Fingerprint","name":"Swagger UI","loaded":true,"rx":"((swagger-ui.html)|(\\\"swagger\\\":)|(Swagger UI)|(swaggerUi)|(swaggerVersion))","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Fingerprint","name":"Ueditor","loaded":true,"rx":"(ueditor\\.(config|all)\\.js)","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Fingerprint","name":"Druid","loaded":true,"rx":"(Druid Stat Index)","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Fingerprint","name":"PDF.js Viewer","loaded":true,"rx":"(pdf.worker)","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Fingerprint","name":"Vite DevMode","loaded":true,"rx":"(/\\@vite/client)","s_regex":"","scope":"response body","sensitive":true,"ci":false},{"group":"Maybe Vulnerability","name":"Java Deserialization","loaded":true,"rx":"(javax\\.faces\\.ViewState)","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Maybe Vulnerability","name":"Debug Logic Parameters","loaded":true,"rx":"((access=)|(adm=)|(admin=)|(alter=)|(cfg=)|(clone=)|(config=)|(create=)|(dbg=)|(debug=)|(delete=)|(disable=)|(edit=)|(enable=)|(exec=)|(execute=)|(grant=)|(load=)|(make=)|(modify=)|(rename=)|(reset=)|(root=)|(shell=)|(test=)|(toggl=))","s_regex":"","scope":"request","sensitive":false,"ci":false},{"group":"Maybe Vulnerability","name":"URL As A Value","loaded":true,"rx":"(=(https?)(://|%3a%2f%2f))","s_regex":"","scope":"any","sensitive":false,"ci":false},{"group":"Maybe Vulnerability","name":"Upload Form","loaded":true,"rx":"(type\\=\\\"file\\\")","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Maybe Vulnerability","name":"DoS Paramters","loaded":true,"rx":"((size=)|(page=)|(num=)|(limit=)|(start=)|(end=)|(count=))","s_regex":"","scope":"request","sensitive":false,"ci":false},{"group":"Maybe Vulnerability","name":"Passwd File","loaded":true,"rx":"(/root:/bin/bash)","s_regex":"","scope":"response body","sensitive":true,"ci":false},{"group":"Maybe Vulnerability","name":"Win.ini File","loaded":true,"rx":"(for 16-bit app)","s_regex":"","scope":"response body","sensitive":true,"ci":false},{"group":"Basic Information","name":"Email","loaded":true,"rx":"(\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Z|a-z]{2,5}\\b)","s_regex":"^((?!.*\\.(jpg|jpeg|png|gif|bmp|webp|svg|tiff|ico?)$).*@.*\\..*)$","scope":"response","sensitive":false,"ci":false},{"group":"Basic Information","name":"Chinese IDCard","loaded":true,"rx":"[^0-9]((\\d{8}(0\\d|10|11|12)([0-2]\\d|30|31)\\d{3}$)|(\\d{6}(18|19|20)\\d{2}(0[1-9]|10|11|12)([0-2]\\d|30|31)\\d{3}(\\d|X|x)))[^0-9]","s_regex":"","scope":"response body","sensitive":true,"ci":false},{"group":"Basic Information","name":"Chinese Mobile Number","loaded":true,"rx":"[^\\w]((?:(?:\\+|0{0,2})86)?1(?:(?:3[\\d])|(?:4[5-79])|(?:5[0-35-9])|(?:6[5-7])|(?:7[0-8])|(?:8[\\d])|(?:9[189]))\\d{8})[^\\w]","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Basic Information","name":"Internal IP Address","loaded":true,"rx":"[^0-9]((127\\.0\\.0\\.1)|(10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3})|(172\\.((1[6-9])|(2\\d)|(3[01]))\\.\\d{1,3}\\.\\d{1,3})|(192\\.168\\.\\d{1,3}\\.\\d{1,3}))","s_regex":"","scope":"response","sensitive":true,"ci":false},{"group":"Basic Information","name":"MAC Address","loaded":true,"rx":"(^([a-fA-F0-9]{2}(:[a-fA-F0-9]{2}){5})|[^a-zA-Z0-9]([a-fA-F0-9]{2}(:[a-fA-F0-9]{2}){5}))","s_regex":"","scope":"response","sensitive":true,"ci":false},{"group":"Sensitive Information","name":"Cloud Key","loaded":true,"rx":"(((access)(|-|_)(key)(|-|_)(id|secret))|(LTAI[a-z0-9]{12,20}))","s_regex":"","scope":"any","sensitive":false,"ci":false},{"group":"Sensitive Information","name":"Windows File/Dir Path","loaded":true,"rx":"[^\\w]([a-zA-Z]:\\\\\\\\?(?:[^<>:/\\\\|?*]+\\\\\\\\?)*)([^<>:/\\\\|?*]+(?:\\.[^<>:/\\\\|?*]+)?)","s_regex":"","scope":"response","sensitive":true,"ci":false},{"group":"Sensitive Information","name":"WeCom Key","loaded":true,"rx":"((corp)(id|secret))","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Sensitive Information","name":"JDBC Connection","loaded":true,"rx":"(jdbc:[a-z:]+://[a-z0-9\\.\\-_:;=/@?,&]+)","s_regex":"","scope":"any","sensitive":false,"ci":false},{"group":"Sensitive Information","name":"Authorization Header","loaded":true,"rx":"((basic [a-z0-9=:_\\+\\/-]{5,100})|(bearer [a-z0-9_.=:_\\+\\/-]{5,100}))","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Sensitive Information","name":"Userinfo In Link","loaded":true,"rx":"(?:\"|'|\\`)(((?:[a-zA-Z]{1,10}://|//)[^\"'/]{1,}\\.[a-zA-Z]{2,}[^\"']{0,})|((?:/|\\.\\./|\\./)[^\"'><,;|*()(%%$^/\\\\\\[\\]][^\"'><,;|()]{1,})|([a-zA-Z0-9_\\-/]{1,}/[a-zA-Z0-9_\\-/]{1,}\\.(?:[a-zA-Z]{1,4}|action)(?:[\\?|#][^\"|']{0,}|))|([a-zA-Z0-9_\\-/]{1,}/[a-zA-Z0-9_\\-/]{3,}(?:[\\?|#][^\"|']{0,}|))|([a-zA-Z0-9_\\-]{1,}\\.(?:\\w)(?:[\\?|#][^\"|']{0,}|)))(?:\"|'|\\`)","s_regex":"((([p](ass|wd|asswd|assword))|(([u](ser|name|sername))|(account)|((((create|update)((d|r)|(by|on|at)))|(creator)))))=[\\.\\w]{1,32})","scope":"response body","sensitive":false,"ci":false},{"group":"Sensitive Information","name":"User Identity","loaded":true,"rx":"(\\b(?:(localStorage|sessionStorage)\\.(setItem|getItem)|setCookie|Cookies\\.set)\\s*\\(\\s*['\"](.+?)['\"].*?)","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Other","name":"Linkfinder","loaded":true,"rx":"(?:\"|'|\\`)(((?:[a-zA-Z]{1,10}://|//)[^\"'/]{1,}\\.[a-zA-Z]{2,}[^\"']{0,})|((?:/|\\.\\./|\\./)[^\"'><,;|*()(%%$^/\\\\\\[\\]][^\"'><,;|()]{1,})|([a-zA-Z0-9_\\-/]{1,}/[a-zA-Z0-9_\\-/]{1,}\\.(?:[a-zA-Z]{1,4}|action)(?:[\\?|#][^\"|']{0,}|))|([a-zA-Z0-9_\\-/]{1,}/[a-zA-Z0-9_\\-/]{3,}(?:[\\?|#][^\"|']{0,}|))|([a-zA-Z0-9_\\-]{1,}\\.(?:\\w)(?:[\\?|#][^\"|']{0,}|)))(?:\"|'|\\`)","s_regex":"","scope":"response body","sensitive":true,"ci":false},{"group":"Other","name":"Source Map","loaded":true,"rx":"(\\.js\\.map)","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Other","name":"Create Script","loaded":true,"rx":"(\\{[^{}]*\\}\\s*\\[[^\\s]*\\]\\s*\\+\\s*\"[^\\s]*\\.js\")","s_regex":"\"?([\\w].*?)\"?:\"(.*?)\"","scope":"response body","sensitive":false,"ci":false},{"group":"Other","name":"URL Schemes","loaded":true,"rx":"(\\b(?![\\w]{0,10}?https?://)(([A-Za-z0-9-\\.]{1,20})://([-\\w+&@#/%?=~_|!:,.;]*[-\\w+&@#/%=~_|])?))","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Other","name":"Router Push","loaded":true,"rx":"(\\$router\\.push)","s_regex":"","scope":"response body","sensitive":false,"ci":false},{"group":"Other","name":"All URL","loaded":true,"rx":"(https?://[-A-Za-z0-9+&@#/%?=~_|!:,.;\\u4E00-\\u9FFF]+[-A-Za-z0-9+&@#/%=~_|])","s_regex":"","scope":"response body","sensitive":true,"ci":false},{"group":"Other","name":"Request URI","loaded":false,"rx":" ((?!.*\\.js(\\?.*)?$)(.*?[^.js$])) ","s_regex":"","scope":"request line","sensitive":false,"ci":false},{"group":"Other","name":"302 Location","loaded":true,"rx":"Location: ([^\\r\\n]*)","s_regex":"","scope":"response header","sensitive":false,"ci":false},{"group":"Other","name":"OSKeys","loaded":true,"rx":"<Key>(.*?)</Key>","s_regex":"","scope":"response body","sensitive":true,"ci":false}];

var MAX_SECTION = 300000;

function headersToText(h) {
  var out = "";
  if (!h) return out;
  var keys = Object.keys(h);
  for (var i = 0; i < keys.length; i++) out += keys[i] + ": " + h[keys[i]] + "\n";
  return out;
}

// scope -> the text HaE runs the rule against
function scopeText(request, response, scope) {
  scope = String(scope || "any").toLowerCase();
  if (scope === "request line") return request.method + " " + request.path;
  if (scope === "request") return request.method + " " + request.path + "\n" + headersToText(request.headers) + "\n" + (request.body || "");
  if (scope === "request header") return headersToText(request.headers);
  if (scope === "request body") return String(request.body || "");
  if (scope === "response header") return headersToText(response.headers);
  if (scope === "response body" || scope === "response") return String(response.body || "");
  if (scope === "any header") return headersToText(request.headers) + headersToText(response.headers);
  // "any": request line + headers/body + response headers/body
  return request.method + " " + request.path + "\n" + headersToText(request.headers) + "\n" +
    String(request.body || "") + "\n" + headersToText(response.headers) + "\n" + String(response.body || "");
}

function initialize(api) {
  api.scanCheck(function (request, response) {
    var cache = {};
    for (var i = 0; i < RULES.length; i++) {
      var r = RULES[i];
      if (r.loaded === false) continue;
      var re = null;
      try { re = new RegExp(r.rx, r.ci ? "i" : ""); } catch (e) { continue; }
      var text = cache[r.scope];
      if (text === undefined) {
        text = scopeText(request, response, r.scope);
        if (text.length > MAX_SECTION) text = text.substring(0, MAX_SECTION);
        cache[r.scope] = text;
      }
      if (!text) continue;
      var m = re.exec(text);
      if (!m) continue;
      var val = String(m[0]);
      if (r.s_regex) {
        var sre = null;
        try { sre = new RegExp(r.s_regex); } catch (e) { sre = null; }
        if (sre) {
          var sm = sre.exec(text);
          if (sm) val = sm[0];
        }
      }
      val = val.replace(/\s+/g, " ").substring(0, 200);
      api.issue("HaE " + r.group + ": " + r.name, r.sensitive ? "low" : "info",
        r.name + " (" + r.group + ", scope " + r.scope + (r.sensitive ? ", sensitive" : "") + ")\n" +
        "Matched: " + val);
    }
  });
}
