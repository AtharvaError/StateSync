import { useEffect, useState, useSyncExternalStore } from 'react'
import { STAGES } from '../engine/op'
import { Canvas, Preview } from './Canvas'
import { DataStage } from './DataStage'
import { Chaos } from './Chaos'
import { act, heldGroups, problems, stageNumber, useModel, useSession, type Model } from './model'
import { BeamBanner, LightBeam } from './LightBeam'
import { Pairing, Waiting } from './Pairing'
import { shownPanel, Side } from './Panels'
import { Publish, PublishBanner } from './Publish'
import { useResume } from './resume'
import { AwayCard, ReceiptBar, ResumeCard } from './ResumeCard'
import { useAway } from './away'
import { useStatus } from './status'
import { Logo } from './Logo'
import { TextField } from './TextField'
import { toast, Toasts } from './Toast'
import { setUi, useUi, type Stage } from './ui'

const NAMES: Record<Stage, string> = { data: 'Data', design: 'Design', review: 'Review', publish: 'Publish' }

export function Studio() {
  const session = useSession()
  const m = useModel()
  const ui = useUi()
  const view = ui.view ?? m.stage
  const { text, where, trouble } = useStatus()
  const owner = session.status.access === 'owner'
  const open = useSyncExternalStore(session.subscribe, () => (session.replica ? session.replica.state.conflicts.size + (owner ? heldGroups(session).size : 0) : 0))
  const drafts = Object.keys(ui.drafts).length
  // Also a device that was refused: it has nothing to show.
  const waiting = session.status.access === 'waiting' || (session.status.access === 'revoked' && session.replica?.state.rev === 0)
  const resume = useResume(session)
  const away = useAway(session)

  useEffect(() => {
    document.title = m.name ? `${m.name} – StateSync` : 'StateSync'
  }, [m.name])

  useEffect(() => {
    session.onRefused = (why) => toast(`Edits carried from your other device were not accepted (${why}). They are still on that device.`)
  }, [session])

  const toggle = (panel: NonNullable<typeof ui.panel>) => setUi({ panel: ui.panel === panel ? null : panel })
  function go(to: Stage) {
    setUi({ view: to })
    // Moving forward advances the shared workflow. Looking back does not undo it.
    const { access } = session.status
    if (stageNumber(to) > stageNumber(m.stage) && access !== 'viewer' && access !== 'revoked') act(() => session.edit('app', 'stage', to))
  }
  const next = STAGES[stageNumber(view) + 1]

  if (waiting)
    return (
      <main className="mx-auto max-w-2xl px-4">
        <h1 className="sr-only">Joining a workspace</h1>
        <Waiting />
        <Toasts />
      </main>
    )

  return (
    <div className={`mx-auto max-w-7xl px-4 ${shownPanel(ui, m) ? 'pb-[66dvh] lg:pb-24' : 'pb-24'}`}>
      <header data-anchor="app" className="panel mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2 sm:px-4">
        <Logo className="size-9 shrink-0 rounded-[0.6rem] shadow-md shadow-violet/25" />
        <div className="min-w-0 flex-1 basis-52">
          <h1 className="sr-only">{m.name || 'Untitled dashboard'}</h1>
          <TextField entity="app" field="name" label="Dashboard name" hideLabel max={120} placeholder="Name this dashboard" bare className="-ml-3 text-xl font-semibold" />
        </div>
        <div className="flex flex-wrap gap-2">
          {open > 0 && <button className="btn border-signal font-semibold text-signal" aria-expanded={ui.panel === 'conflicts'} onClick={() => toggle('conflicts')}>{open} to decide</button>}
          <button className="btn" aria-expanded={ui.panel === 'calc'} onClick={() => toggle('calc')}>Calculator</button>
          <button className="btn" aria-expanded={ui.panel === 'devices'} onClick={() => toggle('devices')}>Devices</button>
        </div>
      </header>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 border-b border-line">
        <nav aria-label="Steps" className="flex">
          {STAGES.map((s, i) => (
            <button
              key={s}
              aria-current={view === s ? 'step' : undefined}
              className={`group mr-1 flex min-h-11 min-w-12 items-center gap-2 rounded-t-lg border-b-2 px-2 transition-colors sm:mr-3 ${view === s ? 'border-ink font-semibold' : i <= stageNumber(m.stage) ? 'text-dim [border-image:linear-gradient(90deg,var(--color-violet),var(--color-glow))_1] hover:text-ink' : 'border-transparent text-dim hover:text-ink'}`}
              onClick={() => setUi({ view: s })}
            >
              <span aria-hidden="true" className={`hidden size-6 place-items-center rounded-full text-xs font-bold transition-colors sm:grid ${view === s ? 'bg-ink text-white' : i <= stageNumber(m.stage) ? 'bg-linear-to-br from-violet to-iris text-white' : 'border border-line bg-white text-dim'}`}>{i + 1}</span>
              {NAMES[s]}
              {i <= stageNumber(m.stage) && <span className="sr-only">, reached</span>}
            </button>
          ))}
        </nav>
        <p role="status" className="py-2 text-sm">
          <span aria-hidden="true" className={`mr-2 inline-block size-2 rounded-full align-middle ${trouble || session.status.link === 'signed-out' ? 'bg-signal' : session.status.link === 'live' || session.status.link === 'http' ? (text === 'All changes synced.' ? 'animate-beat bg-glow' : 'bg-iris') : 'bg-dim'}`} />
          <strong data-testid="saved">{text}</strong> <span className="text-dim" data-testid="link" data-link={session.status.link}>{session.status.access === 'revoked' ? '' : where}</span>
          {drafts > 0 && <button className="ml-1 min-h-11 underline underline-offset-4" data-testid="drafts" onMouseDown={(e) => e.preventDefault()} onClick={() => toggle('drafts')}>{drafts === 1 ? 'One field is' : `${drafts} fields are`} not finished.</button>}
          {session.status.access === 'viewer' && <span className="text-dim"> View only. Edits are held for the owner.</span>}
          {session.status.access === 'revoked' && <span className="font-semibold text-signal"> Access was removed. Your unsent edits are kept here.</span>}
          {trouble && <strong className="block text-signal">{trouble}</strong>}
        </p>
      </div>

      <Pairing />
      <ResumeCard resume={resume} />
      <ReceiptBar resume={resume} />
      <AwayCard away={away} resume={resume} />
      <PublishBanner view={view} />
      <BeamBanner />
        <div className="flex flex-col gap-6 pt-6 lg:flex-row">
          <main className="min-w-0 flex-1 animate-fade" key={view} data-view={view}>
            {view === 'data' && <DataStage />}
            {view === 'design' && <Canvas />}
            {view === 'review' && <Review model={m} />}
            {view === 'publish' && <Publish model={m} />}
            {next && (
              <div className="mt-8 flex justify-end border-t border-line pt-4">
                <button className="btn btn-solid group" onClick={() => go(next)}>Continue to {NAMES[next].toLowerCase()}<span aria-hidden="true" className="ml-2 transition-transform group-hover:translate-x-1">→</span></button>
              </div>
            )}
          </main>
          <Side resume={resume} />
        </div>
      <LightBeam resume={resume} />
      <Toasts />
      <Chaos />
    </div>
  )
}

