# Phase 8: Senior Engineering Red-Team & Systems Stress Audit Report

**Branch:** `feat/phase8-senior-red-team-audit` (cut from `main` at `dcc29d86`)
**Scope:** Adversarial systems, concurrency, layout, component composition, export, sandbox security, and runtime fault-recovery audit across all 6 domains. (Visual/typography critiques and cold-start onboarding redesigns excluded per Phase 8 scope.)

---

## Executive Summary

| Domain                                | P0 (Blocker) | P1 (Major) | P2 (Minor) | Status           |
| ------------------------------------- | ------------ | ---------- | ---------- | ---------------- |
| 1. Undo Coalescing & Concurrency      | 2            | 1          | 0          | Fixed & Verified |
| 2. Box-Model-Aware Stage Manipulation | 2            | 1          | 0          | Fixed & Verified |
| 3. Component Slot & Scope Resilience  | 2            | 1          | 0          | Fixed & Verified |
| 4. Standalone Export Integrity        | 3            | 0          | 0          | Fixed & Verified |
| 5. Sandbox Hardening & Asset CORS     | 2            | 2          | 0          | Fixed & Verified |
| 6. Runtime Fault Recovery             | 2            | 1          | 0          | Fixed & Verified |
| **Total**                             | **13**       | **6**      | **0**      | **All Verified** |

---

## Domain 1 — Undo Coalescing & Concurrency (`AiUndoRingBuffer` + File Watcher + WS)

### F1.1 `[P0]` Uncoalesced `updateFrame` pushes exhaust the 20-entry `AiUndoRingBuffer` on rapid UI edits

- **Location:** `packages/design-engine/src/aiUndo.ts:16-43`, `server/localStore.ts:2308-2315`
- **Root Cause:** `AiUndoRingBuffer.push()` unconditionally appends a new `AiUndoSnapshot` and shifts old entries once `entries.length > 20`. `localStore.updateFrame()` calls `this.aiUndo.push(...)` on every HTML save (`patch.html !== prevHtml`) with no coalescing key or time window.
- **Reproduction:** Trigger 25 rapid `PATCH /api/frames/:id` updates (e.g., continuous arrow-key nudges, rapid pointer drags, or repeated Inspector edits) within 800 ms after an earlier AI edit. Every save creates a separate `AiUndoSnapshot`, evicting all prior AI undo checkpoints from the 20-entry ring buffer.
- **Planned Fix:** Extend `AiUndoRingBuffer.push()` with optional `{ coalesceKey?: string; coalesceWindowMs?: number }` (defaulting to non-coalescing when `coalesceKey` is omitted so distinct AI tool calls remain 1-to-1). Within the coalescing window (`800 ms`), retain the pre-burst `files` snapshot for previously captured paths while updating `intent` and `timestamp`. Pass `coalesceKey: \`ui-frame:\${frameId}\``for UI-originated`updateFrame` saves.

### F1.2 `[P0]` Debounced `uiEditFrame` / `uiEditToken` writes bypass `AiUndoRingBuffer`

- **Location:** `server/localStore.ts:1870-1962`
- **Root Cause:** `uiEditFrame()` and `uiEditToken()` update in-memory canvas/engine state and schedule a debounced disk flush via `DebouncedHashGuardedWriter`, but never record a coalesced pre-burst snapshot in `this.aiUndo`.
- **Reproduction:** Scrub a color/spacing token via `POST /api/canvases/default/tokens/ui-edit` or edit frame HTML via `POST /api/frames/:id/ui-edit`, flush to disk, and invoke `POST /api/undo-ai`. `undoLastAiEdit()` reports no undo entry for the burst (or reverts an unrelated earlier edit).
- **Planned Fix:** Capture pre-burst file content in `this.aiUndo.push()` with coalescing keys (`ui-edit:frame:${frameId}` / `ui-edit:tokens:${canvasId}`) and an `800 ms` coalescing window before mutating state, and broadcast `ai:undo-state`.

### F1.3 `[P1]` Missing `exceptClientId` self-echo exclusion and monotonic `updatedAt` guard on `frame:updated`

