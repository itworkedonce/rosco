---
name: upstream-doop-audit
description: Fetches new upstream doop-design/doop releases and commits since the last audited watermark, evaluates each change against Rosco's current architecture and roadmap stage, rates adoption priority (Tiers 1-4), and proposes a disjoint-file Hydrogen implementation plan. Activate when the user asks to check doop updates, audit upstream doop releases, compare with upstream, or run upstream-doop-audit.
---

# Upstream Doop Audit & Implementation Planner

Use this workflow whenever the developer asks to check for new upstream `doop-design/doop` releases/fixes, evaluate what fits Rosco's current dev stage, and propose an implementation plan.

## 1. Pull Latest Upstream Digest

Run the tracker script to fetch `upstream/main` and GitHub releases since the watermark stored in `.agents/skills/upstream-doop-audit/state.json`:

```bash
bun run upstream:check
```

Useful flags:

- `bun run upstream:check -- --since <tag-or-sha>` — override the watermark baseline.
- `bun run upstream:check -- --no-fetch` — inspect already-fetched `upstream/main` offline.
- `bun run upstream:check -- --json` — structured JSON output.

If `ahead_by === 0` (no new upstream commits since `lastAuditedSha`), report that Rosco is up to date with `lastAuditedSha` / `lastAuditedRelease` and stop.

## 2. Ground Against Rosco's Current Dev Stage

Before rating any upstream item, verify Rosco's live state (never guess):

1. Read `docs/ROADMAP.md`, `docs/ARCHITECTURE.md`, and active plans under `docs/plans/` (e.g., `docs/plans/tauri-desktop.md`) to see what phase/features are currently active.
2. For each non-trivial upstream commit or release item in `canvas/editor`, `frame-runtime`, `mcp/server`, or `desktop`, inspect the actual upstream diff (`git show <sha>`) and grep/read the corresponding Rosco files to confirm whether Rosco still shares that code or already solved it differently.

## 3. Rate Every Upstream Change (4-Tier Rubric)

Classify every upstream release note and post-release commit into 4 tiers:

- **Tier 1 — Must-Adopt (9–10/10):** Confirmed bugs, data-loss races, 60fps perf regressions, or local-first/offline hygiene improvements in code Rosco still shares (`Stage.tsx`, `FrameView.tsx`, `LayersPanel.tsx`, `frame-runtime/`, `store.ts`, `server/index.ts`, `server/localStore.ts`).
- **Tier 2 — High-Value UX / Tooling (7–8.5/10):** Plain-HTML5 canvas ergonomics, editor polish, or Local MCP improvements that fit Rosco cleanly without cloud coupling.
- **Tier 3 — Conditional / Adapt (4–6.5/10):** Ideas to fold into active plans (e.g., Tauri desktop fixes into `docs/plans/tauri-desktop.md`), implement as a sandboxed `PluginDock` plugin instead of core chrome, or adapt selectively to `cliHarness.ts` / `copilotAdapter.ts`.
- **Tier 4 — Skip / Not Applicable (0–3/10):** Changes tied to subsystems Rosco intentionally stripped or replaced:
  - Postgres / PGlite / multi-tenant DB scaling
  - Auth, accounts, admin, folders/ACLs/approvers, public share links
  - iOS / mobile native app (`ios/`, BlitzKit)
  - PostHog telemetry/error tracking & cloud dashboard thumbnails
  - Cloud Doop Agent billing / remote OAuth MCP

## 4. Propose a Disjoint-Wave Implementation Plan

Present a concise, scannable Markdown report with:

1. **Range audited:** `lastAuditedSha..upstreamHead` and releases covered.
2. **Tiered rating tables (Tiers 1–4)** with clickable file links to affected Rosco files.
3. **Recommended Execution Plan** structured for cost-efficient delegation:
   - Partition Tier 1 & Tier 2 items into **parallel waves with strictly disjoint file ownership** so workers can run on **Gemini 4 Hydrogen** (`gemini-4-hydrogen`) without merge conflicts.
   - Always isolate heavily-shared files (especially `src/components/FrameView.tsx` and `src/components/ElementMove.tsx`) into a dedicated wave.
   - Explicitly flag required Rosco adaptations: translate `doop:` frame-runtime messages and `data-doop-*` attributes to `rosco:` / `data-rosco-*`, preserve Rosco-only features (`PluginDock`, `FloatingPromptTurn`, `data-slot`, `--ui-*`, `api.patchLayout`), and never touch live runtime files (`.canvas/layout.json`, `.canvas/plugins.config.json`, `design-system/*`).
4. Ask whether to execute the proposed plan (or a subset) now.

## 5. Advance the Watermark After Review / Implementation

Once the user finishes porting (or explicitly skips) the audited range, advance the watermark so future audits only evaluate newer commits:

```bash
bun run upstream:mark -- --note "Brief summary of adopted/deferred items"
```

Then run `bun run verify:fast` (and `bun run notebook:sync` if any `docs/` files were updated).
