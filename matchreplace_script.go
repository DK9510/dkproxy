package main

import (
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/dop251/goja"
)

// R79 P61 — Match and replace "Script mode" (Burp's second tab in the rule dialog).
//
// A Script-mode rule carries a JavaScript *function body* in MatchReplaceRule.Script. The body runs
// with one variable in scope, `text` (the text of the rule's Item: a header line, the body, the first
// line, a WebSocket message, a parameter name/value …), and must `return` the modified string. It is
// executed by Goja inside the Go engine, on the same code path as the regex / literal rules, so a
// script rule rewrites live Proxy / Repeater / Intruder traffic exactly like a settings rule.
//
// Safety: the VM is a bare Goja runtime (no require, no fs, no network), every run gets a 300 ms
// budget and is interrupted past it, a script that fails to compile or throws leaves the text
// untouched, and the compiled program is cached by source so the per-message cost is one VM.

const mrScriptBudget = 300 * time.Millisecond

var mrScriptPrograms sync.Map // script source -> *goja.Program

func mrScriptProgram(src string) (*goja.Program, error) {
	if v, ok := mrScriptPrograms.Load(src); ok {
		return v.(*goja.Program), nil
	}
	prog, err := goja.Compile("match-replace-script", "(function(text) {\n"+src+"\n})", false)
	if err != nil {
		return nil, err
	}
	mrScriptPrograms.Store(src, prog)
	return prog, nil
}

// runMatchReplaceScript runs one Script-mode rule body against text and reports whether the text
// actually changed. err is non-nil for a compile/runtime failure or a timeout — the caller keeps the
// original text in that case and the rule dialog shows the reason.
func runMatchReplaceScript(text, src string) (out string, changed bool, err error) {
	body := strings.TrimSpace(src)
	if body == "" {
		return text, false, nil
	}
	prog, cerr := mrScriptProgram(body)
	if cerr != nil {
		return text, false, fmt.Errorf("script does not compile: %v", scriptErrText(cerr))
	}
	vm := goja.New()
	timer := time.AfterFunc(mrScriptBudget, func() { vm.Interrupt("script timed out") })
	defer timer.Stop()
	v, rerr := vm.RunProgram(prog)
	if rerr != nil {
		return text, false, fmt.Errorf("script failed: %v", scriptErrText(rerr))
	}
	fn, ok := goja.AssertFunction(v)
	if !ok {
		return text, false, fmt.Errorf("script did not produce a function")
	}
	res, ferr := fn(goja.Undefined(), vm.ToValue(text))
	if ferr != nil {
		return text, false, fmt.Errorf("script failed: %v", scriptErrText(ferr))
	}
	if res == nil || goja.IsUndefined(res) || goja.IsNull(res) {
		return text, false, nil
	}
	ns := res.String()
	if ns == text {
		return text, false, nil
	}
	return ns, true, nil
}

func scriptErrText(err error) string {
	if err == nil {
		return ""
	}
	if ex, ok := err.(*goja.Exception); ok {
		return strings.TrimSpace(ex.String())
	}
	if ie, ok := err.(*goja.InterruptedError); ok {
		return strings.TrimSpace(fmt.Sprint(ie.Value()))
	}
	return err.Error()
}

// applyScriptRule is applyOneRule's Script-mode branch. Any failure leaves the text untouched so a
// broken script can never corrupt proxied traffic.
func applyScriptRule(text string, r MatchReplaceRule) (string, bool) {
	out, changed, err := runMatchReplaceScript(text, r.Script)
	if err != nil {
		return text, false
	}
	return out, changed
}
