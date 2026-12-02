import { useState } from 'react'
import { Eye, EyeOff, RotateCcw, Sparkles, Terminal } from 'lucide-react'
import {
  AGENT_PROVIDERS,
  resetAgentProviderProfile,
  setActiveAgentProvider,
  updateAgentProviderProfile,
  useAgentSettings,
  type AgentProviderId,
} from '../lib/agentSettings'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { CardDescription, CardHeader, CardRow, CardTitle, SettingsCard } from './ui/card'
import { CodeBlock } from './ui/code-block'
import { Input } from './ui/input'
import { Note } from './ui/note'

const MCP_SNIPPET = JSON.stringify(
  {
    mcpServers: {
      'semantic-canvas': {
        command: 'bun',
        args: ['run', 'mcp'],
      },
    },
  },
  null,
  2,
)

export function AgentsSettingsPane({ onNotice }: { onNotice?: (text: string) => void }) {
  const settings = useAgentSettings()
  const activeId = settings.activeProvider
  const activeMeta = AGENT_PROVIDERS.find((p) => p.id === activeId) ?? AGENT_PROVIDERS[0]!
  const profile = settings.providers[activeId]
  const [showKey, setShowKey] = useState(false)

  function handleSelectProvider(id: AgentProviderId): void {
    setActiveAgentProvider(id)
    setShowKey(false)
    const meta = AGENT_PROVIDERS.find((p) => p.id === id)
    if (meta) onNotice?.(`Copilot switched to ${meta.label}`)
  }

  return (
    <div className="flex flex-col gap-4">
      <SettingsCard className="mt-0">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <div>
              <CardTitle>AI Copilot Provider</CardTitle>
              <CardDescription>
                Choose a local loopback runner or enter an optional browser-local API key. Keys stay in{' '}
                <code className="font-mono text-label">localStorage</code> and are never uploaded to any cloud.
              </CardDescription>
            </div>
            <Badge tone={activeMeta.loopback ? 'success' : 'outline'} shape="tag">
              {activeMeta.loopback ? 'Loopback' : 'API Key'}
            </Badge>
          </div>
        </CardHeader>

        <CardRow label="Provider">
          <div className="flex basis-full flex-wrap gap-1.5">
            {AGENT_PROVIDERS.map((p) => {
              const selected = p.id === activeId
              return (
                <Button
                  key={p.id}
                  size="sm"
                  variant={selected ? 'primary' : 'ghost'}
                  className="h-7 gap-1.5 rounded-pill px-2.5 text-caption"
                  onClick={() => handleSelectProvider(p.id)}
                >
                  <Sparkles className="size-3" />
                  <span>{p.label}</span>
                </Button>
              )
            })}
          </div>
          <Note>{activeMeta.description}</Note>
        </CardRow>

        {activeMeta.presets.length > 0 && (
          <CardRow label="Model presets">
            <div className="flex basis-full flex-wrap gap-1.5">
              {activeMeta.presets.map((preset) => {
                const selected = profile.model === preset
                return (
                  <Button
                    key={preset}
                    size="sm"
                    variant={selected ? 'primary' : 'ghost'}
                    className="h-7 font-mono text-caption"
                    onClick={() => updateAgentProviderProfile(activeId, { model: preset })}
                  >
                    {preset}
                  </Button>
                )
              })}
            </div>
          </CardRow>
        )}

        <CardRow
          label="Model ID"
          controlWidth="lg"
          control={
            <Input
              variant="mono"
              inputSize="sm"
              aria-label="Agent model ID"
              value={profile.model}
              onChange={(e) => updateAgentProviderProfile(activeId, { model: e.target.value })}
              placeholder={activeMeta.defaultModel}
            />
          }
        />

        <CardRow
          label="Endpoint URL"
          controlWidth="lg"
          control={
            <Input
              variant="mono"
              inputSize="sm"
              aria-label="Agent endpoint URL"
              value={profile.endpoint}
              onChange={(e) => updateAgentProviderProfile(activeId, { endpoint: e.target.value })}
              placeholder={activeMeta.defaultEndpoint}
            />
          }
          action={
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                resetAgentProviderProfile(activeId)
                onNotice?.(`Reset ${activeMeta.label} settings`)
              }}
            >
              <RotateCcw className="size-3.5" />
              <span>Reset</span>
            </Button>
          }
        />

        <CardRow
          label="Local API key"
          controlWidth="lg"
          control={
            <div className="flex items-center gap-1.5">
              <Input
                variant="mono"
                inputSize="sm"
                type={showKey ? 'text' : 'password'}
                aria-label="Provider API key"
                value={profile.apiKey}
                onChange={(e) => updateAgentProviderProfile(activeId, { apiKey: e.target.value })}
                placeholder={activeMeta.requiresKey ? 'sk-…' : 'Optional for local endpoints'}
              />
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                onClick={() => setShowKey((prev) => !prev)}
              >
                {showKey ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              </Button>
              {profile.apiKey && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    updateAgentProviderProfile(activeId, { apiKey: '' })
                    onNotice?.('Cleared API key')
                  }}
                >
                  Clear
                </Button>
              )}
            </div>
          }
        >
          <Note>
            {activeMeta.loopback
              ? 'Loopback endpoints route through /api/plugins/fetch (localhost-only).'
              : 'External endpoints relay directly through /api/copilot/chat with this key.'}
          </Note>
        </CardRow>
      </SettingsCard>

      <SettingsCard className="mt-0">
        <CardHeader>
          <div className="flex items-center gap-2">
            <Terminal className="size-4 text-ink-soft" />
            <div>
              <CardTitle>Local Stdio MCP</CardTitle>
              <CardDescription>
                Connect Claude Code, Cursor, or Codex directly to this workspace over stdio with zero auth tokens.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardRow label="stdio command">
          <div className="min-w-0 flex-1">
            <CodeBlock text={MCP_SNIPPET} />
            <Note className="mt-2">
              Run <code className="font-mono text-label">bun run mcp</code> in the workspace root or point your MCP
              client at <code className="font-mono text-label">packages/local-mcp/src/stdio.ts</code>.
            </Note>
          </div>
        </CardRow>
      </SettingsCard>
    </div>
  )
}
