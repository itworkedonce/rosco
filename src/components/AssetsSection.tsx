import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { ImagePlus, Upload } from 'lucide-react'
import { api } from '../lib/api'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Pressable } from './ui/pressable'
import { ChevronDownIcon, ChevronRightIcon } from './ui/icons'
import { sectionHeading } from './PagesPanel'

interface WorkspaceAssetEntry {
  path: string
  size: number
  lastModified: number
}

function baseName(filePath: string): string {
  const parts = filePath.split('/')
  return parts[parts.length - 1] ?? filePath
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

export function AssetsSection() {
  const workspaceRoot = useStore((s) => s.workspace?.workspaceRoot ?? '')
  const readOnly = useStore((s) => !canEditOpenCanvas(s))
  const [open, setOpen] = useState(false)
  const [assets, setAssets] = useState<WorkspaceAssetEntry[]>([])
  const [draggingOver, setDraggingOver] = useState(false)
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const loadAssets = useCallback(async () => {
    try {
      const res = await api.getWorkspaceFiles()
      setAssets(
        res.files
          .filter((f) => f.category === 'asset')
          .map((f) => ({ path: f.path, size: f.size, lastModified: f.lastModified })),
      )
    } catch {
      /* ignore asset list errors */
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void api
      .getWorkspaceFiles()
      .then((res) => {
        if (cancelled) return
        setAssets(
          res.files
            .filter((f) => f.category === 'asset')
            .map((f) => ({ path: f.path, size: f.size, lastModified: f.lastModified })),
        )
      })
      .catch(() => {
        /* ignore asset list errors */
      })
    return () => {
      cancelled = true
    }
  }, [workspaceRoot])

  async function uploadFiles(files: Iterable<File>): Promise<void> {
    if (readOnly || uploading) return
    const list = [...files].filter((f) => f.type.startsWith('image/'))
    if (list.length === 0) return
    setUploading(true)
    try {
      for (const file of list) {
        const buf = await file.arrayBuffer()
        const base64 = arrayBufferToBase64(buf)
        const uploaded = await api.uploadWorkspaceAsset({
          filename: file.name,
          mimeType: file.type || 'image/png',
          base64,
        })
        useStore.getState().pushNotice(`Uploaded ${uploaded.path}`)
      }
      await loadAssets()
    } catch (err) {
      useStore.getState().pushNotice(err instanceof Error ? err.message : 'Asset upload failed')
    } finally {
      setUploading(false)
    }
  }

  async function insertAsset(filename: string): Promise<void> {
    const s = useStore.getState()
    const frameId = s.selectedElement?.frameId ?? s.selectedId ?? s.canvas?.frames[0]?.id
    if (!frameId) {
      s.pushNotice('Select a frame to insert asset')
      return
    }
    const assetSrc = `/assets/${filename}`
    const sel = s.selectedElement?.selector
    const roscoId = sel?.startsWith('rosco:')
      ? sel.slice(5)
      : /\[data-rosco-id=["']?([^"'\]]+)["']?\]/i.exec(sel ?? '')?.[1]
    try {
      await api.batchPatch(
        frameId,
        [
          {
            id: roscoId ?? 'body',
            html: `<img src="${assetSrc}" alt="${filename}" style="max-width:100%;height:auto;display:block" />`,
          },
        ],
        `Insert asset ${assetSrc}`,
      )
      const undoState = await api.getAiUndo().catch(() => null)
      if (undoState) s.setAiUndo(undoState)
      s.pushNotice(`Inserted ${assetSrc}`)
    } catch {
      s.pushNotice(`Asset ready: ${assetSrc}`)
    }
  }

  function onDragOver(e: DragEvent<HTMLDivElement>) {
    if (readOnly || !e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    setDraggingOver(true)
  }

  function onDragLeave(e: DragEvent<HTMLDivElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDraggingOver(false)
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    if (readOnly || !e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    setDraggingOver(false)
    void uploadFiles(e.dataTransfer.files)
  }

  return (
    <div
      data-slot="assets-section"
      className="flex flex-none flex-col border-t border-line-soft"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="flex h-7 items-center justify-between pr-2 pl-2">
        <Pressable
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1 rounded-row py-0.5 pl-1 text-left hover:bg-sub',
            sectionHeading,
          )}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? (
            <ChevronDownIcon className="size-3 text-ink-faint" />
          ) : (
            <ChevronRightIcon className="size-3 text-ink-faint" />
          )}
          <span className="truncate">Assets ({assets.length})</span>
        </Pressable>
        {!readOnly && (
          <Button
            variant="bare"
            size="icon-sm"
            className="size-5 rounded-tag text-ink-faint hover:bg-paper-deep hover:text-ink"
            aria-label="Upload asset"
            title="Upload workspace image asset"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            <ImagePlus className="size-3.5" />
          </Button>
        )}
      </div>

      <Input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        multiple
        hidden
        onChange={(e) => {
          void uploadFiles(e.target.files ?? [])
          e.target.value = ''
        }}
      />

      {open && (
        <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto px-2 pb-2">
          {!readOnly && (
            <Pressable
              onClick={() => fileRef.current?.click()}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-row border border-dashed border-line px-2 py-1.5 text-caption text-ink-soft hover:bg-sub',
                draggingOver && 'border-brand bg-paper-deep text-ink',
              )}
            >
              <Upload className="size-3" />
              <span>{uploading ? 'Uploading…' : 'Drop image or browse'}</span>
            </Pressable>
          )}
          {assets.length === 0 ? (
            <p className="px-1.5 text-caption text-ink-faint">No files in ./assets/</p>
          ) : (
            assets.map((asset) => {
              const name = baseName(asset.path)
              const sizeKb = Math.max(1, Math.round(asset.size / 1024))
              return (
                <div key={asset.path} className="flex items-center gap-2 rounded-row px-1.5 py-1 hover:bg-sub">
                  <img
                    src={`/assets/${encodeURIComponent(name)}`}
                    alt={name}
                    className="size-6 flex-none rounded-tag border border-line-soft bg-paper object-cover"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-caption text-ink">{name}</div>
                    <div className="text-micro text-ink-faint">{sizeKb} KB</div>
                  </div>
                  {!readOnly && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-1.5 text-caption"
                      onClick={() => void insertAsset(name)}
                    >
                      Insert
                    </Button>
                  )}
                </div>
              )
            })
          )}
        </div>
      )}
    </div>
  )
}
