package main

// R79 P65 — Java extension importer. Burp runs Java extensions on the JVM and Python extensions through
// Jython; dkproxy is a pure Go binary with no JVM, so "import" here means: parse the Java artefact
// (.java source, a single .class, or a .jar), read which burp.* extender interfaces and callbacks it
// implements, and emit an equivalent dkproxy JavaScript extension that registers the same hooks —
// plus an honest capability report of what could not be mapped. The generated extension is a port
// skeleton: Java code is NOT executed, and every unmapped Burp API is listed rather than faked.

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
)

// ---- class file model ----

type javaMethod struct {
	Name string `json:"name"`
	Desc string `json:"desc"`
}

type javaClass struct {
	Name       string       `json:"name"`
	Super      string       `json:"super,omitempty"`
	Interfaces []string     `json:"interfaces"`
	Methods    []javaMethod `json:"methods"`
	Fields     []string     `json:"fields"`
	Strings    []string     `json:"consts,omitempty"`
	SourceFile string       `json:"sourceFile,omitempty"`
	JarEntry   string       `json:"jarEntry,omitempty"`
}

var errClassFormat = errors.New("not a Java class file")

type cfReader struct {
	b []byte
	i int
}

func (r *cfReader) u1() byte {
	if r.i+1 > len(r.b) {
		r.i = len(r.b)
		return 0
	}
	v := r.b[r.i]
	r.i++
	return v
}

func (r *cfReader) u2() uint16 {
	if r.i+2 > len(r.b) {
		r.i = len(r.b)
		return 0
	}
	v := binary.BigEndian.Uint16(r.b[r.i:])
	r.i += 2
	return v
}

func (r *cfReader) u4() uint32 {
	if r.i+4 > len(r.b) {
		r.i = len(r.b)
		return 0
	}
	v := binary.BigEndian.Uint32(r.b[r.i:])
	r.i += 4
	return v
}

func (r *cfReader) skip(n int) {
	r.i += n
	if r.i > len(r.b) {
		r.i = len(r.b)
	}
}

// parseJavaClassFile decodes the parts of the JVM class-file format the importer needs: the constant
// pool (Utf8 / Class / String entries), the declared interfaces, the fields and the methods (names and
// descriptors), skipping the attribute payloads. JVMS 4.1 layout:
// magic, minor, major, cp_count, cp[], access, this, super, interfaces[], fields[], methods[], attrs[].
func parseJavaClassFile(data []byte) (javaClass, error) {
	c := javaClass{Interfaces: []string{}, Methods: []javaMethod{}, Fields: []string{}}
	if len(data) < 10 || binary.BigEndian.Uint32(data[:4]) != 0xCAFEBABE {
		return c, errClassFormat
	}
	r := &cfReader{b: data, i: 4}
	r.u2() // minor
	r.u2() // major
	cpCount := int(r.u2())
	if cpCount <= 0 || cpCount > 100000 {
		return c, fmt.Errorf("class file has an implausible constant pool (%d)", cpCount)
	}
	utf8 := make([]string, cpCount)
	classIdx := make([]int, cpCount)
	stringIdx := make([]int, cpCount)
	className := func(i uint16) string {
		if int(i) >= cpCount {
			return ""
		}
		u := classIdx[i]
		if u <= 0 || u >= cpCount {
			return ""
		}
		return strings.ReplaceAll(utf8[u], "/", ".")
	}
	for i := 1; i < cpCount; i++ {
		tag := r.u1()
		switch tag {
		case 1: // Utf8
			n := int(r.u2())
			if r.i+n > len(r.b) {
				return c, errClassFormat
			}
			utf8[i] = string(r.b[r.i : r.i+n])
			r.skip(n)
		case 3, 4: // Integer, Float
			r.skip(4)
		case 5, 6: // Long, Double — two pool slots
			r.skip(8)
			i++
		case 7: // Class
			classIdx[i] = int(r.u2())
		case 8: // String
			stringIdx[i] = int(r.u2())
		case 9, 10, 11, 12, 17, 18: // refs, name-and-type, dynamic
			r.skip(4)
		case 15: // MethodHandle
			r.skip(3)
		case 16, 19, 20: // MethodType, Module, Package
			r.skip(2)
		default:
			return c, fmt.Errorf("unknown constant pool tag %d at index %d", tag, i)
		}
		if r.i >= len(r.b) {
			return c, errClassFormat
		}
	}
	r.u2() // access flags
	thisCls := r.u2()
	supCls := r.u2()
	c.Name = className(thisCls)
	c.Super = className(supCls)
	ifCount := int(r.u2())
	for i := 0; i < ifCount; i++ {
		if n := className(r.u2()); n != "" {
			c.Interfaces = append(c.Interfaces, n)
		}
	}
	readMembers := func(isMethod bool) {
		n := int(r.u2())
		for i := 0; i < n; i++ {
			r.u2() // access flags
			nameIdx := r.u2()
			descIdx := r.u2()
			attrs := int(r.u2())
			name, desc := "", ""
			if int(nameIdx) < cpCount {
				name = utf8[nameIdx]
			}
			if int(descIdx) < cpCount {
				desc = utf8[descIdx]
			}
			if isMethod {
				c.Methods = append(c.Methods, javaMethod{Name: name, Desc: desc})
			} else if name != "" {
				c.Fields = append(c.Fields, name)
			}
			for a := 0; a < attrs; a++ {
				attrName := ""
				if idx := int(r.u2()); idx < cpCount {
					attrName = utf8[idx]
				}
				length := int(r.u4())
				if attrName == "SourceFile" && length == 2 {
					if idx := int(r.u2()); idx < cpCount {
						c.SourceFile = utf8[idx]
					}
				} else {
					r.skip(length)
				}
				if r.i >= len(r.b) {
					return
				}
			}
		}
	}
	readMembers(false)
	readMembers(true)
	_ = stringIdx
	// String literals: CP String entries point at the Utf8 constant they carry.
	seen := map[string]bool{}
	for i := 1; i < cpCount; i++ {
		if stringIdx[i] == 0 {
			continue
		}
		u := stringIdx[i]
		if u <= 0 || u >= cpCount {
			continue
		}
		s := utf8[u]
		if s == "" || seen[s] || len(s) > 200 {
			continue
		}
		seen[s] = true
		c.Strings = append(c.Strings, s)
	}
	// class attributes (SourceFile lives here too, when the members block was empty)
	if r.i+2 <= len(r.b) {
		n := int(r.u2())
		for a := 0; a < n && r.i < len(r.b); a++ {
			attrName := ""
			if idx := int(r.u2()); idx < cpCount {
				attrName = utf8[idx]
			}
			length := int(r.u4())
			if attrName == "SourceFile" && length == 2 {
				if idx := int(r.u2()); idx < cpCount && c.SourceFile == "" {
					c.SourceFile = utf8[idx]
				}
				continue
			}
			r.skip(length)
		}
	}
	if c.Name == "" {
		return c, errors.New("class file has no this_class name")
	}
	return c, nil
}

