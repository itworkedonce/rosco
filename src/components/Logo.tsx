import { cn } from '@/lib/utils'

/** Rosco's minimal vector line donut brand mark.
 *
 *  Inherits `currentColor` so it matches the surrounding UI ink in both
 *  light and dark themes, matching the crisp line icons used across the app. */
export function Logo({ className = 'size-[30px]' }: { className?: string }) {
  return (
    <svg
      data-slot="brand-logo"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={cn('select-none', className)}
    >
      <circle cx="12" cy="12" r="9.25" />
      <circle cx="12" cy="12" r="3.25" />
      <path d="M8.6 6.9l1.2 1.1" />
      <path d="M15.4 7.1l-1.1 1.2" />
      <path d="M17.1 14.3l-1.3-.7" />
      <path d="M7.2 15.1l1.2-.8" />
      <path d="M11.6 18.2l1.1-.2" />
    </svg>
  )
}

/* the mark's own box, and the one the hop needs: 12 units of headroom above
   the stem so the resting layout already leaves room for the dot's arc */
const MARK_BOX = { x: 42, y: 32, w: 118, h: 137 }
const HOP_HEADROOM = 12

/** The bare Disc-D, no tile: the glyph that stands for a Rosco agent inline
 *  next to text (presence chips, cursor pills, activity rows). Inherits the
 *  text colour unless a fill is given. The viewBox crops to the mark itself
 *  so it sits on the text baseline like a letter.
 *
 *  `animated` makes the dot hop (the loading mark, as the home greeting wears
 *  it; still under reduced motion). `size` is the height in px, or `fill` to
 *  take the box a parent sizes, for a mark that changes size across
 *  breakpoints. */
export function RoscoMark({
  size = 13,
  color,
  animated = false,
  className = 'mr-px inline-block align-[-2px]',
}: {
  size?: number | 'fill'
  color?: string
  animated?: boolean
  className?: string
}) {
  const top = animated ? MARK_BOX.y - HOP_HEADROOM : MARK_BOX.y
  const height = animated ? MARK_BOX.h + HOP_HEADROOM : MARK_BOX.h
  return (
    <svg
      className={cn(animated && 'overflow-visible', className)}
      /* inline so Button's descendant-svg rule (16px unless a size- class) cannot override it */
      style={
        size === 'fill'
          ? { width: '100%', height: '100%' }
          : { width: Math.round((size * MARK_BOX.w) / height), height: size }
      }
      viewBox={`${MARK_BOX.x} ${top} ${MARK_BOX.w} ${height}`}
      fill={color ?? 'currentColor'}
      aria-hidden
    >
      <g transform="translate(14,0)">
        <path d="M78 36 A 64 64 0 0 1 78 164 Z" />
        <circle
          className={cn(
            animated &&
              'origin-center animate-[disc-hop_2.4s_cubic-bezier(.5,0,.5,1)_infinite] [transform-box:fill-box] motion-reduce:animate-none',
          )}
          cx="50"
          cy="146"
          r="19"
        />
      </g>
    </svg>
  )
}
