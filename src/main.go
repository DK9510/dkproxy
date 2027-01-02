package main

import (
	"embed"
	"fmt"
	"log"
	"os"
	"runtime"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// The built frontend (frontend/dist) is embedded into the desktop executable. There is no web
// server / browser UI: the WebView loads these assets and talks to the Go backend through Wails
// bindings only.
//
//go:embed all:frontend/dist
var assets embed.FS

// menuEventName carries native application-menu actions to the embedded UI.
const menuEventName = "dkproxy:menu"

var singleInstanceKey = [32]byte{
	0x64, 0x6b, 0x70, 0x72, 0x6f, 0x78, 0x79, 0x2d, 0x64, 0x65, 0x73, 0x6b, 0x74, 0x6f, 0x70, 0x2d,
	0x77, 0x61, 0x69, 0x6c, 0x73, 0x2d, 0x76, 0x33, 0x2d, 0x73, 0x69, 0x6e, 0x67, 0x6c, 0x65, 0x21,
}

func main() {
	// R79 P75: `dkproxy --help` prints the flag list and exits — without it the flag fell through
	// parseServerArgs and the binary tried to start a server/window instead.
	if handleHelpFlag(os.Args) {
		return
	}
	// R78 E1: `dkproxy --version` prints the stamped release version and exits before anything
	// (window, proxy listener, store) is created.
	if handleVersionFlag(os.Args) {
		return
	}
	// R79 P37: `dkproxy --browser` prints the browser dkproxy would use (bundled Chrome, an
	// override, or a system Chromium) and exits — a diagnostic with no side effects.
	if handleBrowserFlag(os.Args) {
		return
	}
	// R79 P38: `dkproxy --untrust-ca` deletes the Chrome CACertificates policy entry that
	// "Open browser" writes (the dkproxy CA) and exits.
	if handleUntrustCAFlag(os.Args) {
		return
	}
	srvArgs, err := parseServerArgs(os.Args)
	if err != nil {
		fmt.Fprintln(os.Stderr, "dkproxy:", err)
		os.Exit(2)
	}
	if srvArgs.Enabled && !supportsServerMode {
		fmt.Fprintln(os.Stderr, "dkproxy: --server needs a build made with -tags server (this one has no HTTP server)")
		os.Exit(2)
	}
	if srvArgs.Enabled {
		if closer := setupServerLogging(); closer != nil {
			defer closer.Close()
		}
	}
	// R79 P26: `--server 0.0.0.0 --port 19521` = headless. No window, no .dk association, no
	// single-instance lock: the embedded UI is served over HTTP and the browser drives it.
	serverMode := srvArgs.Enabled
	serverModeActive = serverMode
	if !serverMode {
		// R79 P1: double-clicking a .dk project file launches dkproxy with the file as its argument.
		if err := ensureBundleFileAssociation(); err != nil {
			log.Printf("dkproxy: .dk file association not registered: %v", err)
		}
	}
	svc := NewApp()
	defer svc.Shutdown()
	defer svc.stopAgentServerOnExit()
	// R79 P78 — the global Agents (MCP) registry serves both launch modes: apply any --mcp* flags to
	// the global settings and report the endpoint (server mode prints it in the banner below).
	mcpLine := svc.applyAgentCLI(srvArgs)
	if !serverMode {
		log.Printf("%s", mcpLine)
	}
	launchBundle := launchBundleArg(os.Args)
	if launchBundle != "" {
		if _, err := svc.OpenProjectBundle(launchBundle, true); err != nil {
			log.Printf("dkproxy: could not open %s: %v", launchBundle, err)
		}
	}
	// The startup project chooser (Temporary project in memory / New project on disk / Open
	// existing project) is shown by the desktop shell; a .dk opened on the command line skips it.
	startupQuery := "?startup=1"
	if launchBundle != "" {
		startupQuery = ""
	}
	statePath := windowStatePath()
	saved, hasSaved := loadWindowState(statePath)
	if !hasSaved {
		saved = windowState{Width: defaultWindowWidth, Height: defaultWindowHeight}
	}

	var window *application.WebviewWindow
	appOpts := application.Options{
		Name:        "dkproxy",
		Description: "dkproxy desktop interception workbench",
		Services: []application.Service{
			application.NewService(svc),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID:      "com.dkproxy.desktop.workbench",
			EncryptionKey: singleInstanceKey,
			OnSecondInstanceLaunch: func(data application.SecondInstanceData) {
				if p := launchBundleArg(append([]string{"dkproxy"}, data.Args...)); p != "" {
					go func() {
						if _, err := svc.OpenProjectBundle(p, true); err != nil {
							log.Printf("dkproxy: could not open %s: %v", p, err)
						}
					}()
				}
				if window != nil {
					window.Restore()
					window.Focus()
				}
			},
		},
	}
	// The Windows shipping build (-tags chromiumhost) runs Wails in server mode and hosts the UI in
	// a Chromium app window instead of the WebView2 window (no Edge/WebView2 runtime is shipped).
	hostPort := 0
	if serverMode {
		appOpts.Server = application.ServerOptions{Host: srvArgs.Host, Port: srvArgs.Port}
		appOpts.SingleInstance = nil
	} else if chromiumHost {
		hostPort = chromiumHostPort()
		appOpts.Server = application.ServerOptions{Host: "127.0.0.1", Port: hostPort}
	}
	app := application.New(appOpts)
	svc.wailsApp = app

	if serverMode {
		serveHeadless(app, srvArgs, mcpLine)
		// R79 P43 — the server stopped normally: honour "Delete backup file on clean shutdown".
		svc.CleanShutdownBackup()
		return
	}

	opts := application.WebviewWindowOptions{
		Title:              "dkproxy",
		Width:              saved.Width,
		Height:             saved.Height,
		MinWidth:           620,
		MinHeight:          560,
		BackgroundColour:   application.NewRGB(251, 248, 245),
		URL:                "/" + startupQuery,
		UseApplicationMenu: true,
		Mac: application.MacWindow{
			Backdrop: application.MacBackdropNormal,
			TitleBar: application.MacTitleBarDefault,
		},
	}
	if hasSaved {
		if saved.HasXY {
			opts.InitialPosition = application.WindowXY
			opts.X = saved.X
			opts.Y = saved.Y
		} else {
			opts.InitialPosition = application.WindowCentered
		}
		if saved.Maximised {
			opts.StartState = application.WindowStateMaximised
		}
	} else {
		opts.InitialPosition = application.WindowCentered
	}
	window = app.Window.NewWithOptions(opts)

	setupWindowStatePersistence(window, statePath, saved)
	app.Menu.Set(buildAppMenu(app, window))

	if chromiumHost {
		// Chrome owns Ctrl+Shift+I (DevTools) in its own window, so dkproxy watches that combo
		// itself and turns it into the "Go to Intruder" command while the app window is in front.
		startAppHotkeyHook(svc)
		// Open the Chromium app window once the embedded server answers; closing that window quits.
		go launchChromiumShell(app, fmt.Sprintf("http://127.0.0.1:%d/%s", hostPort, startupQuery))
	}

	if err := app.Run(); err != nil {
		killTrackedBrowsers()
		log.Fatal(err)
	}
	// Exiting dkproxy closes the Chromium windows it opened (the app window and any "Open browser"
	// window): closing the app window ends app.Run, and File -> Quit gets the same cleanup.
	killTrackedBrowsers()
	// R79 P43 — the app window closed cleanly, so delete the rolling automatic backup file when
	// "Delete backup file on clean shutdown" is on (an abnormal exit never reaches this).
	svc.CleanShutdownBackup()
}

// buildAppMenu creates the native application menu (File / Edit / View / Actions / Help).
// Navigation and actions are routed to the existing embedded-UI command implementations via the
// "dkproxy:menu" event so there is one source of truth for behaviour.
func buildAppMenu(app *application.App, window *application.WebviewWindow) *application.Menu {
	menu := app.NewMenu()
	if runtime.GOOS == "darwin" {
		menu.AddRole(application.AppMenu)
	}
	emit := func(action string) func(*application.Context) {
		return func(*application.Context) { app.Event.Emit(menuEventName, action) }
	}

	file := menu.AddSubmenu("File")
	file.Add("Project menu (New / Open / Recent)…").OnClick(emit("cmd:new-project"))
	file.Add("Save project file (.dk)…").OnClick(emit("cmd:save-bundle"))
	file.Add("Open project file (.dk)…").OnClick(emit("cmd:open-bundle"))
	file.Add("Settings").OnClick(emit("cmd:go-settings"))
	file.AddSeparator()
	file.Add("Quit dkproxy").OnClick(func(*application.Context) { app.Quit() })

	edit := menu.AddSubmenu("Edit")
	edit.AddRole(application.Undo)
	edit.AddRole(application.Redo)
	edit.AddSeparator()
	edit.AddRole(application.Cut)
	edit.AddRole(application.Copy)
	edit.AddRole(application.Paste)
	edit.AddRole(application.SelectAll)

	view := menu.AddSubmenu("View")
	view.Add("Dashboard").OnClick(emit("cmd:go-dashboard"))
	view.Add("Target site map").OnClick(emit("cmd:go-target"))
	view.AddSeparator()
	view.Add("Proxy → Intercept").OnClick(emit("cmd:go-intercept"))
	view.Add("Proxy → HTTP history").OnClick(emit("cmd:go-history"))
	view.Add("Proxy → WebSockets history").OnClick(emit("cmd:go-websockets"))
	view.Add("Proxy → Match and replace").OnClick(emit("cmd:go-matchreplace"))
	view.Add("Repeater").OnClick(emit("cmd:go-repeater"))
	view.Add("Intruder").OnClick(emit("cmd:go-intruder"))
	view.Add("Decoder").OnClick(emit("cmd:go-decoder"))
	view.Add("Comparer").OnClick(emit("cmd:go-comparer"))
	view.AddSeparator()
	view.Add("Logger").OnClick(emit("cmd:go-logger"))
	view.Add("Organizer").OnClick(emit("cmd:go-organizer"))
	view.Add("Issues").OnClick(emit("cmd:go-issues"))
	view.AddSeparator()
	view.Add("Settings").OnClick(emit("cmd:go-settings"))

	actions := menu.AddSubmenu("Actions")
	actions.Add("Quick Search…").OnClick(emit("ui:quicksearch"))
	actions.Add("Command Palette…").OnClick(emit("ui:palette"))
	actions.AddSeparator()
	actions.Add("New Repeater tab").OnClick(emit("cmd:new-repeater"))
	actions.Add("Toggle request interception").OnClick(emit("cmd:toggle-intercept"))
	actions.Add("Run passive scan").OnClick(emit("cmd:run-passive"))
	actions.Add("Toggle theme").OnClick(emit("cmd:toggle-theme"))

	help := menu.AddSubmenu("Help")
	help.Add("About dkproxy").OnClick(emit("ui:about"))
	return menu
}

// setupWindowStatePersistence saves window geometry/maximised state on move/resize/maximise/close
// (debounced) and keeps the last normal bounds while maximised so restoring works next launch.
func setupWindowStatePersistence(window *application.WebviewWindow, path string, initial windowState) {
	initial = sanitizeWindowState(initial)
	if initial.Width <= 0 || initial.Height <= 0 {
		initial.Width, initial.Height = defaultWindowWidth, defaultWindowHeight
	}
	var mu sync.Mutex
	last := initial
	var timer *time.Timer
	closed := false

	capture := func(closing bool) {
		mu.Lock()
		if closed && !closing {
			mu.Unlock()
			return
		}
		if window == nil {
			mu.Unlock()
			return
		}
		if closing {
			// At WindowClosing some backends already report (0,0)/hidden bounds; keep the last
			// known normal geometry and only refresh the maximised flag.
			st := last
			if window.IsMaximised() {
				st.Maximised = true
			}
			closed = true
			mu.Unlock()
			_ = saveWindowState(path, st)
			return
		}
		if window.IsMinimised() {
			mu.Unlock()
			return
		}
		if window.IsMaximised() {
			st := last
			st.Maximised = true
			mu.Unlock()
			_ = saveWindowState(path, st)
			return
		}
		w, h := window.Size()
		x, y := window.Position()
		if w >= minWindowWidth && h >= minWindowHeight {
			last.Width, last.Height = w, h
		}
		last.X, last.Y, last.HasXY = x, y, true
		last.Maximised = false
		st := last
		mu.Unlock()
		_ = saveWindowState(path, st)
	}
	schedule := func() {
		mu.Lock()
		if closed {
			mu.Unlock()
			return
		}
		if timer != nil {
			timer.Stop()
		}
		timer = time.AfterFunc(320*time.Millisecond, func() { capture(false) })
		mu.Unlock()
	}

	window.OnWindowEvent(events.Common.WindowDidMove, func(e *application.WindowEvent) { schedule() })
	window.OnWindowEvent(events.Common.WindowDidResize, func(e *application.WindowEvent) { schedule() })
	window.OnWindowEvent(events.Common.WindowMaximise, func(e *application.WindowEvent) { schedule() })
	window.OnWindowEvent(events.Common.WindowUnMaximise, func(e *application.WindowEvent) { schedule() })
	window.OnWindowEvent(events.Common.WindowClosing, func(e *application.WindowEvent) {
		mu.Lock()
		if timer != nil {
			timer.Stop()
			timer = nil
		}
		mu.Unlock()
		capture(true)
	})
}
