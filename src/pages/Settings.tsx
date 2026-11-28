import { useState } from 'react'
import { navigate } from '../App'
import { AppearanceSettings } from '../components/AppearanceSettings'
import { GeneralSettings } from '../components/GeneralSettings'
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
import { useT, type PlainMessageKey } from '../lib/i18n'

type Pane = 'general' | 'appearance'

const panes: Record<Pane, { title: PlainMessageKey; blurb: PlainMessageKey }> = {
  general: { title: 'settings.generalTitle', blurb: 'settings.generalBlurb' },
  appearance: { title: 'settings.appearanceTitle', blurb: 'settings.appearanceBlurb' },
}

function isPane(value: string | null): value is Pane {
  return value !== null && value in panes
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
              <DashTitle>{t(panes[pane].title)}</DashTitle>
              <DashSubtitle>{t(panes[pane].blurb)}</DashSubtitle>
            </div>
          </div>

          <Tabs value={pane} onValueChange={(next) => setPane(next as Pane)} className="mt-4 flex md:hidden">
            <TabsList variant="card" className="grid h-auto grid-cols-2 group-data-horizontal/tabs:h-auto [&>*]:h-8">
              <TabsTrigger value="general">
                <GearIcon size="rail" /> {t('settings.generalTitle')}
              </TabsTrigger>
              <TabsTrigger value="appearance">
                <MoonIcon size="rail" /> {t('settings.appearanceTitle')}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {pane === 'general' ? <GeneralSettings /> : <AppearanceSettings />}
        </DashContent>
      </DashMain>
    </DashLayout>
  )
}
