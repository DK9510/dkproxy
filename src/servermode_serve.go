package main

import (
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// serveHeadless announces where the workbench is reachable and then runs Wails' HTTP server until
// it is interrupted. Every browser tab gets the full UI (bindings, proxy engine, store); the
// startup chooser is the UI's own dialog, which is why the URL carries ?startup=1.
func serveHeadless(app *application.App, opts ServerModeOptions, mcpLine string) {
	fmt.Printf("dkproxy %s — headless server mode\n", appVersion)
	fmt.Printf("listening on %s:%d\n", opts.Host, opts.Port)
	fmt.Printf("open %s\n", opts.URL())
	if mcpLine != "" {
		// R79 P78 — the Agents (MCP) endpoint is part of the banner in server mode too: agents, their
		// tokens and the port are the same global registry the desktop build uses.
		fmt.Println(mcpLine)
	}
	if opts.Exposed() {
		fmt.Printf("warning: bound to %s — the UI has no authentication; anyone who can reach this port controls this proxy and its projects\n", opts.Host)
	}
	fmt.Printf("press Ctrl+C to stop\n")
	log.Printf("headless server listening on %s:%d — open %s", opts.Host, opts.Port, opts.URL())
	if mcpLine != "" {
		log.Printf("%s", mcpLine)
	}
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

// setupServerLogging sends Go's log output to stdout and to <config dir>/dkproxy/server.log. A
// GUI-subsystem Windows binary has no console attached when it is launched from a terminal, so the
// file is the only place the startup error ("failed to listen on ...") survives.
func setupServerLogging() io.Closer {
	dir := filepath.Dir(registryPath())
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil
	}
	f, err := os.OpenFile(filepath.Join(dir, "server.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil
	}
	log.SetOutput(io.MultiWriter(os.Stdout, f))
	log.SetFlags(log.LstdFlags)
	return f
}
