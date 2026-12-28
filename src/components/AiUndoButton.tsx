import { useState } from 'react'
import { Undo as RotateCcw } from '@carbon/icons-react'
import { api, errorMessage } from '../lib/api'
import { useStore } from '../lib/store'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Tooltip } from './ui/tooltip'

export function AiUndoButton({ onNotice }: { onNotice?: (text: string) => void }) {
  const aiUndo = useStore((s) => s.aiUndo)
  const setAiUndo = useStore((s) => s.setAiUndo)
  const [busy, setBusy] = useState(false)

  if (aiUndo.count === 0 || !aiUndo.latest) return null
  const latest = aiUndo.latest

  async function handleRevert(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      const res = await api.undoAiEdit()
      setAiUndo(res.aiUndo)
      if (res.ok && res.revertedIntent) {
        onNotice?.(`Reverted AI edit: ${res.revertedIntent} (${res.durationMs.toFixed(2)} ms)`)
      }
    } catch (err) {
      onNotice?.(errorMessage(err, 'Failed to revert AI edit'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Tooltip label={`Revert AI edit: ${latest.intent}`} side="bottom">
      <Button
        variant="bare"
        size="sm"
        disabled={busy}
        className="h-7 gap-1.5 rounded-control px-2 text-body font-medium text-ink"
        onClick={() => void handleRevert()}
      >
        <RotateCcw className="size-3.5 text-accent-ink" />
        <span>Undo AI</span>
        <span className="max-w-36 truncate font-normal text-ink-faint">{latest.intent}</span>
        {aiUndo.count > 1 && (
          <Badge tone="outline" shape="tag">
            {aiUndo.count}
          </Badge>
        )}
      </Button>
    </Tooltip>
  )
}
