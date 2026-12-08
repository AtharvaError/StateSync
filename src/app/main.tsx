import '../sync/chaos' // first, so that it stands between the app and the browser
import { lazy, StrictMode, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { finishErase } from '../sync/identity'
import { Gate } from './Gate'
import { Broken } from './Broken'
import { PublicPage } from './Publish'
import { Studio } from './Studio'
import './styles.css'

// The check pages are not needed to start working.
const Preflight = lazy(() => import('./Preflight').then((m) => ({ default: m.Preflight })))
const Send = lazy(() => import('./Send').then((m) => ({ default: m.Send })))
const Sync = lazy(() => import('./Sync').then((m) => ({ default: m.Sync })))
const Receive = lazy(() => import('./Receive').then((m) => ({ default: m.Receive })))
// Screens for checking a device or network. Not part of the product's own navigation.
const lab = { '/preflight': 'Preflight', '/sync': 'Sync', '/send': 'Send', '/receive': 'Receive' } as const

function App() {
  const [path, setPath] = useState(location.pathname)
  const {
    needRefresh: [stale],
    updateServiceWorker,
  } = useRegisterSW()

  useEffect(() => {
    const sync = () => setPath(location.pathname)
    addEventListener('popstate', sync)
    return () => removeEventListener('popstate', sync)
  }, [])

  function reload() {
    // By itself the library reloads only tabs that had a service worker when they opened: not the one of a first visit.
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true })
    void updateServiceWorker()
  }
  // A page opened from a kept copy finds the newer version a moment later. Until a person has pressed or typed anything, take it at once:
  // nobody is interrupted. After that, only the notice: a page never reloads under someone's hands.
  const [touched, setTouched] = useState(false)
  useEffect(() => {
    const mark = () => setTouched(true)
    const hands = ['pointerdown', 'keydown'] as const
    for (const k of hands) addEventListener(k, mark, { capture: true, once: true })
    return () => {
      for (const k of hands) removeEventListener(k, mark, { capture: true })
    }
  }, [])
  useEffect(() => {
    if (stale && !touched) reload()
  }, [stale])
  const notice = stale && (
    <p className="flex items-center justify-between gap-4 border-b border-line px-4 py-2">
      A new version is ready.
      {/* Pressing it must not finish a half-typed word: leaving a field would save it. */}
      <button className="btn" onMouseDown={(e) => e.preventDefault()} onClick={reload}>
        Reload
      </button>
    </p>
  )

  if (path.startsWith('/p/')) return <>{notice}<PublicPage id={/^\/p\/([0-9a-f]{32})$/.exec(path)?.[1] ?? null} /></>
  if (!(path in lab))
    return (
      <>
        {notice}
        <Gate>
          <Studio />
        </Gate>
      </>
    )
  return (
    <>
      {notice}
      <div className="mx-auto max-w-5xl px-4 pb-16">
        <header className="flex flex-wrap items-center gap-x-6 border-b border-line py-2">
          <a href="/" className="inline-flex min-h-11 items-center font-bold">StateSync</a>
          <nav className="flex gap-5">
            {Object.entries(lab).map(([href, name]) => (
              <a
                key={href}
                href={href}
                aria-current={path === href ? 'page' : undefined}
                className="inline-flex min-h-11 items-center aria-[current=page]:underline aria-[current=page]:underline-offset-8"
                onClick={(e) => {
                  if (e.ctrlKey || e.metaKey || e.shiftKey) return
                  e.preventDefault()
                  history.pushState(null, '', href)
                  setPath(href)
                }}
              >
                {name}
              </a>
            ))}
          </nav>
        </header>
        <main className="pt-8">
          <Suspense fallback={<p>Loading.</p>}>
            {path === '/sync' ? <Sync /> : path === '/send' ? <Send /> : path === '/receive' ? <Receive /> : <Preflight />}
          </Suspense>
        </main>
      </div>
    </>
  )
}

void finishErase().catch(() => {})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Broken>
      <App />
    </Broken>
  </StrictMode>,
)
