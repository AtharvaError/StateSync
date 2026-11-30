// What a Light Beam carries: one device's unsent edits, signed by it, and where its person was. Sealed for that person's devices only.
// Whoever carries it can neither read it without the key nor change a letter of the edits: the server checks the signature again.
import { wellFormed, type Op, type Role } from '../engine/op.ts'
import { deflate, inflate, type Bytes } from './beam.ts'
import { parseMoment, type Moment } from './moment.ts'

/** What a device needs to seal and open parcels. Keys can be used but not copied out. */
export type Keyring = { ws: string; tag: string; keys: { id: string; key: CryptoKey }[]; devices: Record<string, string> }
/** As the server hands it out. */
export type BeamKeys = { tag: string; id: string; key: string; devices: { id: string; key: string }[] }
export type Parcel = { body: string; sig: string }
export type Opened = Parcel & { device: string; ops: Op[]; moment: Moment | null; at: number }

export const MAX_BODY = 200 * 1024
export const MAX_PARCEL_OPS = 500
const MAX_PLAIN = 300 * 1024
const HEAD = [0x4c, 0x42, 1] as const // "LB", version
const KEY_ID = 8
const IV = 12
export const SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const
export const signable = (body: string) => new TextEncoder().encode(`statesync beam ${body}`)

const ID32 = /^[0-9a-f]{32}$/
export const toB64 = (b: Uint8Array) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join('')).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
export const fromB64 = (s: string): Bytes => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
export const publicKey = (raw: string) => crypto.subtle.importKey('raw', fromB64(raw), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])

/** The edits in a body, if every one is a well-formed edit of that one device, in unbroken order. Used by both ends and the server. */
export function parseBody(body: string): { ws: string; device: string; ops: Op[] } | null {
  let b: unknown
  try {
    b = JSON.parse(body)
  } catch {
    return null
  }
  if (typeof b !== 'object' || b === null) return null
  const { v, ws, device, ops } = b as Record<string, unknown>
  if (v !== 1 || typeof ws !== 'string' || !ID32.test(ws) || typeof device !== 'string' || !ID32.test(device)) return null
  if (!Array.isArray(ops) || ops.length > MAX_PARCEL_OPS) return null
  if (!ops.every((o, i) => wellFormed(o) && o.device === device && o.seq === (ops[0] as Op).seq + i)) return null
  return { ws, device, ops: ops as Op[] }
}

export type Sealed = { bytes: Bytes; ops: number; left: number }

/** `left`: edits that did not fit and need another parcel once these have arrived. */
export async function seal(me: { ws: string; device: string }, ring: Keyring, privateKey: CryptoKey, pending: Op[], moment: Moment | null, at: number): Promise<Sealed> {
  const newest = ring.keys[0]
  if (!newest || ring.ws !== me.ws) throw new Error('This device has no key yet. It gets one the first time it is online.')
  const ops: Op[] = []
  let size = 200
  for (const op of pending) {
    size += new TextEncoder().encode(JSON.stringify(op)).length + 1
    if (ops.length === MAX_PARCEL_OPS || size > MAX_BODY) break
    ops.push(op)
  }
  const body = JSON.stringify({ v: 1, ws: me.ws, device: me.device, ops })
  const sig = toB64(new Uint8Array(await crypto.subtle.sign(SIGN, privateKey, signable(body))))
  const plain = await deflate(new TextEncoder().encode(JSON.stringify({ body, sig, moment, at })) as Bytes)
  const head = Uint8Array.from([...HEAD, ...hexBytes(newest.id)])
  const iv = crypto.getRandomValues(new Uint8Array(IV))
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: head }, newest.key, plain))
  const bytes = new Uint8Array(head.length + IV + sealed.length)
  bytes.set(head)
  bytes.set(iv, head.length)
  bytes.set(sealed, head.length + IV)
  return { bytes, ops: ops.length, left: pending.length - ops.length }
}

/** Opens and checks everything. Throws a sentence for people when anything at all is wrong. */
export async function open(bytes: Bytes, me: { ws: string; device: string }, ring: Keyring | null, roleOf: (device: string) => Role | undefined): Promise<Opened> {
  const start = HEAD.length + KEY_ID
  if (bytes.length < start + IV + 17 || HEAD.some((b, i) => bytes[i] !== b)) throw new Error('That is not a Light Beam from this app.')
  const head = bytes.slice(0, start)
  const id = Array.from(head.slice(HEAD.length), (b) => b.toString(16).padStart(2, '0')).join('')
  const key = ring?.ws === me.ws ? ring.keys.find((k) => k.id === id)?.key : undefined
  if (!key) throw new Error('This device has no key for that Light Beam. Only your own devices can open it, and each must have been online once since it was added.')
  const bad = new Error('That Light Beam was damaged or altered, so nothing was taken from it.')
  let outer: Record<string, unknown>
  try {
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(start, start + IV), additionalData: head }, key, bytes.slice(start + IV)))
    outer = JSON.parse(new TextDecoder().decode(await inflate(plain, MAX_PLAIN))) as Record<string, unknown>
  } catch {
    throw bad
  }
  const { body, sig, moment, at } = outer
  if (typeof body !== 'string' || typeof sig !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(sig)) throw bad
  const b = parseBody(body)
  if (!b || b.ws !== me.ws) throw bad
  if (b.device === me.device) throw new Error('That is this device’s own Light Beam. Scan it with another one of your devices.')
  const raw = ring!.devices[b.device]
  const role = roleOf(b.device)
  if (!raw || role === undefined || role === 'revoked') throw new Error('The device that made that Light Beam is not one of yours, or its access was removed.')
  const genuine = await crypto.subtle.verify(SIGN, await publicKey(raw), fromB64(sig), signable(body)).catch(() => false)
  if (!genuine) throw bad
  return { body, sig, device: b.device, ops: b.ops, moment: parseMoment(moment), at: typeof at === 'number' && Number.isFinite(at) ? at : 0 }
}

const hexBytes = (h: string) => Array.from({ length: KEY_ID }, (_, i) => parseInt(h.slice(i * 2, i * 2 + 2), 16))
