import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, RotateCcw, Save } from 'lucide-react'
import { api, errorMessage } from '../lib/api'
import { useTheme } from '../lib/theme'
import { useT } from '../lib/i18n'
import { ThemePicker } from './ThemePicker'
import { PanelLayoutPicker } from './PanelLayoutPicker'
import { usePanelLayout } from '../lib/panelLayout'
import { applyUiThemeCss, UI_THEME_PRESETS, useUiTheme } from '../lib/uiTheme'
import { Button } from './ui/button'
import { Note } from './ui/note'
import { CardDescription, CardHeader, CardRow, CardTitle, SettingsCard } from './ui/card'
import { Textarea } from './ui/textarea'

/** The "Appearance" pane of /settings and SettingsModal. Theme + panel layout
 *  live per browser; UI Theme Overrides sync directly with `.canvas/ui-theme.css`. */
export function AppearanceSettings({ onNotice }: { onNotice?: (text: string) => void } = {}) {
  const { theme, resolved } = useTheme()
  const t = useT()
  const panelLayout = usePanelLayout()
  const uiTheme = useUiTheme()

  const [draft, setDraft] = useState(uiTheme.css)
  const [editing, setEditing] = useState(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const debounceRef = useRef<number | null>(null)
  const editingRef = useRef(false)

  useEffect(() => {
    editingRef.current = editing
  }, [editing])

  useEffect(() => {
    let cancelled = false
    void api
      .getUiTheme()
      .then((res) => {
        if (cancelled) return
        if (!uiTheme.bypassed) {
          applyUiThemeCss(res.css, { updatedAt: res.updatedAt })
        }
        if (!editingRef.current) {
          setDraft(res.css)
        }
      })
      .catch(() => {
        /* ignore offline theme fetch errors */
      })
    return () => {
      cancelled = true
    }
  }, [uiTheme.bypassed])

  useEffect(() => {
    if (!editingRef.current) {
      setDraft(uiTheme.css)
    }
  }, [uiTheme.css])

  useEffect(
    () => () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current)
      }
    },
    [],
  )

  async function persistCss(css: string, label?: string): Promise<void> {
    setSaveState('saving')
    setSaveError(null)
    try {
      const res = css.trim() === '' ? await api.resetUiTheme() : await api.saveUiTheme(css)
      applyUiThemeCss(res.css, { updatedAt: res.updatedAt })
      setSaveState('saved')
      if (label) onNotice?.(label)
    } catch (err) {
      setSaveState('error')
      setSaveError(errorMessage(err, 'Failed to save .canvas/ui-theme.css'))
    }
  }

  function handleEditorChange(nextCss: string): void {
    setDraft(nextCss)
    setSaveState('idle')
    setSaveError(null)
    applyUiThemeCss(nextCss)
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current)
    }
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null
      void persistCss(nextCss)
    }, 300)
  }

  async function handlePreset(presetId: (typeof UI_THEME_PRESETS)[number]['id']): Promise<void> {
    const preset = UI_THEME_PRESETS.find((item) => item.id === presetId)
    if (!preset) return
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    setDraft(preset.css)
    applyUiThemeCss(preset.css)
    await persistCss(preset.css, `Applied ${preset.label} UI theme`)
  }

  async function handleReset(): Promise<void> {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    setDraft('')
    setSaveState('saving')
    setSaveError(null)
    try {
      const res = await api.resetUiTheme()
      applyUiThemeCss(res.css, { updatedAt: res.updatedAt })
      setSaveState('saved')
      onNotice?.('Reset UI theme overrides')
    } catch (err) {
      setSaveState('error')
      setSaveError(errorMessage(err, 'Failed to reset UI theme'))
    }
  }

  function handleClearBypassQuery(): void {
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    url.searchParams.delete('reset-ui')
    window.location.href = url.toString()
  }

  const normalizedDraft = draft.trim()

  return (
    <>
      <SettingsCard>
        <CardHeader>
          <CardTitle>{t('settings.themeTitle')}</CardTitle>
          <CardDescription>{t('settings.themeDescription')}</CardDescription>
        </CardHeader>
        <CardRow label={t('settings.themeRow')}>
          <ThemePicker />
          <Note>
            {theme === 'system'
              ? t('settings.themeFollowingSystem', {
                  resolved: t(resolved === 'dark' ? 'settings.themeResolvedDark' : 'settings.themeResolvedLight'),
                })
              : t('settings.themeSetByHand')}
          </Note>
        </CardRow>
      </SettingsCard>
      <SettingsCard>
        <CardHeader>
          <CardTitle>{t('settings.panelsTitle')}</CardTitle>
          <CardDescription>{t('settings.panelsDescription')}</CardDescription>
        </CardHeader>
        <CardRow label={t('settings.panelsRow')}>
          <PanelLayoutPicker />
          <Note>{t(panelLayout === 'docked' ? 'settings.panelsDockedNote' : 'settings.panelsFloatingNote')}</Note>
        </CardRow>
      </SettingsCard>
      <SettingsCard>
        <CardHeader>
          <CardTitle>Studio Shell Theme Overrides</CardTitle>
          <CardDescription>
            Live-reloadable studio chrome stylesheet persisted in{' '}
            <code className="font-mono text-label">.canvas/ui-theme.css</code> (separate from canvas artwork tokens in{' '}
            <code className="font-mono text-label">design-system/tokens.css</code>). Target semantic{' '}
            <code className="font-mono text-label">[data-slot=&quot;...&quot;]</code> hooks and{' '}
            <code className="font-mono text-label">--ui-*</code> tokens, or append{' '}
            <code className="font-mono text-label">?reset-ui</code> to the URL to bypass overrides.
          </CardDescription>
        </CardHeader>

        {uiTheme.bypassed && (
          <CardRow
            label="Recovery mode"
            action={
              <Button size="sm" variant="default" onClick={handleClearBypassQuery}>
                Re-enable overrides
              </Button>
            }
          >
            <Note className="flex items-center gap-1.5 text-warning-ink">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span>
                <code className="font-mono">?reset-ui</code> is active —{' '}
                <code className="font-mono">.canvas/ui-theme.css</code> is currently bypassed in this tab.
              </span>
            </Note>
          </CardRow>
        )}

        <CardRow label="Presets">
          <div className="flex basis-full flex-wrap gap-1.5">
            {UI_THEME_PRESETS.map((preset) => {
              const active = preset.css.trim() === normalizedDraft
              return (
                <Button
                  key={preset.id}
                  size="sm"
                  variant={active ? 'primary' : 'ghost'}
                  className="h-7 rounded-pill px-2.5 text-caption"
                  title={preset.description}
                  onClick={() => void handlePreset(preset.id)}
                >
                  {preset.label}
                </Button>
              )
            })}
          </div>
          <Note>Presets apply immediately and persist to .canvas/ui-theme.css.</Note>
        </CardRow>

        <CardRow label="Custom CSS">
          <div className="flex w-full flex-col gap-2">
            <Textarea
              variant="mono"
              rows={9}
              aria-label="Workspace UI theme CSS"
              placeholder={`:root {\n  --ui-accent: #7c3aed;\n  --ui-radius: 12px;\n}\n\n[data-slot="brand-logo"] {\n  display: none;\n}`}
              value={draft}
              onFocus={() => setEditing(true)}
              onBlur={() => setEditing(false)}
              onChange={(e) => handleEditorChange(e.target.value)}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  className="gap-1.5"
                  disabled={saveState === 'saving'}
                  onClick={() => {
                    if (debounceRef.current !== null) {
                      window.clearTimeout(debounceRef.current)
                      debounceRef.current = null
                    }
                    void persistCss(draft, 'Saved .canvas/ui-theme.css')
                  }}
                >
                  <Save className="size-3.5" />
                  <span>Save CSS</span>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="gap-1.5 text-ink-soft hover:text-ink"
                  disabled={saveState === 'saving' || (!uiTheme.exists && normalizedDraft === '')}
                  onClick={() => void handleReset()}
                >
                  <RotateCcw className="size-3.5" />
                  <span>Reset UI Theme</span>
                </Button>
              </div>
              <Note className={saveState === 'error' ? 'text-accent-ink' : undefined}>
                {saveState === 'saving'
                  ? 'Saving…'
                  : saveState === 'error'
                    ? saveError
                    : saveState === 'saved'
                      ? 'Synced to .canvas/ui-theme.css'
                      : uiTheme.exists
                        ? '.canvas/ui-theme.css active'
                        : 'No override file on disk'}
              </Note>
            </div>
          </div>
        </CardRow>
      </SettingsCard>
    </>
  )
}