// ---- .java source scanning ----

var (
	javaTypeRe   = regexp.MustCompile(`(?m)\b(class|interface|enum|record)\s+(\w+)[^{;]*?(?:\bextends\s+([\w.]+\s*(?:<[^>]*>)?))?\s*(?:\bimplements\s+([^{]+?))?\s*\{`)
	javaMethodRe = regexp.MustCompile(`(?m)^[\t ]*(?:@\w+(?:\([^)]*\))?\s*)*(?:public|protected|private)?\s*(?:static\s+)?(?:final\s+|synchronized\s+|abstract\s+)*[\w.$<>\[\],\s]+\s+(\w+)\s*\(([^)]*)\)\s*(?:throws\s+[\w.,\s]+)?\{`)
	javaStrRe    = regexp.MustCompile(`"((?:[^"\\]|\\.)*)"`)
)

// javaStripComments blanks out // and /* */ comments while keeping string and char literals intact,
// so a class name inside a string is not misread as a declaration.
func javaStripComments(src string) string {
	var b strings.Builder
	b.Grow(len(src))
	inStr, inChar, inLine, inBlock := false, false, false, false
	for i := 0; i < len(src); i++ {
		c := src[i]
		switch {
		case inLine:
			if c == '\n' {
				inLine = false
				b.WriteByte(c)
			} else {
				b.WriteByte(' ')
			}
		case inBlock:
			if c == '*' && i+1 < len(src) && src[i+1] == '/' {
				inBlock = false
				b.WriteString("  ")
				i++
			} else if c == '\n' {
				b.WriteByte('\n')
			} else {
				b.WriteByte(' ')
			}
		case inStr:
			b.WriteByte(c)
			if c == '\\' && i+1 < len(src) {
				i++
				b.WriteByte(src[i])
			} else if c == '"' {
				inStr = false
			}
		case inChar:
			b.WriteByte(c)
			if c == '\\' && i+1 < len(src) {
				i++
				b.WriteByte(src[i])
			} else if c == '\'' {
				inChar = false
			}
		case c == '/' && i+1 < len(src) && src[i+1] == '/':
			inLine = true
			b.WriteString("  ")
			i++
		case c == '/' && i+1 < len(src) && src[i+1] == '*':
			inBlock = true
			b.WriteString("  ")
			i++
		default:
			if c == '"' {
				inStr = true
			} else if c == '\'' {
				inChar = true
			}
			b.WriteByte(c)
		}
	}
	return b.String()
}

