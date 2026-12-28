package main

// R79 P65 — Java extension importer tests: a .java source scan, a hand-built JVM class file
// (constant pool, interfaces, methods, SourceFile), a jar with two classes, and the App import that
// saves the generated JavaScript extension, enables it and proves its hooks registered.

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"strings"
	"testing"
)

const javaExtSampleSource = `package com.example;

import burp.*;
import java.util.List;

// a Burp extension with every common callback
public class MyExt implements IBurpExtender, IHttpListener, ITab, IScannerCheck {
    private IExtensionHelpers helpers;

    @Override
    public void registerExtenderCallbacks(IBurpExtenderCallbacks callbacks) {
        helpers = callbacks.getHelpers();
        callbacks.registerHttpListener(this);
        callbacks.addSuiteTab(this);
        callbacks.registerScannerCheck(this);
    }

    @Override
    public void processHttpMessage(int toolFlag, boolean messageIsRequest, IHttpRequestResponse messageInfo) {
        if (messageIsRequest) { /* request half */ } else { /* response half */ }
    }

    @Override
    public String getTabCaption() {
        return "My Ext";
    }

    @Override
    public List<IScanIssue> doPassiveScan(byte[] baseRequest) {
        return null;
    }

    @Override
    public List<IScanIssue> doActiveScan(byte[] baseRequest, IScannerInsertionPoint insertionPoint) {
        return null;
    }

    @Override
    public List<IScanIssue> consolidateDuplicateIssues(IScanIssue existingIssue, IScanIssue newIssue) {
        return null;
    }

    @Override
    public void extensionUnloaded() {
    }
}
`

// buildTestClassFile writes a minimal but valid JVM class file (JVMS 4.1) with the given names.
func buildTestClassFile(t *testing.T, className, superName string, interfaces, methods, strConsts []string, sourceFile string) []byte {
	t.Helper()
	var cp bytes.Buffer
	slot := 0
	u2 := func(v uint16) { _ = binary.Write(&cp, binary.BigEndian, v) }
	addUtf8 := func(s string) int {
		slot++
		cp.WriteByte(1)
		u2(uint16(len(s)))
		cp.WriteString(s)
		return slot
	}
	addClass := func(name string) int {
		idx := addUtf8(name)
		slot++
		cp.WriteByte(7)
		u2(uint16(idx))
		return slot
	}
	addString := func(s string) int {
		idx := addUtf8(s)
		slot++
		cp.WriteByte(8)
		u2(uint16(idx))
		return slot
	}
	thisIdx := addClass(className)
	superIdx := addClass(superName)
	ifaceIdx := []int{}
	for _, in := range interfaces {
		ifaceIdx = append(ifaceIdx, addClass(in))
	}
	// methods: each gets a NameAndType and a Methodref so the pool has the shapes a real file has
	methodNameIdx := []int{}
	for _, m := range methods {
		n := addUtf8(m)
		methodNameIdx = append(methodNameIdx, n)
		d := addUtf8("(Lburp/IBurpExtenderCallbacks;)V")
		slot++
		cp.WriteByte(12) // NameAndType
		u2(uint16(n))
		u2(uint16(d))
		slot++
		cp.WriteByte(10) // Methodref
		u2(uint16(thisIdx))
		u2(uint16(slot - 1))
	}
	for _, s := range strConsts {
		addString(s)
	}
	srcIdx := 0
	if sourceFile != "" {
		srcIdx = addUtf8(sourceFile)
	}
	sfName := addUtf8("SourceFile")

	var out bytes.Buffer
	out.Write([]byte{0xCA, 0xFE, 0xBA, 0xBE})
	w2 := func(v uint16) { _ = binary.Write(&out, binary.BigEndian, v) }
	w4 := func(v uint32) { _ = binary.Write(&out, binary.BigEndian, v) }
	w2(0) // minor
	w2(61)
	w2(uint16(slot + 1)) // cp_count
	out.Write(cp.Bytes())
	w2(0x0021) // ACC_PUBLIC | ACC_SUPER
	w2(uint16(thisIdx))
	w2(uint16(superIdx))
	w2(uint16(len(ifaceIdx)))
	for _, i := range ifaceIdx {
		w2(uint16(i))
	}
	w2(0) // fields_count
	w2(uint16(len(methods)))
	for mi, m := range methods {
		nameIdx := methodNameIdx[mi]
		_ = m
		w2(0x0001)
		w2(uint16(nameIdx))
		w2(uint16(nameIdx)) // descriptor index is irrelevant to the parser
		w2(0)               // attributes
	}
	// class attributes: SourceFile
	if srcIdx != 0 {
		w2(1)
		w2(uint16(sfName))
		w4(2)
		w2(uint16(srcIdx))
	} else {
		w2(0)
	}
	return out.Bytes()
}

