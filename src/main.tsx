import React from 'react'
import ReactDOM from 'react-dom/client'
import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import '@fontsource/ibm-plex-sans/700.css'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/ibm-plex-mono/600.css'
import { App } from './App'
import { initDesktopShell } from './lib/desktop'
import { TooltipProvider } from './components/ui/tooltip'
import { ErrorBoundary } from './components/ui/error-boundary'
import { initTheme } from './lib/theme'
import { initUiTheme } from './lib/uiTheme'
import { initLocale } from './lib/i18n'
import { installTranslateGuard } from './lib/translateGuard'
import './styles.css'

installTranslateGuard()
initDesktopShell()
initTheme()
void initUiTheme()

/* the language is settled first, so the first paint already speaks it */
void initLocale().then(() =>
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <TooltipProvider>
        {/* the last resort: a failure no inner boundary caught */}
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </TooltipProvider>
    </React.StrictMode>,
  ),
)
