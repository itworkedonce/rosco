import { useEffect, useRef, useState, type DragEvent } from 'react'
import { Plus } from 'lucide-react'
import { api, errorMessage } from '../lib/api'
import { loadCanvasFonts } from '../lib/customFonts'
import { useStore } from '../lib/store'
import { cn } from '../lib/utils'
import { MAX_FONT_BYTES, faceLabel, libraryFamilies, type CustomFont } from '../../shared/fonts'
import { WEB_FONTS } from '../../shared/webFonts'
import { ConfirmDialog } from './ui/alert-dialog'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { CardDescription, CardHeader, CardRow, CardTitle, SettingsCard } from './ui/card'
import { EmptyState } from './ui/empty-state'
import { IconButton } from './ui/icon-button'
import { TrashIcon, UploadIcon } from './ui/icons'
import { Input } from './ui/input'
import { Note } from './ui/note'

const ACCEPT = '.ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2'
const previewFamily = (font: CustomFont) => `rosco-preview-${font.id}`
const loadedPreviews = new Set<string>()

function loadPreview(font: CustomFont): void {
  if (loadedPreviews.has(font.id)) return
  loadedPreviews.add(font.id)
  try {
    const face = new FontFace(previewFamily(font), `url(${JSON.stringify(font.url)})`, {
      weight: font.weight,
      style: font.style,
    })
    document.fonts.add(face)
    void face.load().catch(() => loadedPreviews.delete(font.id))
  } catch {
    loadedPreviews.delete(font.id)
  }
}

function previewFace(faces: CustomFont[]): CustomFont | undefined {
  return faces.find((f) => f.style === 'normal' && (f.weight === '400' || f.weight.includes(' '))) ?? faces[0]
}