- **Location:** `server/index.ts:523-540, 991-999`, `server/localStore.ts:238-242, 1901-1905`, `src/lib/ws.ts:388-393`, `src/lib/store.ts:678-689`
- **Root Cause:** `PATCH /api/frames/:id`, `POST /api/frames/:id/ui-edit`, and `POST /api/canvases/:id/tokens/ui-edit` ignore `actor.clientId` when broadcasting (`broadcast()` is called without `exceptClientId`, and `localStore.emitBroadcast()` does not propagate `exceptClientId`). On the client, `ws.ts` passes every `frame:updated` straight to `upsertFrame()`, and `store.ts` `upsertFrame()` does not reject stale messages with `incoming.updatedAt < held.updatedAt`.
- **Reproduction:** Send rapid edits from client A (`clientId: "client-a"`): client A receives its own `frame:updated` echo back over WebSocket. Under out-of-order network/debounced delivery, an older `frame:updated` overwrites newer optimistic state in the store and bumps `tokenTick`.
- **Planned Fix:** Thread `actor.clientId` as `exceptClientId` through `PATCH /api/frames/:id`, `uiEditFrame`, `uiEditToken`, `localStore.emitBroadcast`, and `server/index.ts` `broadcast()`. Add a monotonic `updatedAt` guard in `store.ts` `upsertFrame()` (`held.updatedAt > incoming.updatedAt`) and self-echo suppression in `ws.ts` (`msg.actor.clientId === me && !msg.rerender` when local frame is at least as fresh).

---

## Domain 2 — Box-Model-Aware Stage Manipulation (`ElementMove`, `layers.ts`, `drop.ts`, `patcher.ts`)

### F2.1 `[P0]` `placeInFlow` with `flow.fromFlow` leaves stale `position: absolute` and offset properties

- **Location:** `src/lib/layers.ts:540-582`
- **Root Cause:** When `flow.fromFlow` is true, `placeInFlow()` only calls `style.removeProperty('translate')`, leaving behind any stale `position: absolute`, `position: fixed`, `left`, `top`, `right`, `bottom`, `inset`, `inset-block`, `inset-inline`, `float`, or `z-index`. Even when `flow.fromFlow` is false and inline `position` is empty, lines 571-581 set `position: relative !important` without removing stale inline `left`/`top`/`right`/`bottom`/`translate`.
- **Reproduction:** Call `moveElement(html, selector, target, { order: '0', fromFlow: true, flexItem: true })` on an element inside a Flex/Grid container that carries stale `position: absolute; left: 40px; top: 80px; translate: 10px 5px`. After the move, `position: absolute; left: 40px; top: 80px` remain on the element, pulling it out of Flex/Grid flow.
- **Planned Fix:** Unconditionally strip stale placement properties (`left`, `top`, `right`, `bottom`, `inset`, `inset-block`, `inset-inline`, `translate`, `float`) when placing in flow (both `fromFlow: true` and `fromFlow: false`), and remove `position: absolute`/`fixed` (and `z-index` when transitioning from floating, retaining `position: relative` only when `holdsPlaced(el)` is true).

### F2.2 `[P0]` `patcher.ts` `reorder_node` preserves stale `position: absolute` and `top`/`left` offsets inside Flex/Grid parents

- **Location:** `packages/design-engine/src/patcher.ts:434-480`
- **Root Cause:** `applyBatchDomPatch` handles `op === 'reorder_node'` purely by reparenting AST `childNodes` without inspecting whether the destination parent is a Flex or Grid container or stripping stale absolute-positioning inline styles (`position: absolute`, `left`, `top`, `right`, `bottom`, `inset`, `translate`, `float`).
- **Reproduction:** Call `applyBatchDomPatch` with `reorder_node` to move a pinned card (`style="position: absolute; top: 120px; left: 80px"`) into a `<section style="display: flex">` or `<div style="display: grid">`. The node remains `position: absolute; top: 120px; left: 80px` instead of snapping cleanly into Flex/Grid flow.
- **Planned Fix:** Detect Flex/Grid destination parents in `patcher.ts` (from inline `style` and matching document `<style>` rules) and strip stale `position: absolute`/`fixed`, `left`, `top`, `right`, `bottom`, `inset`, `inset-block`, `inset-inline`, `translate`, `float`, `z-index` when reordering into a Flex/Grid parent.

