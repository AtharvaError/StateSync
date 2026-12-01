// One workspace: orders every edit in one place. Memory is only a cache of the SQLite log.
import { DurableObject } from 'cloudflare:workers'
import { fromState, problems } from '../src/engine/dashboard.ts'
import type { Op } from '../src/engine/op.ts'
import { State } from '../src/engine/state.ts'
import { parseMoment, type Lane } from '../src/sync/moment.ts'
import { MAX_BODY, parseBody, publicKey, SIGN, signable, type BeamKeys } from '../src/sync/parcel.ts'
import { ASKING_MS, INVITE_MS, MAX_MESSAGE, MAX_REPLY_ENTRIES, parseRequest, STEPS, type Action, type Asking, type Delivered, type Me, type PublishCommand, type Publishing, type Refusal, type Reply, type Request as Ask } from '../src/sync/protocol.ts'
import type { Env } from './index.ts'

const MAX_DEVICES = 20
const MAX_SOCKETS = 8 // per device
const MAX_PUBLISHES = 5_000
const MAX_NEW_PER_DAY = 2_000 // workspaces, by everybody together
const MAX_WRITES_PER_DAY = 20_000 // keeps one workspace from using up everybody's free quota
const MAX_OPS_PER_WORKSPACE = 50_000
const BURST = 60
const PER_SECOND = 15
const MAX_LANE = 40 * 1024
const ONLINE_MS = 20_000 // a device without a socket counts as online this long after its last request

const sha = async (text: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, '0')).join('')
const unb64 = (s: string) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
const CHALLENGE_MS = 60_000
const canRead = (role: string | undefined) => role === 'owner' || role === 'editor' || role === 'viewer'