func TestJavaExtSourceParsing(t *testing.T) {
	rep := javaExtBuildReport("MyExt.java", []byte(javaExtSampleSource))
	if rep.Error != "" {
		t.Fatalf("report error: %s", rep.Error)
	}
	if rep.Format != "java" {
		t.Fatalf("format = %s, want java", rep.Format)
	}
	if len(rep.Classes) == 0 || rep.Classes[0].Name != "MyExt" {
		t.Fatalf("class not found: %+v", rep.Classes)
	}
	got := map[string]bool{}
	for _, i := range rep.Interfaces {
		got[i.Name] = true
	}
	for _, want := range []string{"IBurpExtender", "IHttpListener", "ITab", "IScannerCheck"} {
		if !got[want] {
			t.Errorf("interface %s missing: %+v", want, rep.Interfaces)
		}
	}
	hooks := strings.Join(rep.Hooks, ",")
	for _, want := range []string{"initialize", "onRequest", "onResponse", "scanCheck", "uiTab"} {
		if !strings.Contains(hooks, want) {
			t.Errorf("hook %s missing from %q", want, hooks)
		}
	}
	// doActiveScan / consolidateDuplicateIssues / extensionUnloaded cannot map
	un := strings.Join(rep.Unmapped, ",")
	for _, want := range []string{"doActiveScan", "extensionUnloaded"} {
		if !strings.Contains(un, want) {
			t.Errorf("unmapped method %s missing from %q", want, un)
		}
	}
	if rep.TabCaption != "My Ext" || rep.CaptionFrom != "getTabCaption string constant" {
		t.Fatalf("tab caption = %q (%s), want \"My Ext\" from getTabCaption", rep.TabCaption, rep.CaptionFrom)
	}
	if !strings.HasPrefix(rep.ExtID, "java-") || rep.ExtName == "" {
		t.Fatalf("extension identity wrong: %q / %q", rep.ExtID, rep.ExtName)
	}
	// the generated extension must be syntactically a dkproxy extension with the mapped hooks
	for _, want := range []string{
		"//@id: " + rep.ExtID, "//@name: " + rep.ExtName, "//@hooks: initialize, onRequest, onResponse, scanCheck, uiTab",
		"function initialize(api)", "api.log(", "api.onRequest(function (request)",
		"api.onResponse(function (request, response)", "api.scanCheck(function (request, response)",
		`api.uiTab("My Ext", function ()`, "MyExt.java",
		"Not mapped (no equivalent in the dkproxy Extender API): doActiveScan",
	} {
		if !strings.Contains(rep.Generated, want) {
			t.Errorf("generated extension is missing %q\n%s", want, rep.Generated)
		}
	}
	// the parsed extension must actually load in the goja runtime
	store := testStore(t)
	rt := NewExtRuntime(store)
	saveTestScript(t, store, rep.ExtName, rep.Generated, true)
	rt.Reload()
	loaded := rt.Loaded()
	if len(loaded) != 1 || loaded[0].LoadError != "" {
		t.Fatalf("generated extension did not load cleanly: %+v", loaded)
	}
	regHooks := strings.Join(loaded[0].Hooks, ",")
	for _, want := range []string{"onRequest", "onResponse", "scanCheck", "uiTab"} {
		if !strings.Contains(regHooks, want) {
			t.Errorf("hook %s not registered by the generated extension: %q", want, regHooks)
		}
	}
	tabs := rt.Tabs()
	if len(tabs) != 1 || tabs[0].Title != "My Ext" {
		t.Fatalf("uiTab from the generated extension missing: %+v", tabs)
	}
	if !strings.Contains(tabs[0].HTML, "My Ext") {
		t.Fatalf("uiTab HTML wrong: %q", tabs[0].HTML)
	}
	// the pass-through onRequest must not rewrite the flow: OnRequest returns the number of flows the
	// extensions changed, so a null return leaves the flow untouched (the call itself is counted)
	flow := Flow{ID: 7, Method: "GET", Path: "/hello", Host: "example.test"}
	if n := rt.OnRequest(&flow); n != 0 {
		t.Fatalf("the pass-through onRequest rewrote the flow (changed=%d)", n)
	}
	if calls := rt.Loaded()[0].Calls["onRequest"]; calls != 1 {
		t.Fatalf("onRequest hook was not called: %+v", rt.Loaded()[0].Calls)
	}
	if flow.Path != "/hello" || flow.Method != "GET" {
		t.Fatalf("the pass-through onRequest modified the flow: %+v", flow)
	}
}

