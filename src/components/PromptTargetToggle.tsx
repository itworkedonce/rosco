import { Button } from './ui/button'
import type { PromptTarget } from '../lib/promptComposer'
import { cn } from '@/lib/utils'

export function PromptTargetToggle({
  effectiveTarget,
  disabled,
  compact = false,
  tone = 'surface',
  onToggle,
}: {
  effectiveTarget: PromptTarget
  disabled?: boolean
  compact?: boolean
  tone?: 'surface' | 'carbon'
  onToggle: () => void
}) {
  return (
    <Button
      variant="bare"
      size="sm"
      className={cn(
        compact ? 'h-5' : 'h-6',
        'rounded-tag border px-1.5 font-mono text-micro transition-colors',
        tone === 'carbon'
          ? effectiveTarget === 'app'
            ? 'border-signal/50 bg-signal/15 text-signal hover:bg-signal/25'
            : 'border-warning/50 bg-warning/15 text-warning hover:bg-warning/25'
          : effectiveTarget === 'app'
            ? 'border-brand/40 bg-brand/15 text-brand hover:bg-brand/25'
            : 'border-transparent text-ink-soft hover:bg-paper-deep/70 hover:text-ink',
      )}
      title={
        effectiveTarget === 'app'
          ? '@app · review & apply (studio UI theme, plugins & proposals) — click to switch to @canvas'
          : '@canvas · instant apply + ⌘Z (artboards, design tokens & layout) — click to switch to @app'
      }
      aria-label={`Prompt target: @${effectiveTarget}`}
      disabled={disabled}
      onClick={onToggle}
    >
      @{effectiveTarget}
    </Button>
  )
}
