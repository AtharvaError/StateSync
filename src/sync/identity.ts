// Which workspaces this browser belongs to, and how it proves it.
// Normally by a cookie that scripts cannot read. But browsers write cookies to disk late (Chrome: up to 30 s), so a crash can
// lose one. A signing key in IndexedDB, written at once and impossible to copy out, then earns a new cookie.
import { openDB, type DBSchema } from 'idb'
import { deviceName } from './device.ts'
import { fromB64, type BeamKeys, type Keyring } from './parcel.ts'
import { pairCode, type Me } from './protocol.ts'

// Per workspace: `me:<ws>`, `keys:<ws>`, `beam:<ws>`; and `active`, the one this browser opens. Versions that knew only one kept `me`, `keys`, `beam`.
interface Schema extends DBSchema {
  self: { key: string; value: Me | CryptoKeyPair | Keyring | string }
}
/** At most this many workspaces in one browser: each is one more cookie on every request. */
export const MAX_WORKSPACES = 10

/** The workspace this tab works in. Every request names it, because the browser may hold a cookie for several. */
let current = ''
export const setWorkspace = (ws: string) => void (current = ws)
export const api = (path: string) => (current ? `${path}${path.includes('?') ? '&' : '?'}ws=${current}` : path)
const KEY = 'ss-me' // where older versions kept it
const ALG = { name: 'ECDSA', namedCurve: 'P-256' } as const
const SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const

const open = () => openDB<Schema>('ss-identity', 1, { upgrade: (d) => void d.createObjectStore('self') })
const b64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const isMe = (m: unknown): m is Me => typeof m === 'object' && m !== null && typeof (m as Me).ws === 'string' && typeof (m as Me).device === 'string'

function fromOlderVersion(): Me | null {
  try {
    const me: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    return isMe(me) ? me : null
  } catch {
    return null
  }
}

/** Moves what a version that knew only one workspace kept into that workspace's own place. Safe to run every time. */
async function migrate(db: Awaited<ReturnType<typeof open>>) {
  const me = await db.get('self', 'me')
  if (!isMe(me)) return
  const tx = db.transaction('self', 'readwrite', { durability: 'strict' })
  const [keys, beam] = [await tx.store.get('keys'), await tx.store.get('beam')]
  await tx.store.put(me, `me:${me.ws}`)
  if (keys) await tx.store.put(keys, `keys:${me.ws}`)
  if (beam && (beam as Keyring).ws === me.ws) await tx.store.put(beam, `beam:${me.ws}`)
  if (!(await tx.store.get('active'))) await tx.store.put(me.ws, 'active')
  for (const k of ['me', 'keys', 'beam']) await tx.store.delete(k)
  await tx.done
}

/** One workspace's identity: the one asked for, or the one this browser opens. */
async function load(ws?: string): Promise<{ me: Me | null; keys: CryptoKeyPair | null }> {
  try {
    const db = await open()
    await migrate(db)
    ws ??= ((await db.get('self', 'active')) as string | undefined) ?? ''
    const [me, keys] = [await db.get('self', `me:${ws}`), await db.get('self', `keys:${ws}`)]
    db.close()
    return { me: isMe(me) ? me : null, keys: (keys as CryptoKeyPair | undefined) ?? null }
  } catch {
    return { me: null, keys: null }
  }
}

/** Who this device is, with its key or without one. In one step, on disk before it returns. */
async function keep(me: Me, keys: CryptoKeyPair | null): Promise<Me> {
  const db = await open()
  const tx = db.transaction('self', 'readwrite', { durability: 'strict' })
  await tx.store.put(me, `me:${me.ws}`)
  if (keys) await tx.store.put(keys, `keys:${me.ws}`)
  else await tx.store.delete(`keys:${me.ws}`) // never keep another device's key
  await tx.store.put(me.ws, 'active')
  await tx.done
  db.close()
  void navigator.storage?.persist?.()
  return me
}

const newKeys = () => crypto.subtle.generateKey(ALG, false, ['sign', 'verify']) as Promise<CryptoKeyPair>
const publicPart = async (k: CryptoKeyPair) => b64(await crypto.subtle.exportKey('raw', k.publicKey))

