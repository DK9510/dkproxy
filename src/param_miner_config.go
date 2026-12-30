package main

import (
	"fmt"
	"os"
	"strings"
)

// R79 P35 — Param Miner's Attack config.
//
// Burp ships this as the extension's Options -> Attack config dialog (Extensions → Param Miner →
// Attack config). dkproxy implements the options whose behaviour the engine can honour, keeps
// Burp's labels, order and defaults, and leaves the rest out (documented in the README) instead of
// shipping switches that do nothing. Every field below is read by paramMineRun.
type ParamMinerConfig struct {
	// --- pacing -------------------------------------------------------------------------------
	PerThreadThrottleMs int `json:"perThreadThrottle"` // 0: pause between probes per worker
	ThreadPoolSize      int `json:"threadPoolSize"`    // 8: how many probes run at once

	// --- which requests are probed at all -----------------------------------------------------
	Filter         string `json:"filter"`         // regex on the target URL: only probe matches
	MimeTypeFilter string `json:"mimetypeFilter"` // regex on the baseline response Content-Type
	RespFilter     string `json:"respFilter"`     // regex on the baseline response body
	FilterHTTP     bool   `json:"filterHttp"`     // only probe http:// (skip https://)

	// --- host bookkeeping ---------------------------------------------------------------------
	SkipVulnerableHosts bool `json:"skipVulnerableHosts"` // skip hosts that already have a Param Miner issue
	SkipFlaggedHosts    bool `json:"skipFlaggedHosts"`    // skip hosts whose Param Miner issue is marked Confirmed

	// --- evidence -----------------------------------------------------------------------------
	Confirmations      int      `json:"confirmations"`             // 5: identical re-tests a hit must survive
	RequireConsistent  bool     `json:"requireConsistent"`         // true: the re-test must differ in the same way
	BaselineSize       int      `json:"baselineSize"`              // 4: baseline samples (majority wins)
	QuantileFactor     float64  `json:"quantileFactor"`            // 2: timing hit when probe >= factor x baseline median
	QuantitativeKeys   []string `json:"quantitativeDiffKeys"`      // ["time"]: compare durations quantitatively
	QuantConfirmations int      `json:"quantitativeConfirmations"` // 50: max baseline timing samples

	// --- the diff itself ----------------------------------------------------------------------
	ResponseHeaders bool `json:"responseHeaders"` // compare response headers
	ResponseBody    bool `json:"responseBody"`    // compare status + body
	RequestDiff     bool `json:"request"`         // a reflected probe value in the response counts as a hit
	// "use key": also compare the cache-key components selected below. The key options only ever add
	// comparison surface — they never turn a difference off.
	UseKey         bool `json:"useKey"`         // compare the key components as well
	KeyMethod      bool `json:"keyMethod"`      // ... the request method
	KeyPath        bool `json:"keyPath"`        // ... the request path
	KeyStatus      bool `json:"keyStatus"`      // ... the response status
	KeyContentType bool `json:"keyContentType"` // ... the response Content-Type
	KeyServer      bool `json:"keyServer"`      // ... the response Server header
	KeyInputName   bool `json:"keyInputName"`   // ... whether the submitted name is echoed
	KeyHeaderNames bool `json:"keyHeaderNames"` // ... the response header-name set

	// --- cachebusters added to every probe ----------------------------------------------------
	IncludeQueryParamCB bool   `json:"includeQueryParamInCachebusters"` // append cb=<canary>
	IncludeOriginCB     bool   `json:"includeOriginInCachebusters"`     // Origin: https://<canary>.invalid
	IncludePathCB       bool   `json:"includePathInCachebusters"`       // /<canary>/ prefix on the path
	IncludeViaCB        bool   `json:"includeViaInCachebusters"`        // Via: <canary>
	MiscHeaderCB        bool   `json:"miscHeaderCachebusters"`          // X-Cache-Buster: <canary>
	CustomHeaderCB      string `json:"customHeaderCachebuster"`         // header name for a custom buster

	// --- wordlists ----------------------------------------------------------------------------
	UseBasicWordlist   bool   `json:"useBasicWordlist"`               // the embedded Param Miner lists
	UseBonusWordlist   bool   `json:"useBonusWordlist"`               // names harvested from this project's traffic
	UseCustomWordlist  bool   `json:"useCustomWordlist"`              // read names from CustomWordlistPath
	CustomWordlistPath string `json:"customWordlistPath"`             // one name per line
	SkipBoringWords    bool   `json:"skipBoringWords"`                // skip names already present in the request
	OnlyUniqueParams   bool   `json:"onlyReportUniqueParams"`         // report a name once per project
	MaxParamLength     int    `json:"maxParamLength"`                 // 32: skip longer candidate names
	LowercaseHeaders   bool   `json:"lowercaseHeaders"`               // send header candidates lower-cased
	HyphenatedPascal   bool   `json:"includeHyphenatedPascalHeaders"` // also try X-Foo-Bar casing

	// --- caching ------------------------------------------------------------------------------
	SkipUncacheable bool `json:"skipUncacheable"` // skip baseline responses with no cache indicators
	TryCachePoison  bool `json:"tryCachePoison"`  // after a hit, check whether the response is cached

	// --- limits -------------------------------------------------------------------------------
	MaxOnePerHost       bool `json:"maxOnePerHost"`       // stop probing a host after its first hit
	MaxOnePerHostStatus bool `json:"maxOnePerHostStatus"` // ... per host + status code
	NameInIssue         bool `json:"nameInIssue"`         // put the parameter name in the issue title

	// --- canary / rotation / transport --------------------------------------------------------
	Canary               string `json:"canary"`               // the probe value seed
	ForceCanary          string `json:"forceCanary"`          // non-empty: send this exact value instead of a random one
	RotationInterval     int    `json:"rotationInterval"`     // 999: probes before the canary rotates
	RotationIncrement    int    `json:"rotationIncrement"`    // 4: characters the canary rotates by
	TunnelRetryCount     int    `json:"tunnellingRetryCount"` // 20: retries when a probe send errors
	AbortOnTunnelFailure bool   `json:"abortOnTunnelFailure"` // true: stop the run when the tunnel stays down
}