### F2.3 `[P1]` `layerPlacement` in `src/frame-runtime/drop.ts` skips cleanup for non-floating elements moved into Flex/Grid via Layers rail

- **Location:** `src/frame-runtime/drop.ts:161-177`
- **Root Cause:** When `display` includes `flex` or `grid`, `layerPlacement()` returns `null` if `!floating` (`position !== 'absolute' && position !== 'fixed'`). Consequently, `moveElement` skips `placeMoved` completely, leaving stale `left`, `top`, `translate`, or `inset` offsets on `position: relative` items moved via the Layers panel.
- **Reproduction:** Move a `position: relative; left: 30px; translate: 10px 0` element into a `display: flex` or `display: grid` parent via `layerPlacement` + `moveElement`. The offsets remain attached.
- **Planned Fix:** Return `{ order: '0', fromFlow: true, flexItem: display.indexOf('flex') !== -1 }` for non-floating items moving into Flex/Grid containers so `placeInFlow` normalizes them.

---

## Domain 3 — Component Slot & Scope Resilience (`componentStore.ts`, `renderer.ts`, `store.ts`)

### F3.1 `[P0]` `expandRoscoUseTagsInHtml` drops slot overrides and skips nested `<rosco-use>` tags

- **Location:** `server/componentStore.ts:690-725`
- **Root Cause:** `expandRoscoUseTagsInHtml()` collects `<rosco-use>` nodes in a single non-recursive pass and calls `buildExpandedInstanceFragment(def, props)`, completely discarding `useEl.childNodes` (default slot and `slot="..."` named slot overrides) and failing to recursively expand nested `<rosco-use>` tags inside component templates or slot content (and failing to hoist nested component `@scope` CSS).
- **Reproduction:** Render HTML with `<rosco-use component="outer-card"><span slot="badge">PRO</span><rosco-use component="inner-pill" label="Active"></rosco-use></rosco-use>`. `outer-card` renders with empty `<slot>` placeholders (losing `"PRO"` and `<rosco-use component="inner-pill">`), and `inner-pill` is never expanded or styled.
- **Planned Fix:** Extract a shared AST expansion helper handling `<slot>`, `<slot name="...">`, `[data-rosco-slot]`, `data-rosco-prop` bindings, host attribute merging, and recursive nested expansion up to `MAX_COMPONENT_DEPTH`, hoisting `@scope` CSS for every component in the expansion closure.

### F3.2 `[P0]` `expandFlatComponents` does not expand `<rosco-use component="...">` tags

- **Location:** `packages/design-engine/src/renderer.ts:266-363`
- **Root Cause:** `expandFlatComponents()` only matches custom tag names (`<ds-card>`) via `getComponentHtml(components, tag)` and ignores `<rosco-use component="...">`, leaving `<rosco-use>` unexpanded in `renderPreviewDocument()` and `renderComponentPreviewHtml()` and omitting their `@scope` CSS blocks from `<head>`.
- **Reproduction:** Put `<rosco-use component="ds-card"><p>Custom body</p></rosco-use>` into an artifact and call `renderPreviewDocument()`. The output contains raw `<rosco-use>` markup with no component template or `@scope` CSS.
- **Planned Fix:** Extend `expandFlatComponents()` to resolve `<rosco-use component="<slug>">` (applying prop attributes to `data-rosco-prop` bindings, projecting named/default `<slot>` and `data-rosco-slot` overrides, merging `class`/`style`, and recursing on nested `<rosco-use>` and custom tags with `@scope` CSS hoisting).

### F3.3 `[P1]` `DesignEngine` component file watcher misses artifacts using `<rosco-use component="...">` or transitive nested components

- **Location:** `packages/design-engine/src/store.ts:1005-1024`
- **Root Cause:** When `design-system/components/<tag>.html` changes on disk, the watcher only checks `entry.html.toLowerCase().includes(\`<\${tag}\`)`. Artifacts using `<rosco-use component="${tag}">`, `data-rosco-instance="${tag}"`, or an outer component that embeds `<rosco-use component="${tag}">`do not emit`artifact:upserted` reload events.
- **Reproduction:** Modify `design-system/components/inner-pill.html` on disk while an artifact uses `<rosco-use component="outer-card">` (which contains `<rosco-use component="inner-pill">`). No `artifact:upserted` event fires for the artifact.
- **Planned Fix:** Compute the reverse dependency closure of component tags referencing `tag` and match `<${dep}`, `component="${dep}"`, `component='${dep}'`, and `data-rosco-instance="${dep}"`.

