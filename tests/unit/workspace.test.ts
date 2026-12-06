// The server object on a real SQLite database (Node's), so that its disk can be made to fail.
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Op } from '../../src/engine/op.ts'
import type { Reply } from '../../src/sync/protocol.ts'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown
    env: unknown
    constructor(ctx: unknown, e: unknown) {
      this.ctx = ctx
      this.env = e
    }
  },
}))
vi.stubGlobal('WebSocketRequestResponsePair', class {})
const { Workspace } = await import('../../worker/workspace.ts')
const { Page } = await import('../../worker/page.ts')

/** A page store that can be slow, fail, or lose its answer after doing the work. */
let pages: Record<string, DatabaseSync> = {}
let pageTrouble: '' | 'down' | 'lost answer' | 'slow' = ''
let slowGate: Promise<void> | null = null
let removeGate: Promise<void> | null = null
let removeAnswer: Promise<void> | null = null
const sqlOf = (d: DatabaseSync, fail: () => string) => ({
  exec: (q: string, ...args: (string | number)[]) => {
    const f = fail()
    if (f && q.startsWith(f)) throw new Error('disk failure')
    const rows = d.prepare(q).all(...args)
    return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() }
  },
})
const transaction = (d: DatabaseSync) => (f: () => void) => {
  d.exec('SAVEPOINT t')
  try {
    f()
    d.exec('RELEASE t')
  } catch (e) {
    d.exec('ROLLBACK TO t; RELEASE t')
    throw e
  }
}
const wipe = (d: DatabaseSync) => async () => {
  for (const t of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) d.exec(`DROP TABLE ${String(t.name)}`)
}
const openPage = (id: string) => {
  pages[id] ??= new DatabaseSync(':memory:')
  return new Page({ storage: { sql: sqlOf(pages[id]!, () => ''), transactionSync: transaction(pages[id]!), deleteAll: wipe(pages[id]!) } } as never, {} as never)
}
const env = {
  PAGE: {
    idFromName: (id: string) => id,
    get: (id: string) => ({
      put: async (...a: [string, number, string]) => {
        if (pageTrouble === 'down') throw new Error('page store is down')
        if (slowGate) await slowGate
        const v = openPage(id).put(...a)
        if (pageTrouble === 'lost answer') throw new Error('answer lost')
        return v
      },
      remove: async () => {
        if (removeGate) await removeGate
        openPage(id).remove()
        if (removeAnswer) await removeAnswer // done, but the answer is still on its way
      },
      read: async () => openPage(id).read(),
      erase: async () => {
        if (pageTrouble === 'down') throw new Error('page store is down')
        await openPage(id).erase()
      },
    }),
  },
}

let db: DatabaseSync
let breakOn = ''
let sockets: { deserializeAttachment: () => { device: string }; send: (m: string) => void; close: () => void; got: Reply[] }[] = []
const listen = (device: string) => {
  const got: Reply[] = []
  sockets.push({ deserializeAttachment: () => ({ device }), send: (m) => got.push(JSON.parse(m) as Reply), close() {}, got })
  return got
}
const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const T = 't'.repeat(32)
const secret = (d: string) => `secret-of-${d}`

function start_() {
  const ctx = { storage: { sql: sqlOf(db, () => breakOn), transactionSync: transaction(db), deleteAll: wipe(db) }, setWebSocketAutoResponse() {}, getWebSockets: () => sockets }
  return new Workspace(ctx as never, env as never)
}
let w: ReturnType<typeof start_>
let n = 0
const say = async (device: string, ops: unknown[], rev = 0, as = device) =>
  (await w.sync(as, secret(as), JSON.stringify({ v: 2, n: ++n, rev, ops }))) as Reply
const op = (device: string, seq: number, extra: object = {}): Op =>
  ({ kind: 'set', id: `${device[0]}${seq}`, device, seq, seen: 0, entity: 'app', field: 'name', value: `v${seq}`, base: seq > 1 ? `${device[0]}${seq - 1}` : null, ...extra }) as Op
const letIn = (device: string, seq: number, role = 'editor') => ({ kind: 'role', id: `r${seq}`, device: A, seq, seen: 0, member: device, role })

beforeEach(async () => {
  db = new DatabaseSync(':memory:')
  breakOn = ''
  sockets = []
  pages = {}
  pageTrouble = ''
  slowGate = null
  removeGate = removeAnswer = null
  w = start_()
  await w.create(A, secret(A))
})
async function join(device: string, own = true) {
  await w.invite(A, secret(A), T, own)
  return w.join(T, device, secret(device))
}

describe('storage', () => {
  it('recovers when a write fails: nothing is acknowledged, and a retry works', async () => {
    await say(A, [op(A, 1)])
    breakOn = 'INSERT INTO log'
    await expect(say(A, [op(A, 2)])).rejects.toThrow('disk failure')
    expect((await say(A, [])).head).toBe(1)
    breakOn = ''
    expect(await say(A, [op(A, 2)])).toMatchObject({ head: 2, lastSeq: 2 })
    w = start_()
    expect((await say(A, [])).entries.map((e) => e.op.id)).toEqual(['a1', 'a2'])
  })
  it('is the same after waking up', async () => {
    await say(A, [op(A, 1), op(A, 2)])
    await say(A, [op(A, 3)])
    const before = await say(A, [])
    w = start_()
    expect({ ...(await say(A, [])), n: 0 }).toEqual({ ...before, n: 0 })
  })
  it('does not exist until created, and cannot be created twice', async () => {
    await expect(w.create(B, 'x')).rejects.toThrow('already exists')
    db = new DatabaseSync(':memory:')
    w = start_()
    expect([await w.me('ws', A, secret(A)), await w.join(T, B, 'x'), await w.sync(A, secret(A), '{}')]).toEqual([null, false, null])
  })
  it('sends a long log in pages that add up to everything', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    for (let i = 0; i < 12; i++) {
      vi.advanceTimersByTime(1000)
      await say(A, Array.from({ length: 50 }, (_, k) => op(A, i * 50 + k + 1)))
    }
    const got: string[] = []
    for (let rev = 0; ; ) {
      const r = await say(A, [], rev)
      got.push(...r.entries.map((e) => e.op.id))
      rev += r.entries.length
      if (rev >= r.head) break
    }
    expect(got).toEqual(Array.from({ length: 600 }, (_, i) => `a${i + 1}`))
    vi.useRealTimers()
  })
})

describe('who may do what', () => {
  it('needs the right secret', async () => {
    expect(await w.sync(A, 'wrong', '{}')).toBeNull()
    expect(await w.sync(B, secret(A), '{}')).toBeNull()
    expect(await w.invite(A, 'wrong', T, true)).toBe(false)
  })
  it('an invite works once, only the newest, and only for a minute', async () => {
    expect(await join(B)).toBe(true)
    expect(await w.join(T, 'c'.repeat(32), 'x')).toBe(false)
    await w.invite(A, secret(A), 'old', true)
    await w.invite(A, secret(A), 'new', true)
    expect(await w.join('old', 'c'.repeat(32), 'x')).toBe(false)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.advanceTimersByTime(60_001)
    expect(await w.join('new', 'c'.repeat(32), 'x')).toBe(false)
    vi.useRealTimers()
  })
  it('a newcomer sees nothing and changes nothing until let in', async () => {
    await say(A, [op(A, 1)])
    await join(B)
    expect(await say(B, [op(B, 1)])).toMatchObject({ me: 'waiting', head: 0, entries: [], lastSeq: 0 })
    expect(await say(A, [])).toMatchObject({ asking: [{ id: B, own: true }], head: 1 })
    await say(A, [letIn(B, 2)])
    expect((await say(B, [])).entries).toHaveLength(2)
  })
  it('only owners invite or see who is waiting', async () => {
    await join(B)
    await say(A, [letIn(B, 1)])
    expect(await w.invite(B, secret(B), T, true)).toBe(false)
    expect((await say(B, [])).asking).toBeUndefined()
  })
  it('a revoked device reads nothing, but its late edits are kept for review', async () => {
    await join(B)
    await say(A, [letIn(B, 1)])
    await say(A, [letIn(B, 2, 'revoked')])
    expect(await say(B, [op(B, 1)])).toMatchObject({ me: 'revoked', head: 0, entries: [], lastSeq: 1 })
    expect((await say(A, [])).entries.at(-1)!.op.id).toBe('b1')
  })
  it('nobody can send edits as someone else', async () => {
    await join(B)
    await say(A, [letIn(B, 1)])
    expect(await say(B, [op(A, 2)], 0, B)).toMatchObject({ refused: 'not-yours', head: 1 })
  })
  it('limits devices', async () => {
    for (let i = 0; i < 19; i++) expect(await join(String(i).padStart(32, '0'))).toBe(true)
    expect(await join('z'.repeat(32))).toBe(false)
  })
})