// defaultParamMinerConfig is Burp's out-of-the-box attack config, with the two dkproxy deviations
// documented in the README: the harvested "bonus" wordlist is on (it is the highest-signal source
// for the target at hand) and the canary is dkproxy's own seed rather than Burp's random example.
func defaultParamMinerConfig() ParamMinerConfig {
	return ParamMinerConfig{
		PerThreadThrottleMs:  0,
		ThreadPoolSize:       8,
		Confirmations:        5,
		RequireConsistent:    true,
		BaselineSize:         4,
		QuantileFactor:       2,
		QuantitativeKeys:     []string{"time"},
		QuantConfirmations:   50,
		ResponseHeaders:      true,
		ResponseBody:         true,
		RequestDiff:          true,
		UseKey:               true,
		KeyMethod:            true,
		KeyStatus:            true,
		KeyContentType:       true,
		KeyServer:            true,
		KeyInputName:         true,
		IncludeQueryParamCB:  true,
		IncludeOriginCB:      true,
		IncludeViaCB:         true,
		UseBasicWordlist:     true,
		UseBonusWordlist:     true,
		SkipBoringWords:      true,
		MaxParamLength:       32,
		LowercaseHeaders:     true,
		TryCachePoison:       true,
		NameInIssue:          true,
		Canary:               "dkmncanary",
		RotationInterval:     999,
		RotationIncrement:    4,
		TunnelRetryCount:     20,
		AbortOnTunnelFailure: true,
	}
}

