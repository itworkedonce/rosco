import { useLayoutEffect, useState, type CSSProperties } from 'react'
import { canvasPages } from '../../shared/pages'
import type { CanvasPageInfo, ClientCanvas } from '../../shared/types'
import { pageBackground } from '../../shared/pageBackground'
import { useStore } from '../lib/store'
import { duplicatePage, savePages, setPageBackground } from '../lib/pageEdits'
import { cn } from '../lib/utils'
import { Button } from './ui/button'
import { CopyIcon, PageIcon } from './ui/icons'
import { Input } from './ui/input'
import { Panel, PanelClose, PanelHeader, type PanelSurface } from './ui/panel'
import { ColorField, PropertyRow, PropertySection } from './ui/property-field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { useT } from '@/lib/i18n'

function PageDetailsFields({
  canvas,
  pages,
  page,
}: {
  canvas: ClientCanvas
  pages: CanvasPageInfo[]
  page: CanvasPageInfo
}) {
  const t = useT()
  const [nameDraft, setNameDraft] = useState(page.name)

  function commitRename() {
    const trimmed = nameDraft.trim()
    if (!trimmed) {
      setNameDraft(page.name)
      return
    }
    if (trimmed === page.name) return
    const next = pages.map((p) => (p.id === page.id ? { ...p, name: trimmed } : p))
    void savePages(canvas, next, page.id).catch(() => {
      if (useStore.getState().canvas?.id === canvas.id) {
        useStore.getState().pushNotice(t('panels.pagesSaveFailed'))
      }
      setNameDraft(page.name)
    })
  }

  return (
    <PropertySection title={t('panels.pagesTitle')}>
      <PropertyRow label={t('inspector.pageSwitch')}>
        <Select value={page.id} onValueChange={(id) => useStore.getState().setActivePage(id)}>
          <SelectTrigger size="sm" className="w-full" aria-label={t('inspector.pageSwitch')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {pages.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PropertyRow>
      <PropertyRow label={t('inspector.pageName')}>
        <div className="flex min-w-0 flex-1 items-center gap-1" onKeyDown={(e) => e.stopPropagation()}>
          <Input
            variant="bare"
            inputSize="sm"
            aria-label={t('inspector.pageName')}
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur()
              } else if (e.key === 'Escape') {
                setNameDraft(page.name)
                e.currentTarget.blur()
              }
            }}
          />
          <Button
            variant="bare"
            size="icon-sm"
            aria-label={t('inspector.pageDuplicate')}
            title={t('inspector.pageDuplicate')}
            onClick={() => {
              void duplicatePage(canvas, page.id).catch(() => {
                if (useStore.getState().canvas?.id === canvas.id) {
                  useStore.getState().pushNotice(t('panels.pagesDuplicateFailed'))
                }
              })
            }}
          >
            <CopyIcon size="rail" />
          </Button>
        </div>
      </PropertyRow>
    </PropertySection>
  )
}

/** The page's own settings, in the properties slot while nothing is
 *  selected, as Figma's Design panel shows "Page" then: page switcher/name/
 *  duplicate and the canvas colour behind the page's frames. */
export function PagePanel({
  surface = 'floating',
  className,
  style,
}: {
  surface?: PanelSurface
  className?: string
  style?: CSSProperties
}) {
  const t = useT()
  const canvas = useStore((s) => s.canvas)
  const activePageId = useStore((s) => s.activePageId)
  const setOpen = useStore((s) => s.setPagePanelOpen)
  const setPreview = useStore((s) => s.setPageBackgroundPreview)
  const pages = canvas ? canvasPages(canvas) : []
  const page = pages.find((p) => p.id === activePageId) ?? pages[0]
  const background = pageBackground(page)
  // A new saved color replaces the native input, so discard its preview too.
  useLayoutEffect(() => () => setPreview(null), [canvas?.id, page?.id, background, setPreview])
  if (!canvas || !page) return null

  const paint = async (color: string | null) => {
    try {
      await setPageBackground(canvas, page.id, color)
    } catch {
      if (useStore.getState().canvas?.id === canvas.id)
        useStore.getState().pushNotice(t('inspector.pageBackgroundFailed'))
    }
  }

  return (
    <Panel
      data-slot="inspector"
      surface={surface}
      className={cn(
        surface === 'floating' && 'top-2.5 bottom-3.5 w-[244px] transition-[right] duration-150',
        surface === 'docked' && 'w-[244px] border-l',
        className,
      )}
      style={style}
    >
      <PanelHeader className="pl-2.5">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-label text-ink">
          <PageIcon size="rail" className="flex-none text-ink-faint" />
          <span className="truncate">{page.name}</span>
        </span>
        <PanelClose onClick={() => setOpen(false)} />
      </PanelHeader>
      <PageDetailsFields key={`${page.id}:${page.name}`} canvas={canvas} pages={pages} page={page} />
      <section className="border-b border-[var(--ui-border-color)] px-[var(--ui-panel-padding,12px)] py-2">
        <h3 className="mb-1.5 flex h-5 items-center text-label font-normal text-ink-soft">
          {t('inspector.pageBackground')}
        </h3>
        {/* the field's keys stay out of the canvas shortcuts */}
        <div className="flex" onKeyDown={(e) => e.stopPropagation()}>
          <ColorField
            key={page.id}
            label={t('inspector.pageBackground')}
            value={background}
            commitPickerOnChange
            onPickerPreview={(color) => setPreview(color ? { canvasId: canvas.id, pageId: page.id, color } : null)}
            onCommit={(color) => void paint(color)}
          />
        </div>
      </section>
    </Panel>
  )
}
