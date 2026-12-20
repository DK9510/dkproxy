# Keyboard shortcuts

Every action in dkproxy is a rebindable hotkey: **Settings → User interface → Hotkeys** lists the
50 actions in 11 categories (Action · Category · Hotkey), with a capture dialog, conflict unassign,
reset / clear / reset-all and per-user overrides kept in `localStorage`. The dispatcher is a
capture-phase `keydown` listener on `document` (`initHotkeys()` in `frontend/src/main.js`); one
combo maps to one action, and every combo needs Ctrl (⌘ on macOS).

Defaults follow Open Suite where it has the same action: Proxy `Ctrl+Shift+P`, Repeater
`Ctrl+Shift+R`, Logger `Ctrl+Shift+L`, Organizer `Ctrl+Shift+O`, **Intruder `Ctrl+Shift+I`**.
`Send to Repeater` `Ctrl+R`, `Send to Intruder` `Ctrl+I`, `Send to Organizer` `Ctrl+O`,
interception `Ctrl+T` / `Ctrl+F`, Repeater send `Ctrl+Space`.

## Send-to hotkeys act on the message in front

`Ctrl+I` (to Intruder), `Ctrl+O` (to Organizer), `Ctrl+R` (a new Repeater tab) and Copy URL /
Copy as curl use `hotkeyContextFlow()`:

- **Proxy → HTTP history** — the selected flow;
- **Repeater** — the active tab's request draft (plus the response being viewed, if any), so
  `Ctrl+I` inside Repeater opens a new Intruder attack tab with the request you are editing.

Outside those two views the combo does nothing (the action returns `false` and the key is not
swallowed).

## Ctrl+Shift+I and Chrome DevTools

The Windows shipping build hosts the UI in a **Chromium app window**, and Chrome claims
`Ctrl+Shift+I` for DevTools — a browser-level accelerator the page cannot rely on cancelling. So
the Chromium-host build also watches the combo itself: `hotkeys_windows.go` installs a
`WH_KEYBOARD_LL` hook that swallows `Ctrl+Shift+I` (no Alt) **only while the dkproxy app window is
the foreground window** — another process, window title exactly `dkproxy` — and emits the
`cmd:go-intruder` menu action over the same `dkproxy:menu` event the native menu uses. Everything
else, including `Ctrl+Shift+I` in any other window, is passed to Windows untouched.

- The page-level binding stays: the WebView2 build, a browser tab, and the smoke harness never
  involve the hook.
- `DKPROXY_NO_HOTKEY_HOOK=1` disables the hook (used to show the DevTools behaviour it prevents).
- The title match is exact, so a browser window with a dkproxy tab (`<page> - Google Chrome`) is
  never captured.

Verifying it by hand or headless needs the real app window:

```
WAILS_SERVER_PORT=19246 DKPROXY_CHROMIUM_EXTRA_ARGS='--remote-debugging-port=9333' \
  APPDATA=<scratch> bin/dkproxy-dlgtest.exe        # a throwaway chromiumhost build
powershell -File analysis/tools/send-hotkey.ps1 -Title dkproxy -Vk I -Mods 3
# read the active tab over CDP (9333): it must be "intruder", with no devtools:// target
```

`send-hotkey.ps1` refuses to send unless the foreground window is the one named on its `-Title`
argument. Never use `SendKeys` for this: it types into whatever window has focus.

`scripts/ui-desktop-hotkeys-smoke.cjs` covers the UI side headless: the default table (including
`Go to Intruder` = `Ctrl+Shift+I`), `Ctrl+Shift+I` switching to Intruder, and `Ctrl+I` inside
Repeater sending the Repeater request.