---

## Domain 4 — Standalone Export Integrity (`frameExport.ts`, `frameCompose.ts`, `server/index.ts`)

### F4.1 `[P0]` Standalone HTML export leaves `<rosco-use>` tags unexpanded

- **Location:** `src/lib/frameExport.ts:308-311`, `shared/frameCompose.ts:55-85, 179-190`
- **Root Cause:** `downloadFrameHtml()` calls `composeFrame(html)`, which only scans for `data-rosco-instance="..."` and performs no `<rosco-use>` template expansion or slot projection.
- **Reproduction:** Export an HTML frame containing `<rosco-use component="ds-card"><span slot="title">Hi</span></rosco-use>`. Opening the exported `.html` file outside Rosco displays unstyled `<rosco-use>` elements.
- **Planned Fix:** Expand `<rosco-use>` (and nested components/slots/@scope CSS) during standalone HTML export via shared expansion logic (`server` endpoint + browser helper).

### F4.2 `[P0]` Standalone HTML export drops `tokens.css` variables & `@rosco-fonts` block while keeping broken `../tokens.css` links

- **Location:** `src/lib/frameExport.ts:308-311`, `shared/frameCompose.ts:186-188`
- **Root Cause:** Exported HTML retains `<link rel="stylesheet" href="../tokens.css" />` (which fails outside the dev server) and `composeFrame()` only emits a filtered subset of JS-object tokens via `tokensUsedBy()`, completely omitting the `/* @rosco-fonts:start */ ... /* @rosco-fonts:end */` block and any CSS rules/aliases from `tokens.css`.
- **Reproduction:** Add Google Fonts or custom `@font-face` rules via Fonts Manager (stored in `tokens.css` header block), export `starter.html` via `downloadFrameHtml`, and open the file offline. `../tokens.css` fails to load and custom `@font-face` / `@import` rules are missing.
- **Planned Fix:** Inline the full active `tokens.css` (including the `/* @rosco-fonts:start */ ... /* @rosco-fonts:end */` block) into `<style id="rosco-tokens" data-rosco-tokens>` and remove broken relative `tokens.css` `<link>` tags in standalone exports.

### F4.3 `[P0]` Standalone HTML export leaves `/assets/*`, `./assets/*`, `../assets/*`, `/assets/fonts/*`, `/_preview/assets/*`, and `/a/:id` unresolved

- **Location:** `src/lib/frameExport.ts:308-311`, `server/index.ts` (no standalone HTML export route)
- **Root Cause:** Relative and server-hosted image/font URLs in `<img src>`, `url(...)`, `<link href>`, and inlined `tokens.css` `@font-face` blocks are left as relative/root-relative paths that break when opened offline from disk.
- **Reproduction:** Reference `./assets/hero.png` or `/assets/fonts/custom.woff2` in an artifact or `tokens.css`, export standalone HTML, and open it via `file://` or outside the dev server: images and fonts fail to load.
- **Planned Fix:** Add a standalone HTML export builder (`server` route `GET /api/frames/:id/export.html` + `buildStandaloneFrameHtml` / async `downloadFrameHtml`) that resolves local asset/font paths (`/assets/*`, `./assets/*`, `../assets/*`, `/assets/fonts/*`, `/_preview/assets/*`, `/a/:id`) into self-contained `data:` URIs in both HTML attributes and CSS `url(...)` rules.

---

## Domain 5 — Sandbox Hardening & Asset CORS (`server/index.ts`, `PluginDock.tsx`, `pluginMessageGate.ts`)

### F5.1 `[P0]` Local asset and font routes lack CORS headers and `OPTIONS` preflight for `null`-origin sandboxed plugins