export class Workspace extends DurableObject<Env> {
  private sql = this.ctx.storage.sql
  private state: State | null = null // null: this workspace does not exist
  private log: Op[] = []
  private buckets = new Map<string, { left: number; at: number }>()
  private heard = new Map<string, number>()
  private challenges = new Map<string, { nonce: string; until: number }>() // one per device, used once
  private lastLane = 0
  private writes = { day: 0, n: 0 }
  private line: Promise<unknown> = Promise.resolve()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    // Keep-alive pings are answered without waking this object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    this.load()
  }

  /** Rebuilds memory from disk. Also the recovery step when a write fails. */
  private load() {
    this.state = null
    this.log = []
    const tables = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'log'").one()
    if (tables.n === 0) return
    this.upgrade()
    const state = new State(this.sql.exec<{ owner: string }>('SELECT owner FROM workspace').one().owner)
    for (const row of this.sql.exec<{ ops: string }>('SELECT ops FROM log ORDER BY first'))
      for (const op of JSON.parse(row.ops) as Op[]) {
        if (!state.accept(op).logged) throw new Error('stored log is damaged')
        this.log.push(op)
      }
    this.state = state
  }

  /** Workspaces made before lanes existed. Their devices all came from one person's invites, so they stay together. */
  private upgrade() {
    const has = (t: string) => this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?", t).one().n > 0
    if (!has('lanes'))
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("ALTER TABLE devices ADD COLUMN person TEXT NOT NULL DEFAULT ''")
        this.sql.exec("ALTER TABLE invites ADD COLUMN person TEXT NOT NULL DEFAULT ''")
        this.sql.exec('CREATE TABLE lanes (device TEXT PRIMARY KEY, at INTEGER NOT NULL, moment TEXT NOT NULL)')
      })
    if (!has('actions'))
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('CREATE TABLE actions (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, device TEXT NOT NULL, rev INTEGER NOT NULL, done INTEGER NOT NULL, status TEXT NOT NULL, error TEXT NOT NULL, at INTEGER NOT NULL, committed INTEGER NOT NULL, snapshot TEXT NOT NULL)')
        this.sql.exec('CREATE TABLE page (one INTEGER PRIMARY KEY, id TEXT NOT NULL, version INTEGER NOT NULL, rev INTEGER NOT NULL, live INTEGER NOT NULL)')
      })
    if (!has('beams')) this.sql.exec('CREATE TABLE beams (person TEXT PRIMARY KEY, id TEXT NOT NULL, key TEXT NOT NULL)')
    const columns = this.sql.exec<{ name: string }>('PRAGMA table_info(devices)').toArray().map((c) => c.name)
    if (!columns.includes('joined')) this.sql.exec('ALTER TABLE devices ADD COLUMN joined INTEGER NOT NULL DEFAULT 0')
    this.sql.exec('CREATE TABLE IF NOT EXISTS recovery (hash TEXT PRIMARY KEY, device TEXT NOT NULL)')
    if (!this.sql.exec<{ name: string }>('PRAGMA table_info(recovery)').toArray().some((c) => c.name === 'claim')) {
      this.sql.exec("ALTER TABLE recovery ADD COLUMN claim TEXT NOT NULL DEFAULT ''")
      this.sql.exec('ALTER TABLE recovery ADD COLUMN used INTEGER NOT NULL DEFAULT 0')
    }
    if (!columns.includes('name')) this.sql.exec("ALTER TABLE devices ADD COLUMN name TEXT NOT NULL DEFAULT ''")
    if (!columns.includes('key')) this.sql.exec("ALTER TABLE devices ADD COLUMN key TEXT NOT NULL DEFAULT ''")
    this.lastLane = this.sql.exec<{ at: number }>('SELECT coalesce(max(at), 0) AS at FROM lanes').one().at
  }

  // --- identity -------------------------------------------------------------

  /** Asked of one object that has no data of its own: may another workspace be made today? Existing ones are never affected. */
  admit(): boolean {
    const day = Math.floor(Date.now() / 86_400_000)
    if (this.writes.day !== day) this.writes = { day, n: 0 }
    return ++this.writes.n <= MAX_NEW_PER_DAY
  }

  /** Deletes everything, the published page first. Cannot be undone, and only an owner can. */
  async erase(device: string, secret: string): Promise<boolean> {
    if (!(await this.knows(device, secret)) || this.state!.roles.get(device) !== 'owner' || this.tooFast(device)) return false
    // In line with publishing, or a publish half way through could put the page up again afterwards.
    const turn = this.line.then(async () => {
      if (!this.state) return
      const page = this.sql.exec<{ id: string }>('SELECT id FROM page').toArray()[0]?.id
      if (page) await this.page(page).erase()
      await this.ctx.storage.deleteAll()
      this.state = null
      this.log = []
      for (const ws of this.ctx.getWebSockets()) ws.close(4004, 'deleted')
    })
    this.line = turn.catch(() => {})
    await turn
    return true
  }

  async create(device: string, secret: string, key = '', name = ''): Promise<void> {
    if (this.state) throw new Error('already exists')
    const hash = await sha(secret)
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('CREATE TABLE workspace (owner TEXT NOT NULL)')
      this.sql.exec('CREATE TABLE devices (id TEXT PRIMARY KEY, hash TEXT NOT NULL, person TEXT NOT NULL, key TEXT NOT NULL)')
      this.sql.exec('CREATE TABLE invites (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, person TEXT NOT NULL)')
      this.sql.exec('CREATE TABLE lanes (device TEXT PRIMARY KEY, at INTEGER NOT NULL, moment TEXT NOT NULL)')
      // One row per message rather than per edit: row writes are the tightest free limit.
      this.sql.exec('CREATE TABLE log (first INTEGER PRIMARY KEY, ops TEXT NOT NULL)')
      this.sql.exec('INSERT INTO workspace VALUES (?)', device)
      this.sql.exec('INSERT INTO devices (id, hash, person, key) VALUES (?, ?, ?, ?)', device, hash, device, key)
    })
    this.load()
    this.setName(device, name)
  }

  private async knows(device: string, secret: string): Promise<boolean> {
    if (!this.state) return false
    const row = this.sql.exec<{ hash: string }>('SELECT hash FROM devices WHERE id = ?', device).toArray()[0]
    return row !== undefined && row.hash === (await sha(secret))
  }

  async me(ws: string, device: string, secret: string): Promise<Me | null> {
    if (!(await this.knows(device, secret))) return null
    const owner = this.sql.exec<{ owner: string }>('SELECT owner FROM workspace').one().owner
    return { ws, device, owner, lastSeq: this.state!.lastSeq.get(device) ?? 0 }
  }

  /** A one-use ticket. Only owners can make one. `own`: for another device of the same person, who then shares moments. */
  async invite(device: string, secret: string, token: string, own: boolean): Promise<boolean> {
    if (!(await this.knows(device, secret)) || this.state!.roles.get(device) !== 'owner' || this.tooFast(device)) return false
    const hash = await sha(token)
    this.sql.exec('DELETE FROM invites') // only the newest code on screen works
    this.sql.exec('INSERT INTO invites VALUES (?, ?, ?)', hash, Date.now() + INVITE_MS, own ? this.person(device) : `p-${hash.slice(0, 32)}`)
    return true
  }

  /** Uses up a ticket. The new device can talk, but sees nothing until an owner's device gives it a role. */
  async join(token: string, device: string, secret: string, key = '', name = ''): Promise<boolean> {
    if (!this.state) return false
    const [ticket, hash] = await Promise.all([sha(token), sha(secret)])
    const used = this.sql.exec<{ expires: number; person: string }>('DELETE FROM invites WHERE hash = ? RETURNING expires, person', ticket).toArray()[0]
    if (!used || used.expires < Date.now()) return false
    this.forgetAsking()
    // Devices that lost access do not take up a place, but there cannot be endlessly many of them either.
    const all = this.sql.exec<{ id: string }>('SELECT id FROM devices').toArray()
    if (all.length >= MAX_DEVICES * 10 || all.filter((d) => this.state!.roles.get(d.id) !== 'revoked').length >= MAX_DEVICES) return false
    this.sql.exec('INSERT INTO devices (id, hash, person, key, joined) VALUES (?, ?, ?, ?, ?)', device, hash, used.person, key, Date.now())
    this.setName(device, name)
    this.broadcast([])
    return true
  }

  /** Requests nobody answered. Forgotten, so that nobody lets one in by accident much later. */
  private forgetAsking() {
    for (const d of this.sql.exec<{ id: string }>('SELECT id FROM devices WHERE joined > 0 AND joined < ?', Date.now() - ASKING_MS).toArray())
      if (!this.state!.roles.has(d.id)) {
        this.sql.exec('DELETE FROM devices WHERE id = ?', d.id)
        // It may still be connected. Without this it would wait for ever, and nothing here could look it up.
        for (const ws of this.ctx.getWebSockets()) if ((ws.deserializeAttachment() as { device: string }).device === d.id) ws.close(4005, 'not let in')
      }
  }
  private asking(device: string): Asking[] {
    this.forgetAsking()
    const person = this.person(device)
    return this.sql
      .exec<{ id: string; name: string; key: string; person: string }>('SELECT id, name, key, person FROM devices').toArray()
      .filter((d) => !this.state!.roles.has(d.id))
      .map((d) => ({ id: d.id, name: d.name, key: d.key, own: d.person === person }))
  }

  /** A way back in when every device is gone. Only the newest code works, and only once. */
  async makeRecovery(device: string, secret: string, code: string): Promise<boolean> {
    if (!(await this.knows(device, secret)) || this.state!.roles.get(device) !== 'owner' || this.tooFast(device)) return false
    const hash = await sha(code)
    this.sql.exec('DELETE FROM recovery WHERE device = ?', device)
    this.sql.exec('INSERT INTO recovery (hash, device) VALUES (?, ?)', hash, device)
    return true
  }
  /** Whoever has the code takes the place of the device that made it. That device is signed out at once. */
  async recover(code: string, secret: string, key: string, name: string, claim = ''): Promise<string | null> {
    if (!this.state) return null
    const [hash, fresh, mine] = await Promise.all([sha(code), sha(secret), claim ? sha(claim) : ''])
    const row = this.sql.exec<{ device: string; claim: string; used: number }>('SELECT device, claim, used FROM recovery WHERE hash = ?', hash).toArray()[0]
    if (!row || this.state.roles.get(row.device) !== 'owner') return null
    // Used already. Only the very browser that used it may ask again, shortly afterwards: its answer may have been lost.
    if (row.used && (!mine || row.claim !== mine || Date.now() - row.used > ASKING_MS)) return null
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('UPDATE recovery SET claim = ?, used = ? WHERE hash = ?', mine, row.used || Date.now(), hash)
      this.sql.exec('UPDATE devices SET hash = ?, key = ?, name = ? WHERE id = ?', fresh, key, name, row.device)
      // Whoever holds the old device must not be able to open this person's Light Beams.
      this.sql.exec('DELETE FROM beams WHERE person = ?', this.person(row.device))
    })
    for (const ws of this.ctx.getWebSockets()) if ((ws.deserializeAttachment() as { device: string }).device === row.device) ws.close(4001, 'replaced')
    return row.device
  }

  /** Gives a device its key, once. A key that is already there can never be replaced this way. */
  async setKey(device: string, secret: string, key: string): Promise<boolean> {
    if (!(await this.knows(device, secret)) || this.tooFast(device)) return false
    if (this.sql.exec<{ key: string }>('SELECT key FROM devices WHERE id = ?', device).one().key) return false
    this.sql.exec('UPDATE devices SET key = ? WHERE id = ?', key, device)
    this.broadcast([]) // the person's other devices can now check this one's signatures
    return true
  }

  private setName(device: string, name: string) {
    this.sql.exec('UPDATE devices SET name = ? WHERE id = ?', name, device)
  }
  async rename(device: string, secret: string, name: string): Promise<boolean> {
    if (!(await this.knows(device, secret)) || this.tooFast(device)) return false
    this.setName(device, name)
    return true
  }

  // --- publishing -----------------------------------------------------------

  private action(id?: string): (Action & { n: number; snapshot: string }) | null {
    type Row = { n: number; id: string; device: string; rev: number; done: number; status: Action['status']; error: string; at: number; committed: number; snapshot: string }
    const rows = id === undefined ? this.sql.exec<Row>('SELECT * FROM actions ORDER BY n DESC LIMIT 1').toArray() : this.sql.exec<Row>('SELECT * FROM actions WHERE id = ?', id).toArray()
    const r = rows[0]
    return r ? { n: r.n, id: r.id, by: r.device, rev: r.rev, done: r.done, status: r.status, error: r.error, age: Math.max(0, Date.now() - r.at), committed: r.committed === 1, snapshot: r.snapshot } : null
  }

  private publishing(): Publishing {
    const a = this.action()
    const p = this.sql.exec<{ id: string; version: number; rev: number; live: number }>('SELECT id, version, rev, live FROM page').toArray()[0]
    return {
      // Newer publish, then further step, then taken down. Nothing in the ledger ever moves the other way.
      order: (a?.n ?? 0) * 20 + (a?.status === 'running' ? a.done : 9) * 2 + (p?.live ? 0 : 1),
      action: a && { id: a.id, by: a.by, rev: a.rev, done: a.done, status: a.status, error: a.error, age: a.age, committed: a.committed },
      page: p && p.version > 0 ? { id: p.id, version: p.version, rev: p.rev, live: p.live === 1 } : null,
    }
  }

  /** The workspace exactly as it was at a revision, whatever happened since. */
  private stateAt(rev: number): State {
    const s = new State(this.sql.exec<{ owner: string }>('SELECT owner FROM workspace').one().owner)
    for (let i = 0; i < rev; i++) s.accept(this.log[i]!)
    return s
  }

  /** Publishing, one command at a time. Every command can be repeated without harm. */
  async publish(device: string, secret: string, c: PublishCommand): Promise<Publishing | 'forbidden' | 'slow' | null> {
    if (!(await this.knows(device, secret))) return null
    if (this.tooFast(device)) return 'slow'
    // Strictly one after another. Talking to the page takes time, and a removal slipping in between would leave
    // the ledger and the page saying different things.
    const turn = this.line.then(() => (this.state ? this.command(device, c) : null))
    this.line = turn.catch(() => {})
    return turn
  }

  private async command(device: string, c: PublishCommand): Promise<Publishing | 'forbidden'> {
    const role = () => this.state!.roles.get(device)
    if (c.do === 'unpublish') {
      if (role() !== 'owner') return 'forbidden'
      const p = this.sql.exec<{ id: string }>('SELECT id FROM page').toArray()[0]
      // Not while a publish is past its point of no return: it would put the page up again right afterwards.
      const a = this.action()
      if (p && !(a?.status === 'running' && a.committed)) {
        await this.page(p.id).remove()
        this.sql.exec('UPDATE page SET live = 0')
        this.tellEveryone()
      }
      return this.publishing()
    }
    if (role() !== 'owner' && role() !== 'editor') return 'forbidden'

    if (c.do === 'start') {
      // Pressed twice, or a lost answer asked for again: there is only ever one publish at a time.
      if (this.action(c.id) || this.action()?.status === 'running') return this.publishing()
      if (c.rev > this.log.length) return this.publishing()
      if ((this.action()?.n ?? 0) >= MAX_PUBLISHES || !this.mayWrite()) return this.publishing()
      this.sql.exec('INSERT INTO actions (id, device, rev, done, status, error, at, committed, snapshot) VALUES (?, ?, ?, 0, ?, ?, ?, 0, ?)', c.id, device, c.rev, 'running', '', Date.now(), '')
    } else if (c.do === 'cancel') {
      this.sql.exec("UPDATE actions SET status = 'cancelled', at = ? WHERE id = ? AND status = 'running' AND committed = 0", Date.now(), c.id)
    } else await this.step(c.id, c.step)
    this.tellEveryone()
    return this.publishing()
  }

  /** Runs exactly the next step. A step that is already done, or not due yet, changes nothing. */
  private async step(id: string, step: number) {
    const a = this.action(id)
    if (!a || a.status !== 'running' || step !== a.done + 1) return
    const finish = () => this.sql.exec("UPDATE actions SET done = ?, at = ? WHERE id = ? AND done = ? AND status = 'running'", step, Date.now(), id, step - 1)
    switch (STEPS[step - 1]) {
      case 'check': {
        const s = this.stateAt(a.rev)
        const found = problems(fromState(s), s.conflicts.size, s.quarantine.size)
        if (found.length) this.sql.exec("UPDATE actions SET status = 'failed', error = ?, at = ? WHERE id = ? AND status = 'running'", found[0]!.text, Date.now(), id)
        else finish()
        return
      }
      case 'freeze': {
        this.sql.exec('UPDATE actions SET snapshot = ? WHERE id = ?', JSON.stringify(fromState(this.stateAt(a.rev))), id)
        finish()
        return
      }
      case 'store': {
        let page = this.sql.exec<{ id: string }>('SELECT id FROM page').toArray()[0]?.id
        if (!page) {
          page = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
          this.sql.exec('INSERT INTO page VALUES (1, ?, 0, 0, 0)', page)
        }
        // The point of no return, on disk before anything leaves this object. From here it can only go forward.
        this.sql.exec("UPDATE actions SET committed = 1 WHERE id = ? AND status = 'running'", id)
        const version = await this.page(page).put(id, a.rev, a.snapshot)
        this.ctx.storage.transactionSync(() => {
          finish()
          this.sql.exec('UPDATE page SET version = ?, rev = ?, live = 1', version, a.rev)
        })
        return
      }
      case 'announce':
        this.sql.exec("UPDATE actions SET done = ?, status = 'done', snapshot = '', at = ? WHERE id = ? AND done = ? AND status = 'running'", step, Date.now(), id, step - 1)
    }
  }

  private page(id: string) {
    return this.env.PAGE.get(this.env.PAGE.idFromName(id))
  }

  private tellEveryone() {
    this.broadcast([])
  }

  /** Something unpredictable to sign. Answers the same way for unknown devices, so it reveals nothing. */
  async challenge(device: string): Promise<string> {
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
    if (this.state && this.sql.exec('SELECT 1 FROM devices WHERE id = ?', device).toArray().length) this.challenges.set(device, { nonce, until: Date.now() + CHALLENGE_MS })
    return nonce
  }

  /** The device lost its cookie. If it can sign the challenge, it gets a new secret and the old one stops working. */
  async renew(ws: string, device: string, sig: string, secret: string): Promise<boolean> {
    const c = this.challenges.get(device)
    this.challenges.delete(device) // one attempt per challenge, right or wrong
    if (!this.state || !c || c.until < Date.now()) return false
    const row = this.sql.exec<{ key: string }>('SELECT key FROM devices WHERE id = ?', device).toArray()[0]
    if (!row?.key) return false
    try {
      const key = await publicKey(row.key)
      if (!(await crypto.subtle.verify(SIGN, key, unb64(sig), new TextEncoder().encode(`statesync renew ${ws} ${device} ${c.nonce}`)))) return false
    } catch {
      return false
    }
    this.sql.exec('UPDATE devices SET hash = ? WHERE id = ?', await sha(secret), device)
    return true
  }

  private person(device: string): string {
    return this.sql.exec<{ person: string }>('SELECT person FROM devices WHERE id = ?', device).one().person
  }

  // --- Light Beam -----------------------------------------------------------

  /** A key only this person's devices get. Made when first needed, replaced when one of them loses access. */
  private beamKey(person: string): { id: string; key: string } {
    const row = () => this.sql.exec<{ id: string; key: string }>('SELECT id, key FROM beams WHERE person = ?', person).toArray()[0]
    const old = row()
    if (old) return old
    const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))
    const id = Array.from(random(8), (b) => b.toString(16).padStart(2, '0')).join('')
    this.sql.exec('INSERT INTO beams VALUES (?, ?, ?)', person, id, btoa(String.fromCharCode(...random(32))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', ''))
    return row()!
  }
  /** This person's devices that can sign. */
  private signers(person: string) {
    return this.sql.exec<{ id: string; key: string }>("SELECT id, key FROM devices WHERE person = ? AND key != ''", person).toArray().filter((d) => canRead(this.state!.roles.get(d.id)))
  }
  private beamKeys(device: string): BeamKeys {
    const person = this.person(device)
    const { id, key } = this.beamKey(person)
    const devices = this.signers(person).map((d) => ({ id: d.id, key: d.key }))
    // Losing a device changes the id, gaining one changes the count.
    return { tag: `${id}.${devices.length}`, id, key, devices }
  }

  /**
   * Someone's phone brings edits that were made and signed on another of their devices. Who carries them does not matter
   * for what they may do: they count as made by the device that signed them, with its rights as they are now.
   */
  async deliver(ws: string, courier: string, secret: string, body: string, sig: string): Promise<Delivered | 'forbidden' | 'slow' | null> {
    if (!(await this.knows(courier, secret))) return null
    if (this.tooFast(courier)) return 'slow'
    if (!canRead(this.state!.roles.get(courier))) return 'forbidden'
    const refuse = (refused: string): Delivered => ({ done: false, refused })
    const b = body.length <= MAX_BODY ? parseBody(body) : null
    if (!b || b.ws !== ws) return refuse('malformed')
    const row = this.sql.exec<{ key: string; person: string }>('SELECT key, person FROM devices WHERE id = ?', b.device).toArray()[0]
    if (!row?.key || row.person !== this.person(courier) || !this.state!.roles.has(b.device)) return refuse('unknown device')
    let genuine = false
    try {
      genuine = await crypto.subtle.verify(SIGN, await publicKey(row.key), unb64(sig), signable(body))
    } catch {
      // not a key or not a signature
    }
    if (!genuine) return refuse('signature')
    const refused = this.apply(b.device, b.ops)
    return refused ? refuse(refused) : { done: true }
  }

  // --- moments --------------------------------------------------------------

  /** Keeps a device's own moment. Returns false when there was nothing new. */
  private keepMoment(device: string, raw: unknown): boolean {
    if (!canRead(this.state!.roles.get(device))) return false
    const moment = parseMoment(raw)
    if (!moment) return false
    const text = JSON.stringify(moment)
    if (text.length > MAX_LANE || !this.mayWrite()) return false
    // Strictly increasing, whatever the clock does, so "newer" always means later.
    this.lastLane = Math.max(Date.now(), this.lastLane + 1)
    this.sql.exec('INSERT INTO lanes VALUES (?, ?, ?) ON CONFLICT (device) DO UPDATE SET at = excluded.at, moment = excluded.moment', device, this.lastLane, text)
    return true
  }

  /** Moments of the same person's devices. A person without reading rights gets none, and revoked devices lend none. */
  private lanes(device: string): Lane[] {
    const now = Date.now()
    const live = new Set(this.ctx.getWebSockets().map((ws) => (ws.deserializeAttachment() as { device: string }).device))
    return this.sql
      .exec<{ device: string; at: number; moment: string }>('SELECT l.device, l.at, l.moment FROM lanes l JOIN devices d ON d.id = l.device WHERE d.person = ? ORDER BY l.at DESC', this.person(device))
      .toArray()
      .filter((l) => canRead(this.state!.roles.get(l.device)))
      .map((l) => ({ device: l.device, at: l.at, age: Math.max(0, now - l.at), online: live.has(l.device) || now - (this.heard.get(l.device) ?? 0) < ONLINE_MS, moment: JSON.parse(l.moment) as Lane['moment'] }))
  }

  private withLanes(device: string, r: Reply, seen: number | undefined, tag: string | undefined): Reply {
    if (seen === undefined || !canRead(r.me)) return r
    const beam = tag === undefined || tag === r.tag ? undefined : this.beamKeys(device)
    const lanes = this.lanes(device)
    const newestLane = lanes[0]?.at ?? 0
    const mine = this.sql.exec<{ id: string }>('SELECT id FROM devices WHERE person = ?', this.person(device)).toArray().map((d) => d.id)
    const people = this.sql.exec<{ id: string; name: string }>('SELECT id, name FROM devices').toArray().map((d) => ({ id: d.id, name: d.name }))
    return { ...r, mine, people, newestLane, ...(beam ? { beam } : {}), ...(newestLane > seen ? { lanes } : {}) }
  }

  /** Tells this person's other devices that something moved. They ask for it if they want it. */
  private nudge(device: string, except?: WebSocket) {
    const person = this.person(device)
    for (const ws of this.ctx.getWebSockets()) {
      const other = (ws.deserializeAttachment() as { device: string }).device
      if (ws === except || !other || this.sql.exec('SELECT 1 FROM devices WHERE id = ? AND person = ?', other, person).toArray().length === 0) continue
      const r = this.reply(other, this.log.length)
      if (!canRead(r.me)) continue
      try {
        ws.send(JSON.stringify({ ...r, newestLane: this.lastLane }))
      } catch {
        // closing
      }
    }
  }

  // --- sync -----------------------------------------------------------------

  private reply(device: string, rev: number, extra: Partial<Reply> = {}): Reply {
    const state = this.state!
    const role = state.roles.get(device) ?? 'waiting'
    const lastSeq = state.lastSeq.get(device) ?? 0
    if (!canRead(role)) return { me: role, head: 0, entries: [], lastSeq, ...extra }
    const entries = []
    for (let i = rev, size = 0; i < this.log.length && entries.length < MAX_REPLY_ENTRIES; i++) {
      size += JSON.stringify(this.log[i]).length
      if (size > 4 * MAX_MESSAGE && entries.length) break
      entries.push({ rev: i + 1, op: this.log[i]! })
    }
    return { me: role, head: this.log.length, entries, lastSeq, publishing: this.publishing(), tag: this.beamKeys(device).tag, ...(role === 'owner' ? { asking: this.asking(device) } : {}), ...extra }
  }

  private exchange(device: string, ask: Ask, via?: WebSocket): Reply {
    const state = this.state!
    const n = ask.n
    if (this.tooFast(device)) return { ...this.reply(device, this.log.length), n, refused: 'slow' }
    this.heard.set(device, Date.now())
    if (ask.rev > this.log.length && canRead(state.roles.get(device))) return { ...this.reply(device, this.log.length), n, refused: 'ahead' }

    const refused = state.roles.has(device) ? this.apply(device, ask.ops, via) : undefined
    if (ask.moment !== undefined && this.keepMoment(device, ask.moment)) this.nudge(device, via)
    return this.withLanes(device, { ...this.reply(device, ask.rev), n, ...(refused ? { refused } : {}) }, ask.lanes, ask.beam)
  }

  /** Adds one device's edits to the log, saves them, and tells everyone. Edits already there are skipped. */
  private apply(device: string, ops: Op[], via?: WebSocket): Refusal | undefined {
    const state = this.state!
    const fresh: Op[] = []
    let refused: Refusal | undefined
    for (const op of ops) {
      if (op?.device !== device) refused = 'not-yours'
      else if (this.log.length + fresh.length >= MAX_OPS_PER_WORKSPACE || (!fresh.length && !this.state!.ops.has(op?.id) && !this.mayWrite())) refused = 'full'
      else {
        const r = state.accept(op)
        if (r.logged) fresh.push(op)
        else if (r.status === 'malformed' || r.status === 'gap' || r.status === 'fork') refused = r.status
      }
      if (refused) break
    }
    if (fresh.length) {
      const first = this.log.length + 1
      try {
        this.sql.exec('INSERT INTO log VALUES (?, ?)', first, JSON.stringify(fresh))
      } catch (e) {
        this.load() // memory ran ahead of disk: go back to what is really stored
        throw e
      }
      this.log.push(...fresh)
      // A device that lost access knows its person's key, so they get a new one.
      for (const op of fresh)
        if (op.kind === 'role' && op.role === 'revoked') this.sql.exec('DELETE FROM beams WHERE person = (SELECT person FROM devices WHERE id = ?)', op.member)
      // A large delivery is fetched in pages instead of being pushed whole.
      this.broadcast(fresh.length > MAX_REPLY_ENTRIES ? [] : fresh.map((op, i) => ({ rev: first + i, op })), via)
      if (fresh.some((op) => op.kind === 'role')) this.hangUpOnRevoked(via)
    }
    return refused
  }

  private broadcast(entries: Reply['entries'], except?: WebSocket) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue
      const { device } = ws.deserializeAttachment() as { device: string }
      const r = this.reply(device, this.log.length)
      try {
        ws.send(JSON.stringify(canRead(r.me) ? { ...r, entries } : r))
      } catch {
        // closing; it will ask again when it reconnects
      }
    }
  }

  private hangUpOnRevoked(except?: WebSocket) {
    for (const ws of this.ctx.getWebSockets()) {
      const { device } = ws.deserializeAttachment() as { device: string }
      if (ws !== except && this.state!.roles.get(device) === 'revoked') ws.close(4003, 'revoked')
    }
  }

  /** A daily budget, in memory: a workspace that is being flooded does not go to sleep. */
  private mayWrite(): boolean {
    const day = Math.floor(Date.now() / 86_400_000)
    if (this.writes.day !== day) this.writes = { day, n: 0 }
    return ++this.writes.n <= MAX_WRITES_PER_DAY
  }

  /** Token bucket per device. Forgotten when the object sleeps, which only happens when it is idle. */
  private tooFast(device: string): boolean {
    const now = Date.now()
    const b = this.buckets.get(device) ?? { left: BURST, at: now }
    b.left = Math.min(BURST, b.left + (Math.max(0, now - b.at) / 1000) * PER_SECOND) // the clock can step back
    b.at = now
    this.buckets.set(device, b)
    if (b.left < 1) return true
    b.left--
    return false
  }

  private answer(device: string, text: string, via?: WebSocket): Reply {
    const ask = parseRequest(text)
    if (typeof ask === 'string') return { ...this.reply(device, this.log.length), refused: ask }
    return this.exchange(device, ask, via)
  }

  /** Plain HTTP path. `null` means this device is not known here. */
  async sync(device: string, secret: string, text: string): Promise<Reply | null> {
    return (await this.knows(device, secret)) ? this.answer(device, text) : null
  }

  // --- sockets --------------------------------------------------------------

  async fetch(request: Request): Promise<Response> {
    // Preflight: proves that storage and sockets work, and touches no data.
    const url = new URL(request.url)
    const upgrade = request.headers.get('Upgrade') === 'websocket'
    if (url.pathname === '/api/health') return Response.json({ storage: this.sql.exec<{ ok: number }>('SELECT 1 AS ok').one().ok === 1 })
    let device = ''
    if (url.pathname === '/api/live') {
      device = request.headers.get('x-device') ?? ''
      if (!(await this.knows(device, request.headers.get('x-secret') ?? ''))) return new Response('signed out', { status: 401 })
    }
    // Tabs of one device share one socket, so a handful is plenty. The unnamed ones are connection checks.
    type Tag = { device: string; at?: number }
    const open = this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN && (ws.deserializeAttachment() as Tag).device === device)
    if (upgrade && !device && open.length >= 200) return new Response('too many', { status: 429 })
    // The newest is the one in use. Phones that change networks leave dead ones behind.
    const age = (ws: WebSocket) => (ws.deserializeAttachment() as Tag).at ?? 0
    if (upgrade && device) for (const ws of open.sort((a, b) => age(a) - age(b)).slice(0, Math.max(0, open.length - MAX_SOCKETS + 1))) ws.close(4008, 'replaced by a newer one')
    if (!upgrade) return new Response('expected websocket', { status: 426 })
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment({ device, at: Date.now() })
    return new Response(null, { status: 101, webSocket: client })
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string') return ws.close(1003, 'text only')
    if (message.length > MAX_MESSAGE) return ws.close(1009, 'message too large')
    const { device } = ws.deserializeAttachment() as { device: string }
    if (!device || !this.state) return // a preflight socket
    ws.send(JSON.stringify(this.answer(device, message, ws)))
  }

  webSocketClose(ws: WebSocket, code: number) {
    if (ws.readyState === WebSocket.CLOSED) return // we hung up first, so there is nothing to answer
    ws.close(code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code) ? code : 1000)
  }
}
