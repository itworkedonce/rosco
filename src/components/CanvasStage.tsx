import type { StageInsets } from '../lib/viewFit'
import { Stage } from './Stage'

export interface CanvasStageProps {
  onAddFrame: () => void
  insets?: StageInsets
  bounds?: StageInsets
  docked?: boolean
  hideTools?: boolean
}

export function CanvasStage({ onAddFrame, insets, bounds, docked, hideTools }: CanvasStageProps) {
  return <Stage onAddFrame={onAddFrame} insets={insets} bounds={bounds} docked={docked} hideTools={hideTools} />
}