- **Location:** `server/index.ts:1489-1519, 2168-2193, 1285-1295`
- **Root Cause:** `serveWorkspaceFont` (`/assets/fonts/:filename`, `/_preview/assets/fonts/:filename`) and `serveWorkspaceAsset` (`/assets/:filename`, `/_preview/assets/:filename`) omit `Access-Control-Allow-Origin: *`, `Cross-Origin-Resource-Policy: cross-origin`, and `OPTIONS` preflight handlers. Because `PluginDock` uses `sandbox="allow-scripts"` without `allow-same-origin`, plugin iframes have `origin: "null"` and browser `fetch()` / WebGL texture / font loads fail CORS checks.
- **Reproduction:** From an `Origin: null` context, send `GET` or `OPTIONS` to `/assets/sample.png` or `/assets/fonts/font.woff2`. Response lacks `Access-Control-Allow-Origin: *` and `OPTIONS` returns 404/405.
- **Planned Fix:** Apply `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, HEAD, OPTIONS`, `Access-Control-Allow-Headers: *`, and `Cross-Origin-Resource-Policy: cross-origin` plus `OPTIONS` `204` handlers on all workspace asset, font, and `/a/:id` routes.

### F5.2 `[P0]` `PluginDock.tsx` `onMessage` does not validate `ev.source` against the target plugin's iframe `contentWindow`

- **Location:** `src/components/PluginDock.tsx:1142-1189`
- **Root Cause:** `onMessage` only checks `data.source === 'sc-plugin-host'` and `typeof data.pluginId === 'string'`, without verifying `ev.source === iframeRefs.current.get(pid)?.contentWindow`. Any frame-runtime iframe or another plugin can spoof `pluginId` to impersonate another plugin, inject stage overlays under its `pluginId`, or read/mutate workspace state.
- **Reproduction:** Post `{ source: 'sc-plugin-host', pluginId: 'studio-buddy', type: 'bridge-call', callId: '1', action: 'notify', payload: {} }` from a different iframe window; `PluginDock` executes it as `studio-buddy`.
- **Planned Fix:** Enforce `const expectedWindow = iframeRefs.current.get(pid)?.contentWindow; if (!expectedWindow || ev.source !== expectedWindow) return` (and verify `ev.origin === 'null' || ev.origin === window.location.origin` for sandboxed `srcDoc` frames).

### F5.3 `[P1]` `PluginDock` lacks a `PluginBridgeRateLimiter` for runaway `postMessage` loops

- **Location:** `src/components/PluginDock.tsx:1142-1189`, `src/lib/pluginMessageGate.ts`
- **Root Cause:** No rate limiting exists on incoming `bridge-call` / `patch` messages from plugin iframes. A tight loop in a plugin can saturate the host UI thread and local server APIs.
- **Reproduction:** Dispatch 200 `bridge-call` or `patch` messages synchronously from a plugin iframe; all 200 are processed immediately with zero throttling.
- **Planned Fix:** Add `PluginBridgeRateLimiter` in `src/lib/pluginMessageGate.ts` (sliding-window cap per `pluginId`, e.g., 60 messages per 1000 ms) and enforce it in `PluginDock.tsx` `onMessage`, returning structured rate-limit rejections for `bridge-call` and surfacing a runtime error state.

### F5.4 `[P1]` `buildSandboxSrcDoc` lacks global `error` and `unhandledrejection` handlers

- **Location:** `src/components/PluginDock.tsx:109-257`
- **Root Cause:** Only synchronous `panel()` / `hydrate()` calls inside `onmessage` are wrapped in `try/catch`. Async exceptions inside event handlers, timers, or unhandled promises escape without updating `#plugin-root` or notifying the host `runtimeErrors` map.
- **Reproduction:** Register a `setTimeout(() => { throw new Error('async boom') }, 10)` or unawaited rejected promise in `hydrate()`. The plugin error badge and Repair modal never appear.
- **Planned Fix:** Install `window.addEventListener('error', ...)` and `window.addEventListener('unhandledrejection', ...)` in `buildSandboxSrcDoc` to isolate exceptions, render an inline error `<pre>` in `#plugin-root`, and post `{ source: 'sc-plugin-host', pluginId, type: 'error', error }` to `parent`.

---

## Domain 6 — Runtime Fault Recovery

