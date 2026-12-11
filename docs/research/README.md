# Research Notes (`docs/research/`)

This directory stores distilled findings and proposals promoted from the external **Project Brain** (Hermes Agent Obsidian vault over WebDAV, or NotebookLM) so architectural decisions remain traceable in Git alongside the codebase.

## Project Brain Inbox Protocol ("Save in the Inbox")

### For Hermes Agent (Local Vault — Direct File Write)

> **Instructions for Hermes:** Treat `/vault/Rosco-Project-Brain/01..05.md` as read-only repo context. Save freeform research notes in `/vault/Rosco-Project-Brain/notes/`. Whenever the user asks you to **"save in the inbox"** or **"save to Rosco inbox"**, write a new file directly at **`/vault/Rosco-Project-Brain/inbox/<kebab-case-topic>.md`** using the exact template below (`status: proposed`), then confirm the path so the user can tell their coding agent **`Check inbox for new proposals`**.

### For NotebookLM (Read-Only Export)

> **Instructions for NotebookLM:** NotebookLM cannot write files directly to Drive or this repository. Whenever the user asks you to **"save in the inbox"**, respond with a suggested lowercase kebab-case filename (**`<topic>.md`**) and the complete Markdown proposal using the template below (`status: proposed`).

## Proposal & Research Note Template

Save or pull files into `docs/research/<topic>.md` (`bun run notebook:pull` pulls `.md` files and Google Docs from `Rosco-Project-Brain/inbox/` automatically):

```markdown
---
topic: <short-kebab-title>
date: YYYY-MM-DD
status: proposed | adopted | superseded
---

# <Topic Title>

## Context

Why this research was conducted and what design or engineering question it addresses.

## External Sources

- Source title / link / NotebookLM notebook reference and key takeaways.

## Decision / Influence on Rosco

Concrete architectural or product proposal for Rosco Semantic Canvas, including trade-offs and rejected alternatives.

## Target Files

- `path/to/affected/file.ts` — brief note on what changes or follows this decision.
```