func javaInterfaceSimple(name string) string {
	name = strings.TrimSpace(name)
	if i := strings.LastIndexByte(name, '.'); i >= 0 {
		name = name[i+1:]
	}
	if i := strings.IndexByte(name, '<'); i >= 0 {
		name = name[:i]
	}
	return strings.TrimSpace(name)
}

// parseJavaSource scans a .java file: type declarations (with extends/implements), method names with
// their parameter lists, and string literals.
func parseJavaSource(src string) []javaClass {
	clean := javaStripComments(src)
	out := []javaClass{}
	for _, m := range javaTypeRe.FindAllStringSubmatch(clean, -1) {
		c := javaClass{Name: m[2], Interfaces: []string{}, Methods: []javaMethod{}, Fields: []string{}}
		c.JarEntry = ""
		if ext := strings.TrimSpace(m[3]); ext != "" {
			c.Super = javaInterfaceSimple(ext)
		}
		if impl := strings.TrimSpace(m[4]); impl != "" {
			for _, part := range strings.Split(impl, ",") {
				if n := javaInterfaceSimple(part); n != "" {
					c.Interfaces = append(c.Interfaces, n)
				}
			}
		}
		out = append(out, c)
	}
	for _, m := range javaMethodRe.FindAllStringSubmatch(clean, -1) {
		name := m[1]
		if name == "if" || name == "for" || name == "while" || name == "switch" || name == "catch" || name == "return" || name == "new" || name == "synchronized" {
			continue
		}
		meth := javaMethod{Name: name, Desc: "(" + strings.TrimSpace(m[2]) + ")"}
		// attach to the first class that implements a Burp interface, else the first class
		target := -1
		for i := range out {
			for _, in := range out[i].Interfaces {
				if strings.HasPrefix(in, "I") && len(in) > 2 && unicode.IsUpper(rune(in[1])) {
					target = i
					break
				}
			}
			if target >= 0 {
				break
			}
		}
		if target < 0 && len(out) > 0 {
			target = 0
		}
		if target >= 0 {
			out[target].Methods = append(out[target].Methods, meth)
		}
	}
	strs := []string{}
	seen := map[string]bool{}
	for _, m := range javaStrRe.FindAllStringSubmatch(clean, -1) {
		s := m[1]
		if s == "" || len(s) > 200 || seen[s] {
			continue
		}
		seen[s] = true
		strs = append(strs, s)
	}
	if len(out) > 0 {
		out[0].Strings = strs
	}
	return out
}

// ---- Burp interface → dkproxy hook mapping ----

type burpInterfaceInfo struct {
	Name      string   `json:"name"`
	Package   string   `json:"package"`
	Hooks     []string `json:"hooks"`
	Support   string   `json:"support"` // full | partial | none
	Note      string   `json:"note"`
	Callbacks []string `json:"callbacks"` // the methods that matter
}

