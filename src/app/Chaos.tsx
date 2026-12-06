// Switches for breaking things, and a check that asks the server directly whether anything was lost.
import { useState, useSyncExternalStore } from 'react'
import { State } from '../engine/state'
import { chaosOn, crash, getFaults, leaveChaos, onChaos, setFault, trueFetch, type Fault } from '../sync/chaos'
import { api } from '../sync/identity'
import { VERSION, type Reply } from '../sync/protocol'
import type { Session } from '../sync/session'
import { loadDemo, useSession } from './model'
import { resetUi } from './ui'

const SWITCHES: [Fault, string][] = [
  ['cut', 'Cut the network'],
  ['lose', 'Lose a third of all messages'],
  ['twice', 'Send everything twice'],
  ['shuffle', 'Deliver out of order'],
  ['day', 'Clock one day wrong'],
  ['disk', 'Fill the disk'],
]

/** Replays the server's whole log here and compares. Uses the undisturbed network. */
async function examine(s: Session): Promise<string> {
  const log: Reply['entries'] = []
  for (;;) {
    const res = await trueFetch(api('/api/sync'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ v: VERSION, n: 1, rev: log.length, ops: [] }) })
    if (!res.ok) return `The server answered ${res.status}.`
    const r = (await res.json()) as Reply
    if (r.refused === 'slow') {
      await new Promise((f) => setTimeout(f, 700))
      continue
    }
    log.push(...r.entries)
    if (log.length >= r.head || !r.entries.length) break
  }
  const state = new State(s.me.owner)
  for (const e of log) state.accept(e.op)
  const replica = s.replica!
  const twice = log.length - new Set(log.map((e) => e.op.id)).size
  const mine = log.filter((e) => e.op.device === s.me.device).length
  const waiting = replica.pending.filter((o) => !state.ops.has(o.id)).length
  const lost = replica.seq - mine - waiting
  const behind = log.length - replica.state.rev
  const same = behind === 0 ? (state.canonical() === replica.state.canonical() ? 'This device is identical.' : 'THIS DEVICE DIFFERS.') : `This device is ${behind} behind and will catch up.`
  return `The server has ${log.length} edits, ${twice} of them twice. Made here: ${replica.seq}, of which ${waiting} waiting and ${lost} lost. ${same}`
}

export function Chaos() {
  const session = useSession()
  const faults = useSyncExternalStore(onChaos, getFaults)
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState('')
  if (!chaosOn) return null
  const on = SWITCHES.filter(([f]) => faults[f]).length
  return (
    <section aria-label="Chaos" onMouseDown={(e) => (e.target as HTMLElement).closest('button') && e.preventDefault()} data-testid="chaos" className="fixed inset-x-0 bottom-0 z-20 border-t border-ink bg-paper">
      <div className="mx-auto max-w-7xl px-4">
        <button className="min-h-11 w-full text-left font-semibold" aria-expanded={open} onClick={() => setOpen(!open)}>
          Chaos{on > 0 && <span className="text-signal">: {on} {on === 1 ? 'fault' : 'faults'} on</span>}<span className="font-normal text-dim"> {open ? 'Hide' : 'Try to break it'}</span>
        </button>
        {open && (
          <div className="max-h-[60dvh] overflow-y-auto pb-4">
            <div className="flex flex-wrap gap-2">
              {SWITCHES.map(([f, name]) => (
                <button key={f} className={`btn ${faults[f] ? 'btn-solid' : ''}`} aria-pressed={faults[f] === true} onClick={() => setFault(f, !faults[f])}>{name}</button>
              ))}
              <button className="btn border-signal text-signal" onClick={crash}>Crash this tab</button>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button className="btn btn-solid" onClick={() => {
                setResult('Checking.')
                examine(session).then(setResult, () => setResult('The server cannot be reached.'))
              }}>Was anything lost?</button>
              <button className="btn" onClick={() => {
                if (!confirm('Replace this dashboard with the demo, on every device of this workspace?')) return
                resetUi()
                loadDemo(session)
              }}>Load the demo dashboard</button>
              <button className="btn" onClick={leaveChaos}>Leave chaos mode</button>
            </div>
            <p role="status" className="mt-2 min-h-6" data-testid="verdict">{result}</p>
          </div>
        )}
      </div>
    </section>
  )
}
