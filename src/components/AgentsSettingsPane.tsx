import { useCallback, useEffect, useState } from 'react'
import { Check, Eye, EyeOff, RefreshCw, RotateCcw, Sparkles, Terminal } from 'lucide-react'
import { api } from '../lib/api'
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

type DiscoveredHarness = Awaited<ReturnType<typeof api.cliHarnesses>>['harnesses'][number]

export function AgentsSettingsPane({ onNotice }: { onNotice?: (text: string) => void }) {
  const settings = useAgentSettings()
  const activeId = settings.activeProvider
  const activeMeta = AGENT_PROVIDERS.find((p) => p.id === activeId) ?? AGENT_PROVIDERS[0]!
  const profile = settings.providers[activeId]
  const isCli = activeMeta.kind === 'cli'
  const [showKey, setShowKey] = useState(false)
  const [harnesses, setHarnesses] = useState<DiscoveredHarness[]>([])
  const [scanning, setScanning] = useState(true)

  const scanHarnesses = useCallback(async (refresh = false) => {
    setScanning(true)
    try {
      const res = await api.cliHarnesses({ models: true, refresh })
      setHarnesses(res.harnesses)
    } catch {
      /* ignore scan failure when offline */
    } finally {
      setScanning(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    api
      .cliHarnesses({ models: true, refresh: false })
      .then((res) => {
        if (active) setHarnesses(res.harnesses)
      })
      .catch(() => {
        /* ignore scan failure when offline */
      })
      .finally(() => {
        if (active) setScanning(false)
      })
    return () => {
      active = false
    }
  }, [])

  const agyHarness = harnesses.find((h) => h.id === 'agy')
  const modelPresets: ReadonlyArray<{ id: string; label?: string }> =
    activeId === 'agy' && agyHarness && agyHarness.models.length > 0
      ? agyHarness.models
      : activeMeta.presets.map((id) => ({ id }))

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
            <div className="flex items-center gap-2">
              <Terminal className="size-4 text-ink-soft" />
              <div>
                <CardTitle>Local CLI Harnesses</CardTitle>
                <CardDescription>
                  Auto-discover installed coding agent CLIs on your machine and connect without API keys or endpoints.
                </CardDescription>
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              disabled={scanning}
              onClick={() => void scanHarnesses(true)}
              aria-label="Re-scan installed CLI harnesses"
            >
              <RefreshCw className={`size-3.5 ${scanning ? 'animate-spin' : ''}`} />
              <span>{scanning ? 'Scanning…' : 'Re-scan'}</span>
            </Button>
          </div>
        </CardHeader>

        {harnesses.length === 0 ? (
          <CardRow label="Discovery">
            <Note>{scanning ? 'Scanning PATH for installed CLI harnesses…' : 'No CLI harnesses discovered yet.'}</Note>
          </CardRow>
        ) : (
          harnesses.map((h) => {
            const isConnected = h.id === 'agy' && activeId === 'agy'
            return (
              <CardRow
                key={h.id}
                label={h.label}
                action={
                  h.supported ? (
                    <Button
                      size="sm"
                      variant={isConnected ? 'primary' : 'ghost'}
                      disabled={!h.installed}
                      onClick={() => handleSelectProvider('agy')}
                    >
                      {isConnected ? (
                        <>
                          <Check className="size-3.5" />
                          <span>Connected</span>
                        </>
                      ) : (
                        <span>{h.installed ? 'Connect' : 'Unavailable'}</span>
                      )}
                    </Button>
                  ) : (
                    <Badge tone="outline" shape="tag">
                      Soon
                    </Badge>
                  )
                }
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={h.installed ? 'success' : 'outline'} shape="tag">
                    {h.installed ? (h.version ? `Installed v${h.version}` : 'Installed') : 'Not found'}
                  </Badge>
                  {h.path && <code className="font-mono text-micro text-ink-faint">{h.path}</code>}
                </div>
              </CardRow>
            )
          })
        )}
      </SettingsCard>

      <SettingsCard className="mt-0">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <div>
              <CardTitle>AI Copilot Provider</CardTitle>
              <CardDescription>
                Choose an installed CLI harness, local loopback runner, or enter a browser-local API key. Keys stay in{' '}
                <code className="font-mono text-label">localStorage</code> and are never uploaded to any cloud.
              </CardDescription>
            </div>
            <Badge tone={activeMeta.loopback ? 'success' : 'outline'} shape="tag">
              {isCli ? 'CLI Harness' : activeMeta.loopback ? 'Loopback' : 'API Key'}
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
                  {p.kind === 'cli' ? <Terminal className="size-3" /> : <Sparkles className="size-3" />}
                  <span>{p.label}</span>
                </Button>
              )
            })}
          </div>
          <Note>{activeMeta.description}</Note>
        </CardRow>

        {modelPresets.length > 0 && (
          <CardRow label={isCli ? 'Discovered models' : 'Model presets'}>
            <div className="flex basis-full flex-wrap gap-1.5">
              {modelPresets.map((preset) => {
                const selected = profile.model === preset.id
                return (
                  <Button
                    key={preset.id}
                    size="sm"
                    variant={selected ? 'primary' : 'ghost'}
                    className="h-7 font-mono text-caption"
                    title={preset.label ?? preset.id}
                    onClick={() => updateAgentProviderProfile(activeId, { model: preset.id })}
                  >
                    {preset.id}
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
          action={
            isCli ? (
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
            ) : undefined
          }
        />

        {isCli ? (
          <CardRow label="CLI Binary">
            <Note>
              {agyHarness?.installed
                ? `Connected via ${agyHarness.path ?? 'agy'}${agyHarness.version ? ` (v${agyHarness.version})` : ''}. Prompts run locally via agy print mode.`
                : 'agy binary not found on PATH. Install Antigravity CLI and click Re-scan.'}
            </Note>
          </CardRow>
        ) : (
          <>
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
          </>
        )}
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
