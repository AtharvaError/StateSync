import { useEffect, useReducer, useState } from 'react'
import type { Action } from '../sync/protocol'
import { cancelPublish, drive, idle, interrupted, isDriving, pageUrl, Refused, STALLED_MS, startPublish, STEPS, stopDriving, unpublish } from '../sync/publish'
import { nameOf, problems, useSession, type Model } from './model'
import { Preview } from './Canvas'
import { toast } from './Toast'
import { getUi, setUi } from './ui'

const LABEL: Record<(typeof STEPS)[number], [string, string]> = {
  check: ['Check that nothing is missing', 'Checking that nothing is missing'],
  freeze: ['Freeze what you reviewed', 'Freezing what you reviewed'],
  store: ['Put the page up', 'Putting the page up'],
  announce: ['Tell everyone', 'Telling everyone'],
}

const say = (e: unknown) => toast(e instanceof Refused ? e.message : 'No answer from the server. If it did hear, the screen will show it as soon as there is a connection.')

/** Looks again when a running publish becomes an interrupted one, which happens by time passing alone. */
function useClock(on: boolean) {
  const [, tick] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (!on) return
    const t = setInterval(tick, 500)
    return () => clearInterval(t)
  }, [on])
}

export function Publish({ model: m }: { model: Model }) {
  const session = useSession()
  const p = session.publishing
  const a = p?.action ?? null
  const running = a?.status === 'running'
  useClock(running)
  const list = problems(session, m)
  const { access, link } = session.status
  const may = access === 'owner' || access === 'editor'
  const online = link === 'live' || link === 'http'
  const unsent = session.replica!.pending.length + session.saving
  const newer = p?.page?.live ? [...session.replica!.state.ops.values()].slice(p.page.rev).filter((o) => o.kind === 'set').length : 0
  const [busy, setBusy] = useState(false)
  const press = (work: () => Promise<unknown>) => {
    setBusy(true)
    work().catch(say).finally(() => setBusy(false))
  }

  if (running)
    return (
      <section className="max-w-prose">
        <h2 className="text-2xl font-semibold">{isDriving(session, a.id) ? 'Publishing' : interrupted(session) ? 'Publishing was interrupted' : a.by === session.me.device ? 'Publishing' : 'Publishing on another device'}</h2>
        <Steps action={a} active={!interrupted(session)} />
        {interrupted(session) && <p className="mt-4">Started on {nameOf(session, a.by)}. {a.done} of {STEPS.length} steps are done, and the rest can be done from here. It cannot be published twice.</p>}
        {!online && <p className="mt-4 text-dim">No connection. It goes on by itself when there is one.</p>}
        <div className="mt-5 flex flex-wrap gap-3">
          {may && interrupted(session) && <button className="btn btn-solid" onClick={() => void drive(session, a.id)}>Continue publishing</button>}
          {may && !a.committed && (
            // It appears where Publish was: the second half of a double click must not land on it.
            <button className="btn" disabled={busy || (a.done === 0 && idle(session) < 700)} onClick={() => press(async () => {
              stopDriving(session)
              await cancelPublish(session, a.id)
            })}>Cancel</button>
          )}
        </div>
      </section>
    )

  return (
    <section className="max-w-prose">
      <h2 className="text-2xl font-semibold">Publish</h2>
      {a?.status === 'failed' && <p role="alert" className="mt-3 font-semibold text-signal">The last attempt stopped before anything was published. {a.error}</p>}
      {p?.page?.live && (
        <div className="mt-4 border border-line bg-white p-4" data-testid="published" data-version={p.page.version}>
          <p className="text-sm text-dim">Published, version {p.page.version}</p>
          <p className="mt-1 break-all"><a className="font-semibold underline underline-offset-4" href={pageUrl(p.page.id)} target="_blank" rel="noreferrer">{pageUrl(p.page.id)}</a></p>
          <p className="mt-2 text-sm text-dim">{newer === 0 ? 'It shows the dashboard as it is now.' : `${newer} ${newer === 1 ? 'change' : 'changes'} since then ${newer === 1 ? 'is' : 'are'} not in it.`}</p>
        </div>
      )}
      {list.length > 0 ? (
        <>
          <p className="mt-4">{list.length === 1 ? 'One thing needs' : `${list.length} things need`} fixing before this can be published.</p>
          <button className="btn mt-4" onClick={() => setUi({ ...getUi(), view: 'review' })}>Back to review</button>
        </>
      ) : (
        <>
          <p className="mt-4">“{m.name}” is complete: {m.widgets.length} {m.widgets.length === 1 ? 'widget' : 'widgets'} from {m.rows.length} rows. Anyone who has the address will be able to see it.</p>
          <div className="mt-5 flex flex-wrap gap-3">
            <button className="btn btn-solid" disabled={!may || !online || unsent > 0 || busy} onClick={() => press(() => startPublish(session))}>{p?.page?.live ? 'Publish again' : 'Publish'}</button>
            {p?.page?.live && access === 'owner' && <button className="btn" disabled={busy || !online} onClick={() => press(async () => {
              await unpublish(session)
              toast('The page was taken down. Publishing again uses the same address.')
            })}>Take it down</button>}
          </div>
          <p className="mt-3 text-sm text-dim" data-testid="why-not">
            {!may ? 'Only owners and editors can publish.' : !online ? 'Publishing needs a connection.' : unsent > 0 ? 'Waiting until your last edits are saved.' : ''}
          </p>
        </>
      )}
    </section>
  )
}

