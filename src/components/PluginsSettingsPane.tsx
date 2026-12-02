import { useState } from 'react'
import { api, errorMessage } from '../lib/api'
import { useStore } from '../lib/store'
import type { PluginSummary } from '../../shared/types'
import { Badge } from './ui/badge'
import { Switch } from './ui/switch'

export function PluginsSettingsPane({ onNotice }: { onNotice?: (text: string) => void }) {
  const plugins = useStore((s) => s.plugins)
  const setPlugins = useStore((s) => s.setPlugins)
  const setPluginConfig = useStore((s) => s.setPluginConfig)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const studioTools = plugins.filter((p) => p.category !== 'developer')
  const developerTools = plugins.filter((p) => p.category === 'developer')

  async function handleToggle(plugin: PluginSummary, nextEnabled: boolean): Promise<void> {
    if (pendingId) return
    setPendingId(plugin.id)
    setError(null)
    try {
      const res = await api.togglePlugin(plugin.id, nextEnabled)
      setPluginConfig(res.config)
      setPlugins(res.plugins)
      onNotice?.(`${nextEnabled ? 'Enabled' : 'Disabled'} ${plugin.name}`)
    } catch (err) {
      setError(errorMessage(err, `Failed to toggle ${plugin.name}`))
    } finally {
      setPendingId(null)
    }
  }

  function renderSection(title: string, items: PluginSummary[]) {
    return (
      <div className="flex flex-col gap-2">
        <span className="text-label font-medium text-ink-soft">{title}</span>
        {items.length === 0 ? (
          <p className="text-caption text-ink-faint">No plugins in this section.</p>
        ) : (
          <div className="flex flex-col divide-y divide-line-soft rounded-card border border-line-soft bg-paper">
            {items.map((plugin) => (
              <div key={plugin.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-body font-medium text-ink">{plugin.name}</span>
                    <Badge tone="outline" shape="tag">
                      {plugin.id}
                    </Badge>
                    {!plugin.ok && (
                      <Badge tone="admin" shape="tag">
                        Compile error
                      </Badge>
                    )}
                  </div>
                  {plugin.description && <p className="truncate text-caption text-ink-soft">{plugin.description}</p>}
                </div>
                <Switch
                  aria-label={`Toggle ${plugin.name}`}
                  checked={plugin.enabled}
                  disabled={pendingId === plugin.id}
                  onCheckedChange={(checked) => void handleToggle(plugin, checked)}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {renderSection('Studio Tools', studioTools)}
      {renderSection('Developer & Experimental', developerTools)}
      {error && <p className="text-caption text-accent-ink">{error}</p>}
    </div>
  )
}