function Review({ model: m }: { model: Model }) {
  const session = useSession()
  const [asTable, setAsTable] = useState(false)
  const list = problems(session, m)
  return (
    <section>
      <p className="text-sm font-semibold tracking-widest text-teal uppercase">Step 3 of 4</p>
      <h2 className="mt-1 text-2xl font-semibold">{list.length === 0 ? 'Ready to publish' : list.length === 1 ? 'One thing to fix' : `${list.length} things to fix`}</h2>
      {list.length > 0 && (
        <ul className="panel mt-4 divide-y divide-line overflow-hidden" data-testid="problems">
          {list.map((p, i) => (
            <li key={i} className="flex items-center justify-between gap-4 pl-4">
              <span className="flex items-center gap-3 py-3 break-words"><span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-signal" />{p.text}</span>
              <button className="min-h-11 min-w-14 shrink-0 px-2 underline underline-offset-4" aria-label={`Fix: ${p.text}`} onClick={() => setUi(p.go ? { view: p.go.view, ...(p.go.widget ? { selected: p.go.widget, panel: 'widget' as const } : {}) } : { panel: 'conflicts' })}>Fix</button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-6 mb-3 flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">Preview</h3>
        <button className="btn" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>{asTable ? 'Show charts' : 'Show as tables'}</button>
      </div>
      <Preview model={m} asTable={asTable} />
    </section>
  )
}
