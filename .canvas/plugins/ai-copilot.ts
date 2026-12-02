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

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'ai-copilot',
  name: 'AI Copilot',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  description: 'Local LLM studio assistant connected over loopback endpoints.',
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
    const selectedLabel = ctx.selectedNode
      ? `${ctx.selectedNode.frameId} / ${ctx.selectedNode.nodeId ?? ctx.selectedNode.selector ?? 'node'}`
      : (ctx.artifacts[0]?.name ?? 'No artboard')

    const messagesHtml =
      history.length === 0
        ? '<div style="padding:8px;border:1px dashed rgba(120,120,130,.35);border-radius:8px;opacity:.75">Send a prompt to your local Ollama / LM Studio loopback server, or use a quick studio action below.</div>'
        : history
            .slice(-10)
            .map(
              (entry) =>
                '<div style="padding:6px 8px;border-radius:8px;margin-bottom:6px;background:' +
                (entry.role === 'user' ? 'rgba(37,99,235,.08)' : 'rgba(113,113,122,.10)') +
                '">' +
                '<div style="font-size:10px;font-weight:600;opacity:.65;margin-bottom:2px">' +
                (entry.role === 'user' ? 'YOU' : 'COPILOT') +
                '</div>' +
                '<div style="white-space:pre-wrap">' +
                esc(entry.text) +
                '</div>' +
                '</div>',
            )
            .join('')

    return {
      title: 'AI Copilot',
      html:
        '<div style="display:flex;flex-direction:column;gap:8px">' +
        '<div style="padding:6px 8px;border-radius:8px;background:rgba(113,113,122,.08);font-size:11px">' +
        '<div><strong>Focus:</strong> ' +
        esc(selectedLabel) +
        '</div>' +
        '<div style="opacity:.75">' +
        esc(ctx.tokenDiff.summary) +
        ' · ' +
        String(ctx.artifacts.length) +
        ' artboards</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 96px;gap:6px">' +
        '<input id="copilot-endpoint" type="text" value="' +
        esc(draftEndpoint) +
        '" placeholder="http://127.0.0.1:11434/api/chat" style="padding:5px 7px;border:1px solid rgba(113,113,122,.3);border-radius:6px;font-size:11px" />' +
        '<input id="copilot-model" type="text" value="' +
        esc(draftModel) +
        '" placeholder="llama3.2" style="padding:5px 7px;border:1px solid rgba(113,113,122,.3);border-radius:6px;font-size:11px" />' +
        '</div>' +
        '<div id="copilot-history" style="max-height:220px;overflow:auto">' +
        messagesHtml +
        '</div>' +
        '<div style="display:flex;gap:4px;flex-wrap:wrap">' +
        '<button type="button" data-quick="Audit artboard spacing and contrast." style="padding:3px 7px;border:1px solid rgba(113,113,122,.3);border-radius:999px;background:transparent;cursor:pointer;font-size:10px">Audit spacing</button>' +
        '<button type="button" data-quick="Suggest CSS token improvements from tokens.css." style="padding:3px 7px;border:1px solid rgba(113,113,122,.3);border-radius:999px;background:transparent;cursor:pointer;font-size:10px">Suggest tokens</button>' +
        '</div>' +
        '<div style="display:flex;gap:6px">' +
        '<input id="copilot-prompt" type="text" value="' +
        esc(draftPrompt) +
        '" placeholder="Ask local copilot about selected frame..." style="flex:1;padding:6px 8px;border:1px solid rgba(113,113,122,.3);border-radius:6px;font-size:11px" />' +
        '<button id="copilot-send" type="button" style="padding:6px 10px;border:none;border-radius:6px;background:#18181b;color:#fff;cursor:pointer;font-size:11px">' +
        (busy ? 'Sending…' : 'Send') +
        '</button>' +
        '</div>' +
        '</div>',
    }
  },
  hydrate(root: HTMLElement, ctx: CopilotContext, bridge: CopilotBridge) {
    const endpointEl = root.querySelector('#copilot-endpoint') as HTMLInputElement | null
    const modelEl = root.querySelector('#copilot-model') as HTMLInputElement | null
    const promptEl = root.querySelector('#copilot-prompt') as HTMLInputElement | null
    const sendBtn = root.querySelector('#copilot-send') as HTMLButtonElement | null

    const rerender = () => {
      const rendered = plugin.panel(ctx)
      root.innerHTML = rendered.html
      plugin.hydrate(root, ctx, bridge)
    }

    endpointEl?.addEventListener('input', () => {
      draftEndpoint = endpointEl.value
    })
    modelEl?.addEventListener('input', () => {
      draftModel = modelEl.value
    })
    promptEl?.addEventListener('input', () => {
      draftPrompt = promptEl.value
    })

    for (const btn of Array.from(root.querySelectorAll('[data-quick]'))) {
      btn.addEventListener('click', () => {
        const text = btn.getAttribute('data-quick') ?? ''
        draftPrompt = text
        if (promptEl) promptEl.value = text
      })
    }

    const submit = async () => {
      const prompt = (promptEl?.value ?? draftPrompt).trim()
      if (!prompt || busy) return
      const endpoint = (endpointEl?.value ?? draftEndpoint).trim()
      const model = (modelEl?.value ?? draftModel).trim() || 'llama3.2'
      history.push({ role: 'user', text: prompt })
      draftPrompt = ''
      busy = true
      rerender()

      try {
        const systemSummary = `Artifacts: ${ctx.artifacts.map((a) => `${a.id}(${a.x},${a.y} ${a.width}x${a.height})`).join(', ')}; Selected: ${ctx.selectedNode ? `${ctx.selectedNode.frameId}:${ctx.selectedNode.nodeId ?? ctx.selectedNode.selector}` : 'none'}; Tokens: ${ctx.tokens
          .slice(0, 12)
          .map((t) => `${t.name}=${t.value}`)
          .join(', ')}`
        const res = await bridge.fetchLocal(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            stream: false,
            messages: [
              { role: 'system', content: systemSummary },
              { role: 'user', content: prompt },
            ],
          }),
        })
        if (res.ok) {
          let reply = res.body
          try {
            const parsed = JSON.parse(res.body) as {
              message?: { content?: string }
              response?: string
              choices?: Array<{ message?: { content?: string } }>
            }
            reply = parsed.message?.content ?? parsed.response ?? parsed.choices?.[0]?.message?.content ?? res.body
          } catch {
            /* keep raw body */
          }
          history.push({ role: 'assistant', text: reply })
        } else {
          history.push({
            role: 'assistant',
            text: `Loopback endpoint returned HTTP ${res.status}. Summary for local model (${model}):\n${systemSummary}`,
          })
        }
      } catch (err) {
        history.push({
          role: 'assistant',
          text: `Local endpoint unreachable (${err instanceof Error ? err.message : String(err)}). Start Ollama on 127.0.0.1:11434 or enter any loopback URL.`,
        })
      } finally {
        busy = false
        rerender()
      }
    }

    sendBtn?.addEventListener('click', () => {
      void submit()
    })
    promptEl?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault()
        void submit()
      }
    })
  },
}

export default plugin
