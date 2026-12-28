import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'

import { CheckIcon } from './icons'

/* A copyable command. `density="rail"` is the squeezed form for the narrow
   dashboard rail, where the command is clipped to one line and the copy button
   does the work — previously an ancestor selector reaching in from the page. */
const codeBlockVariants = cva(
  'relative rounded-row border border-code bg-code font-mono text-code-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]',
  {
    variants: {
      density: {
        default: 'py-2.5 pl-3 pr-16 text-[11px] leading-[1.6] whitespace-pre-wrap break-all',
        rail: 'overflow-hidden text-ellipsis whitespace-nowrap py-2 pl-2.5 pr-12 text-[10.5px] leading-[1.5]',
      },
    },
    defaultVariants: { density: 'default' },
  },
)

const COPIED_MS = 1500

/* Copies `text` and shows the check for COPIED_MS. A new copy restarts the
   timer, and once the block unmounts neither the timer nor a clipboard write
   still in flight touches state: a late update would reach React after the
   page (or a test's DOM) is gone. */
function useCopied(): [copied: boolean, copy: (text: string) => void] {
  const [copied, setCopied] = React.useState(false)
  const live = React.useRef({ mounted: false, timer: 0 })
  React.useEffect(() => {
    const state = live.current
    state.mounted = true
    return () => {
      state.mounted = false
      window.clearTimeout(state.timer)
    }
  }, [])
  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      const state = live.current
      if (!state.mounted) return
      setCopied(true)
      window.clearTimeout(state.timer)
      state.timer = window.setTimeout(() => setCopied(false), COPIED_MS)
    }, console.error)
  }
  return [copied, copy]
}

function CodeBlock({
  text,
  density,
  className,
  ...props
}: Omit<React.ComponentProps<'div'>, 'children'> & VariantProps<typeof codeBlockVariants> & { text: string }) {
  const [copied, copy] = useCopied()
  const t = useT()
  return (
    <div data-slot="code-block" className={cn(codeBlockVariants({ density, className }))} {...props}>
      {text}
      <button
        type="button"
        aria-label={copied ? t('common.copied') : t('common.copy')}
        className={cn(
          'absolute rounded-tag border border-white/15 bg-white/[0.08] px-2 py-0.5 font-mono text-[10px] font-medium text-code-ink transition-colors hover:border-warning hover:bg-warning hover:text-code',
          density === 'rail' ? 'right-1.5 top-1.5' : 'right-2 top-2',
        )}
        onClick={() => copy(text)}
      >
        {copied ? <CheckIcon size={12} /> : t('ui.copyCode')}
      </button>
    </div>
  )
}

export { CodeBlock, codeBlockVariants }
