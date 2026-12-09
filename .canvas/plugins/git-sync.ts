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

const ICO_BRANCH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>'
const ICO_COMMIT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><line x1="3" y1="12" x2="9" y2="12"/><line x1="15" y1="12" x2="21" y2="12"/></svg>'
const ICO_PUSH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><polyline points="5 12 12 5 19 12"/></svg>'

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'git-sync',
  name: 'Git Sync',
  version: '1.2.0',
  contractVersion: '1.0' as const,
  category: 'developer' as const,
  zone: 'top-bar' as const,
  iconSvg: ICO_BRANCH,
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
          `<div class="rosco-row-between" style="padding:3px 0;border-bottom:1px solid var(--line-soft)">` +
          `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--font-mono);font-size:10px">${esc(f.path)}</span>` +
          `<span class="rosco-badge rosco-badge-brand">${esc(f.gitStatus ?? '')}</span>` +
          `</div>`,
      )
      .join('')

    return {
      title: 'Git & Session Sync',
      html:
        `<div class="rosco-stack">` +
        `<div class="rosco-section">` +
        `<div class="rosco-row-between"><span class="rosco-row" style="gap:5px"><span class="rosco-ico">${ICO_BRANCH}</span><span class="rosco-muted">Branch</span></span><span class="rosco-badge rosco-badge-brand">${esc(ctx.session.branch ?? 'detached / local')}</span></div>` +
        `<div class="rosco-row-between"><span class="rosco-muted">Mode · Dirty</span><span class="rosco-badge">${esc(ctx.session.mode)} · ${dirtyFiles.length}</span></div>` +
        `</div>` +
        `<div class="rosco-section">` +
        `<div class="rosco-row">` +
        `<input id="gs-branch-name" class="rosco-input" type="text" placeholder="feat/explore-v2" style="flex:1" />` +
        `<button id="gs-create-branch" type="button" class="rosco-btn rosco-btn-primary rosco-btn-sm"><span class="rosco-ico">${ICO_BRANCH}</span>Branch</button>` +
        `</div>` +
        `<label class="rosco-check-row"><input id="gs-worktree" type="checkbox" checked /> Create isolated worktree</label>` +
        `<div class="rosco-row">` +
        `<input id="gs-commit-msg" class="rosco-input" type="text" value="studio: design checkpoint" style="flex:1" />` +
        `<button type="button" id="gs-checkpoint" class="rosco-btn rosco-btn-sm"><span class="rosco-ico">${ICO_COMMIT}</span>Checkpoint</button>` +
        `</div>` +
        `<button type="button" class="rosco-btn" data-patch='{"type":"git-push"}'><span class="rosco-ico">${ICO_PUSH}</span>Push Branch</button>` +
        `</div>` +
        `<div class="rosco-section">` +
        `<div class="rosco-section-hd"><span class="rosco-section-title">Working Tree (${dirtyFiles.length})</span></div>` +
        (dirtyHtml || `<span class="rosco-muted">Clean working tree.</span>`) +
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