### F6.1 `[P0]` Malformed `.canvas/ui-theme.css` allows `</style>` breakouts, unclosed comments/braces, and modal/toast lockout

- **Location:** `server/uiThemeStore.ts:37-45, 74-90`, `src/lib/uiTheme.ts:143-171`
- **Root Cause:** `validateUiThemeCss()` only checks `typeof css === 'string'` and byte length (`256 KiB`). `applyUiThemeCss()` injects arbitrary CSS verbatim, allowing `</style` sequences, unclosed `/*` comments, unbalanced `{` braces, or rules targeting `html`, `body`, `#root`, `[role="dialog"]`, `[role="alertdialog"]`, or `[data-slot="toast"]` with `display: none` / `pointer-events: none` / `visibility: hidden`, locking the user out of Settings and recovery modals.
- **Reproduction:** Write `/* unclosed comment` or `</style><script>alert(1)</script>` or `[role="dialog"] { display: none !important; }` to `.canvas/ui-theme.css`. The CSS either corrupts downstream styling or hides modal/toast recovery UI; `?reset-ui` must still bypass cleanly.
- **Planned Fix:** Create shared `shared/uiThemeSanitize.ts` used by both `server/uiThemeStore.ts` and `src/lib/uiTheme.ts`: strip/reject `</style` tags, auto-close unclosed `/*` block comments, repair unbalanced `{` / `}` braces with structured diagnostics, and append a high-priority recovery safeguard protecting `html`, `body`, `#root`, `[role="dialog"]`, `[role="alertdialog"]`, and `[data-slot="toast"]` from display/visibility/pointer-event lockout while preserving `?reset-ui` bypass behavior.

### F6.2 `[P0]` Hanging or unreachable local Copilot endpoints lack `AbortController` cancellation and structured timeout codes

- **Location:** `src/lib/localCopilot.ts:202-339`, `src/lib/api.ts:150-159, 438-442`, `server/index.ts:1578-1678`, `src/components/PromptBar.tsx:446-462`, `src/components/LocalCopilotThread.tsx:118-184`
- **Root Cause:** `submitLocalCopilotPrompt()` creates no `AbortController`, provides no `cancelLocalCopilotPrompt()` / Stop button, and passes no `signal` to `api.copilotChat` / `api.pluginFetch`. On the server, `POST /api/copilot/chat` catches upstream `TimeoutError` (`AbortSignal.timeout(30_000)`) and returns `502` instead of `504`, and does not abort the upstream `fetch` when the client closes the HTTP connection.
- **Reproduction:** Point Copilot at a hanging local HTTP server that accepts connections without responding. The UI stays stuck with `busy: true` and a disabled submit button until the 30s server timeout expires, with no way to abort and an imprecise `502` status.
- **Planned Fix:** Add `AbortController` management (`cancelLocalCopilotPrompt()`, client-side request timeout, and `signal` forwarding in `api.copilotChat` / `api.copilotPing` / `api.pluginFetch`), surface a Stop button in `PromptBar.tsx` while busy, abort upstream `fetch` on client disconnect in `server/index.ts`, and return structured `400` / `403` / `502` / `504` error responses with clean UI recovery (`busy: false`, error message, `endpointStatus: 'offline'`).

### F6.3 `[P1]` `POST /api/copilot/chat` allows invalid/unbounded request bodies and lacks clear `400`/`504` handling on `ping`

- **Location:** `server/index.ts:1578-1678`
- **Root Cause:** `POST /api/copilot/chat` does not distinguish upstream timeout (`504`) from upstream connection refusal (`502`), and `POST /api/copilot/ping` does not return structured timeout metadata when a local server stalls past 2000 ms.
- **Reproduction:** Ping a stalled loopback socket and inspect response status/error details.
- **Planned Fix:** Return `504` on `TimeoutError`/`AbortError` from upstream `/api/copilot/chat`, `502` on connection errors, `400` on invalid/missing URLs or schemes, and preserve structured `{ ok, reachable, latencyMs, status, error }` on `/api/copilot/ping`.

---

## Stage 2 & Stage 3 Fix Verification

All 13 `P0` and 6 `P1` findings across Domains 1–6 have been remediated and verified via `scripts/verify-phase8.ts` and the full repository verification gate:

