# Research Notes (`docs/research/`)

This directory stores distilled findings promoted from the external **Google NotebookLM** research playground so architectural decisions remain traceable in Git alongside the codebase.

## Promoting a Research Note

Create `docs/research/<topic>.md` using the template below:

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

Concrete architectural or product decision made for Rosco Semantic Canvas, including trade-offs and rejected alternatives.

## Target Files

- `path/to/affected/file.ts` — brief note on what changes or follows this decision.
```
