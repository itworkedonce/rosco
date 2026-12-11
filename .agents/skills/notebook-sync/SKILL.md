---
name: notebook-sync
description: Synchronizes repository documentation with the external Project Brain (Hermes Obsidian vault via WebDAV or Google Drive) and pulls/promotes proposals from the remote inbox into docs/research/. Activate when syncing project docs outbound, checking the inbox/Hermes/Drive for new proposals, or pulling external research insights inbound.
---

# Project Brain & Notebook Sync

## Outbound (Repo -> Remote Vault / Project Brain)

1. Ensure `AGENTS.md`, `.agents/rules/*`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, and `docs/plans/*` are current.
2. Preview the compiled bundles in `.notebook-bundle/` with `bun run notebook:sync -- --dry-run`.
3. Run `bun run notebook:sync` to generate the 5 compiled Markdown bundles and push them as native `.md` files to `ROSCO_NOTEBOOK_REMOTE` (e.g., `heyo:Rosco-Project-Brain` via WebDAV) using `rclone`.

## Inbound (Remote `inbox/` / Hermes Vault -> Repo)

1. When the user asks to **check inbox / Hermes / Drive for new proposals** or **pull new ideas**, run `bun run notebook:pull` (pulls `.md` files from `<ROSCO_NOTEBOOK_REMOTE>/inbox` into `docs/research/<topic>.md` and archives pulled files to `<ROSCO_NOTEBOOK_REMOTE>/inbox/processed/` so they are never re-pulled or overwrite adopted docs).
2. Read any `NEW` or `UPDATED` files in `docs/research/`, ensure they follow `docs/research/README.md` (`topic`, `date`, `status` frontmatter; `Context`, `External Sources`, `Decision / Influence on Rosco`, `Target Files`), and link new docs from `docs/INDEX.md`.
3. Run `bun run doc-lint`, then summarize the proposal(s) and propose a concise file-by-file plan if the user wants to implement one.
4. **Lifecycle:** Keep `status: proposed` while iterating (never update rules/architecture docs mid-iteration). Once shipped, flip to `status: adopted` (updating architecture/roadmap/rules only if changed) and run `bun run notebook:sync`. If discarded, flip to `status: superseded` with a brief reason (or delete + unlink from `docs/INDEX.md`) and run `bun run notebook:sync`.

## Gotchas

- **Never commit `.notebook-bundle/`:** It is a generated output directory and must remain gitignored.
- **High-signal summaries only:** Keep bundled docs concise and architectural rather than dumping raw source code.
- **Preserve manual vault notes:** Only the 5 synced `01..05.md` files update in place; `inbox/` and `notes/` remain untouched.
