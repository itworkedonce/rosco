/** The control an export started from. */
export type ExportSource = 'export_modal' | 'frame_menu' | 'inspector' | 'element_menu' | 'element_panel' | 'shortcut'

/** Where an export went. */
export type ExportDestination = 'png' | 'jpg' | 'svg' | 'pdf' | 'html'

export function trackExport(
  _destination: ExportDestination,
  _frameCount: number,
  _source: ExportSource,
  _target: 'frame' | 'element' = 'frame',
) {
  /* no-op in local-first mode */
}

export function trackPngCopy(_target: 'frame' | 'element', _source: ExportSource) {
  /* no-op in local-first mode */
}
