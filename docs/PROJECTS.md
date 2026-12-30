# Projects, `.dk` bundles and the startup chooser

## What a project is on disk

A dkproxy project is a folder:

| path | contents |
|---|---|
| `dkproxy.db` | SQLite store — flows, Repeater tabs, Organizer, Intruder runs, settings, extensions |
| `ca/dkproxy-ca.pem`, `ca/dkproxy-ca-key.pem` | the project's interception CA |
| `backups/*.db` | automatic/manual snapshots (not part of a bundle) |

The recent-projects list lives in `<config>/dkproxy/projects.json`
(`%APPDATA%\dkproxy\projects.json` on Windows) and default projects are created under
`<config>/dkproxy/projects/<name>`.

## The `.dk` project file

A `.dk` file is **one portable file** — a zip archive holding:

```
manifest.json            {"format":"dkproxy-project","version":1,"name":…,"appVersion":…,"createdAt":…,"flows":N}
dkproxy.db               consistent snapshot (SQLite VACUUM INTO, so the WAL is folded in)
ca/dkproxy-ca.pem        project CA certificate (kept as-is, not used to verify the bundle)
ca/dkproxy-ca-key.pem    project CA key (0o600 on extract)
```

* **Save** — Project menu → *Save project as .dk…* (`App.SaveProjectBundleDialog`) or
  `App.SaveProjectBundle(path)` for a path. The file is written as `<path>.part` then renamed, so a
  failed save never leaves a half-written bundle. A missing `.dk` suffix is added.
* **Open** — Project menu → *Open .dk file…*, the startup chooser's *Open project file (.dk)…*, or
  `App.OpenProjectBundle(path, trust)`. The bundle is validated (manifest format/version, entry
  allow-list — zip-slip, absolute paths and unexpected entries are refused, total size capped at
  4 GiB) and then **imported** into `<config>/dkproxy/projects/<bundle name>` (a second import of
  the same file lands in `<name>-<unix seconds>`, never overwriting the first) and opened as a
  normal recent project. The `.dk` is not kept in sync afterwards; save again to refresh it.
* **Double-click / CLI** — `dkproxy <file.dk>` or `dkproxy --open <file.dk>` opens the bundle at
  boot and skips the startup chooser. Launching a `.dk` while dkproxy is already running hands the
  path to the running instance through the single-instance channel; the UI's poll notices the
  project changed and reloads.

### Windows file association

The shipped `dkproxy.exe` writes the per-user association on launch (HKCU, no admin needed):

```
HKCU\Software\Classes\.dk                                   (default) dkproxy.project
HKCU\Software\Classes\.dk                                   Content Type  application/x-dkproxy-project
HKCU\Software\Classes\dkproxy.project                       (default) dkproxy project bundle
HKCU\Software\Classes\dkproxy.project\DefaultIcon           (default) <exe>,0
HKCU\Software\Classes\dkproxy.project\shell\open\command    (default) "<exe>" "%1"
```

Only an executable named `dkproxy.exe` registers itself (`shouldRegisterAssociation`); the server
harness (`dkproxy-server.exe`), the test binary and anything else never claim the extension.
`DKPROXY_NO_FILEASSOC=1` opts out. The NSIS installer writes the same keys machine-wide and
removes them on uninstall.

## The startup chooser

The desktop shell loads the UI with `?startup=1`; the UI then shows the Burp-style **New project**
screen over the already-booted project:

| option | what it does |
|---|---|
| **Temporary project in memory** (default) | `App.NewTemporaryProject()` — scratch folder under `<temp>/dkproxy-temp/tmp-<stamp>`; not added to recent projects; deleted when you switch away, close the project, or dkproxy exits |
| **New project on disk** | `Location` field + *Browse…* → `App.NewProjectAt(location)`; creates the folder, refuses a folder that already holds a project |
| **Open existing project** | recent-projects table (Name · Location · Last opened) plus *Open project file (.dk)…* (`PickProjectBundle`) and *Open project folder…* (`PickProjectLocation`); *Next* opens the selection |
| **Trust this project file** | passed as `trust`; when unchecked, every extension stored in the project is disabled before it is used (`Store.disableExtensions`) so its JavaScript cannot run |
| **Pause automated tasks** | `App.SetAutomationPaused(true)` before opening; automatic backups (the automated task dkproxy runs while a project is open) stay off until *Resume automated tasks* in the Project menu (`App.ResumeAutomatedTasks`) |
| **Cancel** | closes the chooser and keeps the project that was already open |