function Steps({ action: a, active }: { action: Action; active: boolean }) {
  return (
    <ol className="mt-5 border-t border-line" data-testid="steps" data-done={a.done}>
      {STEPS.map((s, i) => {
        const done = i < a.done
        const now = i === a.done && active
        return (
          <li key={s} aria-current={now ? 'step' : undefined} className="grid grid-cols-[4.5rem_minmax(0,1fr)] border-b border-line py-3">
            <span className={done ? 'font-semibold' : now ? 'font-semibold text-signal' : 'text-dim'}>{done ? 'Done' : now ? 'Now' : i === a.done ? 'Next' : 'Later'}</span>
            <span className={done || now ? '' : 'text-dim'}>{LABEL[s][now ? 1 : 0]}</span>
          </li>
        )
      })}
    </ol>
  )
}

/** On every other screen: an interrupted publish is unfinished work like any other. */
export function PublishBanner({ view }: { view: string }) {
  const session = useSession()
  const a = session.publishing?.action
  const running = a?.status === 'running'
  useClock(running === true)
  // The device that started it carries on by itself when it comes back.
  const mine = running && a.by === session.me.device && idle(session) > STALLED_MS && session.leading
  useEffect(() => {
    if (mine && a) void drive(session, a.id)
  }, [mine, a?.id, session])
  const { access } = session.status
  if (!running || view === 'publish' || (access !== 'owner' && access !== 'editor')) return null
  const stuck = interrupted(session)
  return (
    <section aria-label="Publishing" onMouseDown={(e) => (e.target as HTMLElement).closest('button') && e.preventDefault()} data-testid="publish-banner" className="mt-4 flex flex-wrap items-center justify-between gap-x-4 border border-line bg-white pl-4">
      <p className="py-2">
        <strong>{stuck ? `Publishing stopped after ${a.done} of ${STEPS.length} steps.` : `Publishing, ${a.done} of ${STEPS.length} steps done.`}</strong>
        <span className="text-dim"> Started on {nameOf(session, a.by)}.</span>
      </p>
      <button className="min-h-11 pr-4 underline underline-offset-4" onClick={() => {
        setUi({ view: 'publish' })
        if (stuck) void drive(session, a.id)
      }}>{stuck ? 'Continue publishing' : 'Show'}</button>
    </section>
  )
}

type Found = { version: number; at: number; dashboard: Model }

/** What visitors see. No account, no cookie, nothing to change. */
export function PublicPage({ id }: { id: string | null }) {
  const [page, setPage] = useState<Found | 'loading' | 'missing' | 'offline'>('loading')
  const [asTable, setAsTable] = useState(false)
  const load = () => {
    if (!id) return setPage('missing')
    setPage('loading')
    fetch(`/api/page/${id}`, { cache: 'no-store' }).then(
      async (r) => setPage(r.ok ? ((await r.json()) as Found) : r.status === 404 ? 'missing' : 'offline'),
      () => setPage('offline'),
    )
  }
  useEffect(load, [id])
  const name = typeof page === 'object' ? page.dashboard.name : ''
  useEffect(() => {
    document.title = name || 'StateSync'
  }, [name])
  if (page === 'loading') return <main className="p-8"><p>Opening.</p></main>
  if (page === 'missing') return <main className="mx-auto max-w-prose px-4 py-24"><h1 className="text-2xl font-semibold">Nothing is published here</h1><p className="mt-2 text-dim">The address may be incomplete, or its owner has taken the page down.</p></main>
  if (page === 'offline') return <main className="mx-auto max-w-prose px-4 py-24"><h1 className="text-2xl font-semibold">This page cannot be reached</h1><p className="mt-2 text-dim">Check the connection.</p><button className="btn mt-4" onClick={load}>Try again</button></main>
  return (
    <main className="mx-auto max-w-7xl px-4 pb-16" data-testid="public" data-version={page.version}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-4">
        <h1 className="min-w-0 text-2xl font-semibold break-words">{page.dashboard.name}</h1>
        <button className="btn" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>{asTable ? 'Show charts' : 'Show as tables'}</button>
      </header>
      <p className="py-3 text-sm text-dim">Version {page.version}, published {new Date(page.at).toLocaleString()}</p>
      <Preview model={page.dashboard} asTable={asTable} />
    </main>
  )
}
