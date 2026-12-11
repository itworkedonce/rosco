---
name: notebook-sync
description: Synchronizes repository documentation with the external Google NotebookLM research playground via Google Drive and pulls/promotes proposals from Drive inbox into docs/research/. Activate when syncing project docs outbound, checking Drive for new proposals, or pulling NotebookLM research insights inbound.
---

# Notebook Sync

## Outbound (Repo -> Drive -> NotebookLM)

1. Ensure `AGENTS.md`, `.agents/rules/*`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, and `docs/plans/*` are current.
2. Preview the compiled bundles in `.notebook-bundle/` with `bun run notebook:sync -- --dry-run`.
3. Run `bun run notebook:sync` to generate the 5 compiled Markdown bundles and push them as native `.md` files via `rclone` (when configured).

## Inbound (Drive `inbox/` / NotebookLM -> Repo)

1. When the user asks to **check Drive for new proposals** or **pull ideas from NotebookLM**, run `bun run notebook:pull` (pulls `.md` files and Google Docs exported as `.md` from `<ROSCO_NOTEBOOK_REMOTE>/inbox` into `docs/research/<topic>.md`).
2. Read any `NEW` or `UPDATED` files in `docs/research/`, ensure they follow `docs/research/README.md` (`topic`, `date`, `status` frontmatter; `Context`, `External Sources`, `Decision / Influence on Rosco`, `Target Files`), and link new docs from `docs/INDEX.md`.
3. Run `bun run doc-lint`, then summarize the proposal(s) and propose a concise file-by-file plan if the user wants to implement one.
4. After adopting or updating research docs, run `bun run notebook:sync` so `04-audits-and-research.md` stays fresh.

## Gotchas

- **Never commit `.notebook-bundle/`:** It is a generated output directory and must remain gitignored.
- **High-signal summaries only:** Keep bundled docs concise and architectural rather than dumping raw source code.
- **Preserve manual NotebookLM sources:** Only the 5 synced Drive `.md` files update in place; existing manual notes, `inbox/` files, and NotebookLM sources remain untouched.