var burpInterfaceCatalog = []burpInterfaceInfo{
	{Name: "IBurpExtender", Package: "burp", Hooks: []string{"initialize"}, Support: "full", Callbacks: []string{"registerExtenderCallbacks"},
		Note: "registerExtenderCallbacks(callbacks) becomes initialize(api): the same entry point."},
	{Name: "IHttpListener", Package: "burp", Hooks: []string{"onRequest", "onResponse"}, Support: "full", Callbacks: []string{"processHttpMessage"},
		Note: "processHttpMessage(toolFlag, messageIsRequest, messageInfo) maps to api.onRequest + api.onResponse (the messageIsRequest flag decides which half). Returning a modified message is supported: return {method, path, body, headers}."},
	{Name: "IProxyListener", Package: "burp", Hooks: []string{"onRequest", "onResponse"}, Support: "partial", Callbacks: []string{"processProxyMessage"},
		Note: "processProxyMessage(messageIsRequest, message) maps to the same hooks, but dkproxy's hooks run around the send, not at the intercept decision point."},
	{Name: "IScannerCheck", Package: "burp", Hooks: []string{"scanCheck"}, Support: "partial", Callbacks: []string{"doPassiveScan", "doActiveScan", "consolidateDuplicateIssues"},
		Note: "doPassiveScan maps to api.scanCheck (issues via api.issue). doActiveScan needs scanner insertion points (IScannerInsertionPoint) which dkproxy's Extender API does not expose; consolidateDuplicateIssues is handled by dkproxy's own issue fingerprint."},
	{Name: "IScannerInsertionPointProvider", Package: "burp", Hooks: []string{}, Support: "none", Callbacks: []string{"getInsertionPoints"},
		Note: "no insertion-point provider in dkproxy — active scanning is driven from the Scanner tab against a target."},
	{Name: "ITab", Package: "burp", Hooks: []string{"uiTab"}, Support: "partial", Callbacks: []string{"getTabCaption", "getUiComponent", "getTabCaption()"},
		Note: "getTabCaption / getUiComponent map to api.uiTab(title, fn). The Swing JComponent cannot be rendered: the hook returns HTML in a sandboxed frame, so the UI needs porting to HTML."},
	{Name: "IContextMenuFactory", Package: "burp", Hooks: []string{"contextMenu"}, Support: "full", Callbacks: []string{"createContextMenuItems"},
		Note: "createContextMenuItems(invocation) maps to api.contextMenu(label, fn(flow)) on a flow row; the Swing JMenuItem becomes the menu row label."},
	{Name: "IMessageEditorTabFactory", Package: "burp", Hooks: []string{"editorTab"}, Support: "partial", Callbacks: []string{"createNewInstance"},
		Note: "createNewInstance maps to api.editorTab(title, fn(msg)); the returned IMessageEditorTab must be ported to HTML (fn returns an HTML string)."},
	{Name: "IMessageEditorController", Package: "burp", Hooks: []string{}, Support: "none", Callbacks: []string{"getHttpService", "getRequest", "getResponse"},
		Note: "no message editor controller in the Extender API."},
	{Name: "IExtensionStateListener", Package: "burp", Hooks: []string{}, Support: "none", Callbacks: []string{"extensionUnloaded"},
		Note: "no unload hook; disable/reload re-runs initialize(api) in a fresh VM."},
	{Name: "IScopeChangeListener", Package: "burp", Hooks: []string{}, Support: "none", Callbacks: []string{"scopeChanged"},
		Note: "no scope-change hook."},
	{Name: "ISessionHandlingAction", Package: "burp", Hooks: []string{}, Support: "none", Callbacks: []string{"performAction", "getActionName"},
		Note: "session handling actions are not in the Extender API."},
	{Name: "IInterceptingProxyListener", Package: "burp", Hooks: []string{}, Support: "none", Callbacks: []string{},
		Note: "removed from Burp long ago; dkproxy has no equivalent."},
	{Name: "ICollaboratorClient", Package: "burp", Hooks: []string{}, Support: "none", Callbacks: []string{},
		Note: "dkproxy's Collaborator is reachable through the Collaborator tab (interactsh / a self-hosted listener), not the extension API."},
}

var burpInterfaceByName = func() map[string]burpInterfaceInfo {
	m := map[string]burpInterfaceInfo{}
	for _, i := range burpInterfaceCatalog {
		m[i.Name] = i
	}
	return m
}()

// burpMethodHook maps a Java method name to the dkproxy hook it becomes and whether it maps at all.
var burpMethodHook = map[string]struct {
	Hook    string
	Support string
	Note    string
}{
	"registerExtenderCallbacks":       {"initialize", "full", "extension entry point"},
	"processHttpMessage":              {"onRequest / onResponse", "full", "toolFlag is dropped: dkproxy hooks every send (proxy, Repeater, Intruder)"},
	"processProxyMessage":             {"onRequest / onResponse", "partial", "the intercept decision point does not exist in the Extender API"},
	"doPassiveScan":                   {"scanCheck", "full", "passive scan hook"},
	"doActiveScan":                    {"", "none", "needs scanner insertion points"},
	"consolidateDuplicateIssues":      {"", "none", "dkproxy dedupes issues itself"},
	"getInsertionPoints":              {"", "none", "no insertion-point provider"},
	"getTabCaption":                   {"uiTab", "partial", "becomes the api.uiTab title"},
	"getUiComponent":                  {"uiTab", "partial", "Swing JComponent becomes the HTML string the hook returns"},
	"createContextMenuItems":          {"contextMenu", "full", "flow row menu item"},
	"createNewInstance":               {"editorTab", "partial", "HTML in a sandboxed frame"},
	"extensionUnloaded":               {"", "none", "no unload hook"},
	"scopeChanged":                    {"", "none", "no scope-change hook"},
	"performAction":                   {"", "none", "session handling actions are not exposed"},
	"getActionName":                   {"", "none", "session handling actions are not exposed"},
	"registerHttpListener":            {"onRequest / onResponse", "full", "callbacks.registerHttpListener(this)"},
	"registerScannerCheck":            {"scanCheck", "full", "callbacks.registerScannerCheck(this)"},
	"registerContextMenuFactory":      {"contextMenu", "full", "callbacks.registerContextMenuFactory(this)"},
	"registerMessageEditorTabFactory": {"editorTab", "full", "callbacks.registerMessageEditorTabFactory(this)"},
	"addSuiteTab":                     {"uiTab", "partial", "callbacks.addSuiteTab(ITab) — Swing component becomes HTML"},
}