- **Domain 1 (Undo Coalescing & WS Concurrency):** `AiUndoRingBuffer.push()` coalesces rapid UI edits within an `800 ms` window (`coalesceKey`), `uiEditFrame` / `uiEditToken` record coalesced pre-burst snapshots, `actor.clientId` is propagated as `exceptClientId`, and `ws.ts` + `store.ts` enforce self-echo suppression and monotonic `updatedAt` guards.
- **Domain 2 (Box-Model-Aware Stage Manipulation):** `placeInFlow()` (`src/lib/layers.ts`), `layerPlacement()` (`src/frame-runtime/drop.ts`), and `reorder_node` (`packages/design-engine/src/patcher.ts`) strip stale `position: absolute`/`fixed` and offset properties (`left`, `top`, `right`, `bottom`, `inset`, `translate`, `float`, `z-index`) when placing or reordering into Flex/Grid parents.
- **Domain 3 (Component Slot & Scope Resilience):** `expandFlatComponents()` (`packages/design-engine/src/renderer.ts`) and `expandRoscoUseTagsInHtml()` (`server/componentStore.ts`) recursively expand nested `<rosco-use>` tags with named/default `<slot>` and `data-rosco-slot` projection, anchor prelude-less `@scope` CSS rules onto `.rosco-comp-<tag>`, and `DesignEngine` (`packages/design-engine/src/store.ts`) computes the reverse dependency closure for component file-watcher reloads.
- **Domain 4 (Standalone Export Integrity):** `renderStandaloneDocument()` + `GET/POST /api/frames/:id/export.html` + `downloadFrameHtml()` expand all `<rosco-use>` and nested components/slots/`@scope` CSS, strip broken relative `tokens.css` links, inline full `tokens.css` (preserving `/* @rosco-fonts:start */ ... /* @rosco-fonts:end */`), and resolve `/assets/*`, `/assets/fonts/*`, and `/a/:id` into self-contained `data:` URIs.
- **Domain 5 (Sandbox Hardening & Asset CORS):** `/assets/*`, `/_preview/assets/*`, `/assets/fonts/*`, and `/a/:id` serve `Access-Control-Allow-Origin: *`, `Cross-Origin-Resource-Policy: cross-origin`, and `OPTIONS` `204` preflights; `PluginDock.tsx` validates `ev.source === expectedWin` and `ev.origin`, applies `PluginBridgeRateLimiter` (`src/lib/pluginMessageGate.ts`), and installs global `error` and `unhandledrejection` handlers in `buildSandboxSrcDoc`.
- **Domain 6 (Runtime Fault Recovery):** `shared/uiThemeSanitize.ts` strips `</style>` breakouts, auto-closes unclosed comments/strings/braces, and protects `html`/`body`/`#root`/dialogs/toasts from CSS lockout while preserving `?reset-ui`; `localCopilot.ts`, `PromptBar.tsx`, and `server/index.ts` wire `AbortController` cancellation (`cancelLocalCopilotPrompt`), `res.on('close')` upstream abort, and structured `400`/`502`/`504` error handling.

### Verification Gate Results

- `bun run typecheck`: PASS
- `bun run build`: PASS
- `bunx oxlint --type-aware --deny-warnings && bunx eslint --max-warnings 0 --no-warn-ignored`: PASS
- `bunx prettier --check` (all touched files): PASS
- `bun run scripts/verify-phase4.ts`: PASS (`0.103 ms` write probe, `20/20` ring cap, `< 1 ms` undo)
- `bun run scripts/verify-phase5.ts`: PASS (`0.680 ms` TokenUsageIndex, `0.189 ms` diffSessionTokens)
- `bun run scripts/verify-phase6.ts`: PASS (`2.27ms` undo roundtrip, `0.38ms` reload2)
- `bun run scripts/verify-phase7.ts`: PASS (`4ms` copilot ping)
- `bun run scripts/verify-phase8.ts`: PASS (all 6 domains verified end-to-end)
- `bun run scripts/verify-mcp.ts`: PASS (`21/21` tools registered, `p50=1.29ms`, `p95=63.19ms`, `0` invalid JSON-RPC lines)