describe('bad input', () => {
  it.each(['', 'x', 'null', '[]', '{}', '{"v":1}', '{"v":2,"n":1,"rev":-1,"ops":[]}', '{"v":2,"n":1,"rev":0,"ops":{}}', '{"v":2,"n":1,"rev":0,"ops":[null]}', '{"v":2,"n":1,"rev":0,"ops":[5]}', `{"v":2,"n":1,"rev":0,"ops":[${Array(51).fill('1')}]}`, '{"v":99,"n":1,"rev":0,"ops":[]}', '{"v":2,"n":1,"rev":0,"ops":[],"__proto__":{"v":1}}'])('survives %s', async (text) => {
    const r = await w.sync(A, secret(A), text)
    expect(r!.head).toBe(0)
  })
  it('keeps the good edits before a bad one, and says so', async () => {
    expect(await say(A, [op(A, 1), op(A, 2, { value: null }), op(A, 3)])).toMatchObject({ refused: 'malformed', head: 1, lastSeq: 1 })
  })
  it('asks for what is missing', async () => {
    expect(await say(A, [op(A, 5)])).toMatchObject({ refused: 'gap', lastSeq: 0, head: 0 })
  })
  it('notices a copied profile', async () => {
    await say(A, [op(A, 1)])
    expect(await say(A, [op(A, 1, { id: 'clone' })])).toMatchObject({ refused: 'fork', head: 1 })
  })
  it('does not rewind for a client that claims to be ahead', async () => {
    expect(await say(A, [op(A, 1)], 99)).toMatchObject({ refused: 'ahead', head: 0 })
  })
  it('a clock that steps back does not lock anyone out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await say(A, [])
    vi.setSystemTime(Date.now() - 86_400_000)
    for (let i = 0; i < 5; i++) expect((await say(A, [])).refused).toBeUndefined()
    vi.useRealTimers()
  })
  it('slows down a flood, and recovers', async () => {
    const all = []
    for (let i = 0; i < 100; i++) all.push((await say(A, [])).refused)
    expect(all.filter((r) => r === 'slow').length).toBeGreaterThan(20)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.advanceTimersByTime(5000)
    expect((await say(A, [])).refused).toBeUndefined()
    vi.useRealTimers()
  })
})

describe('moments', () => {
  const C = 'c'.repeat(32)
  const moment = (text: string, extra: object = {}) => ({
    v: 1, name: 'Test', rev: 0, stage: 'data', view: null, panel: null, selected: null, anchor: null, zoom: 1,
    drafts: { 'app/name': { text, from: { base: null, seen: 0 } } }, caret: null, calc: { input: '', tape: [] }, ...extra,
  })
  const tell = async (device: string, m?: unknown, lanes: number | undefined = 0) =>
    (await w.sync(device, secret(device), JSON.stringify({ v: 2, n: ++n, rev: 0, ops: [], ...(m === undefined ? {} : { moment: m }), ...(lanes === undefined ? {} : { lanes }) }))) as Reply
  const texts = (r: Reply) => (r.lanes ?? []).map((l) => l.moment.drafts['app/name']!.text)
  /** A owns; B is A's own second device; C belongs to somebody else. */
  beforeEach(async () => {
    await join(B, true)
    await join(C, false)
    await say(A, [letIn(B, 1), { ...letIn(C, 2), id: 'rc' }])
  })

  it("reach the same person's other device, newest first", async () => {
    await tell(A, moment('from A'))
    await tell(B, moment('from B'))
    expect(texts(await tell(A))).toEqual(['from B', 'from A'])
    expect((await tell(B)).mine!.sort()).toEqual([A, B])
  })
  it('never reach anybody else in the workspace, in replies or live', async () => {
    const live = listen(C)
    await tell(A, moment('private'))
    expect(live).toEqual([])
    await tell(C, moment('also private'))
    expect(texts(await tell(C))).toEqual(['also private'])
    expect((await tell(C)).mine).toEqual([C])
    expect(texts(await tell(A))).toEqual(['private'])
    expect(JSON.stringify(live)).not.toContain('private')
  })
  it('a device let in by somebody else does not inherit their person', async () => {
    const D = 'd'.repeat(32)
    await say(A, [{ ...letIn(C, 3, 'owner'), id: 'up' }])
    await w.invite(C, secret(C), T, true)
    await w.join(T, D, secret(D))
    await say(C, [{ kind: 'role', id: 'in', device: C, seq: 1, seen: 0, member: D, role: 'editor' }])
    await tell(A, moment('private'))
    await tell(C, moment("C's own"))
    expect(texts(await tell(D))).toEqual(["C's own"])
  })
  it('a waiting or revoked device neither gives nor gets any', async () => {
    await tell(A, moment('private'))
    await tell(B, moment('from B'))
    await say(A, [{ ...letIn(B, 3, 'revoked'), id: 'x' }])
    expect((await tell(B, moment('late'))).lanes).toBeUndefined()
    expect(texts(await tell(A))).toEqual(['private'])
    const D = 'd'.repeat(32)
    await join(D, true)
    expect((await tell(D, moment('too early'))).lanes).toBeUndefined()
    expect(texts(await tell(A))).toEqual(['private'])
    // Nor does what it left while waiting turn up once it is let in.
    await say(A, [{ ...letIn(D, 4), id: 'd' }])
    expect(texts(await tell(A))).toEqual(['private'])
  })
  it("cannot be written as another device's, and nonsense is ignored without harm", async () => {
    await tell(A, moment('mine'))
    for (const bad of [null, 5, 'x', [], {}, moment('x', { zoom: 99 }), moment('x', { selected: '<b>' }), moment('y'.repeat(501))]) await tell(A, bad)
    expect(texts(await tell(A))).toEqual(['mine'])
  })
  it('drops unknown parts instead of storing them', async () => {
    await tell(A, moment('mine', { role: 'owner', html: '<script>' }))
    expect(JSON.stringify((await tell(A)).lanes)).not.toMatch(/script|owner/)
  })
  it('too large is ignored', async () => {
    const drafts = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`w:${i}/formula`, { text: '\u4e2d'.repeat(500), from: { base: 'a'.repeat(40), seen: 1 } }]))
    await tell(A, moment('mine'))
    const tape = Array.from({ length: 20 }, () => ({ src: 'x'.repeat(500), out: '1' }))
    const big = moment('x', { drafts, calc: { input: '', tape } })
    expect(JSON.stringify(big).length).toBeGreaterThan(40 * 1024)
    await tell(A, big)
    expect(texts(await tell(A))).toEqual(['mine'])
  })
  it('are left out when nothing is newer, and always move forward even if the clock does not', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await tell(A, moment('1'))
    const first = (await tell(B)).newestLane!
    expect((await tell(B, undefined, first)).lanes).toBeUndefined()
    vi.setSystemTime(Date.now() - 3_600_000)
    await tell(A, moment('2'))
    const r = await tell(B, undefined, first)
    expect([texts(r), r.newestLane! > first]).toEqual([['2'], true])
    expect(r.lanes![0]!.age).toBe(0)
    vi.useRealTimers()
  })
  it('survive a restart, and order is kept after it', async () => {
    await tell(A, moment('1'))
    const first = (await tell(A)).newestLane!
    w = start_()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() - 3_600_000) // a restart on a machine whose clock is behind
    await tell(B, moment('2'))
    expect((await tell(A)).newestLane!).toBeGreaterThan(first)
    expect(texts(await tell(A))).toEqual(['2', '1'])
    vi.useRealTimers()
  })
  it('say whether the device is still there', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await tell(A, moment('1'))
    expect((await tell(B)).lanes!.find((l) => l.device === A)!.online).toBe(true)
    vi.advanceTimersByTime(21_000)
    expect((await tell(B)).lanes!.find((l) => l.device === A)!.online).toBe(false)
    listen(A)
    expect((await tell(B)).lanes!.find((l) => l.device === A)!.online).toBe(true)
    vi.useRealTimers()
  })
  it("nudges only this person's other devices", async () => {
    const [a, b, c] = [listen(A), listen(B), listen(C)]
    await tell(A, moment('1'))
    expect([b.length > 0 && b.at(-1)!.newestLane! > 0, c.length]).toEqual([true, 0])
    expect(a.every((r) => r.lanes === undefined)).toBe(true)
  })
  it('old clients that never ask for lanes get none', async () => {
    await tell(A, moment('1'))
    const r = (await w.sync(B, secret(B), JSON.stringify({ v: 2, n: 1, rev: 0, ops: [] })))!
    expect([r.lanes, r.newestLane, r.mine]).toEqual([undefined, undefined, undefined])
  })
})