The chooser is gated on the query parameter: a plain launch (`/`) shows no chooser, which is how
the server-mode smoke harness opens straight into a project. `GET /?startup=1` is the smoke's
entry point (`scripts/ui-desktop-project-startup-smoke.cjs`).

### File dialogs

Every picker in the app — *Browse…*, *Open project file (.dk)…*, *Save project as .dk…*, the
settings/logger/Comparer/Intruder exports — goes through one layer, `App.pickDialog` (`dialogs.go`).
The Windows shipping build runs Wails in **server mode**, where the Wails dialog service is a stub
that fails with `file dialogs not available in server mode`, so dkproxy opens the OS dialog itself:
`dialogs_windows.go` calls the Vista+ `IFileOpenDialog` / `IFileSaveDialog` COM interfaces directly
(a folder picker is the open dialog with `FOS_PICKFOLDERS`), with no dependency on Wails. The dialog
is owned by the Chromium app window (`hostWindow`), so it appears on top of the app window it was
opened from. The WebView2 build keeps using the Wails dialogs.

Headless (server-mode harness) the call still reports `native dialog not ready` / the Wails 422 —
smokes must not click a picker button. The real dialogs are driven by
`scripts/ui-desktop-native-dialog-smoke.cjs` (opt in with `DKPROXY_NATIVE_DIALOG_SMOKE=1` against a
chromiumhost build; it uses `scripts/win-dialog.ps1` to look at and message the OS window).

### Deviations from Burp

* "Temporary project in memory" is a scratch project in a temporary **folder** (SQLite cannot be
  purely in RAM here), deleted on close — not literally in memory.
* Burp's *Cancel* quits; here it keeps the currently open project (the app is already running in
  server mode under the smoke harness, and quitting there would be destructive).
* Burp's screen also lists its own project files; dkproxy lists recent projects and `.dk` files.

## Implementation map

| piece | file |
|---|---|
| bundle format, save/open, startup bindings, launch-arg parser | `bundle.go` |
| open options (trust / register / temp), temp cleanup, project info `Temp` | `app.go`, `models.go` |
| pause gate in the auto-backup ticker | `backup.go` (`restartAutoBackup`), `bundle.go` (`SetAutomationPaused`, `ResumeAutomatedTasks`) |
| `.dk` association | `fileassoc.go`, `fileassoc_windows.go`, `fileassoc_other.go`, `build/windows/nsis/project.nsi` |
| startup URL, second instance, native File menu entries | `main.go` |
| chooser UI, project-menu entries, project-change poll | `frontend/src/main.js`, `frontend/src/style.css` |
| tests | `bundle_test.go`, `scripts/ui-desktop-project-startup-smoke.cjs` |

## Projects & data

- A **project is a folder**. dkproxy writes `dkproxy.db` (SQLite WAL), `dkproxy.db-wal`/`-shm`,
  and `ca/dkproxy-ca.pem` + `ca/dkproxy-ca-key.pem` there. New projects default to
  `<UserConfigDir>\dkproxy\projects\<name>` (Windows: `%APPDATA%\dkproxy\projects\<name>`).
- `projects.json` in `<UserConfigDir>\dkproxy\` stores recent projects. The app opens the most
  recent existing project at startup, or creates `default` on first launch.
- **Auto-save:** every captured flow, Repeater tab and settings change is written immediately;
  there is no separate Save button for the project.
- **Open existing:** project button (top-left) → recent list, or “Open existing project folder…”
  (native folder dialog). “New project” creates a new folder.
- **CA:** each project has its own CA. Settings → Certificate authority shows its path/PEM and
  Export CA certificate opens a native save dialog. The private key is `0600` and never sent to
  the frontend.
- **External browser:** set your normal browser's HTTP + HTTPS proxy to the address shown in the
  top bar (default `127.0.0.1:8080`; if 8080/8081 is busy the app automatically falls back to
  `18080`–`18083` and persists the port). Install/trust the exported CA for HTTPS interception.
  No Chromium is bundled.
