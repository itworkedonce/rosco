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

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function sendPatch(patch: Record<string, unknown>) {
  parent.postMessage({ source: 'sc-plugin-host', pluginId: 'git-sync', type: 'patch', patch }, '*')
}

const plugin = {
  id: 'git-sync',
  name: 'Git & Session Sync',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  category: 'developer' as const,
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
          '<div style="display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px solid rgba(128,128,128,.12);font-size:11px">' +
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
          esc(f.path) +
          '</span>' +
          '<strong style="color:#1d4ed8">' +
          esc(f.gitStatus ?? '') +
          '</strong>' +
          '</div>',
      )
      .join('')

    return {
      title: 'Git & Session Sync',
      html:
        '<div style="display:flex;flex-direction:column;gap:8px">' +
        '<div style="padding:8px;border:1px solid rgba(113,113,122,.25);border-radius:8px;font-size:11px">' +
        '<div><strong>Branch:</strong> <code>' +
        esc(ctx.session.branch ?? 'detached / local') +
        '</code></div>' +
        '<div><strong>Mode:</strong> ' +
        esc(ctx.session.mode) +
        ' · <strong>Dirty:</strong> ' +
        String(dirtyFiles.length) +
        '</div>' +
        '</div>' +
        '<div style="display:flex;gap:6px">' +
        '<input id="gs-branch-name" type="text" placeholder="feat/explore-v2" style="flex:1;padding:5px 7px;border:1px solid rgba(113,113,122,.3);border-radius:6px;font-size:11px" />' +
        '<button id="gs-create-branch" type="button" style="padding:5px 8px;border:none;border-radius:6px;background:#18181b;color:#fff;cursor:pointer;font-size:11px">Branch</button>' +
        '</div>' +
        '<label style="display:flex;align-items:center;gap:6px;font-size:11px"><input id="gs-worktree" type="checkbox" checked /> Create isolated worktree</label>' +
        '<div style="display:flex;gap:6px">' +
        '<input id="gs-commit-msg" type="text" value="studio: design checkpoint" style="flex:1;padding:5px 7px;border:1px solid rgba(113,113,122,.3);border-radius:6px;font-size:11px" />' +
        '<button type="button" id="gs-checkpoint" style="padding:5px 8px;border:1px solid rgba(113,113,122,.35);border-radius:6px;background:transparent;cursor:pointer;font-size:11px">Checkpoint</button>' +
        '</div>' +
        '<button type="button" data-patch=\'{"type":"git-push"}\' style="padding:6px 8px;border:1px solid rgba(113,113,122,.35);border-radius:6px;background:transparent;cursor:pointer;font-size:11px">Push Branch</button>' +
        '<div><div style="font-size:10px;font-weight:600;opacity:.65;margin-bottom:4px">WORKING TREE (' +
        String(dirtyFiles.length) +
        ')</div>' +
        (dirtyHtml || '<div style="opacity:.6;font-size:11px">Clean working tree</div>') +
        '</div>' +
        '</div>',
    }
  },
  hydrate(root: HTMLElement) {
    const createBtn = root.querySelector('#gs-create-branch') as HTMLButtonElement | null
    createBtn?.addEventListener('click', () => {
      const name = (root.querySelector('#gs-branch-name') as HTMLInputElement | null)?.value.trim() ?? ''
      const useWorktree = Boolean((root.querySelector('#gs-worktree') as HTMLInputElement | null)?.checked)
      if (!name) return
      sendPatch({ type: 'git-branch', name, useWorktree })
    })

    const checkpointBtn = root.querySelector('#gs-checkpoint') as HTMLButtonElement | null
    checkpointBtn?.addEventListener('click', () => {
      const message = (root.querySelector('#gs-commit-msg') as HTMLInputElement | null)?.value.trim() || undefined
      sendPatch({ type: 'session-checkpoint', message })
    })
  },
}

export default plugin