func TestJavaExtReportIsPureJavaSource(t *testing.T) {
	k := javaExtKind("x", []byte(javaExtSampleSource))
	if k != "java" {
		t.Fatalf("kind = %s", k)
	}
	rep := javaExtBuildReport("broken.java", []byte("this is not java at all"))
	if rep.Error == "" {
		t.Fatalf("garbage source should report an error: %+v", rep)
	}
	rep = javaExtBuildReport("x.class", []byte{0xCA, 0xFE, 0xBA, 0xBE, 0, 0})
	if rep.Error == "" {
		t.Fatalf("a truncated class file should report an error: %+v", rep)
	}
}

func TestJavaExtClassFileParsing(t *testing.T) {
	raw := buildTestClassFile(t, "com/example/TestExt", "java/lang/Object",
		[]string{"burp/IBurpExtender", "burp/ITab"},
		[]string{"<init>", "registerExtenderCallbacks", "getTabCaption"},
		[]string{"Test Ext"}, "TestExt.java")
	c, err := parseJavaClassFile(raw)
	if err != nil {
		t.Fatalf("class parse: %v", err)
	}
	if c.Name != "com.example.TestExt" {
		t.Fatalf("class name = %q", c.Name)
	}
	if c.Super != "java.lang.Object" {
		t.Fatalf("super = %q", c.Super)
	}
	iface := strings.Join(c.Interfaces, ",")
	if iface != "burp.IBurpExtender,burp.ITab" {
		t.Fatalf("interfaces = %q", iface)
	}
	names := []string{}
	for _, m := range c.Methods {
		names = append(names, m.Name)
	}
	joined := strings.Join(names, ",")
	for _, want := range []string{"registerExtenderCallbacks", "getTabCaption"} {
		if !strings.Contains(joined, want) {
			t.Errorf("method %s missing: %q", want, joined)
		}
	}
	if len(c.Strings) == 0 || c.Strings[0] != "Test Ext" {
		t.Fatalf("string constants = %v", c.Strings)
	}
	if c.SourceFile != "TestExt.java" {
		t.Fatalf("source file = %q", c.SourceFile)
	}
	// and the whole report from that class file
	rep := javaExtBuildReport("TestExt.class", raw)
	if rep.Error != "" {
		t.Fatalf("report: %s", rep.Error)
	}
	if rep.Format != "class" {
		t.Fatalf("format = %s", rep.Format)
	}
	hooks := strings.Join(rep.Hooks, ",")
	if !strings.Contains(hooks, "initialize") || !strings.Contains(hooks, "uiTab") {
		t.Fatalf("hooks = %q", hooks)
	}
	if rep.TabCaption != "Test Ext" {
		t.Fatalf("caption = %q", rep.TabCaption)
	}
}