// ---- the report ----

type JavaExtMethodView struct {
	Name    string `json:"name"`
	Hook    string `json:"hook,omitempty"`
	Support string `json:"support"` // full | partial | none
	Note    string `json:"note,omitempty"`
}

type JavaExtClassView struct {
	Name       string   `json:"name"`
	Super      string   `json:"super,omitempty"`
	Interfaces []string `json:"interfaces"`
	Methods    []string `json:"methods"`
	Fields     []string `json:"fields,omitempty"`
	JarEntry   string   `json:"jarEntry,omitempty"`
	SourceFile string   `json:"sourceFile,omitempty"`
}

type JavaExtReport struct {
	File        string              `json:"file"`
	Format      string              `json:"format"` // java | class | jar
	Bytes       int                 `json:"bytes"`
	Classes     []JavaExtClassView  `json:"classes"`
	Interfaces  []burpInterfaceInfo `json:"interfaces"`
	Hooks       []string            `json:"hooks"`
	Methods     []JavaExtMethodView `json:"methods"`
	Unmapped    []string            `json:"unmapped"`
	Strings     []string            `json:"consts"`
	TabCaption  string              `json:"tabCaption"`
	CaptionFrom string              `json:"captionFrom"`
	ExtID       string              `json:"extId"`
	ExtName     string              `json:"extName"`
	Generated   string              `json:"generated"`
	Summary     string              `json:"summary"`
	Error       string              `json:"error"`
}

func javaSlug(s string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(s) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
			prevDash = false
		default:
			if !prevDash && b.Len() > 0 {
				b.WriteByte('-')
				prevDash = true
			}
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		out = "ext"
	}
	return out
}

// javaExtIsJar / javaExtIsClass sniff the artefact.
func javaExtKind(fileName string, data []byte) string {
	if len(data) >= 4 && binary.BigEndian.Uint32(data[:4]) == 0xCAFEBABE {
		return "class"
	}
	if len(data) >= 4 && data[0] == 'P' && data[1] == 'K' && (data[2] == 3 || data[2] == 5) {
		return "jar"
	}
	if strings.HasSuffix(strings.ToLower(fileName), ".jar") {
		return "jar"
	}
	if strings.HasSuffix(strings.ToLower(fileName), ".class") {
		return "class"
	}
	return "java"
}

// javaExtLookalikeStrings filters the string constants down to the ones worth showing: things that
// are not paths, descriptors or java type names.
func javaExtLookalikeStrings(in []string) []string {
	out := []string{}
	for _, s := range in {
		t := strings.TrimSpace(s)
		if len(t) < 2 || len(t) > 80 {
			continue
		}
		if strings.ContainsAny(t, "\\") || strings.HasPrefix(t, "(") || strings.HasPrefix(t, "L") && strings.Contains(t, "/") {
			continue
		}
		if strings.Contains(t, "java/") || strings.Contains(t, "javax/") || strings.Contains(t, "org/") {
			continue
		}
		out = append(out, t)
		if len(out) >= 24 {
			break
		}
	}
	return out
}

// javaExtCaption picks the uiTab title: the first short string constant that reads like a caption
// (Burp's getTabCaption returns a literal), else the class simple name.
func javaExtCaption(classes []javaClass, strs []string) (string, string) {
	for _, c := range classes {
		for _, m := range c.Methods {
			if m.Name == "getTabCaption" {
				for _, s := range strs {
					t := strings.TrimSpace(s)
					if len(t) >= 2 && len(t) <= 40 && !strings.ContainsAny(t, "/\n\t") {
						return t, "getTabCaption string constant"
					}
				}
			}
		}
	}
	for _, s := range strs {
		t := strings.TrimSpace(s)
		if len(t) >= 3 && len(t) <= 32 && !strings.ContainsAny(t, "/\\\n\t.:()") && strings.IndexFunc(t, unicode.IsLetter) == 0 {
			return t, "string constant"
		}
	}
	if len(classes) > 0 {
		simple := classes[0].Name
		if i := strings.LastIndexByte(simple, '.'); i >= 0 {
			simple = simple[i+1:]
		}
		return simple, "class name"
	}
	return "Extension", "default"
}