// normalizeParamMinerConfig fills every zero value from the defaults and clamps the numbers. A
// project saved before this field existed has an all-zero struct, which normalizes to the defaults
// (so nothing silently changes behaviour for an old project).
func normalizeParamMinerConfig(c ParamMinerConfig) ParamMinerConfig {
	d := defaultParamMinerConfig()
	if c.ThreadPoolSize <= 0 {
		c.ThreadPoolSize = d.ThreadPoolSize
	}
	if c.ThreadPoolSize > 64 {
		c.ThreadPoolSize = 64
	}
	if c.PerThreadThrottleMs < 0 {
		c.PerThreadThrottleMs = 0
	}
	if c.PerThreadThrottleMs > 60000 {
		c.PerThreadThrottleMs = 60000
	}
	if c.Confirmations <= 0 {
		c.Confirmations = d.Confirmations
	}
	if c.Confirmations > 50 {
		c.Confirmations = 50
	}
	if c.BaselineSize <= 0 {
		c.BaselineSize = d.BaselineSize
	}
	if c.BaselineSize > 20 {
		c.BaselineSize = 20
	}
	if c.QuantileFactor <= 0 {
		c.QuantileFactor = d.QuantileFactor
	}
	if c.QuantileFactor > 100 {
		c.QuantileFactor = 100
	}
	if c.QuantConfirmations <= 0 {
		c.QuantConfirmations = d.QuantConfirmations
	}
	if c.QuantConfirmations > 500 {
		c.QuantConfirmations = 500
	}
	if c.MaxParamLength <= 0 {
		c.MaxParamLength = d.MaxParamLength
	}
	if c.MaxParamLength > 256 {
		c.MaxParamLength = 256
	}
	if c.RotationInterval <= 0 {
		c.RotationInterval = d.RotationInterval
	}
	if c.RotationIncrement <= 0 {
		c.RotationIncrement = d.RotationIncrement
	}
	if c.RotationIncrement > 64 {
		c.RotationIncrement = 64
	}
	if c.TunnelRetryCount < 0 {
		c.TunnelRetryCount = 0
	}
	if c.TunnelRetryCount > 200 {
		c.TunnelRetryCount = 200
	}
	if strings.TrimSpace(c.Canary) == "" {
		c.Canary = d.Canary
	}
	if strings.TrimSpace(c.CustomHeaderCB) != "" {
		c.CustomHeaderCB = strings.TrimSpace(c.CustomHeaderCB)
	}
	if c.QuantitativeKeys == nil {
		c.QuantitativeKeys = d.QuantitativeKeys
	}
	// The bools are the awkward part of a zero-value struct: "all false" is indistinguishable from
	// "the user turned everything off", so a *fresh* config (nothing set at all) takes the defaults
	// wholesale, while a config that sets any bool is trusted as-is.
	allFalse := !c.RequireConsistent && !c.ResponseHeaders && !c.ResponseBody && !c.RequestDiff &&
		!c.IncludeQueryParamCB && !c.IncludeOriginCB && !c.IncludeViaCB && !c.UseBasicWordlist &&
		!c.UseBonusWordlist && !c.SkipBoringWords && !c.LowercaseHeaders && !c.TryCachePoison &&
		!c.NameInIssue && !c.AbortOnTunnelFailure && !c.FilterHTTP && !c.SkipVulnerableHosts &&
		!c.SkipFlaggedHosts && !c.IncludePathCB && !c.MiscHeaderCB && !c.UseCustomWordlist &&
		!c.OnlyUniqueParams && !c.SkipUncacheable && !c.MaxOnePerHost && !c.MaxOnePerHostStatus &&
		!c.HyphenatedPascal && c.ForceCanary == "" && !c.UseKey && !c.KeyMethod && !c.KeyPath &&
		!c.KeyStatus && !c.KeyContentType && !c.KeyServer && !c.KeyInputName && !c.KeyHeaderNames &&
		c.ParamMinerConfigUntouched()
	if allFalse {
		return d
	}
	return c
}

// ParamMinerConfigUntouched reports whether no behavioural field was set, which is how a project
// saved before the Attack config existed looks after unmarshalling.
func (c ParamMinerConfig) ParamMinerConfigUntouched() bool {
	return c.Filter == "" && c.MimeTypeFilter == "" && c.RespFilter == "" && c.CustomWordlistPath == "" &&
		c.CustomHeaderCB == "" && len(c.QuantitativeKeys) == 0
}

// paramMinerCustomWords reads the custom wordlist file (one name per line, '#' comments ignored).
// An unreadable path returns the names that could be read plus an error naming the path.
func paramMinerCustomWords(path string) ([]string, error) {
	p := strings.TrimSpace(path)
	if p == "" {
		return nil, fmt.Errorf("custom wordlist is on but no path is set")
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		out = append(out, line)
	}
	return out, nil
}

// ---- bindings ---------------------------------------------------------------------------------

// ParamMinerConfig returns the Attack config the engine will use (normalized).
func (a *App) ParamMinerConfig() ParamMinerConfig {
	_, engine, _, err := a.refs()
	if err != nil {
		return defaultParamMinerConfig()
	}
	return normalizeParamMinerConfig(engine.Settings().ParamMiner)
}

// ParamMinerDefaultConfig returns Burp's out-of-the-box attack config — the dialog's "Reset Visible
// Settings" button fills the form from this without saving.
func (a *App) ParamMinerDefaultConfig() ParamMinerConfig { return defaultParamMinerConfig() }

// SaveParamMinerConfig stores the Attack config in the project settings and normalizes it, so the
// dialog can show exactly what was saved (Burp's dialog is the same: OK writes, the next open shows
// the clamped values).
func (a *App) SaveParamMinerConfig(cfg ParamMinerConfig) (ParamMinerConfig, error) {
	store, engine, _, err := a.refs()
	if err != nil {
		return ParamMinerConfig{}, err
	}
	s := normalizeSettings(engine.Settings())
	s.ParamMiner = normalizeParamMinerConfig(cfg)
	if err := store.SetSetting("settings", mustJSON(s)); err != nil {
		return ParamMinerConfig{}, err
	}
	engine.UpdateSettings(s)
	return s.ParamMiner, nil
}