describe('upgrading a workspace made before moments existed', () => {
  it('keeps everything, and its devices stay together', async () => {
    db = new DatabaseSync(':memory:')
    const hash = async (x: string) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(x))).toString('hex')
    db.exec('CREATE TABLE workspace (owner TEXT NOT NULL); CREATE TABLE devices (id TEXT PRIMARY KEY, hash TEXT NOT NULL); CREATE TABLE invites (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL); CREATE TABLE log (first INTEGER PRIMARY KEY, ops TEXT NOT NULL)')
    db.prepare('INSERT INTO workspace VALUES (?)').run(A)
    for (const d of [A, B]) db.prepare('INSERT INTO devices VALUES (?, ?)').run(d, await hash(secret(d)))
    db.prepare('INSERT INTO log VALUES (1, ?)').run(JSON.stringify([letIn(B, 1), { ...op(A, 2), base: null }]))
    for (let round = 0; round < 2; round++) {
      w = start_() // the second start must not upgrade again
      expect((await say(B, [])).head).toBe(2)
    }
    const m = { v: 1, name: 'T', rev: 0, stage: 'data', view: null, panel: null, selected: null, anchor: null, zoom: 1, drafts: {}, caret: null, calc: { input: 'x', tape: [] } }
    await w.sync(A, secret(A), JSON.stringify({ v: 2, n: 1, rev: 0, ops: [], moment: m }))
    expect((await w.sync(B, secret(B), JSON.stringify({ v: 2, n: 1, rev: 0, ops: [], lanes: 0 })))!.lanes!.map((l) => l.device)).toEqual([A])
    expect(await join('e'.repeat(32), false)).toBe(true)
  })
})

describe('a device that lost its login', () => {
  const b64 = (b: ArrayBuffer) => Buffer.from(b).toString('base64url')
  const make = async () => {
    const k = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair
    return { pub: b64(await crypto.subtle.exportKey('raw', k.publicKey)), sign: async (text: string) => b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k.privateKey, new TextEncoder().encode(text))) }
  }
  const text = (device: string, nonce: string, ws = 'ws') => `statesync renew ${ws} ${device} ${nonce}`
  let key: Awaited<ReturnType<typeof make>>
  beforeEach(async () => {
    key = await make()
    expect(await w.setKey(A, secret(A), key.pub)).toBe(true)
  })
  it('gets a new one by signing, and the old one stops working', async () => {
    const sig = await key.sign(text(A, await w.challenge(A)))
    expect(await w.renew('ws', A, sig, 'fresh')).toBe(true)
    expect(await w.sync(A, 'fresh', '{}')).not.toBeNull()
    expect(await w.sync(A, secret(A), '{}')).toBeNull()
  })
  it('still works after the server restarts', async () => {
    w = start_()
    const sig = await key.sign(text(A, await w.challenge(A)))
    expect(await w.renew('ws', A, sig, 'fresh')).toBe(true)
  })
  it('cannot be impersonated: wrong key, wrong device, wrong workspace, wrong text, no challenge', async () => {
    const other = await make()
    await join(B)
    expect(await w.renew('ws', A, await other.sign(text(A, await w.challenge(A))), 'x')).toBe(false)
    expect(await w.renew('ws', A, await key.sign(text(B, await w.challenge(A))), 'x')).toBe(false)
    expect(await w.renew('ws', A, await key.sign(text(A, await w.challenge(A), 'other')), 'x')).toBe(false)
    expect(await w.renew('elsewhere', A, await key.sign(text(A, await w.challenge(A))), 'x')).toBe(false)
    expect(await w.renew('ws', A, await key.sign(await w.challenge(A)), 'x')).toBe(false)
    expect(await w.renew('ws', B, await key.sign(text(B, await w.challenge(B))), 'x')).toBe(false)
    expect(await w.renew('ws', A, await key.sign(text(A, 'guess')), 'x')).toBe(false)
    for (const junk of ['', 'x', '!!!', 'A'.repeat(86), 'A'.repeat(5000)]) {
      await w.challenge(A)
      expect(await w.renew('ws', A, junk, 'x')).toBe(false)
    }
    expect(await w.sync(A, secret(A), '{}')).not.toBeNull()
  })
  it('a challenge works once and for a minute', async () => {
    const nonce = await w.challenge(A)
    const sig = await key.sign(text(A, nonce))
    expect(await w.renew('ws', A, sig, 'one')).toBe(true)
    expect(await w.renew('ws', A, sig, 'two')).toBe(false)
    const n2 = await w.challenge(A)
    expect(await w.renew('ws', A, await key.sign('wrong'), 'x')).toBe(false)
    expect(await w.renew('ws', A, await key.sign(text(A, n2)), 'x')).toBe(false) // the failed attempt used it up
    vi.useFakeTimers({ toFake: ['Date'] })
    const n3 = await w.challenge(A)
    vi.advanceTimersByTime(60_001)
    expect(await w.renew('ws', A, await key.sign(text(A, n3)), 'x')).toBe(false)
    vi.useRealTimers()
  })
  it('a key can be set once, only by the device itself', async () => {
    const other = await make()
    expect(await w.setKey(A, secret(A), other.pub)).toBe(false)
    await join(B)
    expect(await w.setKey(B, secret(A), other.pub)).toBe(false)
    expect(await w.setKey(B, secret(B), other.pub)).toBe(true)
    expect(await w.renew('ws', A, await key.sign(text(A, await w.challenge(A))), 'ok')).toBe(true)
  })
  it('a device without a key cannot renew, and unknown devices learn nothing', async () => {
    await join(B)
    expect(await w.renew('ws', B, await key.sign(text(B, await w.challenge(B))), 'x')).toBe(false)
    expect(await w.challenge('f'.repeat(32))).toMatch(/^[0-9a-f]{32}$/)
    db = new DatabaseSync(':memory:')
    w = start_()
    expect(await w.challenge(A)).toMatch(/^[0-9a-f]{32}$/)
    expect(await w.renew('ws', A, 'A'.repeat(86), 'x')).toBe(false)
  })
  it('a revoked device may sign in again but still reads nothing', async () => {
    await join(B)
    const k = await make()
    await w.setKey(B, secret(B), k.pub)
    await say(A, [letIn(B, 1), { ...letIn(B, 2, 'revoked'), id: 'x' }])
    expect(await w.renew('ws', B, await k.sign(text(B, await w.challenge(B))), 'again')).toBe(true)
    expect(JSON.parse(JSON.stringify(await w.sync(B, 'again', JSON.stringify({ v: 2, n: 1, rev: 0, ops: [], lanes: 0 }))))).toMatchObject({ me: 'revoked', entries: [], head: 0 })
  })
})