// javaExtBuildReport parses an artefact and produces the report + the generated dkproxy extension.
func javaExtBuildReport(fileName string, data []byte) JavaExtReport {
	rep := JavaExtReport{
		File: fileName, Bytes: len(data), Format: javaExtKind(fileName, data),
		Classes: []JavaExtClassView{}, Interfaces: []burpInterfaceInfo{}, Hooks: []string{},
		Methods: []JavaExtMethodView{}, Unmapped: []string{}, Strings: []string{},
	}
	var classes []javaClass
	var consts []string
	switch rep.Format {
	case "jar":
		zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
		if err != nil {
			rep.Error = "cannot read the jar: " + err.Error()
			return rep
		}
		names := []string{}
		for _, f := range zr.File {
			names = append(names, f.Name)
			if !strings.HasSuffix(f.Name, ".class") {
				continue
			}
			rc, err := f.Open()
			if err != nil {
				continue
			}
			raw := new(bytes.Buffer)
			_, _ = raw.ReadFrom(rc)
			_ = rc.Close()
			if c, err := parseJavaClassFile(raw.Bytes()); err == nil {
				c.JarEntry = f.Name
				classes = append(classes, c)
				consts = append(consts, c.Strings...)
			}
		}
		sort.Strings(names)
	case "class":
		c, err := parseJavaClassFile(data)
		if err != nil {
			rep.Error = err.Error()
			return rep
		}
		classes = append(classes, c)
		consts = append(consts, c.Strings...)
	default:
		src := string(data)
		classes = parseJavaSource(src)
		if len(classes) == 0 {
			rep.Error = "no Java class declaration found — expected a .java source, a .class or a .jar"
			return rep
		}
		for _, c := range classes {
			consts = append(consts, c.Strings...)
		}
	}
	if len(classes) == 0 {
		rep.Error = "the artefact contains no Java class"
		return rep
	}
	// classes
	interfacesSeen := map[string]bool{}
	ifaceOrder := []string{}
	methodSeen := map[string]bool{}
	for _, c := range classes {
		methods := make([]string, 0, len(c.Methods))
		for _, m := range c.Methods {
			methods = append(methods, m.Name)
			if !methodSeen[m.Name] {
				methodSeen[m.Name] = true
				if info, ok := burpMethodHook[m.Name]; ok {
					rep.Methods = append(rep.Methods, JavaExtMethodView{Name: m.Name, Hook: info.Hook, Support: info.Support, Note: info.Note})
				} else {
					rep.Methods = append(rep.Methods, JavaExtMethodView{Name: m.Name, Support: "none", Note: "not a Burp callback — port the logic by hand"})
				}
			}
		}
		rep.Classes = append(rep.Classes, JavaExtClassView{
			Name: c.Name, Super: c.Super, Interfaces: c.Interfaces, Methods: methods, Fields: c.Fields,
			JarEntry: c.JarEntry, SourceFile: c.SourceFile,
		})
		for _, in := range c.Interfaces {
			simple := javaInterfaceSimple(in)
			if interfacesSeen[simple] {
				continue
			}
			if info, ok := burpInterfaceByName[simple]; ok {
				interfacesSeen[simple] = true
				ifaceOrder = append(ifaceOrder, simple)
				info.Name = simple
				rep.Interfaces = append(rep.Interfaces, info)
				continue
			}
			// an in-project interface or a non-Burp type: list it but do not claim a mapping
			if strings.HasPrefix(simple, "I") && len(simple) > 2 && unicode.IsUpper(rune(simple[1])) {
				interfacesSeen[simple] = true
				rep.Unmapped = append(rep.Unmapped, simple)
			}
		}
	}
	// Burp types seen in method descriptors / source that the report should name.
	for _, m := range rep.Methods {
		if m.Support == "none" && m.Hook == "" {
			rep.Unmapped = append(rep.Unmapped, m.Name)
		}
	}
	// hooks (ordered by catalog, then methods)
	hookOrder := []string{"initialize", "onRequest", "onResponse", "scanCheck", "uiTab", "editorTab", "contextMenu"}
	want := map[string]bool{"initialize": true}
	for _, i := range rep.Interfaces {
		for _, h := range i.Hooks {
			want[h] = true
		}
	}
	for _, m := range rep.Methods {
		if m.Support == "none" {
			continue
		}
		for _, h := range strings.Split(m.Hook, " / ") {
			h = strings.TrimSpace(h)
			if h != "" {
				want[h] = true
			}
		}
	}
	for _, h := range hookOrder {
		if want[h] {
			rep.Hooks = append(rep.Hooks, h)
		}
	}
	consts = javaExtLookalikeStrings(consts)
	rep.Strings = consts
	rep.TabCaption, rep.CaptionFrom = javaExtCaption(classes, consts)
	rep.ExtID = "java-" + javaSlug(rep.TabCaption+"-"+javaSlug(rep.Classes[0].Name))
	rep.ExtName = rep.TabCaption + " — imported Java extension"
	rep.Generated = javaExtGenerateJS(&rep, classes)
	rep.Summary = javaExtSummary(&rep)
	return rep
}

