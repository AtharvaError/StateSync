import { useEffect, useRef, useState, type MouseEvent } from 'react'
import type { Facet } from '../sync/moment'
import { useModel, useSession } from './model'
import { BeamButton } from './LightBeam'
import { toast } from './Toast'
import { setUi } from './ui'
import { ago, asked, fieldName, sentence, since, type Line, type Receipt, type Resume } from './resume'
import { changesSince, describe, type Away } from './away'

/** "You were here." Shown when another of your devices has a newer moment than this one. */
export function ResumeCard({ resume }: { resume: Resume }) {
  const session = useSession()
  const m = useModel()
  const [busy, setBusy] = useState(false)
  const lane = resume.offer
  if (!lane) return null
  const { moment } = lane
  const drafts = Object.entries(moment.drafts)
  const news = since(session, lane)
  return (
    <section aria-label="Continue where you left off" data-testid="resume" onMouseDown={keepTyping} className="glow-card mt-4 p-4 sm:p-6">
      <p className="text-sm font-medium text-teal">On your {moment.name}, {ago(lane.age)}</p>
      <h2 className="mt-1 text-2xl font-semibold text-balance break-words">{sentence(session, moment)}</h2>
      {(drafts.length > 0 || moment.calc.input || moment.calc.tape.length > 0) && (
        <dl className="mt-4 border-t border-line">
          {drafts.slice(0, 4).map(([key, d]) => (
            <div key={key} className="border-b border-line py-2">
              <dt className="text-sm text-dim">Unfinished: {fieldName(session, m, key)}</dt>
              <dd className="font-semibold break-words">
                {moment.caret?.field === key ? (
                  <>
                    {d.text.slice(0, moment.caret.end)}
                    <span aria-hidden="true" className="mx-px inline-block h-[1.1em] w-0.5 bg-signal align-text-bottom" />
                    {d.text.slice(moment.caret.end)}
                  </>
                ) : d.text || <span className="font-normal text-dim">empty</span>}
              </dd>
            </div>
          ))}
          {drafts.length > 4 && <div className="border-b border-line py-2 text-sm text-dim">and {drafts.length - 4} more unfinished</div>}
          {(moment.calc.input || moment.calc.tape.length > 0) && (
            <div className="border-b border-line py-2">
              <dt className="text-sm text-dim">Calculator{moment.calc.tape.length > 0 && `, ${moment.calc.tape.length} kept ${moment.calc.tape.length === 1 ? 'result' : 'results'}`}</dt>
              {moment.calc.input && <dd className="font-semibold break-words">{moment.calc.input}</dd>}
            </div>
          )}
        </dl>
      )}
      {news.length > 0 && <p className="mt-3 text-sm">Since then: {news.slice(0, 3).join('. ')}.{news.length > 3 && ` And ${news.length - 3} more.`}</p>}
      {!lane.online && <p className="mt-3 text-sm text-dim">That {moment.name} is not connected now. Anything done on it since is still on it.</p>}
      <div className="mt-5 flex flex-wrap gap-3">
        <button
          className="btn btn-solid"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void resume.take(lane.device).finally(() => setBusy(false))
          }}
        >
          Continue here
        </button>
        <button className="btn" onClick={resume.dismiss}>Stay where I am</button>
        {!lane.online && <BeamButton kind="receive">Scan its Light Beam</BeamButton>}
      </div>
    </section>
  )
}