describe('publishing', () => {
  const C = 'c'.repeat(32)
  const id = (x: string | number) => String(x).padStart(32, '0')
  const rested = () => (w as unknown as { buckets: Map<string, unknown> }).buckets.clear() // these tests are faster than any person
  const go = (device: string, c: object) => {
    rested()
    return w.publish(device, secret(device), c as never)
  }
  const start = (device: string, i: string | number, rev?: number) => go(device, { do: 'start', id: id(i), rev: rev ?? seq })
  const step = (device: string, i: string | number, n: number) => go(device, { do: 'step', id: id(i), step: n })
  const all = async (device: string, i: string | number, from = 1) => {
    let r
    for (let n = from; n <= 4; n++) r = await step(device, i, n)
    return r as Exclude<typeof r, string | null | undefined>
  }
  const ok = (r: Awaited<ReturnType<typeof go>>) => r as Exclude<typeof r, string | null>
  let seq: number
  const put = async (entity: string, field: string, value: unknown, extra: object = {}) =>
    say(A, [{ kind: 'set', id: `q${++seq}`, device: A, seq, seen: 9999, entity, field, value, base: await lastOf(entity, field), ...extra }], 0)
  const known = new Map<string, string>()
  const lastOf = async (e: string, f: string) => {
    const k = `${e}/${f}`, before = known.get(k) ?? null
    known.set(k, `q${seq}`)
    return before
  }
  /** A complete dashboard, so that publishing it is allowed. */
  const complete = async () => {
    known.clear()
    seq = 0
    for (const [e, f, v] of [['app', 'name', 'Sales'], ['app', 'col-a', 'Revenue'], ['r:1', 'alive', true], ['r:1', 'label', 'Jan'], ['r:1', 'a', 5], ['w:1', 'alive', true], ['w:1', 'title', 'Total'], ['w:1', 'formula', 'sum(Revenue)']] as const) await put(e, f, v)
  }
  const shown = () => Object.keys(pages).map((p) => openPage(p).read()).filter(Boolean)
  beforeEach(complete)

  it('four steps, one page, with exactly what was reviewed', async () => {
    expect(ok(await start(A, 1)).action).toMatchObject({ done: 0, status: 'running', rev: 8 })
    const r = await all(A, 1)
    expect(r).toMatchObject({ action: { done: 4, status: 'done' }, page: { version: 1, live: true, rev: 8 } })
    expect(shown()).toMatchObject([{ version: 1, dashboard: { name: 'Sales', rows: [{ label: 'Jan', cells: [5] }], widgets: [{ title: 'Total' }] } }])
    expect(r.page!.id).toMatch(/^[0-9a-f]{32}$/)
  })
  it('changes made after pressing Publish are not in it, at any step', async () => {
    for (let at = 0; at <= 4; at++) {
      await start(A, 10 + at, 8)
      for (let n = 1; n <= 4; n++) {
        if (n === at) await put('app', 'name', `Changed ${at}`)
        await step(A, 10 + at, n)
      }
      expect(shown()).toMatchObject([{ version: at + 1, dashboard: { name: 'Sales' } }])
    }
  })
  it.each([0, 1, 2, 3, 4])('the server restarts after step %i: it continues, and there is one page', async (stop) => {
    await start(A, 1)
    for (let n = 1; n <= stop; n++) await step(A, 1, n)
    w = start_()
    expect(ok(await start(A, 1)).action).toMatchObject({ done: stop })
    await all(A, 1, stop + 1)
    expect(shown()).toMatchObject([{ version: 1 }])
  })
  it('every command repeated three times changes nothing', async () => {
    for (let k = 0; k < 3; k++) await start(A, 1)
    for (let n = 1; n <= 4; n++) for (let k = 0; k < 3; k++) await step(A, 1, n)
    expect(shown()).toMatchObject([{ version: 1 }])
    for (let n = 1; n <= 4; n++) await step(A, 1, n)
    await start(A, 1)
    expect(ok(await go(A, { do: 'cancel', id: id(1) })).action).toMatchObject({ status: 'done', done: 4 })
    expect(shown()).toMatchObject([{ version: 1 }])
  })
  it('steps cannot be skipped, run early, or run for an unknown publish', async () => {
    await start(A, 1)
    for (const n of [2, 3, 4]) expect(ok(await step(A, 1, n)).action).toMatchObject({ done: 0 })
    await step(A, 99, 1)
    expect([shown(), Object.keys(pages)]).toEqual([[], []])
  })
  it('two presses on two devices are one publish', async () => {
    await join(B)
    await say(A, [{ ...letIn(B, ++seq), id: 'inB' }])
    await start(A, 1, 8)
    expect(ok(await start(B, 2, 8)).action!.id).toBe(id(1))
    await Promise.all([all(A, 1), all(B, 1)])
    await Promise.all([all(B, 1), all(A, 2)])
    expect(shown()).toMatchObject([{ version: 1 }])
  })
  it('the same step asked for twice at the same moment, while the page store is slow', async () => {
    await start(A, 1)
    await step(A, 1, 1)
    await step(A, 1, 2)
    let open = () => {}
    slowGate = new Promise((r) => (open = r))
    const both = [step(A, 1, 3), step(A, 1, 3), step(A, 1, 3)]
    await new Promise((r) => setTimeout(r, 5))
    open()
    await Promise.all(both)
    slowGate = null
    expect(ok(await step(A, 1, 4))).toMatchObject({ action: { status: 'done' }, page: { version: 1 } })
    expect(shown()).toMatchObject([{ version: 1 }])
  })
  it('the page was written but the answer got lost: the repeat finishes it, still one version', async () => {
    await start(A, 1)
    await step(A, 1, 1)
    await step(A, 1, 2)
    pageTrouble = 'lost answer'
    await expect(step(A, 1, 3)).rejects.toThrow('answer lost')
    expect(shown()).toMatchObject([{ version: 1 }])
    w = start_()
    expect(ok(await start(A, 1)).action).toMatchObject({ done: 2, committed: true, status: 'running' })
    pageTrouble = ''
    await all(A, 1, 3)
    expect([shown(), ok(await start(A, 1)).page]).toMatchObject([[{ version: 1 }], { version: 1 }])
  })
  it('the page store is down: nothing is shown, it can be continued later', async () => {
    await start(A, 1)
    await step(A, 1, 1)
    await step(A, 1, 2)
    pageTrouble = 'down'
    await expect(step(A, 1, 3)).rejects.toThrow('down')
    expect([shown(), ok(await start(A, 1)).page]).toEqual([[], null])
    pageTrouble = ''
    await all(A, 1, 3)
    expect(shown()).toMatchObject([{ version: 1 }])
  })
  it.each(['UPDATE actions', 'UPDATE page'])('the disk fails at "%s" after the page was written: a repeat puts it right', async (q) => {
    await start(A, 1)
    await step(A, 1, 1)
    await step(A, 1, 2)
    let open = () => {}
    slowGate = new Promise((r) => (open = r))
    const p = step(A, 1, 3)
    await new Promise((r) => setTimeout(r, 5))
    breakOn = q // the point of no return is already on disk
    open()
    await expect(p).rejects.toThrow('disk failure')
    breakOn = ''
    slowGate = null
    w = start_()
    await all(A, 1, 3)
    expect([shown(), ok(await start(A, 1))]).toMatchObject([[{ version: 1 }], { action: { status: 'done' }, page: { version: 1, live: true } }])
  })
  it('can be cancelled until the point of no return, and not after it', async () => {
    for (const stop of [0, 1, 2]) {
      await start(A, 20 + stop)
      for (let n = 1; n <= stop; n++) await step(A, 20 + stop, n)
      expect(ok(await go(A, { do: 'cancel', id: id(20 + stop) })).action).toMatchObject({ status: 'cancelled' })
      await all(A, 20 + stop)
      expect(shown()).toEqual([])
    }
    await start(A, 30)
    await step(A, 30, 1)
    await step(A, 30, 2)
    let open = () => {}
    slowGate = new Promise((r) => (open = r))
    const p = step(A, 30, 3)
    await new Promise((r) => setTimeout(r, 5))
    const c = go(A, { do: 'cancel', id: id(30) })
    await new Promise((r) => setTimeout(r, 5))
    open()
    await p
    expect(ok(await c).action).toMatchObject({ status: 'running', committed: true })
    slowGate = null
    await step(A, 30, 4)
    expect(shown()).toMatchObject([{ version: 1 }])
  })
  it.each([
    ['an overlap', 'w:2', 'pos', { x: 0, y: 0, w: 6, h: 5 }], ['no name', 'app', 'name', ''], ['a broken formula', 'w:1', 'formula', 'sum(Nothing)'], ['no title', 'w:1', 'title', ''], ['no widgets', 'w:1', 'alive', false], ['no data', 'r:1', 'alive', false],
  ])('is refused with %s, says why, and a new attempt works after fixing it', async (_, e, f, v) => {
    if (e === 'w:2') for (const [k, x] of [['alive', true], ['title', 'Second'], ['formula', 'sum(Revenue)']] as const) await put(e, k, x)
    if (e === 'w:2') await put('w:1', 'pos', { x: 0, y: 0, w: 6, h: 5 })
    const good = e === 'w:2' ? { x: 6, y: 0, w: 6, h: 5 } : e === 'app' ? 'Sales' : f === 'formula' ? 'sum(Revenue)' : f === 'title' ? 'Total' : true
    await put(e, f, v)
    await start(A, 1)
    const r = ok(await step(A, 1, 1))
    expect(r.action).toMatchObject({ status: 'failed', done: 0 })
    expect(r.action!.error.length).toBeGreaterThan(5)
    await all(A, 1)
    expect(shown()).toEqual([])
    await put(e, f, good)
    await start(A, 2)
    await all(A, 2)
    expect(shown()).toMatchObject([{ version: 1 }])
  })
  it('is refused while a conflict is open or an edit is held', async () => {
    await join(B)
    await say(A, [{ ...letIn(B, ++seq), id: 'inB' }])
    await say(B, [{ kind: 'set', id: 'bx', device: B, seq: 1, seen: 1, entity: 'app', field: 'name', value: 'Other', base: null }])
    await start(A, 1, (await say(A, [])).head)
    expect(ok(await step(A, 1, 1)).action).toMatchObject({ status: 'failed', error: 'One change needs your decision.' })
    await say(A, [{ kind: 'set', id: 'fix', device: A, seq: ++seq, seen: 9999, entity: 'app', field: 'name', value: 'Sales', base: known.get('app/name')!, resolves: 'bx' }])
    await say(A, [{ ...letIn(B, ++seq, 'viewer'), id: 'down' }])
    await say(B, [{ kind: 'set', id: 'by', device: B, seq: 2, seen: 99, entity: 'app', field: 'name', value: 'Held', base: null }])
    await start(A, 2, (await say(A, [])).head)
    expect(ok(await step(A, 2, 1)).action).toMatchObject({ status: 'failed', error: 'One edit is held for review.' })
  })
  it('judges what was reviewed: breaking the dashboard after pressing Publish does not stop it', async () => {
    await start(A, 1, 8)
    await put('app', 'name', '')
    expect(await all(A, 1)).toMatchObject({ action: { status: 'done' } })
    expect(shown()).toMatchObject([{ dashboard: { name: 'Sales' } }])
  })
  it('reading an address nobody published at stores nothing', () => {
    const page = openPage('f'.repeat(32))
    expect(page.read()).toBeNull()
    page.remove()
    expect(pages['f'.repeat(32)]!.prepare("SELECT count(*) AS n FROM sqlite_master").get()).toEqual({ n: 0 })
  })
  it.each([0, 1, 2, 3])('taking down and publishing at the same moment (order %i): the ledger and the page agree', async (order) => {
    await start(A, 1)
    await all(A, 1)
    await start(A, 2)
    await step(A, 2, 1)
    await step(A, 2, 2)
    let openPut = () => {}
    let openRemove = () => {}
    slowGate = new Promise((r) => (openPut = r))
    removeGate = new Promise((r) => (openRemove = r))
    const pause = () => new Promise((r) => setTimeout(r, 5))
    const jobs = order % 2 ? [step(A, 2, 3), go(A, { do: 'unpublish' })] : [go(A, { do: 'unpublish' }), step(A, 2, 3)]
    await pause()
    for (const open of order < 2 ? [openPut, openRemove] : [openRemove, openPut]) {
      open()
      await pause()
    }
    await Promise.all(jobs)
    slowGate = removeGate = null
    const r = ok(await step(A, 2, 4))
    expect(r.action!.status).toBe('done')
    expect(shown().length === 1).toBe(r.page!.live)
    expect(shown().length === 0 || shown()[0]!.version === r.page!.version).toBe(true)
  })
  it('taken down, answer late, published meanwhile: the ledger and the page agree', async () => {
    await start(A, 1)
    await all(A, 1)
    await start(A, 2)
    await step(A, 2, 1)
    await step(A, 2, 2)
    let answer = () => {}
    removeAnswer = new Promise((r) => (answer = r))
    const down = go(A, { do: 'unpublish' })
    await new Promise((r) => setTimeout(r, 5))
    const up = step(A, 2, 3)
    await new Promise((r) => setTimeout(r, 5))
    answer()
    await Promise.all([down, up])
    removeAnswer = null
    const r = ok(await step(A, 2, 4))
    expect([shown().length, r.page!.live]).toEqual([1, true])
  })
  it('a slow old answer does not turn the ledger back to an older version', async () => {
    await start(A, 1)
    await step(A, 1, 1)
    await step(A, 1, 2)
    let open = () => {}
    slowGate = new Promise((r) => (open = r))
    const late = step(A, 1, 3)
    await new Promise((r) => setTimeout(r, 5))
    slowGate = null
    const rest = (async () => {
      await step(A, 1, 3)
      await step(A, 1, 4)
      await start(A, 2)
      await all(A, 2)
    })()
    await new Promise((r) => setTimeout(r, 20))
    open()
    await Promise.all([late, rest])
    expect([ok(await start(A, 2)).page, shown()]).toMatchObject([{ version: 2 }, [{ version: 2 }]])
  })
  it('a second publish is a second version at the same address', async () => {
    await start(A, 1)
    const first = await all(A, 1)
    await put('app', 'name', 'Sales 2')
    await start(A, 2)
    const second = await all(A, 2)
    expect([second.page!.id, second.page!.version]).toEqual([first.page!.id, 2])
    expect(shown()).toMatchObject([{ version: 2, dashboard: { name: 'Sales 2' } }])
  })
  it('a late repeat of an old publish does not bring the old version back', async () => {
    await start(A, 1)
    const p = (await all(A, 1)).page!.id
    await put('app', 'name', 'New')
    await start(A, 2)
    await all(A, 2)
    expect(openPage(p).put(id(1), 8, '{"name":"old"}')).toBe(1)
    expect(shown()).toMatchObject([{ version: 2, dashboard: { name: 'New' } }])
  })
  it('taking it down works, stays down after a late repeat, and publishing again continues the count', async () => {
    await start(A, 1)
    const p = (await all(A, 1)).page!.id
    expect(ok(await go(A, { do: 'unpublish' })).page).toMatchObject({ live: false })
    expect(shown()).toEqual([])
    openPage(p).put(id(1), 8, '{}')
    expect(shown()).toEqual([])
    await start(A, 2)
    expect((await all(A, 2)).page).toMatchObject({ live: true, version: 2 })
  })
  it('cannot be taken down while a publish is past its point of no return', async () => {
    await start(A, 1)
    await step(A, 1, 1)
    await step(A, 1, 2)
    pageTrouble = 'lost answer'
    await step(A, 1, 3).catch(() => {})
    pageTrouble = ''
    await go(A, { do: 'unpublish' })
    expect(shown()).toMatchObject([{ version: 1 }])
    await all(A, 1, 3)
    await go(A, { do: 'unpublish' })
    expect(shown()).toEqual([])
  })
  it('who may: owners and editors publish, only owners take down, others neither, strangers nothing', async () => {
    await join(B)
    await join(C)
    expect(await start(B, 1, 8)).toBe('forbidden')
    await say(A, [{ ...letIn(B, ++seq), id: 'i1' }, { ...letIn(C, ++seq, 'viewer'), id: 'i2' }])
    expect([await start(C, 2, 8), await step(C, 2, 1), await go(C, { do: 'cancel', id: id(2) }), await go(C, { do: 'unpublish' })]).toEqual(Array(4).fill('forbidden'))
    await start(B, 3, 8)
    expect(await all(B, 3)).toMatchObject({ page: { version: 1 } })
    expect(await go(B, { do: 'unpublish' })).toBe('forbidden')
    await say(A, [{ ...letIn(B, ++seq, 'revoked'), id: 'i3' }])
    expect(await start(B, 4, 8)).toBe('forbidden')
    expect(await w.publish(A, 'wrong', { do: 'start', id: id(9), rev: 8 })).toBeNull()
    expect(shown()).toMatchObject([{ version: 1 }])
  })
  it('losing the right in the middle stops it; another device can carry it on', async () => {
    await join(B)
    await say(A, [{ ...letIn(B, ++seq), id: 'i1' }])
    await start(B, 1, 8)
    await step(B, 1, 1)
    await say(A, [{ ...letIn(B, ++seq, 'revoked'), id: 'i2' }])
    expect(await step(B, 1, 2)).toBe('forbidden')
    expect(await all(A, 1, 2)).toMatchObject({ action: { by: B, status: 'done' }, page: { version: 1 } })
  })
  it('a revision from the future is refused', async () => {
    expect(ok(await start(A, 1, 999)).action).toBeNull()
  })
  it('is known to everybody who can read, live and on request, and to nobody else', async () => {
    await join(B)
    await join(C)
    await say(A, [{ ...letIn(B, ++seq, 'viewer'), id: 'i1' }])
    const [b, c] = [listen(B), listen(C)]
    await start(A, 1, 8)
    expect(b.at(-1)!.publishing!.action).toMatchObject({ done: 0 })
    expect((await say(B, [])).publishing!.action).toMatchObject({ done: 0 })
    expect(c.every((r) => r.publishing === undefined)).toBe(true)
    expect((await say(C, [])).publishing).toBeUndefined()
    expect(JSON.stringify(b)).not.toContain('snapshot')
  })
  it('the snapshot contains nothing but the dashboard', async () => {
    await start(A, 1)
    await all(A, 1)
    const text = JSON.stringify(shown())
    for (const secretish of [A, secret(A), 'device', 'person', 'q1', 'base', 'seen']) expect(text).not.toContain(secretish)
  })
  it('a device that sends commands far too fast is slowed down, and the others are not', async () => {
    await join(B)
    await say(A, [{ ...letIn(B, ++seq), id: 'inB' }])
    rested()
    const raw = (device: string) => w.publish(device, secret(device), { do: 'step', id: id(1), step: 1 })
    const r = []
    for (let k = 0; k < 200; k++) r.push(await raw(A))
    expect(r.filter((x) => x === 'slow').length).toBeGreaterThan(100)
    expect(await raw(B)).not.toBe('slow')
    expect(await w.rename(A, secret(A), 'x')).toBe(false)
  })
  it('its order number only ever grows, through every kind of command, so late answers can be recognised', async () => {
    let last = -1
    let real = 0
    const grows = (r: unknown) => {
      const p = r as { order: number; action: { status: string; done: number } | null; page: { live: boolean } | null }
      const now = JSON.stringify([p.action && [p.action.status, p.action.done], p.page?.live])
      if (p.order === last) return
      expect(p.order, now).toBeGreaterThan(last)
      last = p.order
      real++
    }
    const different = async (work: Promise<unknown>) => {
      const was = real
      grows(await work)
      expect(real).toBe(was + 1)
    }
    for (let i = 1; i <= 6; i++) {
      await different(start(A, i))
      if (i === 4) {
        await different(go(A, { do: 'cancel', id: id(i) }))
        continue
      }
      await different(step(A, i, 1))
      if (i === 3) await different(go(A, { do: 'unpublish' })) // while one is running, before its point of no return
      for (const n of [2, 3, 4]) await different(step(A, i, n))
      grows(await step(A, i, 4))
      if (i === 5) await different(go(A, { do: 'unpublish' }))
    }
    await put('app', 'name', '')
    await start(A, 9)
    await different(step(A, 9, 1)) // fails its check
  })
  it('works in a workspace from before publishing existed', async () => {
    db.exec('DROP TABLE actions; DROP TABLE page')
    w = start_()
    await start(A, 1)
    expect(await all(A, 1)).toMatchObject({ page: { version: 1 } })
  })
  it('random: crashes, repeats, lost answers and two devices, 400 times, never more or less than one version each', async () => {
    await join(B)
    await say(A, [{ ...letIn(B, ++seq), id: 'i1' }])
    let expected = 0
    for (let k = 0; k < 400; k++) {
      const who = () => (Math.random() < 0.5 ? A : B)
      const me = 1000 + k
      await start(who(), me, 8)
      for (let t = 0; t < 60 && ok(await start(A, me, 8)).action!.status === 'running'; t++) {
        const dice = Math.random()
        pageTrouble = dice < 0.15 ? 'lost answer' : dice < 0.25 ? 'down' : ''
        breakOn = Math.random() < 0.1 ? 'UPDATE actions SET done' : ''
        await Promise.allSettled(Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => step(who(), me, 1 + Math.floor(Math.random() * 4))))
        breakOn = ''
        pageTrouble = ''
        if (Math.random() < 0.2) w = start_()
      }
      for (let n = 1; n <= 4; n++) await step(A, me, n)
      expected++
      expect(shown(), `round ${k}`).toMatchObject([{ version: expected }])
      expect(ok(await start(A, me, 8))).toMatchObject({ action: { status: 'done', done: 4 }, page: { version: expected, live: true } })
    }
  }, 60_000)
})

