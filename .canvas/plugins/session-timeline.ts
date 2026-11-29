interface PluginContext {
  session: {
    mode: 'local' | 'parallel' | 'live'
    branch: string | null
    roomId: string | null
    peerCount: number
    lastCheckpointAt: number | null
  }
  tokenDiff: {
    summary: string
    added: Array<{ name: string }>
    edited: Array<{ name: string }>
  }
  artifacts: Array<{ id: string }>
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'session-timeline',
  name: 'Session Timeline',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  description: 'Track active Git branch / live room session state and create design-system checkpoints.',
  commands: [
    {
      id: 'checkpoint',
      label: 'Create Git checkpoint',
      run: () => [{ type: 'session-checkpoint' as const, message: 'checkpoint: session timeline snapshot' }],
    },
  ],
  panel(ctx: PluginContext) {
    const label =
      ctx.session.mode === 'live' && ctx.session.roomId
        ? 'Live Room: ' + ctx.session.roomId + ' (' + String(ctx.session.peerCount) + ' peers)'
        : ctx.session.branch
          ? 'Branch: ' + ctx.session.branch
          : 'Local Workspace'

    const lastCheckpoint = ctx.session.lastCheckpointAt
      ? new Date(ctx.session.lastCheckpointAt).toLocaleTimeString()
      : 'None yet'

    return {
      title: 'Session Timeline',
      html:
        '<div style="font-family:system-ui,sans-serif;font-size:12px;display:flex;flex-direction:column;gap:8px">' +
        '<div><strong>' +
        escapeHtml(label) +
        '</strong></div>' +
        '<div style="opacity:.8">' +
        escapeHtml(ctx.tokenDiff.summary) +
        ' · ' +
        String(ctx.artifacts.length) +
        ' artboards</div>' +
        '<div style="font-size:11px;opacity:.7">Last checkpoint: ' +
        escapeHtml(lastCheckpoint) +
        '</div>' +
        '<div>' +
        '<button data-patch="' +
        escapeHtml('{"type":"session-checkpoint","message":"checkpoint: studio session"}') +
        '" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(128,128,128,.35);background:transparent;cursor:pointer;font-size:11px">Save Checkpoint Commit</button>' +
        '</div>' +
        '</div>',
    }
  },
}

export default plugin