func TestJavaExtJarParsing(t *testing.T) {
	main := buildTestClassFile(t, "com/example/JarExt", "java/lang/Object",
		[]string{"burp/IBurpExtender", "burp/ITab"},
		[]string{"registerExtenderCallbacks", "getTabCaption"}, []string{"Jar Tab"}, "JarExt.java")
	inner := buildTestClassFile(t, "com/example/JarExt$Listener", "java/lang/Object",
		[]string{"burp/IHttpListener"}, []string{"processHttpMessage"}, nil, "")
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	add := func(name string, data []byte) {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = w.Write(data)
	}
	add("com/example/JarExt.class", main)
	add("com/example/JarExt$Listener.class", inner)
	add("META-INF/MANIFEST.MF", []byte("Manifest-Version: 1.0\n"))
	add("resources/readme.txt", []byte("not a class"))
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	rep := javaExtBuildReport("jarext.jar", buf.Bytes())
	if rep.Error != "" {
		t.Fatalf("jar report: %s", rep.Error)
	}
	if rep.Format != "jar" {
		t.Fatalf("format = %s", rep.Format)
	}
	if len(rep.Classes) != 2 {
		t.Fatalf("classes = %d (%+v)", len(rep.Classes), rep.Classes)
	}
	// the inner class implements IHttpListener: the hooks must include the http pair
	hooks := strings.Join(rep.Hooks, ",")
	for _, want := range []string{"initialize", "onRequest", "onResponse", "uiTab"} {
		if !strings.Contains(hooks, want) {
			t.Errorf("hook %s missing from %q", want, hooks)
		}
	}
	if rep.TabCaption != "Jar Tab" {
		t.Fatalf("caption = %q", rep.TabCaption)
	}
	// a jar that is not a zip is rejected cleanly
	bad := javaExtBuildReport("x.jar", []byte("PK\x03\x04garbage"))
	if bad.Error == "" {
		t.Fatalf("a corrupt jar should report an error: %+v", bad)
	}
}

func TestJavaExtImportInstallsAndRuns(t *testing.T) {
	a := agentTestApp(t)
	a.ext = NewExtRuntime(a.store)
	b64 := base64.StdEncoding.EncodeToString([]byte(javaExtSampleSource))

	// inspect saves nothing
	rep := a.JavaExtInspect("MyExt.java", b64)
	if rep.Error != "" {
		t.Fatalf("inspect: %s", rep.Error)
	}
	if items, _ := a.store.ListExtensions(); len(items) != 0 {
		t.Fatalf("inspect must not save anything, found %d items", len(items))
	}

	// import: saves + enables + reloads
	res := a.JavaExtImport("MyExt.java", b64)
	if res.Error != "" || !res.Saved || res.ItemID == 0 {
		t.Fatalf("import failed: %+v", res)
	}
	items, _ := a.store.ListExtensions()
	found := false
	for _, it := range items {
		if it.ID == res.ItemID {
			found = true
			if !it.Enabled {
				t.Fatalf("imported extension is not enabled: %+v", it)
			}
			if it.Kind != "script" || it.Language != "javascript" {
				t.Fatalf("imported item kind/language wrong: %+v", it)
			}
			if it.Body != res.Report.Generated {
				t.Fatalf("stored body differs from the generated extension")
			}
			if !strings.Contains(it.Description, "MyExt.java") {
				t.Fatalf("description should name the source file: %q", it.Description)
			}
		}
	}
	if !found {
		t.Fatalf("imported item %d not in the library", res.ItemID)
	}
	// the runtime loaded it: the hooks registered and the uiTab renders
	st := a.ExtensionsSnapshot("")
	if len(st.Loaded) == 0 {
		t.Fatalf("imported extension did not load: %+v", st)
	}
	withHooks := false
	for _, ex := range st.Loaded {
		if strings.Contains(strings.Join(ex.Hooks, ","), "uiTab") {
			withHooks = true
		}
	}
	if !withHooks {
		t.Fatalf("loaded extension does not register a uiTab: %+v", st.Loaded)
	}
	if len(st.Tabs) != 1 || st.Tabs[0].Title != "My Ext" {
		t.Fatalf("uiTab missing from the state: %+v", st.Tabs)
	}
	// the APIs page lists it under "Extension tabs (uiTab hooks)"
	if tabs := a.ExtensionTabs(); len(tabs) != 1 {
		t.Fatalf("App.ExtensionTabs() = %d, want 1", len(tabs))
	}
	// a corrupt payload is reported, never crashes
	if bad := a.JavaExtImport("x.java", "!!!not base64!!!"); bad.Error == "" {
		t.Fatalf("a non-base64 payload should be an error: %+v", bad)
	}
	if bad := a.JavaExtInspect("empty.java", ""); bad.Error == "" {
		t.Fatalf("an empty payload should be an error: %+v", bad)
	}
}

