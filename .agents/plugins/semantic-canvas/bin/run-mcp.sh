#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../../../.." && pwd)"
cd "$REPO_ROOT"

if command -v bun >/dev/null 2>&1; then
  exec bun run packages/local-mcp/src/stdio.ts
fi

if [ -x "${HOME}/.bun/bin/bun" ]; then
  exec "${HOME}/.bun/bin/bun" run packages/local-mcp/src/stdio.ts
fi

if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
  if [ "$NODE_MAJOR" -ge 22 ]; then
    exec node packages/local-mcp/src/stdio.ts
  fi
fi

# Fallback for non-login shells where nvm isn't on PATH
for candidate in "${HOME}"/.nvm/versions/node/v*/bin/node; do
  if [ -x "$candidate" ]; then
    NODE_MAJOR="$("$candidate" -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
    if [ "$NODE_MAJOR" -ge 22 ]; then
      exec "$candidate" packages/local-mcp/src/stdio.ts
    fi
  fi
done

echo "[semantic-canvas-mcp] Neither bun nor Node >=22 was found." >&2
exit 1
