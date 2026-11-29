import { useState } from 'react'
import { api, errorMessage } from '../lib/api'
import { useStore } from '../lib/store'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'

export function MissingTokenModal({ onClose, onNotice }: { onClose: () => void; onNotice?: (text: string) => void }) {
  const missingTokens = useStore((s) => s.missingTokens)
  const activeTokens = useStore((s) => s.canvas?.tokens ?? [])
  const setMissingTokens = useStore((s) => s.setMissingTokens)
  const setAiUndo = useStore((s) => s.setAiUndo)
  const bumpTokenTick = useStore((s) => s.bumpTokenTick)

  const [picks, setPicks] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {}
    for (const item of missingTokens) {
      const top = item.suggestions[0]?.name ?? activeTokens[0]?.name ?? ''
      if (top) initial[item.tokenName] = top
    }
    return initial
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleResolveAll(): Promise<void> {
    if (busy) return
    const replacements: Record<string, string> = {}
    for (const item of missingTokens) {
      const chosen = picks[item.tokenName] ?? item.suggestions[0]?.name
      if (chosen) replacements[item.tokenName] = chosen
    }
    if (Object.keys(replacements).length === 0) return

    setBusy(true)
    setError(null)
    try {
      const res = await api.resolveMissingTokens(replacements, 'Bulk resolve missing design tokens')
      setMissingTokens(res.missing)
      setAiUndo(res.aiUndo)
      bumpTokenTick()
      onNotice?.(
        `Resolved ${Object.keys(replacements).length} token(s) across ${res.changedArtifacts.length} artboard(s)`,
      )
      onClose()
    } catch (err) {
      setError(errorMessage(err, 'Failed to replace missing tokens'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal size="lg" onClose={onClose}>
      <ModalTitle>Missing Token Resolver</ModalTitle>
      <ModalLede>
        Unresolved <span className="font-mono text-caption">var(--*)</span> references detected across artboards. Select
        semantic matches to rewrite all affected files atomically.
      </ModalLede>

      <div className="mt-4 flex max-h-80 flex-col gap-2.5 overflow-y-auto">
        {missingTokens.length === 0 ? (
          <p className="text-body text-ink-soft">No unresolved token references found.</p>
        ) : (
          missingTokens.map((item) => {
            const currentPick = picks[item.tokenName] ?? item.suggestions[0]?.name ?? ''
            return (
              <div
                key={item.tokenName}
                className="flex flex-col gap-2 rounded-control border border-line-soft bg-paper p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-body font-medium text-accent-ink">{item.tokenName}</span>
                    <Badge tone="outline" shape="tag">
                      {item.occurrences} refs
                    </Badge>
                  </div>
                  <span className="truncate font-mono text-micro text-ink-faint">{item.artifactIds.join(', ')}</span>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-caption text-ink-soft">Replace with</span>
                  <Select
                    value={currentPick}
                    onValueChange={(nextVal) =>
                      setPicks((prev) => ({
                        ...prev,
                        [item.tokenName]: nextVal,
                      }))
                    }
                  >
                    <SelectTrigger size="sm" className="flex-1 font-mono">
                      <SelectValue placeholder="Choose semantic token" />
                    </SelectTrigger>
                    <SelectContent>
                      {activeTokens.map((tok) => (
                        <SelectItem key={tok.name} value={tok.name} className="font-mono text-caption">
                          {tok.name} ({tok.value})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )
          })
        )}
      </div>

      {error && <p className="mt-3 text-caption text-accent-ink">{error}</p>}

      <ModalActions>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={busy || missingTokens.length === 0 || activeTokens.length === 0}
          onClick={() => void handleResolveAll()}
        >
          Replace All Atomically
        </Button>
      </ModalActions>
    </Modal>
  )
}
