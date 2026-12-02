import { useMemo, useRef, useState } from 'react'
import { activeComponents, type WireComponentDef } from '../../shared/components'
import { api } from '../lib/api'
import { COMPONENT_DRAG_TYPE, goToMain, placeComponent, removeComponent, renameComponent } from '../lib/components'
import { useT } from '../lib/i18n'
import { cn } from '@/lib/utils'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { ComponentThumb, useTokenStamp } from './ComponentThumb'
import { ConfirmDialog } from './ui/alert-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { BookOpenIcon, ComponentIcon, MoreHorizontalIcon } from './ui/icons'
import { IconButton } from './ui/icon-button'
import { Input } from './ui/input'
import { PanelSearch } from './ui/panel'

/** The card's name as a field: Enter or a blur saves, Escape puts it back. */
function ComponentNameInput({ def, onDone }: { def: WireComponentDef; onDone: () => void }) {
  const t = useT()
  const finished = useRef(false)
  function finish(input: HTMLInputElement, save: boolean) {
    if (finished.current) return
    finished.current = true
    if (save) void renameComponent(def, input.value)
    onDone()
  }
  return (
    <Input
      autoFocus
      aria-label={t('components.nameAria')}
      variant="bare"
      inputSize="auto"
      className="h-5 min-w-0 flex-1 bg-surface px-1 text-ink shadow-elevation-1-focus md:text-body"
      defaultValue={def.name}
      onFocus={(event) => event.target.select()}
      onBlur={(event) => finish(event.currentTarget, true)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
        event.preventDefault()
        finish(event.currentTarget, event.key === 'Enter')
      }}
    />
  )
}

/** The library rail: what this canvas has, what it could turn into components,
 *  and what other canvases offer. */
export function ComponentsPanel() {
  const t = useT()
  const canvasId = useStore((s) => s.canvas?.id)
  const components = useStore((s) => s.canvas?.components)
  const canEdit = useStore(canEditOpenCanvas)
  const tokenStamp = useTokenStamp()
  const [query, setQuery] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<WireComponentDef | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  /* Rename picked from the menu opens the field once the menu has closed, in
     place of the focus it would hand back to its trigger, which would blur the
     new field at once */
  const renameFromMenu = useRef(false)

  const shown = useMemo(() => {
    const wanted = query.trim().toLowerCase()
    return activeComponents(components)
      .filter((def) => !wanted || `${def.name} ${def.description}`.toLowerCase().includes(wanted))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [components, query])

  if (!canvasId) return null

  return (
    <>
      <div
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-3 pt-2 pb-3"
        data-slot="components-panel"
      >
        {shown.length === 0 && (
          <p className="px-0.5 text-caption text-ink-soft">
            {components?.length ? t('components.noMatch') : t('components.empty')}
          </p>
        )}
        {shown.map((def) => (
          <article key={def.id} className="flex flex-col gap-1.5" data-component-card={def.name}>
            {/* the card is picked up and dropped onto the canvas; the menu holds the rest */}
            <div
              draggable={canEdit && renaming !== def.id}
              aria-label={canEdit ? t('components.dragHint', { name: def.name }) : def.name}
              className={cn('flex w-full flex-col gap-1.5 text-left', canEdit && 'cursor-grab active:cursor-grabbing')}
              onDragStart={(event) => {
                event.dataTransfer.setData(COMPONENT_DRAG_TYPE, def.id)
                event.dataTransfer.effectAllowed = 'copy'
              }}
            >
              <ComponentThumb
                title={t('components.previewTitle', { name: def.name })}
                sheetKey={`${def.id}:${def.rev}:${tokenStamp}`}
                load={() => api.componentPreview(canvasId, def.id)}
              />
              <span className="flex min-w-0 items-center gap-1.5 text-body text-ink">
                {def.source?.library ? (
                  <BookOpenIcon
                    size="rail"
                    className="flex-none text-brand"
                    aria-label={t('components.libraryLinked')}
                  />
                ) : (
                  <ComponentIcon size="rail" className="flex-none text-brand" />
                )}
                {renaming === def.id ? (
                  <ComponentNameInput def={def} onDone={() => setRenaming(null)} />
                ) : (
                  <span
                    className="truncate"
                    onDoubleClick={canEdit && !def.source?.library ? () => setRenaming(def.id) : undefined}
                  >
                    {def.name}
                  </span>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton
                      size="sm"
                      className="ml-auto flex-none"
                      aria-label={t('components.moreActions', { name: def.name })}
                      data-component-menu
                    >
                      <MoreHorizontalIcon size="rail" aria-hidden />
                    </IconButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    width="md"
                    onCloseAutoFocus={(event) => {
                      if (!renameFromMenu.current) return
                      renameFromMenu.current = false
                      event.preventDefault()
                      setRenaming(def.id)
                    }}
                  >
                    {canEdit && (
                      <DropdownMenuItem onSelect={() => void placeComponent(def)}>
                        {t('components.insertInstance')}
                      </DropdownMenuItem>
                    )}
                    {canEdit && !def.source?.library && (
                      <DropdownMenuItem
                        onSelect={() => {
                          renameFromMenu.current = true
                        }}
                      >
                        {t('components.rename')}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => goToMain(def)}>
                      {def.source?.library ? t('components.libraryOpen') : t('components.goToMain')}
                    </DropdownMenuItem>
                    {canEdit && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-accent-ink data-[highlighted]:text-accent-ink"
                          onSelect={() => setConfirmDelete(def)}
                        >
                          {t('components.deleteComponent')}
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </span>
            </div>
            {def.description && <p className="line-clamp-2 text-caption text-ink-soft">{def.description}</p>}
          </article>
        ))}
        <ConfirmDialog
          open={!!confirmDelete}
          onOpenChange={(open) => !open && setConfirmDelete(null)}
          title={t('components.deleteConfirmTitle', { name: confirmDelete?.name ?? '' })}
          description={t('components.deleteConfirmDescription')}
          confirmLabel={t('components.deleteComponent')}
          destructive
          onConfirm={() => {
            const target = confirmDelete
            setConfirmDelete(null)
            if (target) void removeComponent(target)
          }}
        />
      </div>
      <PanelSearch value={query} placeholder={t('components.search')} onChange={setQuery} />
    </>
  )
}
