// What browser and server say to each other. The same messages travel over WebSocket and plain HTTP.
import type { Op, Role } from '../engine/op.ts'
import type { Model } from '../engine/dashboard.ts'
import type { Entry } from '../engine/replica.ts'
import type { Lane, Moment } from './moment.ts'
import type { BeamKeys } from './parcel.ts'

export const VERSION = 2
export const MAX_MESSAGE = 64 * 1024
export const MAX_OPS = 50
export const MAX_REPLY_ENTRIES = 200
export const INVITE_MS = 60_000
export const ASKING_MS = 10 * 60_000 // how long a device may wait to be let in

/** "I have the log up to `rev`; here are my edits." `n` matches a reply to its question. */
export type Request = {
  v: number
  n: number
  rev: number
  ops: Op[]
  moment?: Moment // this device's own, when it changed
  beam?: string // which Light Beam keys this device has; the reply brings them if they changed
  lanes?: number // newest lane this device has seen; the reply leaves them out if nothing is newer
}

export type Refusal = 'version' | 'malformed' | 'not-yours' | 'gap' | 'fork' | 'full' | 'slow' | 'ahead'
export type Reply = {
  n?: number // missing on messages the server sends by itself
  me: Role | 'waiting' // 'waiting' = joined, but the owner's device has not let it in yet
  head: number // newest revision on the server
  entries: Entry[]
  lastSeq: number // last edit of this device the server has
  refused?: Refusal
  asking?: Asking[] // for owners: devices waiting to be let in
  lanes?: Lane[] // moments of this person's devices, its own included
  newestLane?: number
  mine?: string[] // this person's devices
  publishing?: Publishing
  people?: { id: string; name: string }[]
  tag?: string // which Light Beam keys are current
  beam?: BeamKeys
}
/** A device that used an invite. `own`: it would be one of the inviting person's own devices. */
export type Asking = { id: string; name: string; key: string; own: boolean }
/** Six digits that only that device and the server's record of it produce. Shown on both screens, compared by a person. */
export async function pairCode(ws: string, device: string, key: string): Promise<string> {
  const d = new DataView(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`statesync pair ${ws} ${device} ${key}`)))
  const n = String(d.getUint32(0) % 1_000_000).padStart(6, '0')
  return `${n.slice(0, 3)} ${n.slice(3)}`
}
/** What became of a delivered parcel. `refused`: it will never be accepted, so stop carrying it. */
export type Delivered = { done: true } | { done: false; refused: string }

export const STEPS = ['check', 'freeze', 'store', 'announce'] as const
/** One publish, as the server's ledger has it. Any device with the right to publish can carry it on. */
export type Action = {
  id: string
  by: string // device that started it
  rev: number // exactly what was reviewed; later changes are not in it
  done: number // steps completed, 0 to 4
  status: 'running' | 'done' | 'failed' | 'cancelled'
  error: string
  age: number // ms since the last step
  committed: boolean // past the point where it can still be cancelled
}
/** `order` only ever grows, so answers that overtake each other can be put right. */
export type Publishing = { order: number; action: Action | null; page: { id: string; version: number; rev: number; live: boolean } | null }
export type PublicPage = { version: number; at: number; dashboard: Model }
export type PublishCommand = { do: 'start'; id: string; rev: number } | { do: 'step'; id: string; step: number } | { do: 'cancel'; id: string } | { do: 'unpublish' }

const HEX32 = /^[0-9a-f]{32}$/
export function parseCommand(raw: unknown): PublishCommand | null {
  if (typeof raw !== 'object' || raw === null) return null
  const c = raw as Record<string, unknown>
  if (c.do === 'unpublish') return { do: 'unpublish' }
  if (typeof c.id !== 'string' || !HEX32.test(c.id)) return null
  if (c.do === 'start' && Number.isInteger(c.rev) && (c.rev as number) > 0) return { do: 'start', id: c.id, rev: c.rev as number }
  if (c.do === 'step' && Number.isInteger(c.step) && (c.step as number) >= 1 && (c.step as number) <= STEPS.length) return { do: 'step', id: c.id, step: c.step as number }
  if (c.do === 'cancel') return { do: 'cancel', id: c.id }
  return null
}

export type Me = { ws: string; device: string; owner: string; lastSeq: number }

/** Fills a request with waiting edits, staying inside the message limits. */
export function batch(pending: Op[], after: number, reserved = 0): Op[] {
  const out: Op[] = []
  let size = 300 + reserved
  for (const op of pending) {
    if (op.seq <= after) continue
    size += new TextEncoder().encode(JSON.stringify(op)).length + 1
    if (out.length === MAX_OPS || size > MAX_MESSAGE) break
    out.push(op)
  }
  return out
}

export function parseRequest(text: string): Request | Refusal {
  try {
    const r = JSON.parse(text) as Request
    if (typeof r !== 'object' || r === null) return 'malformed'
    if (r.v !== VERSION) return 'version'
    if (!Number.isInteger(r.n) || !Number.isInteger(r.rev) || r.rev < 0 || !Array.isArray(r.ops) || r.ops.length > MAX_OPS) return 'malformed'
    if (r.beam !== undefined && (typeof r.beam !== 'string' || r.beam.length > 60)) return 'malformed'
    if (r.lanes !== undefined && !Number.isFinite(r.lanes)) return 'malformed'
    return r
  } catch {
    return 'malformed'
  }
}
