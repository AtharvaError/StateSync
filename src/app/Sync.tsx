// Test screen for syncing: proves that devices stay identical, without the studio on top.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createWorkspace, invite, join, whoAmI } from '../sync/identity'
import { INVITE_MS, type Me } from '../sync/protocol'
import { Session } from '../sync/session'
import { SessionContext } from './model'
import { Pairing, Waiting } from './Pairing'
import { Qr } from './Qr'
import { savedText, TROUBLE, WHERE } from './status'

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')

export function Sync() {
  const [me, setMe] = useState<Me | null | 'loading'>('loading')
  // Who this browser is, according to what it remembers or the server. Joining waits for it: a late answer must not undo it.
  const asked = useRef<Promise<unknown>>(undefined)
  const [error, setError] = useState('')
  const [ticket, setTicket] = useState(() => /^#([0-9a-f]{32})\.([0-9a-f]{32})$/.exec(location.hash))

  useEffect(() => {
    if (me === 'loading') asked.current = whoAmI().catch(() => null).then((found) => setMe((m) => (m === 'loading' ? found : m)))
  }, [me])

  async function run(work: () => Promise<Me>) {
    setError('')
    try {
      await asked.current
      setMe(await work())
    } catch (e) {
      setError(message(e))
    } finally {
      // One use only: do not leave it in the address bar or history.
      history.replaceState(null, '', '/sync')
      setTicket(null)
    }
  }

  if (ticket)
    return (
      <section>
        <h1 className="text-2xl font-semibold">Join a workspace</h1>
        <p className="mt-2 max-w-prose text-dim">
          {me && me !== 'loading'
            ? 'This browser already has a workspace. Joining adds this one next to it; each keeps its own data, and you can switch between them with the logo.'
            : 'This device will be able to see and edit everything in the workspace.'}
        </p>
        <div className="mt-4 flex gap-3">
          <button className="btn btn-solid" onClick={() => void run(() => join(ticket[1]!, ticket[2]!))}>
            Join
          </button>
          <button
            className="btn"
            onClick={() => {
              history.replaceState(null, '', '/sync')
              setTicket(null)
            }}
          >
            Cancel
          </button>
        </div>
      </section>
    )
  if (me === 'loading') return <p>Opening.</p>
  if (!me)
    return (
      <section>
        <h1 className="text-2xl font-semibold">Sync test</h1>
        <p className="mt-2 max-w-prose text-dim">Create a workspace here, then invite your other device. No sign-up.</p>
        <button className="btn btn-solid mt-4" onClick={() => void run(createWorkspace)}>
          Create a workspace
        </button>
        {error && <p role="alert" className="mt-4 font-semibold text-signal">{error}</p>}
      </section>
    )
  return <Desk key={me.device} me={me} />
}

function useSession(me: Me) {
  const [session, setSession] = useState<Session | null>(null)
  useEffect(() => {
    const s = new Session(me)
    setSession(s)
    return () => s.close()
  }, [me])
  return session
}

function Desk({ me }: { me: Me }) {
  const session = useSession(me)
  return session ? <SessionContext.Provider value={session}><Board session={session} /></SessionContext.Provider> : <p>Opening.</p>
}

function Board({ session }: { session: Session }) {
  useSyncExternalStore(session.subscribe, () => session.version)
  const [error, setError] = useState('')
  const [print, setPrint] = useState('')
  const { replica, status } = session
  const text = replica?.state.canonical() ?? ''

  useEffect(() => {
    let live = true
    void crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then((d) => {
      if (live) setPrint(Array.from(new Uint8Array(d).slice(0, 4), (b) => b.toString(16).padStart(2, '0')).join(' '))
    })
    return () => {
      live = false
    }
  }, [text])

  const act = (p: () => Promise<void>) => {
    setError('')
    try {
      p().catch((e) => setError(`Not saved: ${message(e)}`))
    } catch (e) {
      setError(`Not saved: ${message(e)}`)
    }
  }

  if (session.fault) return <p role="alert" className="font-semibold text-signal">{session.fault}</p>
  if (!replica) return <p>Opening.</p>
  const mayEdit = status.access !== 'waiting'
  const ids = [...replica.state.fields.keys(), ...replica.pending.flatMap((o) => (o.kind === 'set' ? [`${o.entity}/${o.field}`] : []))]
  const widgets = [...new Set(ids.filter((k) => k.endsWith('/alive')).map((k) => k.slice(0, -6)))].filter((w) => replica.get(w, 'alive') === true).sort()

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-10 md:grid-cols-[minmax(0,1fr)_18rem]">
      <section>
        <Pairing />
        {status.access === 'waiting' && <Waiting />}
        <h1 className="text-2xl font-semibold">Sync test</h1>
        <p className="mt-2 border-y border-line py-3" role="status">
          <span className="font-semibold" data-testid="saved">
            {savedText(session)}
          </span>{' '}
          <span data-testid="link" data-link={status.link}>{WHERE[status.link]}</span>
          {status.access === 'viewer' && ' You can view only. Edits are held for the owner to review.'}
          {status.access === 'revoked' && ' Access was removed. Your unsent edits are kept here.'}
          {status.trouble && <strong className="block text-signal">{TROUBLE[status.trouble]}</strong>}
        </p>
        {error && <p role="alert" className="mt-3 font-semibold text-signal">{error}</p>}

        <Field label="Dashboard name" value={String(replica.get('app', 'name') ?? '')} disabled={!mayEdit} max={120} save={(v) => act(() => session.edit('app', 'name', v))} />
        <ul className="mt-4">
          {widgets.map((w, i) => (
            <li key={w} className="flex items-end gap-3">
              <div className="min-w-0 flex-1">
                <Field label={`Widget ${i + 1}`} value={String(replica.get(w, 'title') ?? '')} disabled={!mayEdit} max={200} save={(v) => act(() => session.edit(w, 'title', v))} />
              </div>
              <button className="btn" aria-label={`Delete widget ${i + 1}`} onClick={() => act(() => session.edit(w, 'alive', false))}>
                Delete
              </button>
            </li>
          ))}
        </ul>
        <button
          className="btn btn-solid mt-4"
          disabled={!mayEdit}
          onClick={() => {
            const w = `w:${crypto.randomUUID().slice(0, 8)}`
            act(() => session.edit(w, 'alive', true))
          }}
        >
          Add widget
        </button>

        {replica.state.conflicts.size > 0 && (
          <div className="mt-8" data-testid="conflicts">
            <h2 className="font-semibold">Needs your decision ({replica.state.conflicts.size})</h2>
            <ul className="mt-2 border-t border-line">
              {[...replica.state.conflicts.values()].map((c) => {
                const now = replica.get(c.entity, c.field)
                const show = (v: unknown) => (c.field === 'alive' ? (v ? 'keep the widget' : 'delete it') : `“${String(v ?? '')}”`)
                return (
                  <li key={c.id} className="border-b border-line py-3">
                    <p className="break-words">
                      Now: {show(now)}. Also written{c.device === session.me.device ? ' on this device' : ' on another device'}: {show(c.theirs)}.
                    </p>
                    <div className="mt-2 flex flex-wrap gap-3">
                      <button
                        className="btn"
                        onClick={() => act(() => (c.why === 'edited-after-delete' ? session.edit(c.entity, 'alive', false, c.id) : session.edit(c.entity, c.field, now ?? c.theirs, c.id)))}
                      >
                        Keep current
                      </button>
                      <button className="btn" onClick={() => act(() => session.edit(c.entity, c.field, c.theirs, c.id))}>
                        Use the other
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </section>

      <aside className="space-y-8">
        <div>
          <h2 className="font-semibold">Fingerprint</h2>
          <p className="mt-1 text-2xl font-semibold" data-testid="print">{print}</p>
          <p className="text-sm text-dim">
            Revision <span data-testid="rev">{replica.state.rev}</span>. When two devices show the same fingerprint, they hold identical data.
          </p>
          <p className="mt-1 text-sm text-dim" data-testid="role">{session.leading ? 'This tab does the syncing.' : 'Another tab does the syncing.'}</p>
        </div>
        {status.access === 'owner' && <Invite />}
      </aside>
    </div>
  )
}

function Field({ label, value, disabled, max, save }: { label: string; value: string; disabled: boolean; max: number; save: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  useEffect(() => {
    if (draft === null || draft === value) return
    const t = setTimeout(() => {
      save(draft)
      setDraft(null)
    }, 400)
    return () => clearTimeout(t)
  })
  return (
    <label className="mt-4 block">
      <span className="text-sm font-semibold">{label}</span>
      <input
        className="mt-1 block min-h-11 w-full border border-line bg-white px-3"
        value={draft ?? value}
        maxLength={max}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== null && draft !== value) save(draft)
          setDraft(null)
        }}
      />
    </label>
  )
}

function Invite() {
  const [link, setLink] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    if (!link) return
    const t = setTimeout(() => setLink(''), INVITE_MS)
    return () => clearTimeout(t)
  }, [link])
  return (
    <div>
      <h2 className="font-semibold">Add a device</h2>
      <button
        className="btn mt-2"
        onClick={() => {
          setError('')
          invite(true).then(({ ws, token }) => setLink(`${location.origin}/sync#${ws}.${token}`), (e) => setError(message(e)))
        }}
      >
        {link ? 'New code' : 'Show invite code'}
      </button>
      {link && (
        <>
          <div className="mt-3 max-w-64 border border-line">
            <Qr data={link} label="Invite code. Scan it with the other device's camera app." />
          </div>
          <p className="mt-2 text-sm text-dim" data-testid="invite" data-link={link}>
            Scan with the other device’s camera app. Works once, for one minute. Keep this page open.
          </p>
        </>
      )}
      {error && <p role="alert" className="mt-2 font-semibold text-signal">{error}</p>}
    </div>
  )
}
