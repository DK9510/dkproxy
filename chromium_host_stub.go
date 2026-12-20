//go:build !chromiumhost

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// chromiumHost is false for the default (WebView2) build: the UI lives in the Wails window.
const chromiumHost = false

// chromiumHostPort is unused when chromiumHost is false.
func chromiumHostPort() int { return 0 }

// launchChromiumShell is unused when chromiumHost is false.
func launchChromiumShell(*application.App, string) {}
