// Carries a publish forward, one step at a time. The server's ledger decides what is done; this only asks for the next step.
// It can be killed at any moment, on any device, and picked up by another.
import { api } from './identity.ts'
import { STEPS, type Action, type PublishCommand, type Publishing } from './protocol.ts'
import type { Session } from './session.ts'

// Slow enough to see each step and to press Cancel. The work itself takes milliseconds.
const PACE_MS = 1_200
/** A publish nobody has moved for this long has been interrupted. */
export const STALLED_MS = 6_000

const driving = new WeakMap<Session, string>() // session -> id of the publish this tab is carrying
export const isDriving = (s: Session, id: string) => driving.get(s) === id

// Asking again is free: every command can be repeated without harm. So a request that gets lost costs seconds, not the publish.
const ANSWER_MS = 5_000
const TRIES = 4

export class Refused extends Error {}

async function command(session: Session, c: PublishCommand): Promise<Publishing> {
  const res = await fetch(api('/api/publish'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c), signal: AbortSignal.timeout(ANSWER_MS) })
  if (res.status === 403) throw new Refused('This device may not publish.')
  if (res.status === 401) throw new Refused('This device is signed out.')
  if (!res.ok) throw new Error(`The server answered ${res.status}.`)
  const p = (await res.json()) as Publishing
  session.setPublishing(p)
  return p
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const current = (s: Session, id: string): Action | null => (s.publishing?.action?.id === id ? s.publishing.action : null)

/** Publishes exactly what this screen shows. If a publish is already running, joins that one instead. */
export async function startPublish(session: Session): Promise<void> {
  const id = crypto.randomUUID().replaceAll('-', '')
  const rev = session.replica!.state.rev // what was reviewed, however often it has to be asked
  let p: Publishing | null = null
  for (let k = 1; !p; k++)
    try {
      p = await command(session, { do: 'start', id, rev })
    } catch (e) {
      if (e instanceof Refused || k === TRIES) throw e
      await wait(500 * k)
    }
  if (p.action?.status === 'running') void drive(session, p.action.id)
}

/** Does the remaining steps. A lost connection only makes it wait; a lost answer only makes it ask again. */
export async function drive(session: Session, id: string): Promise<void> {
  if (driving.get(session) === id) return
  driving.set(session, id)
  session.touch()
  try {
    for (let failures = 0; driving.get(session) === id; ) {
      const a = current(session, id)
      if (!a || a.status !== 'running') return
      await wait(failures ? Math.min(2_000, 500 * failures) : PACE_MS)
      const now = current(session, id)
      if (driving.get(session) !== id || now?.status !== 'running') return
      try {
        await command(session, { do: 'step', id, step: now.done + 1 })
        failures = 0
      } catch (e) {
        if (e instanceof Refused) return
        failures++
      }
    }
  } finally {
    if (driving.get(session) === id) driving.delete(session)
    session.touch()
  }
}

export const stopDriving = (session: Session) => driving.delete(session)
export const cancelPublish = (session: Session, id: string) => command(session, { do: 'cancel', id })
export const unpublish = (session: Session) => command(session, { do: 'unpublish' })

/** ms since the last step, counted on from when the server said so. */
export const idle = (s: Session) => (s.publishing?.action ? s.publishing.action.age + (Date.now() - s.publishingAt) : 0)
export const interrupted = (s: Session) => {
  const a = s.publishing?.action
  return a?.status === 'running' && !isDriving(s, a.id) && idle(s) > STALLED_MS
}
export const pageUrl = (id: string) => `${location.origin}/p/${id}`
export { STEPS }