/** The server answered, and it was not a yes. */
class Answer extends Error {
  status: number
  constructor(status: number, text: string) {
    super(text)
    this.status = status
  }
}
/** Worth trying again: no connection, or a server that is busy. Anything else is a refusal. */
export const temporary = (e: unknown) => e instanceof TypeError || (e instanceof Answer && (e.status === 429 || e.status >= 500))
/** A network that swallows everything must not keep a button pressed for ever. No answer counts as no connection. */
const within = (ms: number) => (e: unknown) => {
  throw e instanceof DOMException ? new TypeError(`no answer within ${ms} ms`) : e
}
async function post(path: string, body?: object): Promise<Response> {
  const res = await fetch(api(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(15_000) }).catch(within(15_000))
  if (res.ok) return res
  if (res.status === 410) throw new Answer(410, path === '/api/recover' ? 'That recovery code was already used, or a newer one was made.' : 'That invite was already used or is older than a minute. Make a new one.')
  if (res.status === 429) throw new Answer(429, 'Too many attempts. Wait a minute and try again.')
  if (res.status === 403) throw new Answer(403, path === '/api/invite' ? 'Only the owner can invite devices.' : 'Only an owner can do that.')
  throw new Answer(res.status, `The server did not accept that (${res.status}).`)
}

/** Every workspace this browser belongs to. */
export async function workspaces(): Promise<Me[]> {
  try {
    const db = await open()
    await migrate(db)
    const keys = (await db.getAllKeys('self')).filter((k) => String(k).startsWith('me:'))
    const all = (await Promise.all(keys.map((k) => db.get('self', k)))).filter(isMe)
    db.close()
    return all
  } catch {
    return []
  }
}
/** The workspace this browser opens from now on. */
export async function switchTo(ws: string): Promise<void> {
  const db = await open()
  await db.put('self', ws, 'active')
  db.close()
}

/** Works out who this browser is. Any of the places may have been cleared, or lost in a crash. */
export async function whoAmI(): Promise<Me | null> {
  const local = (await load()).me
  if (local) return local
  // The one it opened last is gone, but it belongs to others.
  const other = (await workspaces())[0]
  if (other) {
    await switchTo(other.ws)
    return other
  }
  const older = fromOlderVersion()
  if (older) return keep(older, null)
  const res = await fetch('/api/me', { cache: 'no-store', signal: AbortSignal.timeout(8_000) })
  const me: unknown = res.ok ? await res.json() : null
  return isMe(me) ? keep(me, null) : null
}

async function enter(path: string, body: object, keys?: CryptoKeyPair): Promise<Me> {
  keys ??= await newKeys()
  const me = (await (await post(path, { ...body, key: await publicPart(keys), name: deviceName() })).json()) as Me
  return keep(me, keys)
}
export const createWorkspace = () => enter('/api/workspace', {})
/** Deletes the workspace everywhere the server has it, and then what this browser remembers of it. */
export async function erase(me: Me): Promise<void> {
  try {
    await post('/api/erase')
  } catch (e) {
    // An earlier answer was lost, and now the server does not know this device any more: it was deleted then.
    if (!(unsure && e instanceof Answer && e.status === 401)) {
      unsure ||= e instanceof TypeError && navigator.onLine
      throw e
    }
  }
  localStorage.setItem(ERASE, [...new Set([...erasing(), me.ws])].join(' '))
  localStorage.removeItem(KEY)
  const db = await open()
  for (const k of [`me:${me.ws}`, `keys:${me.ws}`, `beam:${me.ws}`]) await db.delete('self', k)
  if ((await db.get('self', 'active')) === me.ws) await db.delete('self', 'active')
  db.close()
}
const erasing = () => (localStorage.getItem(ERASE) ?? '').split(' ').filter((ws) => /^[0-9a-f]{32}$/.test(ws))
let unsure = false
const ERASE = 'ss-erase'
/**
 * The rest of a deletion, when the app starts again: only then is no old page left that would save its last moment once more.
 * Remembered until it has worked, because another tab may still hold something open.
 */
