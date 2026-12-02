import { ExternalLink, Keyboard, Monitor, Moon, Plug, Sliders } from 'lucide-react'
import { navigate } from '../App'
import { useCopilotSettings, setCopilotSettings } from '../lib/copilotSettings'
import { setExportSettings, useExportSettings } from '../lib/exportSettings'
import { useT } from '../lib/i18n'
import { useStore, type SettingsTab } from '../lib/store'
import { AppearanceSettings } from './AppearanceSettings'
import { ExportOptions, FRAME_FORMATS } from './ExportOptions'
import { GeneralSettings } from './GeneralSettings'
import { PluginsSettingsPane } from './PluginsSettingsPane'
import { Button } from './ui/button'
import { CardDescription, CardHeader, CardRow, CardTitle, SettingsCard } from './ui/card'
import { GearIcon } from './ui/icons'
import { Input } from './ui/input'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { Note } from './ui/note'
import { Switch } from './ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'

export function SettingsModal({
  onNotice,
  onOpenShortcuts,
}: {
  onNotice?: (text: string) => void
  onOpenShortcuts?: () => void
}) {
  const open = useStore((s) => s.settingsOpen)
  const tab = useStore((s) => s.settingsTab)
  const setOpen = useStore((s) => s.setSettingsOpen)
  const setTab = useStore((s) => s.setSettingsTab)
  const rulers = useStore((s) => s.rulers)
  const toggleRulers = useStore((s) => s.toggleRulers)
  const viewOptions = useStore((s) => s.viewOptions)
  const toggleViewOption = useStore((s) => s.toggleViewOption)
  const exportSettings = useExportSettings()
  const copilotSettings = useCopilotSettings()
  const t = useT()

  if (!open) return null

  return (
    <Modal size="xl" onClose={() => setOpen(false)} aria-label={t('shell.settings')}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <ModalTitle>{t('shell.settings')}</ModalTitle>
          <ModalLede>
            Configure Doop workspace preferences, canvas defaults, appearance, and sandboxed plugins.
          </ModalLede>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 gap-1.5"
          onClick={() => {
            setOpen(false)
            navigate(
              `/settings?pane=${tab === 'plugins' ? 'plugins' : tab === 'appearance' ? 'appearance' : 'general'}`,
            )
          }}
        >
          <ExternalLink className="size-3.5" />
          <span>Full page</span>
        </Button>
      </div>

      <Tabs value={tab} onValueChange={(next) => setTab(next as SettingsTab)} className="mt-4 flex min-h-0 flex-col">
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="general" className="gap-1.5">
            <GearIcon size="rail" />
            <span>{t('settings.generalTitle')}</span>
          </TabsTrigger>
          <TabsTrigger value="appearance" className="gap-1.5">
            <Moon className="size-3.5" />
            <span>{t('settings.appearanceTitle')}</span>
          </TabsTrigger>
          <TabsTrigger value="canvas" className="gap-1.5">
            <Sliders className="size-3.5" />
            <span>Canvas &amp; View</span>
          </TabsTrigger>
          <TabsTrigger value="plugins" className="gap-1.5">
            <Plug className="size-3.5" />
            <span>Plugins</span>
          </TabsTrigger>
        </TabsList>

        <div className="mt-3 max-h-[60vh] overflow-y-auto pr-1">
          <TabsContent value="general" className="mt-0 [&_[data-slot=settings-card]]:mt-0">
            <GeneralSettings />
          </TabsContent>

          <TabsContent value="appearance" className="mt-0 flex flex-col gap-4 [&_[data-slot=settings-card]]:mt-0">
            <AppearanceSettings />
          </TabsContent>

          <TabsContent value="canvas" className="mt-0 flex flex-col gap-4">
            <SettingsCard className="mt-0">
              <CardHeader>
                <CardTitle>Stage &amp; View Overlays</CardTitle>
                <CardDescription>
                  Per-browser stage overlays and collaboration visibility persisted across sessions.
                </CardDescription>
              </CardHeader>
              <CardRow
                label={t('canvas.showRulers')}
                action={<Switch aria-label={t('canvas.showRulers')} checked={rulers} onCheckedChange={toggleRulers} />}
              >
                <Note>Show pixel rulers along the top and left edges (⇧R).</Note>
              </CardRow>
              <CardRow
                label={t('canvas.showPixelGrid')}
                action={
                  <Switch
                    aria-label={t('canvas.showPixelGrid')}
                    checked={viewOptions.pixelGrid}
                    onCheckedChange={() => toggleViewOption('pixelGrid')}
                  />
                }
              >
                <Note>Show hairline pixel grid when zoomed in past 300% (⇧&apos;).</Note>
              </CardRow>
              <CardRow
                label={t('canvas.showCursors')}
                action={
                  <Switch
                    aria-label={t('canvas.showCursors')}
                    checked={viewOptions.cursors}
                    onCheckedChange={() => toggleViewOption('cursors')}
                  />
                }
              >
                <Note>Display collaborator and live agent cursors on the stage.</Note>
              </CardRow>
              <CardRow
                label={t('canvas.showComments')}
                action={
                  <Switch
                    aria-label={t('canvas.showComments')}
                    checked={viewOptions.comments}
                    onCheckedChange={() => toggleViewOption('comments')}
                  />
                }
              >
                <Note>Display comment thread pins on frames and the canvas (⇧C).</Note>
              </CardRow>
            </SettingsCard>

            <SettingsCard className="mt-0">
              <CardHeader>
                <CardTitle>Default Export &amp; Shortcuts</CardTitle>
                <CardDescription>
                  Default density and format used by the Inspector Export group and Export dialog.
                </CardDescription>
              </CardHeader>
              <CardRow label="Export preset">
                <div className="w-full max-w-64">
                  <ExportOptions value={exportSettings} onChange={setExportSettings} formats={FRAME_FORMATS} />
                </div>
              </CardRow>
              <CardRow
                label={t('actions.keyboardShortcuts')}
                action={
                  <Button
                    variant="default"
                    size="sm"
                    className="gap-1.5"
                    onClick={() => {
                      setOpen(false)
                      onOpenShortcuts?.()
                    }}
                  >
                    <Keyboard className="size-3.5" />
                    <span>View shortcuts</span>
                  </Button>
                }
              >
                <Note>Browse every canvas shortcut and tool chord.</Note>
              </CardRow>
            </SettingsCard>

            <SettingsCard className="mt-0">
              <CardHeader>
                <CardTitle>Local AI Copilot</CardTitle>
                <CardDescription>
                  Loopback LLM endpoint and model used by the native Agents panel composer (proxied only to loopback).
                </CardDescription>
              </CardHeader>
              <CardRow
                label="Endpoint URL"
                controlWidth="lg"
                control={
                  <Input
                    variant="mono"
                    inputSize="sm"
                    aria-label="Local AI endpoint URL"
                    value={copilotSettings.endpoint}
                    onChange={(e) => setCopilotSettings({ endpoint: e.target.value })}
                    placeholder="http://127.0.0.1:11434/api/chat"
                  />
                }
              />
              <CardRow
                label="Model"
                control={
                  <Input
                    variant="mono"
                    inputSize="sm"
                    aria-label="Local AI model"
                    value={copilotSettings.model}
                    onChange={(e) => setCopilotSettings({ model: e.target.value })}
                    placeholder="llama3.2"
                  />
                }
                action={
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setCopilotSettings({ endpoint: 'http://127.0.0.1:11434/api/chat', model: 'llama3.2' })
                    }
                  >
                    <Monitor className="size-3.5" />
                    <span>Reset</span>
                  </Button>
                }
              />
            </SettingsCard>
          </TabsContent>

          <TabsContent value="plugins" className="mt-0">
            <div className="mb-3">
              <p className="text-caption text-ink-soft">
                Enable or disable sandboxed workspace plugins persisted in{' '}
                <span className="font-mono">.canvas/plugins.config.json</span>.
              </p>
            </div>
            <PluginsSettingsPane onNotice={onNotice} />
          </TabsContent>
        </div>
      </Tabs>

      <ModalActions>
        <Button variant="primary" onClick={() => setOpen(false)}>
          Done
        </Button>
      </ModalActions>
    </Modal>
  )
}
