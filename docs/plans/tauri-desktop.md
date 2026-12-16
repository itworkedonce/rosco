# Tauri v2 Desktop Shell & Sidecar Lifecycle (`feat/tauri-desktop`)

### Orchestrator (Neon) Delegation Plan

- **Neon (Architect & Reviewer):** Inspect `package.json`, `vite.config.ts`, `server/index.ts`, and `packages/local-contracts/src/index.ts` to design the Tauri v2 configuration (`src-tauri/tauri.conf.json`), sidecar startup/shutdown handshake, and workspace-switching API endpoint before editing.
- **Hydrogen (Executor):** Scaffold `src-tauri/`, install `@tauri-apps/api`, `@tauri-apps/cli`, `@tauri-apps/plugin-dialog`, and `@tauri-apps/plugin-fs`, implement the sidecar lifecycle + `POST /api/workspace/open` + clean HTML export endpoint, and run `bun run typecheck`, `bun run build`, and `cargo check` / `bun run tauri build --debug`.
- **Neon (Final Gate):** Verify that the desktop shell starts the sidecar cleanly, switches workspaces via native dialog, updates `.rosco-runtime.json`, exports clean HTML without `data-rosco-id` attributes, and terminates the sidecar cleanly on window close before merging `feat/tauri-desktop` into `main`.

---

Goal: Wrap the local-first HTML5 design engine and canvas in a native Tauri v2 desktop shell with automatic sidecar server lifecycle, native workspace switching, and clean production HTML export.

### 1. Branch Setup

- Confirm prerequisite work is merged into `main` with a clean working tree, then create and switch to `feat/tauri-desktop`:
  `git checkout -b feat/tauri-desktop`

### 2. Initialize Tauri v2 & Security Capabilities

- Install `@tauri-apps/cli` (devDependency) and `@tauri-apps/api`, `@tauri-apps/plugin-dialog`, `@tauri-apps/plugin-fs` via `bun add`.
- Scaffold `src-tauri/` (`Cargo.toml`, `tauri.conf.json`, `src/main.rs`, `src/lib.rs`, `capabilities/default.json`).
- Configure `tauri.conf.json`:
  - `build.beforeDevCommand`: `"bun run dev"`
  - `build.devUrl`: `"http://localhost:4300"`
  - `build.beforeBuildCommand`: `"bun run build && bun run build:sidecar"`
  - `build.frontendDist`: `"../dist"`
  - Restrict CSP strictly to `'self' http://127.0.0.1:* ws://127.0.0.1:* data: blob:`.
  - Enable `dialog:default` and `fs:default` capabilities only.

### 3. Sidecar Server Lifecycle & Dynamic Workspace Switching

- Add `"build:sidecar": "bun build --compile server/index.ts --outfile src-tauri/binaries/rosco-server-$(rustc -vV | sed -n 's|host: ||p')"` to `package.json`.
- In `src-tauri/src/lib.rs`:
  - Spawn the `rosco-server` sidecar on app startup, poll for `.rosco-runtime.json` readiness before showing the main window, and kill the child process cleanly in `RunEvent::Exit` / `ExitRequested`.
  - Add a native application menu bar (`File -> Open Workspace…`, `File -> Export Production HTML…`, `View -> Reload Canvas`).
- In `server/` and `packages/design-engine/`:
  - Verify/extend `POST /api/workspace/open` accepting `{ workspaceRoot: string }`, dynamically re-initializing `packages/design-engine` on `<workspaceRoot>/design-system`, updating `.rosco-runtime.json`, and broadcasting a workspace-reload event over WebSocket.
  - Add `POST /api/export/html` that outputs standalone HTML5 + `tokens.css` with all internal `data-rosco-id` attributes stripped.
- Wire a top-bar workspace switcher and export button in `src/` that invoke `@tauri-apps/plugin-dialog` when `window.__TAURI_INTERNALS__` is present (falling back gracefully in browser dev mode).

### 4. Mandatory Verification & Merge

1. Run `bun run typecheck` and `bun run build` with zero errors.
2. Verify `bun run build:sidecar` produces an executable sidecar binary and that launching it starts the HTTP/WS server, writes `.rosco-runtime.json`, and exits cleanly on `SIGTERM`.
3. Verify `POST /api/workspace/open` switches active `design-system/` directories cleanly and `POST /api/export/html` strips `data-rosco-id` attributes while preserving valid HTML5 and `tokens.css` references.
4. Run `cargo check` inside `src-tauri/` (and `bun run tauri build --debug` if system WebKit/MSVC toolchains are installed in the active environment).
5. Commit all changes to `feat/tauri-desktop`, merge into `main` (`git checkout main && git merge --no-ff feat/tauri-desktop`), and report verification results.

### 5. Upstream Tauri Lessons to Include

- **Linux/Windows pinch-zoom (`doop-design/doop#897`):** WebKitGTK on Linux lacks reliable trackpad pinch-zoom, so target Tauri's Chromium/CEF runtime for Linux pinch-zoom support (verifying GTK 4 dependencies) and enable touchpad zoom handling on Windows.
- **macOS menu shortcut isolation (`doop-design/doop#859`):** Avoid binding plain typing keys (`N`, `⇧N`, `[`, tool letters, `⌫`, arrows) as AppKit menu key equivalents unless guarded by an `NSEvent` local key monitor (or restrict key equivalents to `⌘`/`⌃`/`⌥` chords) so typing inside a frame or text field never triggers native menu actions.
- **`⌘N` new canvas & working-agent tab indicators (`#822`, `98dfb0b`):** Wire `⌘N` / `Ctrl+N` (including key relay from frame iframes) to open a new canvas tab, and display working-agent status indicators on desktop canvas tabs without joining inactive rooms.
