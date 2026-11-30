// Handing unsent work to another of your devices by screen and camera. No network is involved.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react'
import { encode, type Bytes } from '../sync/beam'
import type { Moment } from '../sync/moment'
import type { Opened, Sealed } from '../sync/parcel'
import { Camera } from './Camera'
import { Codes } from './Codes'
import { nameOf, useModel, useSession } from './model'
import { ago, capture, sentence, type Resume } from './resume'
import { toast } from './Toast'
import { useUi } from './ui'

type Open = { kind: 'send'; moment: Moment } | { kind: 'receive' } | null
let open: Open = null
const listeners = new Set<() => void>()
const set = (o: Open) => {
  open = o
  for (const f of listeners) f()
}
const useOpen = () => useSyncExternalStore((f) => (listeners.add(f), () => void listeners.delete(f)), () => open)

/** Pressing it must not end what is being typed: that is part of what is handed over. */
const keepTyping = (e: MouseEvent) => e.preventDefault()
export function BeamButton({ kind, className = 'btn', children }: { kind: 'send' | 'receive'; className?: string; children: ReactNode }) {
  const session = useSession()
  return <button className={className} onMouseDown={keepTyping} onClick={() => set(kind === 'send' ? { kind, moment: capture(session) } : { kind })}>{children}</button>
}

const edits = (n: number) => `${n} ${n === 1 ? 'edit' : 'edits'}`

/** On a device that is cut off with work nobody else has. */
export function BeamBanner() {
  const session = useSession()
  useModel()
  const drafts = Object.keys(useUi().drafts).length
  const { link, access } = session.status
  const unsent = session.replica?.pending.length ?? 0
  if (link !== 'offline' || access === 'waiting' || access === 'revoked' || session.mine.length === 1 || !(unsent || drafts)) return null
  const what = [unsent && edits(unsent), drafts && (drafts === 1 ? 'one unfinished field' : `${drafts} unfinished fields`)].filter(Boolean).join(' and ')
  return (
    <section aria-label="Offline" data-testid="beam-banner" className="mt-4 flex flex-wrap items-center justify-between gap-x-4 border border-line bg-white pl-4">
      <p className="py-2"><strong>Only this device has {what}.</strong> <span className="text-dim">Another of your devices can take over, without internet.</span></p>
      <BeamButton kind="send" className="min-h-11 pr-4 underline underline-offset-4">Show Light Beam</BeamButton>
    </section>
  )
}

export function LightBeam({ resume }: { resume: Resume }) {
  const o = useOpen()
  if (!o) return null
  return o.kind === 'send' ? <Send moment={o.moment} /> : <Receive resume={resume} />
}

/** The browser's own dialog: it traps focus, closes with Escape, and gives the focus back afterwards. */
function Sheet({ title, children }: { title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  // Before the page changes, so that closing can still give the focus back to where it was.
  useLayoutEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
    return () => d?.close()
  }, [])
  return (
    <dialog ref={ref} aria-label={title} data-testid="beam" onClose={(e) => e.currentTarget.isConnected && !e.currentTarget.open && set(null)} className="m-auto max-h-[100dvh] w-full max-w-4xl overflow-y-auto border border-ink bg-paper p-0 text-ink backdrop:bg-ink/60 sm:max-h-[94dvh]">
      <div className="flex items-center justify-between border-b border-line pl-4">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button className="min-h-11 min-w-11" aria-label="Close Light Beam" onClick={() => ref.current?.close()}>×</button>
      </div>
      <div className="p-4">{children}</div>
    </dialog>
  )
}

