//go:build !server

package main

// supportsServerMode is false for the WebView2 build: it links the native platform app and has no
// HTTP server, so `--server` is refused rather than silently opening a window.
const supportsServerMode = false