export function FontsSettingsPane({ onNotice }: { onNotice?: (text: string) => void }) {
  const canvasId = useStore((s) => s.canvas?.id ?? 'default')
  const bumpTokenTick = useStore((s) => s.bumpTokenTick)

  const [googleFonts, setGoogleFonts] = useState<string[]>([])
  const [customFonts, setCustomFonts] = useState<CustomFont[] | null>(null)
  const [customGoogleInput, setCustomGoogleInput] = useState('')
  const [googleBusy, setGoogleBusy] = useState(false)

  const [familyOverride, setFamilyOverride] = useState('')
  const [weightOverride, setWeightOverride] = useState('')
  const [styleOverride, setStyleOverride] = useState<'auto' | 'normal' | 'italic'>('auto')
  const [uploading, setUploading] = useState(0)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<{ family: string; faces: CustomFont[] } | null>(null)
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let live = true
    api
      .getFontsState()
      .then((state) => {
        if (!live) return
        setGoogleFonts(state.googleFonts)
        setCustomFonts(state.customFonts)
      })
      .catch((err: unknown) => {
        if (!live) return
        setCustomFonts([])
        setError(errorMessage(err, 'Failed to load workspace fonts.'))
      })
    return () => {
      live = false
    }
  }, [])

  for (const font of customFonts ?? []) {
    loadPreview(font)
  }

  async function saveGoogleFonts(nextFamilies: string[], noticeLabel?: string): Promise<void> {
    setGoogleBusy(true)
    setError('')
    try {
      const updated = await api.setGoogleFonts(nextFamilies)
      setGoogleFonts(updated.googleFonts)
      bumpTokenTick()
      if (noticeLabel) onNotice?.(noticeLabel)
    } catch (err) {
      setError(errorMessage(err, 'Failed to update Google Fonts.'))
    } finally {
      setGoogleBusy(false)
    }
  }

  function toggleGoogleFamily(family: string): void {
    const exists = googleFonts.some((f) => f.toLowerCase() === family.toLowerCase())
    const next = exists ? googleFonts.filter((f) => f.toLowerCase() !== family.toLowerCase()) : [...googleFonts, family]
    void saveGoogleFonts(next, exists ? `Removed ${family} from tokens.css` : `Synced ${family} into tokens.css`)
  }

  function addCustomGoogleFamily(): void {
    const clean = customGoogleInput.trim()
    if (!clean) return
    if (googleFonts.some((f) => f.toLowerCase() === clean.toLowerCase())) {
      setCustomGoogleInput('')
      return
    }
    setCustomGoogleInput('')
    void saveGoogleFonts([...googleFonts, clean], `Synced ${clean} into tokens.css`)
  }

  async function upload(files: File[]): Promise<void> {
    setError('')
    const problems: string[] = []
    setUploading((n) => n + files.length)
    for (const file of files) {
      try {
        if (file.size > MAX_FONT_BYTES) {
          throw new Error(`${file.name} exceeds 10 MB limit.`)
        }
        const font = await api.uploadFont(file, canvasId, {
          ...(familyOverride.trim() ? { family: familyOverride.trim() } : {}),
          ...(weightOverride.trim() ? { weight: weightOverride.trim() } : {}),
          ...(styleOverride !== 'auto' ? { style: styleOverride } : {}),
        })
        setCustomFonts((list) => [
          ...(list ?? []).filter(
            (f) =>
              !(
                f.family.toLowerCase() === font.family.toLowerCase() &&
                f.weight === font.weight &&
                f.style === font.style
              ),
          ),
          font,
        ])
        loadCanvasFonts(canvasId)
        bumpTokenTick()
        onNotice?.(`Uploaded ${font.family} (${faceLabel(font)})`)
      } catch (err) {
        problems.push(errorMessage(err, `Failed to upload ${file.name}`))
      } finally {
        setUploading((n) => n - 1)
      }
    }
    if (problems.length > 0) setError(problems.join(' · '))
  }

  async function remove(faces: CustomFont[]): Promise<void> {
    setError('')
    for (const font of faces) {
      try {
        await api.deleteFont(font.id)
        setCustomFonts((list) => list?.filter((f) => f.id !== font.id) ?? null)
      } catch (err) {
        setError(errorMessage(err, `Failed to remove ${font.family}`))
        return
      }
    }
    loadCanvasFonts(canvasId)
    bumpTokenTick()
    onNotice?.(`Removed ${faces.length === 1 ? faces[0]!.family : `${faces.length} faces`}`)
  }

  const families = libraryFamilies(customFonts ?? [])
    .sort((a, b) => a.localeCompare(b))
    .map((family) => ({
      family,
      faces: (customFonts ?? [])
        .filter((f) => f.family.toLowerCase() === family.toLowerCase())
        .sort((a, b) => a.weight.localeCompare(b.weight) || a.style.localeCompare(b.style)),
    }))

  const activeGoogleSet = new Set(googleFonts.map((f) => f.toLowerCase()))
  const customOnlyGoogle = googleFonts.filter((g) => !WEB_FONTS.some((w) => w.family.toLowerCase() === g.toLowerCase()))
  const busy = customFonts === null || uploading > 0
  const isFontFile = (file: File) => /\.(ttf|otf|woff2?)$/i.test(file.name)
  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files')

  const uploadButton = (
    <Button size="sm" disabled={busy} onClick={() => inputRef.current?.click()}>
      <UploadIcon /> {uploading > 0 ? 'Uploading…' : 'Upload font'}
    </Button>
  )

  return (
    <div className="flex flex-col gap-4">
      <SettingsCard className="mt-0">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <div>
              <CardTitle>Google Fonts</CardTitle>
              <CardDescription>
                Active families sync into <code className="font-mono text-label">design-system/tokens.css</code> and
                stage artboard previews automatically.
              </CardDescription>
            </div>
            <Badge tone={googleFonts.length > 0 ? 'success' : 'outline'} shape="tag">
              {googleFonts.length} active
            </Badge>
          </div>
        </CardHeader>

        <CardRow label="Quick toggle roster">
          <div className="flex basis-full flex-wrap gap-1.5">
            {WEB_FONTS.map((font) => {
              const active = activeGoogleSet.has(font.family.toLowerCase())
              return (
                <Button
                  key={font.family}
                  size="sm"
                  variant={active ? 'primary' : 'ghost'}
                  disabled={googleBusy}
                  onClick={() => toggleGoogleFamily(font.family)}
                  className="h-7 gap-1 rounded-pill px-2.5 text-caption"
                >
                  <span>{font.family}</span>
                  <span className={cn('text-micro', active ? 'text-white/80' : 'text-ink-faint')}>{font.category}</span>
                </Button>
              )
            })}
          </div>
        </CardRow>

        <CardRow
          label="Custom Google family"
          controlWidth="lg"
          control={
            <Input
              inputSize="sm"
              value={customGoogleInput}
              onChange={(e) => setCustomGoogleInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addCustomGoogleFamily()
                }
              }}
              placeholder="e.g. Instrument Serif, Syne, Space Mono"
              aria-label="Custom Google Font family"
            />
          }
          action={
            <Button
              size="sm"
              variant="default"
              disabled={googleBusy || !customGoogleInput.trim()}
              onClick={addCustomGoogleFamily}
            >
              <Plus className="size-3.5" /> Add
            </Button>
          }
        >
          {customOnlyGoogle.length > 0 ? (
            <div className="flex basis-full flex-wrap gap-1.5">
              {customOnlyGoogle.map((family) => (
                <Button
                  key={family}
                  size="sm"
                  variant="primary"
                  disabled={googleBusy}
                  onClick={() => toggleGoogleFamily(family)}
                  className="h-6 rounded-pill px-2.5 text-caption"
                  title="Click to remove"
                >
                  {family} ×
                </Button>
              ))}
            </div>
          ) : (
            <Note>Add any Google Fonts family name not listed in the preset roster.</Note>
          )}
        </CardRow>
      </SettingsCard>

      <SettingsCard
        className={cn('mt-0', dragging && 'shadow-[0_0_0_2px_var(--brand)]')}
        onDragOver={(event) => {
          if (busy || !hasFiles(event)) return
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={(event) => {
          if (!hasFiles(event)) return
          event.preventDefault()
          setDragging(false)
          const files = [...event.dataTransfer.files]
          if (busy || files.length === 0) return
          const picked = files.filter(isFontFile)
          if (picked.length > 0) void upload(picked)
          else setError('Drop .woff2, .woff, .ttf, or .otf font files.')
        }}
      >
        <CardHeader>
          <CardTitle>Custom @font-face Library</CardTitle>
          <CardDescription>
            Upload local font files into <code className="font-mono text-label">assets/fonts/</code>. Registered in{' '}
            <code className="font-mono text-label">.canvas/fonts.json</code> and synced to{' '}
            <code className="font-mono text-label">tokens.css</code>.
          </CardDescription>
        </CardHeader>

        <Input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPT}
          aria-label="Choose font files"
          className="hidden"
          onChange={(event) => {
            const files = [...(event.currentTarget.files ?? [])]
            event.currentTarget.value = ''
            if (files.length > 0) void upload(files)
          }}
        />

        <CardRow label="Optional metadata overrides">
          <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-3">
            <Input
              inputSize="sm"
              value={familyOverride}
              onChange={(e) => setFamilyOverride(e.target.value)}
              placeholder="Family (auto from filename)"
              aria-label="Font family override"
            />
            <Input
              inputSize="sm"
              value={weightOverride}
              onChange={(e) => setWeightOverride(e.target.value)}
              placeholder="Weight (e.g. 400 or 100 900)"
              aria-label="Font weight override"
            />
            <div className="flex gap-1">
              {(['auto', 'normal', 'italic'] as const).map((st) => (
                <Button
                  key={st}
                  size="sm"
                  variant={styleOverride === st ? 'primary' : 'ghost'}
                  className="flex-1 text-caption capitalize"
                  onClick={() => setStyleOverride(st)}
                >
                  {st}
                </Button>
              ))}
            </div>
          </div>
        </CardRow>

        {customFonts?.length === 0 ? (
          <div className="flex flex-col gap-2 px-4 py-5 sm:px-[22px]">
            <EmptyState
              variant="dashed"
              className="border"
              title="No custom fonts uploaded yet"
              description="Drop .woff2, .woff, .ttf, or .otf files (up to 10 MB) to serve locally via /assets/fonts/."
              action={uploadButton}
            />
            {error && <Note tone="error">{error}</Note>}
          </div>
        ) : (
          <CardRow label="Upload faces" action={uploadButton}>
            {error ? (
              <Note tone="error">{error}</Note>
            ) : (
              <Note>
                {customFonts === null
                  ? 'Loading fonts…'
                  : `${families.length} ${families.length === 1 ? 'family' : 'families'} · ${customFonts.length} ${customFonts.length === 1 ? 'face' : 'faces'} · .woff2/.woff/.ttf/.otf up to 10 MB`}
              </Note>
            )}
          </CardRow>
        )}

        {families.map(({ family, faces }) => {
          const preview = previewFace(faces)
          return (
            <CardRow
              key={family}
              label={family}
              action={
                <Button size="sm" variant="bare" onClick={() => setRemoving({ family, faces })}>
                  <TrashIcon size="rail" /> Remove
                </Button>
              }
            >
              <div className="flex min-w-0 basis-full flex-col gap-1.5">
                <p
                  className="truncate text-heading text-ink"
                  style={
                    preview
                      ? {
                          fontFamily: `"${previewFamily(preview)}", var(--font-ui)`,
                          fontWeight: preview.weight.split(' ')[0],
                          fontStyle: preview.style,
                        }
                      : undefined
                  }
                >
                  Sphinx of black quartz, judge my vow — 0123456789
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {faces.map((face) => (
                    <span
                      key={face.id}
                      className="inline-flex items-center gap-1 rounded-pill py-0.5 pl-2.5 pr-0.5 text-caption text-ink-soft shadow-ring"
                      title={face.fileName}
                    >
                      {faceLabel(face)}
                      <IconButton
                        size="sm"
                        shape="round"
                        variant="danger"
                        aria-label={`Remove ${family} ${faceLabel(face)}`}
                        onClick={() => setRemoving({ family, faces: [face] })}
                      >
                        <TrashIcon size={12} />
                      </IconButton>
                    </span>
                  ))}
                </div>
              </div>
            </CardRow>
          )
        })}

        <ConfirmDialog
          open={removing !== null}
          onOpenChange={(open) => !open && setRemoving(null)}
          title={
            !removing
              ? ''
              : removing.faces.length === 1 && removing.faces[0]
                ? `Remove ${removing.family} (${faceLabel(removing.faces[0])})?`
                : `Remove all ${removing.faces.length} faces of ${removing.family}?`
          }
          description="This removes the font from .canvas/fonts.json and tokens.css, and deletes the binary if unreferenced."
          confirmLabel="Remove"
          destructive
          onConfirm={() => {
            if (removing) void remove(removing.faces)
            setRemoving(null)
          }}
        />
      </SettingsCard>
    </div>
  )
}
