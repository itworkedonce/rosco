import { Button } from './ui/button'
import type { PromptTarget } from '../lib/promptComposer'
import { cn } from '@/lib/utils'

export function PromptTargetToggle({
  effectiveTarget,
  disabled,
  compact = false,
  onToggle,
}: {
  effectiveTarget: PromptTarget
  disabled?: boolean
  compact?: boolean
  onToggle: () => void
}) {
  return (
    <Button
      variant="bare"
      size="sm"
      className={cn(
        compact ? 'h-5' : 'h-6',
        'rounded-tag px-1.5 font-mono text-micro transition-colors',
        effectiveTarget === 'app'
          ? 'bg-brand/20 text-brand hover:bg-brand/30'
          : 'text-ink-soft hover:bg-paper-deep/70 hover:text-ink',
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