const javaExtMontoyaSource = `package com.example;

import burp.api.montoya.BurpExtension;
import burp.api.montoya.MontoyaApi;
import burp.api.montoya.http.handler.HttpHandler;
import burp.api.montoya.http.handler.HttpRequestToBeSent;
import burp.api.montoya.http.handler.HttpResponseReceived;
import burp.api.montoya.http.handler.RequestToBeSentAction;
import burp.api.montoya.http.handler.ResponseReceivedAction;
import burp.api.montoya.ui.contextmenu.ContextMenuEvent;
import burp.api.montoya.ui.contextmenu.ContextMenuItemsProvider;
import java.util.List;

// a Montoya-API extension: it implements BurpExtension and registers an HttpHandler + a context menu
public class MontExt implements BurpExtension {
    private MontoyaApi api;

    @Override
    public void initialize(MontoyaApi api) {
        this.api = api;
        api.http().registerHttpHandler(new Handler());
        api.userInterface().registerContextMenuItemsProvider(new Menu());
    }

    static class Handler implements HttpHandler {
        @Override
        public RequestToBeSentAction handleHttpRequestToBeSent(HttpRequestToBeSent request) {
            return RequestToBeSentAction.continueWith(request);
        }

        @Override
        public ResponseReceivedAction handleHttpResponseReceived(HttpResponseReceived response) {
            return ResponseReceivedAction.continueWith(response);
        }
    }

    static class Menu implements ContextMenuItemsProvider {
        @Override
        public List<Object> provideMenuItems(ContextMenuEvent event) {
            return null;
        }
    }
}
`

func TestJavaExtMontoyaSourceParsing(t *testing.T) {
	rep := javaExtBuildReport("MontExt.java", []byte(javaExtMontoyaSource))
	if rep.Error != "" {
		t.Fatalf("report error: %s", rep.Error)
	}
	got := map[string]burpInterfaceInfo{}
	for _, i := range rep.Interfaces {
		got[i.Name] = i
	}
	for _, want := range []string{"BurpExtension", "HttpHandler", "ContextMenuItemsProvider"} {
		if _, ok := got[want]; !ok {
			t.Errorf("Montoya interface %s missing: %+v", want, rep.Interfaces)
		}
	}
	if got["BurpExtension"].Package != "burp.api.montoya" {
		t.Errorf("BurpExtension package = %q", got["BurpExtension"].Package)
	}
	if got["HttpHandler"].Package != "burp.api.montoya.http.handler" {
		t.Errorf("HttpHandler package = %q", got["HttpHandler"].Package)
	}
	if got["BurpExtension"].Support != "full" || got["HttpHandler"].Support != "full" {
		t.Errorf("support wrong: %+v", rep.Interfaces)
	}
	hooks := strings.Join(rep.Hooks, ",")
	for _, want := range []string{"initialize", "onRequest", "onResponse", "contextMenu"} {
		if !strings.Contains(hooks, want) {
			t.Errorf("hook %s missing from %q", want, hooks)
		}
	}
	if strings.Contains(hooks, "uiTab") {
		t.Errorf("a Montoya extension has no ITab — uiTab must not be claimed: %q", hooks)
	}
	// the Montoya callback names map, the legacy ones do not have to appear
	meth := map[string]JavaExtMethodView{}
	for _, m := range rep.Methods {
		meth[m.Name] = m
	}
	for name, wantHook := range map[string]string{
		"initialize": "initialize", "handleHttpRequestToBeSent": "onRequest",
		"handleHttpResponseReceived": "onResponse", "provideMenuItems": "contextMenu",
	} {
		if meth[name].Hook != wantHook || meth[name].Support == "none" {
			t.Errorf("method %s mapped to %q/%s, want %q", name, meth[name].Hook, meth[name].Support, wantHook)
		}
	}
	// methods are attributed to the class that declares them (inner classes keep their own)
	for _, c := range rep.Classes {
		if c.Name == "Handler" {
			joined := strings.Join(c.Methods, ",")
			if !strings.Contains(joined, "handleHttpRequestToBeSent") {
				t.Errorf("Handler methods = %v", c.Methods)
			}
			if strings.Contains(joined, "provideMenuItems") || strings.Contains(joined, "initialize") {
				t.Errorf("methods leaked into Handler: %v", c.Methods)
			}
		}
	}
	for _, want := range []string{
		"//@hooks: initialize, onRequest, onResponse, contextMenu",
		"burp.api.montoya.http.handler.HttpHandler.handleHttpRequestToBeSent / handleHttpResponseReceived",
		"// Java: Handler",
		"api.onRequest(function (request)",
		"api.onResponse(function (request, response)",
		"api.contextMenu(",
	} {
		if !strings.Contains(rep.Generated, want) {
			t.Errorf("generated extension is missing %q\n%s", want, rep.Generated)
		}
	}
	if strings.Contains(rep.Generated, "api.uiTab(") {
		t.Errorf("generated extension registers a uiTab for a Montoya extension\n%s", rep.Generated)
	}
	// and it loads in the goja runtime with those hooks
	store := testStore(t)
	rt := NewExtRuntime(store)
	saveTestScript(t, store, rep.ExtName, rep.Generated, true)
	rt.Reload()
	loaded := rt.Loaded()
	if len(loaded) != 1 || loaded[0].LoadError != "" {
		t.Fatalf("Montoya-generated extension did not load cleanly: %+v", loaded)
	}
	regHooks := strings.Join(loaded[0].Hooks, ",")
	for _, want := range []string{"onRequest", "onResponse", "contextMenu"} {
		if !strings.Contains(regHooks, want) {
			t.Errorf("hook %s not registered: %q", want, regHooks)
		}
	}
}

