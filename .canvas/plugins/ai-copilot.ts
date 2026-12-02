interface CopilotArtifact {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
}

interface CopilotContext {
  artifacts: CopilotArtifact[]
  selectedNode: { frameId: string; selector?: string; nodeId?: string; tag?: string } | null
  tokens: Array<{ name: string; value: string }>
  tokenDiff: { summary: string }
  activePlugins: string[]
}

interface CopilotBridge {
  fetchLocal: (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ) => Promise<{ ok: boolean; status: number; body: string }>
  applyBatchPatch: (artifactId: string, operations: Array<Record<string, unknown>>, intent: string) => Promise<unknown>
  notify: (message: string) => void
}

interface ChatEntry {
  role: 'user' | 'assistant'
  text: string
}

const history: ChatEntry[] = []
let draftEndpoint = 'http://127.0.0.1:11434/api/chat'
let draftModel = 'llama3.2'
let draftPrompt = ''
let busy = false
let showRules = false
let designRulesText = ''
let rulesLoading = false

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'ai-copilot',
  name: 'AI Copilot',
  version: '1.1.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  zone: 'right' as const,
  description: 'Local LLM studio assistant connected over loopback endpoints + DESIGN.md rule viewer & variations.',
  commands: [
    {
      id: 'summarize-canvas-context',
      label: 'Summarize studio context',
      run: (ctx: CopilotContext) => [
        {
          type: 'notify' as const,
          message: `Context: ${ctx.artifacts.length} artboard(s), ${ctx.tokens.length} token(s), ${ctx.activePlugins.length} plugin(s).`,
        },
      ],
    },
  ],
  panel(ctx: CopilotContext) {
    const selectedFrame = ctx.artifacts.find((a) => a.id === ctx.selectedNode?.frameId) ?? ctx.artifacts[0]

    const messagesHtml = history
      .slice(-8)
      .map(
        (m) =>
          `<div style="padding:7px 9px;border-radius:var(--doop-r-md);font-size:11px;line-height:1.4;white-space:pre-wrap;background:${
            m.role === 'user' ? 'color-mix(in srgb,var(--doop-brand) 12%,var(--doop-card))' : 'var(--doop-surface-alt)'
          };border:1px solid var(--doop-border)">` +
          `<div class="doop-section-title" style="margin-bottom:3px">${m.role === 'user' ? 'You' : 'Local AI'}</div>` +
          `${esc(m.text)}</div>`,
      )
      .join('')

    const rulesHtml = showRules
      ? `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">DESIGN.md Guidelines</span><button type="button" id="ai-refresh-rules" class="doop-btn doop-btn-sm">Refresh</button></div>` +
        `<pre style="margin:0;max-height:180px;overflow:auto;font-family:var(--doop-mono);font-size:10px;line-height:1.45;white-space:pre-wrap;color:var(--doop-muted)">${esc(
          rulesLoading ? 'Loading DESIGN.md…' : designRulesText || 'No DESIGN.md rules found.',
        )}</pre>` +
        `</div>`
      : ''

    return {
      title: 'AI Copilot',
      html:
        `<div class="doop-stack">` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd">` +
        `<span class="doop-section-title">Local Loopback Model</span>` +
        `<button type="button" id="ai-toggle-rules" class="doop-btn doop-btn-sm">${showRules ? 'Hide Rules' : 'DESIGN.md'}</button>` +
        `</div>` +
        `<input id="ai-endpoint" class="doop-input" value="${esc(draftEndpoint)}" placeholder="http://127.0.0.1:11434/api/chat" />` +
        `<div class="doop-row">` +
        `<input id="ai-model" class="doop-input" value="${esc(draftModel)}" placeholder="Model (e.g. llama3.2)" style="flex:1" />` +
        `<button type="button" id="ai-quick-var" class="doop-btn doop-btn-sm">+ Variation</button>` +
        `</div>` +
        `<span class="doop-muted">${esc(selectedFrame?.name ?? 'no artboard')} · ${ctx.tokens.length} tokens · ${esc(ctx.tokenDiff.summary)}</span>` +
        `</div>` +
        rulesHtml +
        `<div class="doop-stack" style="gap:6px">${messagesHtml || '<div class="doop-section"><span class="doop-muted">Ask your local Ollama/LM Studio server for layout refinements, copy updates, or JSON batch-patch operations.</span></div>'}</div>` +
        `<div class="doop-section">` +
        `<textarea id="ai-prompt" class="doop-textarea" rows="3" placeholder="Ask Copilot about the selected node or artboard…">${esc(draftPrompt)}</textarea>` +
        `<button type="button" id="ai-send" class="doop-btn doop-btn-primary" ${busy ? 'disabled' : ''}>${busy ? 'Running local inference…' : 'Send to Local Model'}</button>` +
        `</div>` +
        `</div>`,
    }
  },
  hydrate(root: HTMLElement, ctx: CopilotContext, bridge: CopilotBridge) {
    const rerender = () => {
      const rendered = plugin.panel(ctx)
      root.innerHTML = rendered.html
      plugin.hydrate(root, ctx, bridge)
    }

    const epInput = root.querySelector('#ai-endpoint') as HTMLInputElement | null
    const modelInput = root.querySelector('#ai-model') as HTMLInputElement | null
    const promptInput = root.querySelector('#ai-prompt') as HTMLTextAreaElement | null

    epInput?.addEventListener('input', () => {
      draftEndpoint = epInput.value
    })
    modelInput?.addEventListener('input', () => {
      draftModel = modelInput.value
    })
    promptInput?.addEventListener('input', () => {
      draftPrompt = promptInput.value
    })

    const loadRules = () => {
      rulesLoading = true
      rerender()
      void bridge
        .fetchLocal('/api/design-rules')
        .then((res) => {
          rulesLoading = false
          if (res.ok) {
            const parsed = JSON.parse(res.body) as { rules?: string; content?: string }
            designRulesText = parsed.content ?? parsed.rules ?? res.body
          } else {
            designRulesText = `HTTP ${res.status}`
          }
          rerender()
        })
        .catch((err: unknown) => {
          rulesLoading = false
          designRulesText = err instanceof Error ? err.message : String(err)
          rerender()
        })
    }

    root.querySelector('#ai-toggle-rules')?.addEventListener('click', () => {
      showRules = !showRules
      if (showRules && !designRulesText) {
        loadRules()
      } else {
        rerender()
      }
    })
    root.querySelector('#ai-refresh-rules')?.addEventListener('click', loadRules)

    root.querySelector('#ai-quick-var')?.addEventListener('click', () => {
      const base = ctx.artifacts.find((a) => a.id === ctx.selectedNode?.frameId) ?? ctx.artifacts[0]
      if (!base) return
      void bridge
        .applyBatchPatch(base.id, [{ op: 'clone_artboard', name: `${base.id}-var` }], `Create variation of ${base.id}`)
        .then(() => bridge.notify(`Cloned variation of ${base.name || base.id}`))
    })

    root.querySelector('#ai-send')?.addEventListener('click', () => {
      const prompt = (promptInput?.value ?? '').trim()
      if (!prompt || busy) return
      history.push({ role: 'user', text: prompt })
      draftPrompt = ''
      busy = true
      rerender()

      const systemContext =
        `You are a design engineer assistant inside Doop Studio. ` +
        `Selected frame: ${ctx.selectedNode?.frameId ?? ctx.artifacts[0]?.id ?? 'none'}, ` +
        `Selected node: ${ctx.selectedNode?.nodeId ?? 'none'} (<${ctx.selectedNode?.tag ?? 'frame'}>). ` +
        `Available tokens: ${ctx.tokens
          .slice(0, 12)
          .map((t) => `--${t.name}:${t.value}`)
          .join(', ')}.`

      void bridge
        .fetchLocal(draftEndpoint.trim(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: draftModel.trim() || 'llama3.2',
            stream: false,
            messages: [
              { role: 'system', content: systemContext },
              { role: 'user', content: prompt },
            ],
          }),
        })
        .then((res) => {
          busy = false
          if (!res.ok) {
            history.push({ role: 'assistant', text: `Endpoint ${res.status}: ${res.body.slice(0, 180)}` })
          } else {
            let reply = res.body
            try {
              const parsed = JSON.parse(res.body) as {
                message?: { content?: string }
                choices?: Array<{ message?: { content?: string } }>
                response?: string
              }
              reply = parsed.message?.content ?? parsed.choices?.[0]?.message?.content ?? parsed.response ?? res.body
            } catch {
              // raw body
            }
            history.push({ role: 'assistant', text: reply })
          }
          rerender()
        })
        .catch((err: unknown) => {
          busy = false
          history.push({
            role: 'assistant',
            text: `Connection error: ${err instanceof Error ? err.message : String(err)}`,
          })
          rerender()
        })
    })
  },
}

export default plugin