export async function finishErase(): Promise<void> {
  const left: string[] = []
  for (const ws of erasing()) {
    sessionStorage.removeItem(`ss-moment-${ws}`)
    localStorage.removeItem(`ss-dismissed-${ws}`)
    localStorage.removeItem(`ss-label-${ws}`)
    const gone = await Promise.all([`ss-${ws}`, `ss-moment-${ws}`].map((name) => new Promise<boolean>((done) => {
      const q = indexedDB.deleteDatabase(name)
      q.onsuccess = () => done(true)
      // "Blocked" is not "failed": the deletion goes on as soon as the other tab lets go. If this page closes first, the mark stays and the next start tries again.
      q.onerror = () => done(false)
    })))
    if (!gone.every(Boolean)) left.push(ws)
  }
  if (left.length) localStorage.setItem(ERASE, left.join(' '))
  else localStorage.removeItem(ERASE)
}
let recovering: { code: string; claim: string; keys: CryptoKeyPair } | null = null
/** The code works once. So if the answer is lost, the same browser asks again, and only it can: it alone knows the claim. */
export async function recover(ws: string, code: string): Promise<Me> {
  if (recovering?.code !== code) recovering = { code, claim: crypto.randomUUID().replaceAll('-', ''), keys: await newKeys() }
  for (let k = 1; ; k++)
    try {
      return await enter('/api/recover', { ws, code, claim: recovering.claim }, recovering.keys)
    } catch (e) {
      if (!(e instanceof TypeError) || k === 3) throw e
      await new Promise((r) => setTimeout(r, 700 * k))
    }
}
export const makeRecovery = async () => (await (await post('/api/recovery')).json()) as { ws: string; code: string }
/** The number this device shows while it waits to be let in. */
export async function myPairCode(me: Me): Promise<string> {
  const { keys } = await load(me.ws)
  return pairCode(me.ws, me.device, keys ? await publicPart(keys) : '')
}
export const join = (ws: string, token: string) => enter('/api/join', { ws, token })

/** Devices from before there were keys get one while their cookie still works. Safe to call on every start. */
export async function ensureKey(me: Me): Promise<void> {
  try {
    const now = await load(me.ws)
    if (now.me?.device !== me.device || now.keys) return
    const keys = await newKeys()
    await post('/api/key', { key: await publicPart(keys) })
    await keep(me, keys)
  } catch {
    // offline, or the server already has one for this device: nothing is lost, try again next time
  }
}

const KEYS_KEPT = 4 // a device that was offline for long may still use an older one

export async function keyring(ws: string): Promise<Keyring | null> {
  try {
    const db = await open()
    const r = (await db.get('self', `beam:${ws}`)) as Keyring | undefined
    db.close()
    return r?.ws === ws ? r : null
  } catch {
    return null
  }
}
/** Keeps what is needed for Light Beam while offline. The key is stored in a form that cannot be copied out. */
export async function keepKeyring(ws: string, b: BeamKeys): Promise<void> {
  const old = await keyring(ws)
  const key = await crypto.subtle.importKey('raw', fromB64(b.key), 'AES-GCM', false, ['encrypt', 'decrypt'])
  const keys = [{ id: b.id, key }, ...(old?.keys ?? []).filter((k) => k.id !== b.id)].slice(0, KEYS_KEPT)
  const db = await open()
  await db.put('self', { ws, tag: b.tag, keys, devices: Object.fromEntries(b.devices.map((d) => [d.id, d.key])) }, `beam:${ws}`)
  db.close()
}
export const signingKey = async (me: Me) => {
  const { me: owner, keys } = await load(me.ws)
  return owner?.device === me.device ? (keys?.privateKey ?? null) : null
}

/** Devices from before there were names. */
export const rename = (name: string) => post('/api/name', { name }).catch(() => {})

/** Throws when it could not be asked. The cookie is gone. Prove with the key that this is still the same device, and get a new one. */
export async function renew(me: Me): Promise<boolean> {
  try {
    const { keys, me: owner } = await load(me.ws)
    if (!keys || owner?.device !== me.device) return false
    const who = { ws: me.ws, device: me.device }
    const { nonce } = (await (await post('/api/challenge', who)).json()) as { nonce: string }
    const sig = await crypto.subtle.sign(SIGN, keys.privateKey, new TextEncoder().encode(`statesync renew ${me.ws} ${me.device} ${nonce}`))
    await post('/api/renew', { ...who, sig: b64(sig) })
    return true
  } catch (e) {
    // A refusal is final. No connection, or a busy server, is not: the caller tries again.
    if (temporary(e)) throw e
    return false
  }
}

/** `own`: for another device of yours, which will share your moments. Otherwise for someone else, who will not. */
export const invite = async (own: boolean) => (await (await post('/api/invite', { own })).json()) as { ws: string; token: string }
