# Rosco Semantic Canvas — Documentation Index

This directory is the canonical documentation hub for **Rosco Semantic Canvas**.

## Core Reference

- [ARCHITECTURE.md](./ARCHITECTURE.md) — Current-state system map: local-first HTML5 design engine, Bun server, `AiUndoRingBuffer`, 23-tool Local MCP server, Native Core vs. sandboxed `PluginDock` microkernel, Studio UI v2 tokens, and code style conventions.
- [ROADMAP.md](./ROADMAP.md) — Living milestone tracker covering completed Phases 0–9, the Doop → Rosco deep rename, active initiatives, and known baseline gaps.

## Plans & Research

- [plans/README.md](./plans/README.md) — Lifecycle for active implementation plans (`docs/plans/` → `docs/ROADMAP.md`).
- [plans/tauri-desktop.md](./plans/tauri-desktop.md) — Active plan for wrapping Rosco in a Tauri v2 desktop shell with sidecar lifecycle and clean HTML export.
- [research/README.md](./research/README.md) — Template for promoting external NotebookLM research findings into `docs/research/<topic>.md`.
- [research/space-floating-prompt-turn.md](./research/space-floating-prompt-turn.md) — Adopted stay-open floating prompt turn on `Space` with Save/Discard undo discipline.
- [research/artboard-restore-loading-ux.md](./research/artboard-restore-loading-ux.md) — Proposed future UX options for eliminating the white empty flash when restoring deleted artboards.

## Audits & History

- [rebrand-rosco.md](./rebrand-rosco.md) — Deep rename summary (`Doop → Rosco`, 2026-12-04) and post-rename verification baseline.
- [phase-8-red-team-report.md](./phase-8-red-team-report.md) — Senior engineering red-team & systems stress audit across 6 domains (13 P0, 6 P1 fixed & verified).
- [phase-9-audit-report.md](./phase-9-audit-report.md) — Full-codebase differential, ergonomics & plugin parity audit (`c5760ff9..db6151d0`).

## Repository Entrypoints

- [AGENTS.md](../AGENTS.md) — Project map, orchestration policy, non-negotiable guardrails, and mandatory verification gate.
- [.agents/rules/](../.agents/rules/) — Architectural invariants (`architecture.md`, `architecture_guardrails.md`, `ui-slots.md`).
- [design-system/DESIGN.md](../design-system/DESIGN.md) — Design-system authoring rules for `design-system/tokens.css`, `artifacts/`, and `components/`.
