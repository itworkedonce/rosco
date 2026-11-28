import { useEffect, useState } from 'react'
import { DesktopTabs } from './components/DesktopTabs'
import { navigate } from './lib/navigate'
import { isDesktopShell } from './lib/shell'
import { CanvasPage } from './pages/CanvasPage'
import { PrototypePage } from './pages/PrototypePage'
import { Settings } from './pages/Settings'

export { navigate }

export function App() {
  const [route, setRoute] = useState(location.pathname + location.search)
  const path = route.split('?')[0]!

  useEffect(() => {
    const onPop = () => setRoute(location.pathname + location.search)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const prototypeOf = path.match(/^\/c\/([^/]+)\/proto\/?$/)?.[1]
  const canvasId = path.match(/^\/c\/([^/]+)/)?.[1]

  const screen = prototypeOf ? (
    <PrototypePage canvasId={prototypeOf} key={prototypeOf} />
  ) : canvasId ? (
    <CanvasPage canvasId={canvasId} key={canvasId} />
  ) : path.startsWith('/settings') ? (
    <Settings />
  ) : (
    <CanvasPage canvasId="default" key="default" />
  )

  return isDesktopShell() ? (
    <>
      <DesktopTabs path={path} />
      <div className="h-dvh overflow-auto pt-10 [--app-inset:40px]">{screen}</div>
    </>
  ) : (
    screen
  )
}
