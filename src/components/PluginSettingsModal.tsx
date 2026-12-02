import { useStore } from '../lib/store'
import { PluginsSettingsPane } from './PluginsSettingsPane'
import { Button } from './ui/button'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'

export function PluginSettingsModal({ onNotice }: { onNotice?: (text: string) => void }) {
  const open = useStore((s) => s.pluginSettingsOpen)
  const setOpen = useStore((s) => s.setPluginSettingsOpen)

  if (!open) return null

  return (
    <Modal size="lg" onClose={() => setOpen(false)}>
      <ModalTitle>Studio Plugins</ModalTitle>
      <ModalLede>
        Enable or disable sandboxed workspace plugins persisted in{' '}
        <span className="font-mono text-caption">.canvas/plugins.config.json</span>.
      </ModalLede>

      <div className="mt-4">
        <PluginsSettingsPane onNotice={onNotice} />
      </div>

      <ModalActions>
        <Button variant="primary" onClick={() => setOpen(false)}>
          Done
        </Button>
      </ModalActions>
    </Modal>
  )
}