function Send({ moment }: { moment: Moment }) {
  const session = useSession()
  const [sealed, setSealed] = useState<Sealed | null>(null)
  const [frames, setFrames] = useState<Uint8Array[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    session.sealUnsent(moment).then(async (s) => {
      if (!live) return
      setSealed(s)
      const f = await encode(s.bytes)
      if (live) setFrames(f)
    }).catch((e: unknown) => live && setError(e instanceof Error ? e.message : 'Could not be prepared.'))
    return () => {
      live = false
    }
  }, [session, moment])
  const drafts = Object.keys(moment.drafts).length
  const save = () => {
    const url = URL.createObjectURL(new Blob([sealed!.bytes], { type: 'application/octet-stream' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'statesync.beam'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
  return (
    <Sheet title="Send by Light Beam">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 md:grid-cols-[minmax(0,32rem)_minmax(0,1fr)]">
        <div className="mx-auto w-full max-w-[72dvh]"><Codes frames={frames} error={error} /></div>
        <div>
          {sealed && (
            <p className="text-2xl font-semibold text-balance" data-testid="sealed" data-ops={sealed.ops} data-left={sealed.left}>
              {sealed.ops > 0 ? edits(sealed.ops) : 'Nothing unsent'}{drafts > 0 && `, ${drafts === 1 ? 'one unfinished field' : `${drafts} unfinished fields`}`}, and the place you were at
            </p>
          )}
          {sealed && sealed.left > 0 && <p className="mt-2 font-semibold text-signal">{edits(sealed.left)} did not fit. Scan this first; the rest goes when this device is online.</p>}
          <ol className="mt-4 list-decimal space-y-1 pl-5">
            <li>On your other device, open StateSync.</li>
            <li>Press Devices, then Receive by Light Beam.</li>
            <li>Point its camera at this code until it says it has everything.</li>
          </ol>
          <p className="mt-4 text-sm text-dim">Signed by this device and encrypted for your own devices. No internet is used. Sending it again later changes nothing: every edit counts once.</p>
          <button className="btn mt-4" disabled={!sealed} onClick={save}>Save as a file instead</button>
          <p className="mt-1 text-sm text-dim">For a device without a camera. The file is encrypted too.</p>
        </div>
      </div>
    </Sheet>
  )
}

function Receive({ resume }: { resume: Resume }) {
  const session = useSession()
  useModel()
  const [on, setOn] = useState(true)
  const [got, setGot] = useState<Opened | null>(null)
  const [problem, setProblem] = useState('')
  const take = async (bytes: Bytes): Promise<string> => {
    try {
      const p = await session.openSealed(bytes)
      await session.carry(p)
      navigator.vibrate?.(80)
      setProblem('')
      setGot(p)
      setOn(false)
      return 'Received and checked.'
    } catch (e) {
      const why = e instanceof Error ? e.message : 'That could not be read.'
      setProblem(why)
      return 'Nothing was taken. Point at a code to try again.'
    }
  }
  return (
    <Sheet title={got ? 'Received by Light Beam' : 'Receive by Light Beam'}>
      {got ? <Received p={got} resume={resume} /> : <div className="mx-auto max-w-md">
        <Camera on={on} onPayload={({ payload }) => take(payload)} onStop={() => setOn(false)} />
        {problem && <p role="alert" className="mb-3 font-semibold text-signal">{problem}</p>}
        <div className="flex flex-wrap gap-3">
          <button className="btn" onClick={() => setOn(!on)}>{on ? 'Stop camera' : 'Start camera'}</button>
          <label className="btn cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-offset-2">
            Open a file
            <input
              type="file"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f && f.size > 1_000_000) setProblem('That file is too large to be a Light Beam.')
                else if (f) void f.arrayBuffer().then((b) => take(new Uint8Array(b)))
              }}
            />
          </label>
        </div>
        <p className="mt-3 text-sm text-dim">On the device that is offline: Devices, then Send by Light Beam.</p>
      </div>}
    </Sheet>
  )
}

function Received({ p, resume }: { p: Opened; resume: Resume }) {
  const session = useSession()
  useModel()
  const here = p.ops.filter((o) => session.replica!.state.ops.has(o.id)).length
  const age = Math.max(0, Date.now() - p.at)
  const refused = session.refusedParcels.get(p.sig)
  const online = session.status.link === 'live' || session.status.link === 'http'
  return (
      <div className="max-w-prose" data-testid="received" data-ops={p.ops.length} data-here={here}>
        <p className="text-sm text-dim">From {p.moment ? `your ${p.moment.name}` : nameOf(session, p.device)}, {ago(age)}</p>
        <p className="mt-1 text-2xl font-semibold text-balance break-words">{p.moment ? sentence(session, p.moment) : `${edits(p.ops.length)} received.`}</p>
        <dl className="mt-4 border-t border-line">
          <div className="border-b border-line py-2">
            <dt className="text-sm text-dim">Signature and contents</dt>
            <dd className="font-semibold">Checked, nothing was altered</dd>
          </div>
          <div className="border-b border-line py-2">
            <dt className="text-sm text-dim">Edits the server did not have</dt>
            <dd className={refused ? 'font-semibold text-signal' : 'font-semibold'}>
              {refused ? `The server did not accept them (${refused}). They are still on that device.` : p.ops.length === 0 ? 'None' : here === p.ops.length ? `${edits(p.ops.length)}, now on the server` : `${edits(p.ops.length)}, safely stored on this device. ${online ? 'Being sent to the server.' : 'They go to the server when this device is online.'}`}
            </dd>
          </div>
          {p.moment && Object.entries(p.moment.drafts).slice(0, 3).map(([k, d]) => (
            <div key={k} className="border-b border-line py-2">
              <dt className="text-sm text-dim">Unfinished</dt>
              <dd className="font-semibold break-words">{d.text || 'empty'}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-5 flex flex-wrap gap-3">
          {p.moment && (
            <button className="btn btn-solid" onClick={() => {
              const m = p.moment!
              set(null)
              void resume.continueFrom(m)
            }}>Continue here</button>
          )}
          <button className="btn" onClick={() => {
            set(null)
            if (p.ops.length && !refused) toast(`${edits(p.ops.length)} taken over.`)
          }}>{p.moment ? 'Only take the edits' : 'Done'}</button>
        </div>
      </div>
  )
}
