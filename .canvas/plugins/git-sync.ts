interface GitWorkspaceFile {
  path: string
  gitStatus?: 'M' | 'U' | 'A' | 'D'
}

interface GitSyncContext {
  session: {
    mode: 'local' | 'parallel' | 'live'
    branch: string | null
    lastCheckpointAt: number | null
  }
  workspaceFiles: GitWorkspaceFile[]
}

interface GitSyncBridge {
  sendPatch: (patch: Record<string, unknown>) => Promise<void>
}

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'git-sync',
  name: 'Git Sync',
  version: '1.1.0',
  contractVersion: '1.0' as const,
  category: 'developer' as const,
  zone: 'top-bar' as const,
  description: 'Branches, worktrees, checkpoints, git file badges, and push controls.',
  commands: [
    {
      id: 'checkpoint-now',
      label: 'Create design checkpoint',
      run: () => [{ type: 'session-checkpoint' as const, message: 'studio: save design checkpoint' }],
    },
    {
      id: 'push-branch',
      label: 'Push current branch',
      run: () => [{ type: 'git-push' as const }],
    },
  ],
  panel(ctx: GitSyncContext) {
    const dirtyFiles = ctx.workspaceFiles.filter((f) => Boolean(f.gitStatus))
    const dirtyHtml = dirtyFiles
      .slice(0, 15)
      .map(
        (f) =>
          `<div class="doop-row-between" style="padding:3px 0;border-bottom:1px solid var(--doop-border)">` +
          `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--doop-mono);font-size:10px">${esc(f.path)}</span>` +
          `<span class="doop-badge doop-badge-brand">${esc(f.gitStatus ?? '')}</span>` +
          `</div>`,
      )
      .join('')

    return {
      title: 'Git & Session Sync',
      html:
        `<div class="doop-stack">` +
        `<div class="doop-section">` +
        `<div class="doop-row-between"><span class="doop-muted">Branch</span><span class="doop-badge doop-badge-brand">${esc(ctx.session.branch ?? 'detached / local')}</span></div>` +
        `<div class="doop-row-between"><span class="doop-muted">Mode · Dirty</span><span class="doop-badge">${esc(ctx.session.mode)} · ${dirtyFiles.length}</span></div>` +
        `</div>` +
        `<div class="doop-section">` +
        `<div class="doop-row">` +
        `<input id="gs-branch-name" class="doop-input" type="text" placeholder="feat/explore-v2" style="flex:1" />` +
        `<button id="gs-create-branch" type="button" class="doop-btn doop-btn-primary doop-btn-sm">Branch</button>` +
        `</div>` +
        `<label class="doop-row" style="font-size:11px;cursor:pointer"><input id="gs-worktree" type="checkbox" checked /> Create isolated worktree</label>` +
        `<div class="doop-row">` +
        `<input id="gs-commit-msg" class="doop-input" type="text" value="studio: design checkpoint" style="flex:1" />` +
        `<button type="button" id="gs-checkpoint" class="doop-btn doop-btn-sm">Checkpoint</button>` +
        `</div>` +
        `<button type="button" class="doop-btn" data-patch='{"type":"git-push"}'>Push Branch</button>` +
        `</div>` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Working Tree (${dirtyFiles.length})</span></div>` +
        (dirtyHtml || `<span class="doop-muted">Clean working tree.</span>`) +
        `</div>` +
        `</div>`,
    }
  },
  hydrate(root: HTMLElement, _ctx: GitSyncContext, bridge: GitSyncBridge) {
    root.querySelector('#gs-create-branch')?.addEventListener('click', () => {
      const name = (root.querySelector('#gs-branch-name') as HTMLInputElement | null)?.value.trim() ?? ''
      const useWorktree = Boolean((root.querySelector('#gs-worktree') as HTMLInputElement | null)?.checked)
      if (!name) return
      void bridge.sendPatch({ type: 'git-branch', name, useWorktree })
    })

    root.querySelector('#gs-checkpoint')?.addEventListener('click', () => {
      const message = (root.querySelector('#gs-commit-msg') as HTMLInputElement | null)?.value.trim() || undefined
      void bridge.sendPatch({ type: 'session-checkpoint', message })
    })
  },
}

export default plugin
