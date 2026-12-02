import { useEffect, useState } from 'react'
import { Plug } from 'lucide-react'
import { navigate } from '../App'
import { AppearanceSettings } from '../components/AppearanceSettings'
import { GeneralSettings } from '../components/GeneralSettings'
import { PluginsSettingsPane } from '../components/PluginsSettingsPane'
import { Button } from '../components/ui/button'
import {
  DashContent,
  DashHeader,
  DashLayout,
  DashMain,
  DashNavItem,
  DashSectionLabel,
  DashSidebar,
  DashSidebarBrand,
  DashSubtitle,
  DashTitle,
} from '../components/ui/dash'
import { ChevronLeftIcon, GearIcon, MoonIcon } from '../components/ui/icons'
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs'
import { api } from '../lib/api'
import { useT } from '../lib/i18n'
import { useStore } from '../lib/store'

type Pane = 'general' | 'appearance' | 'plugins'

function isPane(value: string | null): value is Pane {
  return value === 'general' || value === 'appearance' || value === 'plugins'
}

function initialPane(): Pane {
  const pane = new URLSearchParams(location.search).get('pane')
  return isPane(pane) ? pane : 'general'
}

export function Settings() {
  const [pane, setPane] = useState<Pane>(initialPane)
  const t = useT()
  const from = new URLSearchParams(location.search).get('from')
  const back = from && /^\/c\/[A-Za-z0-9_-]+$/.test(from) ? from : '/'

  useEffect(() => {
    void api
      .listPlugins()
      .then((res) => {
        useStore.getState().setPluginConfig(res.config)
        useStore.getState().setPlugins(res.plugins)
      })
      .catch(() => {
        /* ignore plugin fetch errors */
      })
  }, [])

  const heading =
    pane === 'general'
      ? { title: t('settings.generalTitle'), blurb: t('settings.generalBlurb') }
      : pane === 'appearance'
        ? { title: t('settings.appearanceTitle'), blurb: t('settings.appearanceBlurb') }
        : {
            title: 'Plugins',
            blurb: 'Enable or disable sandboxed workspace plugins persisted in .canvas/plugins.config.json.',
          }

  return (
    <DashLayout className="md:grid-cols-[232px_minmax(0,1fr)]">
      <DashSidebar variant="rail">
        <DashSidebarBrand />
        <nav className="flex flex-col gap-0.5">
          <DashNavItem density="rail" icon={<ChevronLeftIcon size="rail" />} onClick={() => navigate(back)}>
            {t('settings.backToCanvas')}
          </DashNavItem>
        </nav>
        <DashSectionLabel density="rail">{t('settings.sectionLabel')}</DashSectionLabel>
        <nav className="flex flex-col gap-0.5">
          <DashNavItem
            density="rail"
            icon={<GearIcon size="rail" />}
            active={pane === 'general'}
            onClick={() => setPane('general')}
          >
            {t('settings.generalTitle')}
          </DashNavItem>
          <DashNavItem
            density="rail"
            icon={<MoonIcon size="rail" />}
            active={pane === 'appearance'}
            onClick={() => setPane('appearance')}
          >
            {t('settings.appearanceTitle')}
          </DashNavItem>
          <DashNavItem
            density="rail"
            icon={<Plug className="size-4" />}
            active={pane === 'plugins'}
            onClick={() => setPane('plugins')}
          >
            Plugins
          </DashNavItem>
        </nav>
      </DashSidebar>

      <DashMain className="[background:var(--paper)]">
        <DashHeader variant="bare" className="md:hidden">
          <Button variant="ghost" size="bar" onClick={() => navigate(back)}>
            <ChevronLeftIcon size="rail" /> {t('settings.canvas')}
          </Button>
        </DashHeader>

        <DashContent className="pt-2 md:pt-7">
          <div className="flex items-start gap-4 md:items-end">
            <div>
              <DashTitle>{heading.title}</DashTitle>
              <DashSubtitle>{heading.blurb}</DashSubtitle>
            </div>
          </div>

          <Tabs value={pane} onValueChange={(next) => setPane(next as Pane)} className="mt-4 flex md:hidden">
            <TabsList variant="card" className="grid h-auto grid-cols-3 group-data-horizontal/tabs:h-auto [&>*]:h-8">
              <TabsTrigger value="general">
                <GearIcon size="rail" /> {t('settings.generalTitle')}
              </TabsTrigger>
              <TabsTrigger value="appearance">
                <MoonIcon size="rail" /> {t('settings.appearanceTitle')}
              </TabsTrigger>
              <TabsTrigger value="plugins">
                <Plug className="size-3.5" /> Plugins
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {pane === 'general' ? (
            <GeneralSettings />
          ) : pane === 'appearance' ? (
            <AppearanceSettings />
          ) : (
            <div className="mt-4 max-w-[1000px] sm:mt-5">
              <PluginsSettingsPane />
            </div>
          )}
        </DashContent>
      </DashMain>
    </DashLayout>
  )
}
