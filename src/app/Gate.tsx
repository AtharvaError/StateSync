// Before the studio: create a workspace, join one with an invite, or open the one this device belongs to.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createWorkspace, join, recover, temporary, whoAmI } from '../sync/identity'
import type { Me } from '../sync/protocol'
import { Session } from '../sync/session'
import { SessionContext, setCurrent } from './model'
import { openOwnMoment } from './resume'
import { Wordmark } from './Logo'
import { resetUi } from './ui'

const why = (e: unknown) => (e instanceof TypeError ? 'This needs internet. Check the connection and try again.' : e instanceof Error ? e.message : 'Something went wrong.')

export function Gate({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null | 'loading'>('loading')
  const [ticket, setTicket] = useState(() => /^#([0-9a-f]{32})\.([0-9a-f]{32})$/.exec(location.hash))
  const recovery = () => /^#recover\.([0-9a-f]{32})\.([0-9a-f]{32})$/.exec(location.hash)
  const [lost, setLost] = useState(recovery)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Who this browser is, according to what it remembers or the server. Joining waits for it: a late answer must not undo it.
  const asked = useRef<Promise<unknown>>(undefined)
  // Something is in the address, but it is neither an invite nor a recovery code: usually a link that was cut off.
  const [cutOff] = useState(() => location.hash.length > 8 && !ticket && !lost)

  useEffect(() => {
    if (me === 'loading') asked.current = whoAmI().catch(() => null).then((found) => setMe((m) => (m === 'loading' ? found : m)))
  }, [me])
  // The same tab may be given a fresh invite while it is already open.
  useEffect(() => {
    if (cutOff) {
      setError('That link is incomplete. Copy or scan it again.')
      history.replaceState(null, '', location.pathname)
    }
    const look = () => {
      setTicket(/^#([0-9a-f]{32})\.([0-9a-f]{32})$/.exec(location.hash))
      setLost(recovery())
    }
    addEventListener('hashchange', look)
    return () => removeEventListener('hashchange', look)
  }, [])

  async function run(work: () => Promise<Me>) {
    setError('')
    setBusy(true)
    try {
      await asked.current
      const next = await work()
      resetUi()
      setMe(next)
    } catch (e) {
      setError(why(e))
      if (temporary(e)) return // the link is still good
    } finally {
      setBusy(false)
    }
    // One use only: do not leave it in the address bar or history.
    history.replaceState(null, '', location.pathname)
    setTicket(null)
    setLost(null)
  }
  const alert = error && <p role="alert" className="mt-4 font-semibold text-signal">{error}</p>

  if (ticket)
    return (
      <Page>
        <h1 className="text-3xl font-semibold">Join a workspace</h1>
        <p className="mt-3 text-lg text-dim">
          {me && me !== 'loading'
            ? 'This device already belongs to a workspace. Joining replaces it here, and edits that were not sent yet will not move over.'
            : 'This device will see and edit the same dashboard, and can continue from where the other one stopped.'}
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <button className="btn btn-solid" disabled={busy} onClick={() => void run(() => join(ticket[1]!, ticket[2]!))}>Join</button>
          <button className="btn" onClick={() => {
            history.replaceState(null, '', location.pathname)
            setTicket(null)
          }}>Cancel</button>
        </div>
        {alert}
      </Page>
    )
  if (lost)
    return (
      <Page>
        <h1 className="text-3xl font-semibold">Recover your workspace</h1>
        <p className="mt-3 text-lg text-dim">This device takes the place of the one that made the code. That one is signed out, and edits only it had are not included. The code then no longer works.</p>
        <div className="mt-6 flex flex-wrap gap-3">
          <button className="btn btn-solid" disabled={busy} onClick={() => void run(() => recover(lost[1]!, lost[2]!))}>Recover</button>
          <button className="btn" onClick={() => {
            history.replaceState(null, '', location.pathname)
            setLost(null)
          }}>Cancel</button>
        </div>
        {alert}
      </Page>
    )
  if (me === 'loading') return <Page><p>Opening.</p></Page>
  if (!me)
    return (
      <div className="relative isolate overflow-hidden">
        <Aurora />
        <header className="mx-auto max-w-5xl animate-fade px-4 pt-6">
          <p><Wordmark blink /></p>
        </header>
        <main className="mx-auto max-w-5xl px-4 pt-10 pb-20 sm:pt-16">
          <p className="inline-flex animate-rise items-center gap-2 rounded-full border border-line bg-white/70 px-3 py-1 text-sm font-medium backdrop-blur-sm">
            <span aria-hidden="true" className="size-2 animate-beat rounded-full bg-glow" />
            Crash-proof · Offline-first · Any device
          </p>
          <h1 className="mt-6 max-w-3xl animate-rise text-5xl leading-[1.05] font-bold text-balance [animation-delay:80ms] sm:text-6xl">
            Other apps save your data. <span className="text-aurora animate-shine">This one saves your moment.</span>
          </h1>
          <p className="mt-6 max-w-2xl animate-rise text-lg text-hush [animation-delay:160ms] sm:text-xl">
            Build a dashboard here. Pull the plug, close the browser, pick up your phone: the half-typed word, the open panel and the exact step are waiting where you left them.
          </p>
          <div className="mt-9 animate-rise [animation-delay:240ms]">
            <button className="btn btn-solid min-h-13 px-7 text-lg" disabled={busy} onClick={() => void run(createWorkspace)}>Create a workspace</button>
            <p className="mt-3 text-sm text-hush">No sign-up. To join an existing workspace, scan its invite code with your camera.</p>
            {alert}
          </div>

          <ul className="mt-16 grid gap-4 sm:grid-cols-3" aria-label="What it survives">
            {FEATURES.map((f, i) => (
              <li key={f.title} className="panel animate-rise p-5 transition duration-300 hover:-translate-y-1 hover:shadow-lg hover:shadow-violet/10" style={{ animationDelay: `${320 + i * 90}ms` }}>
                <span aria-hidden="true" className="grid size-11 place-items-center rounded-xl bg-linear-to-br from-iris to-glow text-white shadow-md shadow-violet/20">{f.icon}</span>
                <h2 className="mt-4 text-xl font-semibold">{f.title}</h2>
                <p className="mt-1 text-dim">{f.text}</p>
              </li>
            ))}
          </ul>

          <section aria-labelledby="how" className="mt-16 animate-rise [animation-delay:600ms]">
            <h2 id="how" className="text-sm font-semibold tracking-widest text-teal uppercase">How it works</h2>
            <ol className="mt-4 grid gap-6 sm:grid-cols-3">
              {STEPS.map((s, i) => (
                <li key={s.title} className="relative border-t-2 border-line pt-4">
                  <span aria-hidden="true" className="absolute -top-0.5 left-0 h-0.5 w-12 bg-linear-to-r from-violet to-glow" />
                  <p className="font-display text-3xl font-bold text-violet">{i + 1}</p>
                  <h3 className="mt-1 text-lg font-semibold">{s.title}</h3>
                  <p className="mt-1 text-hush">{s.text}</p>
                </li>
              ))}
            </ol>
          </section>
        </main>
      </div>
    )
  return (
    <>
      {error && <div className="px-4">{alert}</div>}
      <Open key={me.device} me={me}>{children}</Open>
    </>
  )
}

const Page = ({ children }: { children: ReactNode }) => <main className="mx-auto max-w-2xl px-4 py-16 sm:py-28">{children}</main>

/** Slow light behind the start page. Decoration only: transforms, so it costs the main thread nothing. */
const Aurora = () => (
  <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
    <div className="absolute -top-40 -left-32 size-[38rem] animate-drift rounded-full bg-[radial-gradient(closest-side,rgb(122_92_255/0.22),transparent)]" />
    <div className="absolute -top-24 right-[-14rem] size-[34rem] animate-drift rounded-full bg-[radial-gradient(closest-side,rgb(20_201_192/0.2),transparent)] [animation-delay:-7s]" />
    <div className="absolute top-[26rem] left-1/3 size-[30rem] animate-drift rounded-full bg-[radial-gradient(closest-side,rgb(196_242_108/0.2),transparent)] [animation-delay:-14s]" />
  </div>
)

const icon = (d: string) => (
  <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
)
const FEATURES = [
  { title: 'Crash it', text: 'Kill the browser in the middle of a word. It comes back with the word, the caret and the sum you were typing.', icon: icon('M13 2 4 14h7l-1 8 9-12h-7z') },
  { title: 'Go offline', text: 'Keep working without internet. Hand unsent work to your phone by Light Beam: an animated code, no network needed.', icon: icon('M2 9a16 16 0 0 1 20 0M5.5 12.5a11 11 0 0 1 13 0M9 16a5 5 0 0 1 6 0M12 20h.01M3 3l18 18') },
  { title: 'Switch devices', text: 'Pick up any of your devices and carry on from the exact step. Conflicts are shown to you, never silently dropped.', icon: icon('M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18h2') },
]
const STEPS = [
  { title: 'Build', text: 'Start from sample sales or an empty table, then add bars, lines, numbers and tables.' },
  { title: 'Lose it', text: 'Close the tab, cut the network, drop the laptop into sleep. Nothing waits for a save button.' },
  { title: 'Carry on', text: 'Open it anywhere. A card shows where you were and what was unfinished, and one tap puts you back.' },
]

function Open({ me, children }: { me: Me; children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [opened, setOpened] = useState<Session | null>(null)
  const [, tick] = useState(0)
  useEffect(() => {
    const s = new Session(me)
    setSession(s)
    setCurrent(s)
    let ready = false
    const off = s.subscribe(() => {
      // Only the moments this component cares about; the screens inside follow the rest themselves.
      const now = s.replica !== null || s.fault !== ''
      if (now !== ready) {
        ready = now
        if (s.replica) void openOwnMoment(s).then(() => setOpened(s))
        tick((n) => n + 1)
      }
    })
    return () => {
      off()
      s.close()
    }
  }, [me])
  if (session?.fault) return <Page><p role="alert" className="font-semibold text-signal">{session.fault}</p></Page>
  if (!session?.replica || opened !== session) return <Page><p>Opening.</p></Page>
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>
}
