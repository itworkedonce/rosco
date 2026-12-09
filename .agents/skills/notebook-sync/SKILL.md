---
name: notebook-sync
description: Synchronizes repository documentation with the external Google NotebookLM research playground via Google Drive and promotes research insights back into the codebase. Activate when syncing project docs outbound or recording NotebookLM architectural decisions inbound.
---

# Notebook Sync

## Outbound (Repo -> Drive -> NotebookLM)

1. Ensure `AGENTS.md`, `.agents/rules/*`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, and `docs/plans/*` are current.
2. Preview the compiled bundles in `.notebook-bundle/` with `bun run notebook:sync -- --dry-run` (or `--dry-run`).
3. Run `bun run notebook:sync` to generate the 5 compiled Markdown bundles and push them as native `.md` files via `rclone` (when configured).

## Inbound (NotebookLM -> Repo)

1. Distill the research insight or ADR into `docs/research/<topic>.md` following `docs/research/README.md` (`topic`, `date`, `status` frontmatter; `Context`, `External Sources`, `Decision / Influence on Rosco`, `Target Files`).
2. Link the new decision doc from `docs/INDEX.md`.
3. Run `bun run doc-lint` to validate links and formatting.

## Gotchas

- **Never commit `.notebook-bundle/`:** It is a generated output directory and must remain gitignored.
- **High-signal summaries only:** Keep bundled docs concise and architectural rather than dumping raw source code.
- **Preserve manual NotebookLM sources:** Only the 5 synced Drive docs update in place; existing manual notes and sources in NotebookLM remain untouched.