/** What other devices changed while this one was away. Waits while a resume card asks its own question. */
export function AwayCard({ away, resume }: { away: Away; resume: Resume }) {
  const session = useSession()
  const m = useModel()
  const span = away.span
  if (!span || resume.offer || !session.replica) return null
  const groups = describe(session, m, changesSince(session.replica.state, span.from, span.to ?? Infinity, session.me.device))
  if (!groups.length) return null
  const count = groups.reduce((n, g) => n + g.count, 0)
  return (
    <section aria-labelledby="away-title" data-testid="away" onMouseDown={keepTyping} className="panel mt-4 animate-reveal p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-mono text-xs tracking-[0.2em] text-teal uppercase">While you were away</p>
          <h2 id="away-title" className="mt-1 text-xl font-semibold">
            {count} {count === 1 ? 'change' : 'changes'} from {groups.length === 1 ? groups[0]!.who.replace(/^Your /, 'your ') : `${groups.length} devices`}
          </h2>
        </div>
        <button className="btn" onClick={away.dismiss}>Got it</button>
      </div>
      <ul className="mt-3 divide-y divide-line border-t border-line">
        {groups.map((g) => (
          <li key={g.device} className="py-3">
            {groups.length > 1 && <p className="font-semibold">{g.who}</p>}
            <ul className="list-disc pl-5 text-hush marker:text-teal">
              {g.lines.map((l) => <li key={l} className="break-words">{l[0]!.toUpperCase() + l.slice(1)}</li>)}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Pressing a button here must not end what is being typed elsewhere, or a half-typed word would be saved. */
const keepTyping = (e: MouseEvent) => e.preventDefault()

const NAMES: Record<Facet, string> = {
  position: 'Place on screen',
  text: 'Unfinished text and caret',
  stage: 'Workflow step',
  selection: 'Selection',
  calculation: 'Calculations',
  navigation: 'Open screen and panel',
  permissions: 'Permissions',
  actions: 'Unfinished actions',
}

/** Proof of what came back, measured on this screen after rebuilding it. */
export function ReceiptBar({ resume }: { resume: Resume }) {
  const [open, setOpen] = useState(false)
  const session = useSession()
  useModel()
  const r = resume.receipt
  const box = useRef<HTMLElement>(null)
  const lines = r?.lines.map((l) => (l.facet === 'permissions' || l.facet === 'actions' ? asked(session, l.facet) : l)) ?? []
  const done = lines.filter((l) => l.ok).length
  // The notice may be above the screen or behind a panel, so say it where it can be seen.
  useEffect(() => {
    if (!r?.from) return
    toast(`${done} of ${lines.length} restored. ${r.match ? `Fingerprint ${r.ours} on both.` : 'Fingerprints differ.'}`, {
      label: 'Details',
      run: () => {
        setUi({ panel: null })
        setOpen(true)
        requestAnimationFrame(() => requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'start' })))
      },
    })
  }, [r])
  if (!r || resume.offer) return null // one question at a time
  return (
    <section ref={box} aria-label="What was restored" data-testid="receipt" onMouseDown={keepTyping} data-done={done} data-match={r.match} data-theirs={r.theirs} data-ours={r.ours} className="mt-4 scroll-mt-3 border border-line bg-white">
      <div className="flex flex-wrap items-center gap-x-2 pl-4">
        <p role="status" className="min-w-0 flex-1 basis-full py-2 pr-4 sm:basis-0">
          <strong>{done} of {lines.length} restored</strong>
          <span className="text-dim">{r.from ? ` from your ${r.from}` : ', as you left it'}. {summary(r, lines)}</span>
        </p>
        <button className="-ml-3 min-h-11 px-3 underline underline-offset-4 sm:ml-0" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Details'}</button>
        {r.undo && <button className="min-h-11 px-3 underline underline-offset-4" onClick={() => void resume.undo()}>Undo</button>}
        <button className="ml-auto min-h-11 min-w-11" aria-label="Close this notice" onClick={resume.close}>×</button>
      </div>
      {open && (
        <div className="border-t border-line p-4">
          <ul>
            {lines.map((l) => (
              <li key={l.facet} data-facet={l.facet} data-ok={l.ok} className="grid grid-cols-[5.5rem_minmax(0,1fr)] border-b border-line py-1.5">
                <span className={l.ok ? 'font-semibold' : 'font-semibold text-signal'}>{(l.facet === 'permissions' || l.facet === 'actions') && l.ok ? 'Checked' : l.ok ? 'Restored' : 'Not now'}</span>
                <span className="break-words">{NAMES[l.facet]}{l.note && <span className="text-dim">: {l.note}</span>}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 text-sm">
            <dt className="text-dim">Fingerprint recorded</dt><dd>{r.theirs}</dd>
            <dt className="text-dim">Measured on this screen</dt><dd>{r.ours}</dd>
          </dl>
          <p className="mt-2 text-sm text-dim">Measured by reading this screen again after rebuilding it. Permissions and unfinished actions are never restored; the server is asked each time.</p>
        </div>
      )}
    </section>
  )
}

function summary(r: Receipt, lines: Line[]): string {
  const bad = lines.find((l) => !l.ok && l.note)
  if (r.match) return bad ? `Fingerprints match. ${NAMES[bad.facet]}: ${bad.note}.` : 'Fingerprints match.'
  return bad ? `${NAMES[bad.facet]}: ${bad.note}.` : 'Fingerprints differ.'
}