func javaExtSummary(rep *JavaExtReport) string {
	ifaceNames := make([]string, 0, len(rep.Interfaces))
	for _, i := range rep.Interfaces {
		ifaceNames = append(ifaceNames, i.Name)
	}
	parts := []string{rep.File, rep.Format, fmt.Sprintf("%d class(es)", len(rep.Classes))}
	if len(ifaceNames) > 0 {
		parts = append(parts, "implements "+strings.Join(ifaceNames, ", "))
	}
	parts = append(parts, "hooks: "+strings.Join(rep.Hooks, ", "))
	if len(rep.Unmapped) > 0 {
		parts = append(parts, fmt.Sprintf("%d unmapped", len(rep.Unmapped)))
	}
	return strings.Join(parts, " · ")
}

// javaExtGenerateJS writes the dkproxy JavaScript extension that mirrors the Java hooks.
func javaExtGenerateJS(rep *JavaExtReport, classes []javaClass) string {
	q := func(s string) string {
		b, _ := json.Marshal(s)
		return string(b)
	}
	className := classes[0].Name
	methodOwner := func(name string) string {
		for _, c := range classes {
			for _, m := range c.Methods {
				if m.Name == name {
					return c.Name
				}
			}
		}
		return ""
	}
	var b strings.Builder
	has := map[string]bool{}
	for _, h := range rep.Hooks {
		has[h] = true
	}
	b.WriteString("//@id: " + rep.ExtID + "\n")
	b.WriteString("//@name: " + rep.ExtName + "\n")
	b.WriteString("//@source: java-extension-import " + rep.File + " — " + className + "\n")
	b.WriteString("//@hooks: " + strings.Join(rep.Hooks, ", ") + "\n")
	b.WriteString("//@description: " + rep.Summary + "\n")
	b.WriteString("//\n")
	b.WriteString("// Imported by dkproxy's Java extension importer (R79 P65) from " + rep.File + " (" + rep.Format + ").\n")
	b.WriteString("// Java is parsed, NOT executed — dkproxy has no JVM. The hooks below mirror what " + className + "\n")
	b.WriteString("// registered through Burp's callbacks; every method body starts as a pass-through and the\n")
	b.WriteString("// original Java method each hook stands for is named above it.\n")
	if len(rep.Unmapped) > 0 {
		b.WriteString("// Not mapped (no equivalent in the dkproxy Extender API): " + strings.Join(rep.Unmapped, ", ") + "\n")
	}
	for _, i := range rep.Interfaces {
		if i.Support != "full" {
			b.WriteString("// " + i.Name + " (" + i.Support + "): " + i.Note + "\n")
		}
	}
	b.WriteString("\nfunction initialize(api) {\n")
	b.WriteString("\tapi.log(" + q(rep.ExtName+" loaded — imported from "+rep.File) + ");\n")
	if has["onRequest"] || has["onResponse"] {
		b.WriteString("\n\t// burp.IHttpListener.processHttpMessage(toolFlag, messageIsRequest, messageInfo)\n")
		if owner := methodOwner("processHttpMessage"); owner != "" {
			b.WriteString("\t// Java: " + owner + ".processHttpMessage\n")
		}
		if has["onRequest"] {
			b.WriteString("\tapi.onRequest(function (request) {\n")
			b.WriteString("\t\t// request half — return {method, path, body, headers} to rewrite the request, or nothing to pass it through\n")
			b.WriteString("\t\treturn null;\n")
			b.WriteString("\t});\n")
		}
		if has["onResponse"] {
			b.WriteString("\tapi.onResponse(function (request, response) {\n")
			b.WriteString("\t\t// response half — inspect response.status / response.body, report with api.issue(...)\n")
			b.WriteString("\t\treturn null;\n")
			b.WriteString("\t});\n")
		}
	}
	if has["scanCheck"] {
		b.WriteString("\n\t// burp.IScannerCheck.doPassiveScan(byte[] baseRequest)\n")
		if owner := methodOwner("doPassiveScan"); owner != "" {
			b.WriteString("\t// Java: " + owner + ".doPassiveScan\n")
		}
		b.WriteString("\tapi.scanCheck(function (request, response) {\n")
		b.WriteString("\t\t// passive check — port the Java rule here and report with api.issue(title, severity, detail)\n")
		b.WriteString("\t});\n")
	}
	if has["uiTab"] {
		b.WriteString("\n\t// burp.ITab.getTabCaption() / getUiComponent()\n")
		if owner := methodOwner("getTabCaption"); owner != "" {
			b.WriteString("\t// Java: " + owner + ".getTabCaption + getUiComponent\n")
		}
		b.WriteString("\tapi.uiTab(" + q(rep.TabCaption) + ", function () {\n")
		b.WriteString("\t\treturn '<div class=\"java-import-tab\"><b>' + " + q(rep.TabCaption) + " + '</b>' +\n")
		b.WriteString("\t\t\t'<p>Suite tab imported from " + rep.File + ". The Java Swing component cannot be rendered in dkproxy — build the HTML here.</p></div>';\n")
		b.WriteString("\t});\n")
	}
	if has["editorTab"] {
		b.WriteString("\n\t// burp.IMessageEditorTabFactory.createNewInstance(burp, callbacks, helpers)\n")
		if owner := methodOwner("createNewInstance"); owner != "" {
			b.WriteString("\t// Java: " + owner + ".createNewInstance\n")
		}
		b.WriteString("\tapi.editorTab(" + q(rep.TabCaption) + ", function (msg) {\n")
		b.WriteString("\t\treturn '<div class=\"java-import-editor\"><b>' + " + q(rep.TabCaption) + " + '</b> · ' + msg.kind + '</div>';\n")
		b.WriteString("\t});\n")
	}
	if has["contextMenu"] {
		b.WriteString("\n\t// burp.IContextMenuFactory.createContextMenuItems(IContextMenuInvocation)\n")
		if owner := methodOwner("createContextMenuItems"); owner != "" {
			b.WriteString("\t// Java: " + owner + ".createContextMenuItems\n")
		}
		b.WriteString("\tapi.contextMenu(" + q(rep.TabCaption+" action") + ", function (flow) {\n")
		b.WriteString("\t\t// port the menu action here; return a string to show it in the toast\n")
		b.WriteString("\t\treturn \"\" + flow.method + \" \" + flow.path;\n")
		b.WriteString("\t});\n")
	}
	b.WriteString("}\n")
	return b.String()
}

