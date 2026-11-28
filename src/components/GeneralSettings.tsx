import { useLocale, useT } from '../lib/i18n'
import { LanguagePicker } from './LanguagePicker'
import { CardDescription, CardHeader, CardRow, CardTitle, SettingsCard } from './ui/card'
import { Note } from './ui/note'

export function GeneralSettings() {
  const t = useT()
  const { picked } = useLocale()
  return (
    <SettingsCard>
      <CardHeader>
        <CardTitle>{t('settings.languageTitle')}</CardTitle>
        <CardDescription>{t('settings.languageDescription')}</CardDescription>
      </CardHeader>
      <CardRow label={t('settings.languageRow')}>
        <LanguagePicker />
        <Note>{picked ? t('settings.languagePicked') : t('settings.languageServerDefault')}</Note>
      </CardRow>
    </SettingsCard>
  )
}
