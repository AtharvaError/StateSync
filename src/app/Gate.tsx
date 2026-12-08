// Before the studio: create a workspace, join one with an invite, or open the one this device belongs to.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createWorkspace, join, recover, temporary, whoAmI } from '../sync/identity'
import type { Me } from '../sync/protocol'
import { Session } from '../sync/session'
import { SessionContext, setCurrent } from './model'
import { openOwnMoment } from './resume'
import { Landing } from './Landing'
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
            ? 'This browser already has a workspace. Joining adds this one next to it; each keeps its own data, and you can switch between them with the logo.'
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
  // The landing page on purpose, also for someone who has a workspace. Making one there adds it next to the others.
  if (location.pathname === '/home')
    return (
      <Landing
        busy={busy}
        error={error}
        onCreate={() => void run(async () => {
          const made = await createWorkspace()
          history.replaceState(null, '', '/')
          return made
        })}
        back={me && me !== 'loading' ? () => location.assign('/') : undefined}
      />
    )
  if (me === 'loading') return <Page><p>Opening.</p></Page>
  if (!me) return <Landing busy={busy} error={error} onCreate={() => void run(createWorkspace)} />
  return (
    <>
      {error && <div className="px-4">{alert}</div>}
      <Open key={me.device} me={me}>{children}</Open>
    </>
  )
}

const Page = ({ children }: { children: ReactNode }) => <main className="mx-auto max-w-2xl px-4 py-16 sm:py-28">{children}</main>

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