func TestJavaExtForeignHttpHandlerNotMapped(t *testing.T) {
	// com.sun.net.httpserver.HttpHandler is NOT the Montoya interface: the import line resolves the
	// simple name to its package, so the catalogue must not claim a mapping.
	src := `package com.example;
import com.sun.net.httpserver.HttpHandler;
public class Server implements HttpHandler {
    public void handle(Object exchange) { }
}
`
	rep := javaExtBuildReport("Server.java", []byte(src))
	if rep.Error != "" {
		t.Fatalf("report error: %s", rep.Error)
	}
	for _, i := range rep.Interfaces {
		if i.Name == "HttpHandler" {
			t.Fatalf("com.sun.net.httpserver.HttpHandler was mapped to the Montoya interface: %+v", i)
		}
	}
	if len(rep.Interfaces) != 0 {
		t.Fatalf("no Burp interface is implemented, got %+v", rep.Interfaces)
	}
	if !strings.Contains(strings.Join(rep.Unmapped, ","), "HttpHandler") {
		t.Errorf("the foreign HttpHandler should be listed as unmapped: %v", rep.Unmapped)
	}
}

func TestJavaExtMontoyaClassFileAndJar(t *testing.T) {
	// a .class / .jar records package-qualified names: only the burp.api.montoya ones may match.
	ext := buildTestClassFile(t, "com/example/MontJar", "java/lang/Object",
		[]string{"burp/api/montoya/BurpExtension", "burp/api/montoya/ui/contextmenu/ContextMenuItemsProvider"},
		[]string{"initialize", "provideMenuItems"}, []string{"Mont Tab"}, "MontJar.java")
	foreign := buildTestClassFile(t, "com/example/Server", "java/lang/Object",
		[]string{"com/sun/net/httpserver/HttpHandler"}, []string{"handle"}, nil, "")
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, data := range map[string][]byte{
		"com/example/MontJar.class": ext,
		"com/example/Server.class":  foreign,
	} {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = w.Write(data)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	rep := javaExtBuildReport("mont.jar", buf.Bytes())
	if rep.Error != "" {
		t.Fatalf("jar report: %s", rep.Error)
	}
	names := []string{}
	for _, i := range rep.Interfaces {
		names = append(names, i.Package+"."+i.Name)
	}
	joined := strings.Join(names, ",")
	if !strings.Contains(joined, "burp.api.montoya.BurpExtension") || !strings.Contains(joined, "burp.api.montoya.ui.contextmenu.ContextMenuItemsProvider") {
		t.Fatalf("Montoya interfaces not resolved from the jar: %s", joined)
	}
	if strings.Contains(joined, "HttpHandler") && !strings.Contains(joined, "com.sun") {
		t.Fatalf("a foreign HttpHandler leaked in: %s", joined)
	}
	if strings.Contains(joined, "com.sun") {
		t.Fatalf("com.sun.net.httpserver.HttpHandler must not be mapped: %s", joined)
	}
	hooks := strings.Join(rep.Hooks, ",")
	if !strings.Contains(hooks, "initialize") || !strings.Contains(hooks, "contextMenu") {
		t.Fatalf("hooks = %q", hooks)
	}
	if rep.TabCaption != "Mont Tab" {
		t.Fatalf("caption = %q", rep.TabCaption)
	}
	if !strings.Contains(rep.Generated, "api.contextMenu(") {
		t.Fatalf("generated extension missing the contextMenu hook:\n%s", rep.Generated)
	}
}