describe('pairing', () => {
  it('a request nobody answers is forgotten after ten minutes, and its device with it', async () => {
    await join(B)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.advanceTimersByTime(9 * 60_000)
    expect((await say(A, [])).asking).toHaveLength(1)
    vi.advanceTimersByTime(61_000)
    expect((await say(A, [])).asking).toEqual([])
    expect(await w.me('ws', B, secret(B))).toBeNull()
    vi.useRealTimers()
  })
  it('a device that was let in is not forgotten, and neither are devices from before there was a date', async () => {
    await join(B)
    await say(A, [letIn(B, 1)])
    db.prepare('INSERT INTO devices (id, hash, person, key, joined) VALUES (?, ?, ?, ?, 0)').run('old', 'x', A, '')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.advanceTimersByTime(86_400_000)
    await say(A, [])
    expect(await w.me('ws', B, secret(B))).not.toBeNull()
    expect(db.prepare("SELECT count(*) AS n FROM devices WHERE id = 'old'").get()).toEqual({ n: 1 })
    vi.useRealTimers()
  })
  it('refused: it stays out, and does not take up a place', async () => {
    for (let k = 0; k < 40; k++) {
      const d = k.toString(16).padStart(32, '0')
      ;(w as unknown as { buckets: Map<string, unknown> }).buckets.clear()
      expect(await join(d), String(k)).toBe(true)
      await say(A, [letIn(d, k + 1, 'revoked')])
      expect((await say(d, [])).me).toBe('revoked')
    }
    expect((await say(A, [])).asking).toEqual([])
  })
  it('twenty devices are the limit', async () => {
    let n = 0
    for (let k = 0; k < 25; k++) {
      ;(w as unknown as { buckets: Map<string, unknown> }).buckets.clear()
      const d = k.toString(16).padStart(32, '0')
      if (await join(d)) await say(A, [letIn(d, ++n)])
    }
    expect(n).toBe(19)
  })
  it('the six digits depend on workspace, device and key, and are always six', async () => {
    const { pairCode } = await import('../../src/sync/protocol.ts')
    const one = await pairCode('w', 'd', 'k')
    expect(one).toMatch(/^\d{3} \d{3}$/)
    expect(await pairCode('w', 'd', 'k')).toBe(one)
    const many = new Set(await Promise.all(Array.from({ length: 2000 }, (_, i) => pairCode('w', 'd' + i, 'k'))))
    expect(many.size).toBeGreaterThan(1980)
    for (const c of many) expect(c).toMatch(/^\d{3} \d{3}$/)
    for (const other of [await pairCode('x', 'd', 'k'), await pairCode('w', 'x', 'k'), await pairCode('w', 'd', 'x')]) expect(other).not.toBe(one)
  })
  it('knowing who asks is for owners; the key is for comparing, nothing else is given away', async () => {
    await w.invite(A, secret(A), T, false)
    await w.join(T, B, secret(B), 'k'.repeat(87), 'Android phone')
    expect((await say(A, [])).asking).toEqual([{ id: B, name: 'Android phone', key: 'k'.repeat(87), own: false }])
  })
})
describe('a device that waited and was forgotten, but still has a connection', () => {
  const MOMENT = { v: 1, name: 'Phone', rev: 0, stage: 'data', view: null, panel: null, selected: null, anchor: null, zoom: 1, drafts: {}, caret: null, calc: { input: '1', tape: [] } }
  const moment = async (d: string) => JSON.parse(JSON.stringify(await w.sync(d, secret(d), JSON.stringify({ v: 2, n: ++n, rev: 0, ops: [], lanes: 0, beam: '', moment: MOMENT })))) as Reply
  it('does not stop the others from being answered', async () => {
    await say(A, [op(A, 1)])
    await join(B)
    listen(A)
    listen(B)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.advanceTimersByTime(11 * 60_000)
    expect((await say(A, [])).asking).toEqual([])
    expect((await moment(A)).me).toBe('owner')
    vi.useRealTimers()
  })
  it('is disconnected, so that it can say so', async () => {
    await join(B)
    listen(B)
    const closed = vi.spyOn(sockets[0]!, 'close')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.advanceTimersByTime(11 * 60_000)
    await say(A, [])
    expect(closed).toHaveBeenCalled()
    vi.useRealTimers()
  })
})
describe('recovery', () => {
  it('the answer got lost: the same browser asks again and gets in, anyone else does not', async () => {
    await w.makeRecovery(A, secret(A), 'code')
    expect(await w.recover('code', 's1', 'my key', 'Laptop', 'my secret')).toBe(A)
    expect(await w.recover('code', 's2', 'other key', 'Thief', 'guess')).toBeNull()
    // Public keys are public: knowing it is not enough, and neither is saying nothing.
    expect(await w.recover('code', 's2', 'my key', 'Thief', 'guess')).toBeNull()
    expect(await w.recover('code', 's2', 'my key', 'Thief')).toBeNull()
    expect(await w.recover('code', 's3', 'my key', 'Laptop', 'my secret')).toBe(A)
    expect(await w.me('ws', A, 's3')).not.toBeNull()
    expect(await w.me('ws', A, 's1')).toBeNull()
  })
  it('even the same browser cannot use the code again much later', async () => {
    await w.makeRecovery(A, secret(A), 'code')
    expect(await w.recover('code', 's1', 'my key', 'Laptop', 'my secret')).toBe(A)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.advanceTimersByTime(11 * 60_000)
    expect(await w.recover('code', 's2', 'my key', 'Laptop', 'my secret')).toBeNull()
    vi.useRealTimers()
  })
  const code = 'c0de'.repeat(8)
  it('takes the place of the lost device, once, and continues its count', async () => {
    await say(A, [op(A, 1), op(A, 2)])
    expect(await w.makeRecovery(A, secret(A), code)).toBe(true)
    expect(await w.recover(code, 'new secret', 'newkey', 'Chromebook')).toBe(A)
    expect(await w.me('ws', A, secret(A))).toBeNull()
    expect(await w.me('ws', A, 'new secret')).toMatchObject({ device: A, owner: A, lastSeq: 2 })
    expect(await w.recover(code, 'again', 'k', 'x')).toBeNull()
    expect(JSON.parse(JSON.stringify(await w.sync(A, 'new secret', JSON.stringify({ v: 2, n: 1, rev: 0, ops: [op(A, 3)] }))))).toMatchObject({ head: 3, lastSeq: 3 })
  })
  it('only owners make one, only the newest works, a guess does not, and it survives a restart', async () => {
    await join(B)
    await say(A, [letIn(B, 1)])
    expect(await w.makeRecovery(B, secret(B), 'x')).toBe(false)
    expect(await w.makeRecovery(A, 'wrong', 'x')).toBe(false)
    await w.makeRecovery(A, secret(A), 'old')
    await w.makeRecovery(A, secret(A), code)
    w = start_()
    for (const bad of ['', 'old', 'guess', code.slice(1)]) expect(await w.recover(bad, 's', 'k', 'n')).toBeNull()
    expect(await w.recover(code, 's', 'k', 'n')).toBe(A)
  })
  it('a code from someone who is no longer an owner is worth nothing', async () => {
    await join(B)
    await say(A, [letIn(B, 1, 'owner')])
    await w.makeRecovery(B, secret(B), code)
    await say(A, [letIn(B, 2, 'viewer')])
    expect(await w.recover(code, 's', 'k', 'n')).toBeNull()
  })
  it('closes the lost device’s connections and replaces the Light Beam key', async () => {
    const tag = async (s: string) => (JSON.parse(JSON.stringify(await w.sync(A, s, JSON.stringify({ v: 2, n: 1, rev: 0, ops: [], lanes: 0, beam: '' })))) as Reply).beam!.key
    const key = await tag(secret(A))
    listen(A)
    const closed = vi.spyOn(sockets[0]!, 'close')
    await w.makeRecovery(A, secret(A), code)
    await w.recover(code, 's', 'k', 'n')
    expect(closed).toHaveBeenCalled()
    expect(await tag('s')).not.toBe(key)
  })
  it('the code is not stored, only its fingerprint', async () => {
    await w.makeRecovery(A, secret(A), code)
    expect(JSON.stringify(db.prepare('SELECT * FROM recovery').all())).not.toContain(code)
  })
})
describe('deleting', () => {
  const publish = async () => {
    let s = 0
    const put = (entity: string, field: string, value: unknown) => ({ ...op(A, ++s), entity, field, value, base: null })
    await say(A, [put('app', 'name', 'N'), put('app', 'col-a', 'R'), put('r:1', 'alive', true), put('r:1', 'label', 'J'), put('r:1', 'a', 1), put('w:1', 'alive', true), put('w:1', 'title', 'T'), put('w:1', 'formula', 'sum(R)')])
    const id = '9'.repeat(32)
    let r = await w.publish(A, secret(A), { do: 'start', id, rev: 8 })
    for (const step of [1, 2, 3, 4]) r = await w.publish(A, secret(A), { do: 'step', id, step })
    return (r as { page: { id: string } }).page.id
  }
  it('takes everything away: log, devices, page, keys, for good', async () => {
    await join(B)
    await say(A, [{ ...letIn(B, 1), id: 'in' }])
    const got = listen(B)
    void got
    const closed = vi.spyOn(sockets[0]!, 'close')
    expect(await w.erase(A, secret(A))).toBe(true)
    expect(closed).toHaveBeenCalled()
    expect([await w.me('ws', A, secret(A)), await w.me('ws', B, secret(B)), await w.sync(A, secret(A), '{}'), await w.join(T, B, 'x')]).toEqual([null, null, null, false])
    expect(db.prepare('SELECT count(*) AS n FROM sqlite_master').get()).toEqual({ n: 0 })
    w = start_()
    expect(await w.me('ws', A, secret(A))).toBeNull()
  })
  it('takes the published page down, and nothing can put it up again', async () => {
    const page = await publish()
    expect(openPage(page).read()).not.toBeNull()
    expect(await w.erase(A, secret(A))).toBe(true)
    expect(openPage(page).read()).toBeNull()
    expect(await w.publish(A, secret(A), { do: 'start', id: '8'.repeat(32), rev: 8 })).toBeNull()
  })
  it('only an owner, with the right secret', async () => {
    await join(B)
    await say(A, [letIn(B, 1)])
    expect([await w.erase(B, secret(B)), await w.erase(A, 'wrong'), await w.erase('nobody', 'x')]).toEqual([false, false, false])
    expect((await say(A, [])).head).toBe(1)
  })
  it('if the page cannot be removed, nothing is deleted, and trying again works', async () => {
    const page = await publish()
    pageTrouble = 'down'
    await expect(w.erase(A, secret(A))).rejects.toThrow('page store is down')
    expect((await say(A, [])).head).toBe(8)
    pageTrouble = ''
    expect(await w.erase(A, secret(A))).toBe(true)
    expect(openPage(page).read()).toBeNull()
  })
  it('while publishing: the page does not come back afterwards', async () => {
    await publish()
    const id = '7'.repeat(32)
    await w.publish(A, secret(A), { do: 'start', id, rev: 8 })
    for (const step of [1, 2]) await w.publish(A, secret(A), { do: 'step', id, step })
    let open = () => {}
    slowGate = new Promise((r) => (open = r))
    const storing = w.publish(A, secret(A), { do: 'step', id, step: 3 })
    // Only once the page is really being written, or this would prove nothing.
    await vi.waitFor(() => expect(db.prepare('SELECT committed FROM actions WHERE id = ?').get(id)).toEqual({ committed: 1 }))
    const deleting = w.erase(A, secret(A))
    await new Promise((r) => setTimeout(r, 30))
    const late = w.publish(A, secret(A), { do: 'step', id, step: 4 })
    await Promise.resolve()
    open()
    slowGate = null
    await storing
    expect(await deleting).toBe(true)
    expect(await late).toBeNull()
    expect(Object.keys(pages).map((p) => openPage(p).read())).toEqual([null])
  })
})
describe('budgets', () => {
  it('only so many new workspaces a day, all together; tomorrow again', () => {
    let n = 0
    for (let k = 0; k < 2100; k++) if (w.admit()) n++
    expect(n).toBe(2000)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.advanceTimersByTime(86_400_000)
    expect(w.admit()).toBe(true)
    vi.useRealTimers()
  })
  it('a flooded workspace stops writing for the day, keeps answering, and goes on tomorrow', async () => {
    ;(w as unknown as { writes: { day: number; n: number } }).writes = { day: Math.floor(Date.now() / 86_400_000), n: 20_000 }
    expect(await say(A, [op(A, 1)])).toMatchObject({ refused: 'full', head: 0 })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.advanceTimersByTime(86_400_000)
    expect(await say(A, [op(A, 1)])).toMatchObject({ head: 1, lastSeq: 1 })
    vi.useRealTimers()
  })
  it('repeats of what is already stored cost nothing', async () => {
    await say(A, [op(A, 1)])
    const before = (w as unknown as { writes: { n: number } }).writes.n
    for (let k = 0; k < 20; k++) await say(A, [op(A, 1)])
    expect((w as unknown as { writes: { n: number } }).writes.n).toBe(before)
  })
  it('a moment beyond the budget is dropped, and publishing is refused without harm', async () => {
    await say(A, [op(A, 1)])
    ;(w as unknown as { writes: { day: number; n: number } }).writes = { day: Math.floor(Date.now() / 86_400_000), n: 20_000 }
    expect(await w.publish(A, secret(A), { do: 'start', id: '1'.repeat(32), rev: 1 })).toMatchObject({ action: null })
  })
})
describe('Light Beam deliveries', () => {
  const WS = 'f'.repeat(32)
  const keys: Record<string, CryptoKeyPair> = {}
  const C = 'c'.repeat(32)
  const b64 = (b: ArrayBuffer) => Buffer.from(b).toString('base64url')
  const register = async (device: string) => {
    keys[device] = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
    await w.setKey(device, secret(device), b64(await crypto.subtle.exportKey('raw', keys[device]!.publicKey)))
  }
  const sign = async (device: string, body: string) => b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys[device]!.privateKey, new TextEncoder().encode(`statesync beam ${body}`)))
  const bodyOf = (device: string, ops: unknown[], ws = WS) => JSON.stringify({ v: 1, ws, device, ops })
  const bring = async (courier: string, device: string, ops: unknown[], o: { by?: string; alter?: (s: string) => string; ws?: string } = {}) => {
    const body = bodyOf(device, ops, o.ws)
    const sig = await sign(o.by ?? device, body)
    return w.deliver(WS, courier, secret(courier), o.alter ? o.alter(body) : body, sig)
  }
  const names = async () => (await say(A, [])).entries.map((e) => (e.op.kind === 'set' ? e.op.value : e.op.kind))
  const tag = async (d: string, has = '') => JSON.parse(JSON.stringify(await w.sync(d, secret(d), JSON.stringify({ v: 2, n: 1, rev: 0, ops: [], lanes: 0, beam: has })))) as Reply
  beforeEach(async () => {
    await join(B)
    await say(A, [letIn(B, 1)])
    await register(A)
    await register(B)
  })
  const a = (seq: number, value: string) => op(A, seq, { value, base: null, id: `x${seq}` })

  it('the phone brings the laptop edits, then the laptop sends them itself: each is there once', async () => {
    const ops = [a(2, 'two'), a(3, 'three')]
    expect(await bring(B, A, ops)).toEqual({ done: true })
    expect(await bring(B, A, ops)).toEqual({ done: true })
    expect(await say(A, ops)).toMatchObject({ lastSeq: 3, head: 3 })
    expect(await names()).toEqual(['role', 'two', 'three'])
  })
  it('in the other order, and half and half, it is the same', async () => {
    await say(A, [a(2, 'two')])
    expect(await bring(B, A, [a(2, 'two'), a(3, 'three')])).toEqual({ done: true })
    expect(await say(A, [a(3, 'three'), a(4, 'four')])).toMatchObject({ lastSeq: 4 })
    expect(await names()).toEqual(['role', 'two', 'three', 'four'])
  })
  it('survives a restart of the server, and a failed save takes nothing', async () => {
    breakOn = 'INSERT INTO log'
    await expect(bring(B, A, [a(2, 'two')])).rejects.toThrow('disk failure')
    breakOn = ''
    expect(await names()).toEqual(['role'])
    await bring(B, A, [a(2, 'two')])
    w = start_()
    expect(await bring(B, A, [a(2, 'two')])).toEqual({ done: true })
    expect(await names()).toEqual(['role', 'two'])
  })
  it('a courier cannot change, invent or reuse anything', async () => {
    const no = { done: false }
    expect(await bring(B, A, [a(2, 'two')], { alter: (s) => s.replace('two', 'TWO') })).toMatchObject({ ...no, refused: 'signature' })
    expect(await bring(B, A, [a(2, 'two')], { by: B })).toMatchObject({ ...no, refused: 'signature' })
    expect(await bring(B, A, [a(2, 'two')], { ws: 'e'.repeat(32) })).toMatchObject({ ...no, refused: 'malformed' })
    expect(await bring(B, B, [a(2, 'two')])).toMatchObject({ ...no, refused: 'malformed' }) // signed by B, edits say A
    expect(await bring(B, A, [a(2, 'two'), a(4, 'four')])).toMatchObject({ ...no, refused: 'malformed' })
    expect(await bring(B, A, [a(5, 'five')])).toMatchObject({ ...no, refused: 'gap' })
    const body = bodyOf(A, [a(2, 'two')])
    const renewSig = b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys[A]!.privateKey, new TextEncoder().encode(`statesync renew ${body}`)))
    for (const sig of ['', 'A'.repeat(86), renewSig]) expect(await w.deliver(WS, B, secret(B), body, sig)).toMatchObject({ ...no, refused: 'signature' })
    for (const bad of ['', '{', 'null', '[]', '{}', bodyOf(A, 'x' as never), bodyOf('zz', []), 'x'.repeat(300_000)]) expect(await w.deliver(WS, B, secret(B), bad, await sign(A, bad))).toMatchObject(no)
    const huge = Array.from({ length: 80 }, (_, i) => a(i + 2, 'x'.repeat(4000)))
    expect(await bring(B, A, huge)).toMatchObject({ ...no, refused: 'malformed' }) // genuine, but larger than allowed
    expect(await names()).toEqual(['role'])
    expect(await w.deliver(WS, B, secret(A), body, await sign(A, body))).toBeNull()
  })
  it('edits have the rights of the device that made them, as they are now', async () => {
    const b = (seq: number) => op(B, seq, { value: 'by B', base: null, id: `y${seq}` })
    await say(A, [letIn(B, 2, 'viewer')])
    expect(await bring(A, B, [b(1)])).toEqual({ done: true })
    expect(await names()).toEqual(['role', 'role', 'by B'])
    expect((await say(A, [])).entries).toHaveLength(3)
    // Held for review, not applied: it did not become A's edit because A carried it.
    const s = new (await import('../../src/engine/state.ts')).State(A)
    for (const e of (await say(A, [])).entries) s.accept(e.op)
    expect([s.quarantine.size, s.field('app', 'name')]).toEqual([1, undefined])
    await bring(A, B, [b(1), { kind: 'role', id: 'up', device: B, seq: 2, seen: 0, member: B, role: 'owner' }])
    expect((await say(B, [])).me).toBe('viewer')
  })
  it('only devices of the same person carry, and only with access', async () => {
    await w.invite(A, secret(A), T, false)
    await w.join(T, C, secret(C))
    await say(A, [letIn(C, 2)])
    await register(C)
    expect(await bring(C, A, [a(3, 'x')])).toMatchObject({ done: false, refused: 'unknown device' })
    expect((await tag(C)).beam!.devices.map((d) => d.id)).toEqual([C])
    expect((await tag(C)).beam!.key).not.toBe((await tag(A)).beam!.key)
    await say(A, [letIn(B, 3, 'revoked')])
    expect(await bring(B, A, [a(4, 'x')])).toBe('forbidden')
    expect((await tag(B)).beam).toBeUndefined()
  })
  it('a device that was not let in, has no key, or is unknown: nothing is accepted', async () => {
    await w.invite(A, secret(A), T, true)
    await w.join(T, C, secret(C))
    expect(await bring(C, A, [a(2, 'x')])).toBe('forbidden')
    await register(C)
    expect(await bring(B, C, [op(C, 1)])).toMatchObject({ done: false, refused: 'unknown device' })
    keys['d'.repeat(32)] = keys[C]!
    expect(await bring(B, 'd'.repeat(32), [op('d'.repeat(32), 1)])).toMatchObject({ done: false, refused: 'unknown device' })
  })
  it('keys: the same for one person, sent only when they changed, replaced when a device loses access', async () => {
    const [ka, kb] = [(await tag(A)).beam!, (await tag(B)).beam!]
    expect(ka).toEqual(kb)
    expect(ka.devices.map((d) => d.id).sort()).toEqual([A, B])
    expect(Buffer.from(ka.key, 'base64url')).toHaveLength(32)
    expect((await tag(A, ka.tag)).beam).toBeUndefined()
    expect((await say(A, [])).beam).toBeUndefined() // an older app that does not ask
    w = start_()
    expect((await tag(A)).beam!.key).toBe(ka.key)
    await say(A, [letIn(B, 2, 'revoked')])
    const after = await tag(A, ka.tag)
    expect(after.beam!.key).not.toBe(ka.key)
    expect(after.beam!.devices.map((d) => d.id)).toEqual([A])
    await say(A, [letIn(B, 3, 'editor')])
    expect((await tag(B)).beam!.key).toBe(after.beam!.key)
  })
  it('a new signer, and lost access, are announced to connected devices', async () => {
    const got = listen(A)
    const old = (await tag(A)).tag
    await w.invite(A, secret(A), T, true)
    await w.join(T, C, secret(C))
    await say(A, [letIn(C, 2)])
    await register(C)
    expect(got.at(-1)!.tag).not.toBe(old)
  })
  it('a large delivery is announced, not pushed whole, and can be fetched', async () => {
    const got = listen(B)
    expect(await bring(B, A, Array.from({ length: 450 }, (_, i) => a(i + 2, String(i))))).toEqual({ done: true })
    expect(got.at(-1)).toMatchObject({ head: 451, entries: [] })
    expect(await say(A, [])).toMatchObject({ head: 451, lastSeq: 451 })
  })
  it('workspaces from before Light Beam get keys too', async () => {
    db.exec('DROP TABLE beams')
    w = start_()
    expect((await tag(A)).beam!.devices).toHaveLength(2)
  })
})
describe('device names', () => {
  it('are shown to members, can be changed only by the device itself', async () => {
    await w.invite(A, secret(A), T, true)
    await w.join(T, B, secret(B), '', 'Android phone')
    await say(A, [letIn(B, 1)])
    const ask = async () => (JSON.parse(JSON.stringify(await w.sync(A, secret(A), JSON.stringify({ v: 2, n: 1, rev: 0, ops: [], lanes: 0 })))) as Reply).people
    expect(await ask()).toContainEqual({ id: B, name: 'Android phone' })
    expect(await w.rename(B, secret(A), 'Hacked')).toBe(false)
    expect(await w.rename(B, secret(B), 'Pixel')).toBe(true)
    expect(await ask()).toContainEqual({ id: B, name: 'Pixel' })
  })
})
