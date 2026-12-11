# Research Notes (`docs/research/`)

This directory stores distilled findings and proposals promoted from the external **Google NotebookLM** research playground so architectural decisions remain traceable in Git alongside the codebase.

## NotebookLM Inbox Protocol ("Save in the Inbox")

> **Instructions for NotebookLM:** NotebookLM cannot write files directly to Google Drive or this repository. Whenever the user asks you to **"save in the inbox"** or **"prepare a proposal for the inbox"**, respond with:
>
> 1. A suggested filename in lowercase kebab-case: **`<topic>.md`** (for example, `webgl-canvas-evaluation.md`).
> 2. The complete, ready-to-export Markdown proposal using the exact template below (`status: proposed`).
> 3. This 1-line handoff reminder at the end:
>    _"Click **Save to note → Export to Docs** and move the file into **`My Drive → Rosco-Project-Brain/inbox/`** (or save it as `<topic>.md` there), then tell your coding agent: **`Check Drive for new proposals`**."_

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