// ---- App bindings ----

// JavaExtImportResult is what App.JavaExtImport returns.
type JavaExtImportResult struct {
	Report JavaExtReport   `json:"report"`
	State  ExtensionsState `json:"state"`
	ItemID int64           `json:"itemId"`
	Saved  bool            `json:"saved"`
	Error  string          `json:"error"`
}

// JavaExtInspect parses a Java extension artefact (base64: .java, .class or .jar) and returns the
// report plus the generated dkproxy extension. Nothing is saved and nothing runs.
func (a *App) JavaExtInspect(fileName string, dataBase64 string) JavaExtReport {
	data, err := base64.StdEncoding.DecodeString(dataBase64)
	if err != nil {
		return JavaExtReport{File: fileName, Error: "the file payload is not base64: " + err.Error()}
	}
	if len(data) == 0 {
		return JavaExtReport{File: fileName, Error: "empty file"}
	}
	if len(data) > 32*1024*1024 {
		return JavaExtReport{File: fileName, Error: "file is larger than 32 MB"}
	}
	return javaExtBuildReport(strings.TrimSpace(fileName), data)
}

// JavaExtImport parses a Java extension artefact and installs the generated dkproxy JavaScript
// extension into the project's Script library, enabled and reloaded.
func (a *App) JavaExtImport(fileName string, dataBase64 string) JavaExtImportResult {
	res := JavaExtImportResult{}
	rep := a.JavaExtInspect(fileName, dataBase64)
	res.Report = rep
	if rep.Error != "" {
		res.Error = rep.Error
		return res
	}
	item := ExtensionItem{
		Name:        rep.ExtName,
		Kind:        "script",
		Language:    "javascript",
		Description: rep.Summary,
		Body:        rep.Generated,
	}
	state := a.SaveExtension(item)
	res.State = state
	if state.Error != "" {
		res.Error = state.Error
		return res
	}
	// enable the freshly imported extension and name its id
	store := a.agentStore()
	if store == nil {
		res.Error = "no project is open"
		return res
	}
	items, err := store.ListExtensions()
	if err == nil {
		for _, it := range items {
			if it.Name == rep.ExtName {
				if it.ID > res.ItemID {
					res.ItemID = it.ID
				}
				if !it.Enabled {
					res.State = a.SetExtensionEnabled(it.ID, true)
				}
			}
		}
	}
	res.Saved = res.ItemID > 0
	if !res.Saved {
		res.Error = "the generated extension was written but its library item could not be found"
	}
	return res
}

// A tiny guard so an unused import does not creep in when the file is edited later.
var _ = time.Now
