// One device, any number of tabs. One tab leads: it numbers edits, saves them and talks to the server.
// The others show the same data and hand their edits to the leader.
import type { Role, Value } from '../engine/op.ts'
import { Replica, type Draft, type Entry, type Look, type Saved } from '../engine/replica.ts'
import { Fenced, Store, type Carried } from '../engine/store.ts'
import { deviceName } from './device.ts'
import { api, ensureKey, keepKeyring, keyring, rename, renew, setWorkspace, signingKey } from './identity.ts'
import { Link, type LinkState } from './link.ts'
import { parseMoment, type Lane, type Moment } from './moment.ts'
import { open, seal, type Opened, type Sealed } from './parcel.ts'
import { batch, type Asking, type Delivered, type Me, type Publishing, type Refusal, type Reply } from './protocol.ts'

export type Status = {
  link: LinkState
  access: Role | 'waiting' | 'unknown'
  trouble: Refusal | 'diverged' | null
  behind?: boolean // the server has more than this device, and it is being fetched
}

type Message =
  | { t: 'draft'; d: Draft }
  | { t: 'saved'; id: string }
  | { t: 'failed'; id: string; why: string }
  | { t: 'op'; op: Replica['pending'][number] }
  | { t: 'entries'; entries: Entry[] }
  | { t: 'status'; status: Status }
  | { t: 'hello' }
  | { t: 'parcel'; p: Carried }
  | { t: 'carrying'; sig: string; why?: string }
  | { t: 'snapshot'; saved: Saved; status: Status }
  | { t: 'moment'; m: Moment }
  | { t: 'lanes'; lanes: Lane[]; mine: string[] }
  | { t: 'world'; publishing: Publishing | null; at: number; people: { id: string; name: string }[]; asking: Asking[] }

export const FULL = 'the storage of this device is full'
const LEADER_MS = 2_500 // a leader that has not answered by now is asleep or gone

export class Session {
  readonly me: Me
  readonly tab = crypto.randomUUID()
  replica: Replica | null = null
  status: Status = { link: 'connecting', access: 'unknown', trouble: null }
  leading = false
  fault = ''
  version = 0
  /** Moments of this person's devices, newest first. Null until the server has been heard. */
  lanes: Lane[] | null = null
  mine: string[] = []
  /** The server's publish ledger. Null until it has been heard; never guessed. */
  publishing: Publishing | null = null
  publishingAt = 0
  people: { id: string; name: string }[] = []
  /** Devices waiting to be let in. Nothing lets them in by itself: a person compares the number first. */
  asking: Asking[] = []

  private moment: Moment | null = null // this device's newest, not yet acknowledged
  private sent: Moment | null = null
  private newestLane = 0
  private renewed = 0
  private named = false
  private tag = '' // which Light Beam keys this device has
  private delivered = new Set<Carried>() // the server has these; waiting to see them in the log
  private delivering = false
  private tries = 0
  private handing = new Map<string, { ok: () => void; no: (e: Error) => void }>()
  /** Parcels the server will never take, and why. */
  refusedParcels = new Map<string, string>()
  onRefused: (why: string) => void = () => {}
  private name: string
  private channel: BroadcastChannel
  private store: Store | null = null
  private link: Link | null = null
  private acked = 0 // last own edit the server has, as far as this connection knows
  private listeners = new Set<() => void>()
  private outbox = new Map<string, { draft: Draft; ok: () => void; no: (e: Error) => void }>()
  private release: (() => void) | null = null
  private watchdog = 0
  private closed = false
  /** How much of the log this device had kept from before, when this tab first opened it. Null in a tab that does not lead. */
  openedRev: number | null = null
  private blank = true // a tab that does not lead needs a new picture from the one that does

  constructor(me: Me) {
    this.me = me
    setWorkspace(me.ws) // from now on this tab's requests are for this workspace
    this.name = `ss-${me.ws}`
    this.channel = new BroadcastChannel(this.name)
    this.channel.onmessage = (e: MessageEvent<Message>) => void this.hear(e.data)
    this.campaign(false)
    this.say({ t: 'hello' })
    this.watch()
    // Edits still on their way to a leader would be lost with this tab, so warn.
    addEventListener('beforeunload', this.warn)
  }

  private warn = (e: BeforeUnloadEvent) => {
    if (this.outbox.size) e.preventDefault()
  }

  close() {
    this.closed = true
    removeEventListener('beforeunload', this.warn)
    clearTimeout(this.watchdog)
    this.stepDown()
    this.release?.()
    this.channel.close()
  }

  subscribe = (f: () => void) => {
    this.listeners.add(f)
    return () => void this.listeners.delete(f)
  }
  private changed() {
    this.version++
    for (const f of this.listeners) f()
  }
  private say(m: Message) {
    if (!this.closed) this.channel.postMessage(m)
  }

  // --- edits ----------------------------------------------------------------

  /** Resolves when the edit is safely stored on this device. */
  edit(entity: string, field: string, value: Value, resolves?: string, from?: Look) {
    return this.submit(this.view().draftEdit(entity, field, value, resolves, from))
  }
  look(entity: string, field: string): Look {
    return this.view().look(entity, field)
  }
  review(target: string, accept: boolean) {
    return this.submit(this.view().draftReview(target, accept))
  }
  setRole(member: string, role: Role) {
    return this.submit(this.view().draftRole(member, role))
  }
  get(entity: string, field: string) {
    return this.replica?.get(entity, field)
  }
  /** Takes the ledger as the server just described it. */
  setPublishing(p: Publishing) {
    if (!this.learn(p, Date.now())) return
    this.tellWorld()
    this.changed()
  }
  /** Answers can overtake each other, between tabs too. An older one is dropped. */
  private learn(p: Publishing | null, at: number): boolean {
    if (!p || (this.publishing && (p.order < this.publishing.order || (p.order === this.publishing.order && at < this.publishingAt)))) return false
    this.publishing = p
    this.publishingAt = at
    return true
  }
  private tellWorld() {
    this.say({ t: 'world', publishing: this.publishing, at: this.publishingAt, people: this.people, asking: this.asking })
  }
  /** Something outside the data changed how this should look. */
  touch() {
    this.changed()
  }

  // --- Light Beam -----------------------------------------------------------

  /** Everything the server does not have yet, signed, and where this person is, sealed for their own devices. */
  async sealUnsent(moment: Moment | null): Promise<Sealed> {
    const [ring, key] = [await keyring(this.me.ws), await signingKey(this.me)]
    if (!ring || !key) throw new Error('This device has no key yet. It gets one the first time it is online.')
    return seal(this.me, ring, key, this.view().pending.filter((o) => o.seq > 0), moment, Date.now())
  }
  async openSealed(bytes: Uint8Array<ArrayBuffer>): Promise<Opened> {
    return open(bytes, this.me, await keyring(this.me.ws), (d) => this.replica?.state.roles.get(d))
  }
  /** Resolves when the other device's edits are safely stored on this one. Delivering them happens by itself. */
  carry({ body, sig, ops }: Carried): Promise<void> {
    const p = { body, sig, ops }
    if (ops.every((o) => this.view().state.ops.has(o.id))) return Promise.resolve() // nothing the server lacks
    return new Promise((ok, no) => {
      if (this.store) return void this.take_(p).then(ok, no)
      this.handing.set(sig, { ok, no })
      this.say({ t: 'parcel', p })
      setTimeout(() => {
        if (this.handing.delete(sig)) no(new Error('The other tab of this app did not answer. Close it and try again.'))
      }, 8_000)
    })
  }
  private async take_(p: Carried) {
    const store = this.store!
    await store.carry(p)
    this.say({ t: 'snapshot', saved: await store.snapshot(), status: this.status })
    this.changed()
    void this.deliver()
  }
  /** Brings carried parcels to the server, oldest first. Repeats are harmless: the server skips edits it has. */
  private async deliver() {
    const store = this.store
    if (!store || this.delivering) return
    this.delivering = true
    try {
      for (;;) {
        const { link, access } = this.status
        const p = store.parcels.find((x) => !this.delivered.has(x))
        if (!p || this.store !== store || access === 'revoked' || (link !== 'live' && link !== 'http')) return
        let answer: Delivered | null = null
        try {
          const res = await fetch(api('/api/deliver'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: p.body, sig: p.sig }), signal: AbortSignal.timeout(15_000) })
          // 400 and 413 will not get better by trying again. Everything else might.
          answer = res.ok ? ((await res.json()) as Delivered) : res.status === 400 || res.status === 413 ? { done: false, refused: 'malformed' } : null
        } catch {
          // no connection, or the answer was lost: ask again
        }
        if (this.store !== store) return
        if (!answer) {
          await new Promise((r) => setTimeout(r, Math.min(15_000, 500 * 2 ** Math.min(this.tries++, 5))))
          continue
        }
        this.tries = 0
        if (answer.done) this.delivered.add(p)
        else {
          await store.settle([p], true)
          this.refused(p.sig, answer.refused)
          this.say({ t: 'carrying', sig: p.sig, why: answer.refused })
        }
        this.say({ t: 'snapshot', saved: await store.snapshot(), status: this.status })
        this.changed()
        this.link?.kick()
      }
    } catch (e) {
      if (e instanceof Fenced) this.demoted()
      else console.error(e)
    } finally {
      this.delivering = false
    }
  }
  private refused(sig: string, why: string) {
    this.refusedParcels.set(sig, why)
    this.onRefused(why)
  }
  /** Own edits wait until the edits they build on have arrived, or the server would see conflicts that are not there. */
  private holding = () => this.store?.parcels.some((p) => !this.delivered.has(p)) ?? false

  /** Where this screen is now. Goes to this person's other devices. */
  setMoment(m: Moment) {
    if (!this.store) return this.say({ t: 'moment', m })
    this.moment = m
    this.link?.kick()
  }

  private view() {
    if (!this.replica) throw new Error('Still opening.')
    return this.replica
  }

  private submit(draft: Draft): Promise<void> {
    return new Promise((ok, no) => {
      this.outbox.set(draft.id, { draft, ok, no })
      if (this.store) void this.commit(draft)
      else {
        this.replica?.preview(draft)
        this.say({ t: 'draft', d: draft })
        this.watch()
      }
      this.changed()
    })
  }

  /** Leader only. Safe to call twice with the same draft. */
  private async commit(draft: Draft) {
    const store = this.store
    if (!store) return
    try {
      const op = store.replica.commit(draft)
      this.say({ t: 'op', op })
      this.changed()
      await store.add(op)
      this.settle(draft.id)
      this.say({ t: 'saved', id: draft.id })
      this.link?.kick()
    } catch (e) {
      if (e instanceof Fenced) return this.demoted() // the edit stays in the outbox and goes to the new leader
      const why = e instanceof DOMException && e.name === 'QuotaExceededError' ? FULL : e instanceof Error ? e.message : 'could not save'
      this.settle(draft.id, why)
      this.say({ t: 'failed', id: draft.id, why })
    }
  }

  /** Edits made in this tab that are not stored on the device yet. */
  get saving() {
    return this.outbox.size
  }

  private settle(id: string, error?: string) {
    const o = this.outbox.get(id)
    if (!o) return
    this.outbox.delete(id)
    if (error === undefined) o.ok()
    else {
      if (!this.store) this.replica?.retract(id)
      o.no(new Error(error))
    }
    this.changed()
  }

  // --- who leads ------------------------------------------------------------

  private campaign(steal: boolean) {
    if (this.closed) return
    if (!navigator.locks) return void this.lead() // the database fence still stops two writers
    navigator.locks
      .request(this.name, steal ? { steal: true } : {}, async () => {
        if (this.closed) return
        await this.lead()
        await new Promise<void>((done) => (this.release = done))
      })
      .catch((e: Error) => {
        // AbortError: another tab took the lead because this one was not answering.
        if (e.name === 'AbortError') this.demoted()
        else {
          console.error(e)
          this.fault = 'This browser could not open its storage. Private windows and full disks cause this.'
          this.changed()
        }
      })
  }

  private async lead() {
    const store = await Store.open(this.name, { owner: this.me.owner, device: this.me.device, seq: this.me.lastSeq })
    if (this.closed) return store.close()
    this.store = store
    this.replica = store.replica
    this.openedRev ??= store.replica.state.rev
    this.blank = false
    this.leading = true
    this.acked = 0
    this.delivered.clear()
    this.tag = (await keyring(this.me.ws))?.tag ?? ''
    clearTimeout(this.watchdog)
    this.say({ t: 'snapshot', saved: await store.snapshot(), status: this.status })
    this.changed()
    for (const { draft } of [...this.outbox.values()]) await this.commit(draft)
    if (this.store !== store) return
    this.link = new Link({
      ask: () => {
        this.sent = this.moment
        const reserved = this.sent ? new TextEncoder().encode(JSON.stringify(this.sent)).length : 0
        return { rev: store.replica.state.rev, ops: this.holding() ? [] : batch(store.replica.pending, this.acked, reserved), lanes: this.newestLane, beam: this.tag, ...(this.sent ? { moment: this.sent } : {}) }
      },
      reply: (r) => this.take(store, r),
      state: (link) => {
        if (link === this.status.link) return
        this.acked = 0 // a new connection knows nothing about the last one; repeats are harmless
        this.setStatus({ link })
        if (link === 'live' || link === 'http') {
          void ensureKey(this.me)
          void this.deliver()
        }
      },
      signIn: async () => {
        // Once per minute at most, so a device that really lost access does not keep knocking.
        if (Date.now() - this.renewed < 60_000) return false
        const ok = await renew(this.me) // throws when the network fails, and is then tried again later
        this.renewed = Date.now()
        return ok
      },
    })
  }

  private stepDown() {
    this.link?.stop()
    this.link = null
    this.store?.close()
    this.store = null
    this.leading = false
  }

  private demoted() {
    if (!this.leading && !this.store) return
    this.stepDown()
    this.release?.()
    this.release = null
    this.changed()
    this.campaign(false) // queue up behind the new leader
    this.say({ t: 'hello' })
    for (const { draft } of this.outbox.values()) this.say({ t: 'draft', d: draft })
    this.watch()
  }

  /** Followers: if the leader does not answer, take over. */
  private watch() {
    clearTimeout(this.watchdog)
    if (this.closed || this.store) return
    this.watchdog = setTimeout(() => {
      if (this.store || this.closed) return
      if (!this.blank && !this.outbox.size) return
      // A hidden tab is slow itself, so it must not judge others. It tries again when shown.
      if (document.visibilityState === 'hidden') return this.watch()
      this.campaign(true)
    }, LEADER_MS) as unknown as number
  }

  // --- between tabs ---------------------------------------------------------

  private async hear(m: Message) {
    if (this.closed) return
    if (this.store) {
      if (m.t === 'draft') await this.commit(m.d)
      else if (m.t === 'parcel') {
        await this.take_(m.p).then(() => this.say({ t: 'carrying', sig: m.p.sig }), (e: unknown) => this.say({ t: 'carrying', sig: m.p.sig, why: e instanceof Error ? e.message : 'could not save' }))
      }
      else if (m.t === 'hello') {
        const store = this.store
        this.say({ t: 'snapshot', saved: await store.snapshot(), status: this.status })
        if (this.lanes) this.say({ t: 'lanes', lanes: this.lanes, mine: this.mine })
        this.tellWorld()
      } else if (m.t === 'moment') this.setMoment(m.m)
      else if (m.t === 'world' && this.learn(m.publishing, m.at)) this.changed()
      return
    }
    switch (m.t) {
      case 'snapshot':
        this.replica = new Replica(m.saved)
        this.blank = false
        this.status = m.status
        if (!this.outbox.size) clearTimeout(this.watchdog)
        for (const { draft } of this.outbox.values()) {
          this.replica.preview(draft)
          this.say({ t: 'draft', d: draft })
        }
        break
      case 'op':
        this.replica?.mirror(m.op)
        break
      case 'entries':
        if (!this.replica || this.blank) return
        for (const e of m.entries)
          if (this.replica.receive(e) === 'gap') {
            // Keeps showing what it has meanwhile: an empty one would break the screen.
            this.blank = true
            this.say({ t: 'hello' })
            this.watch()
            return
          }
        break
      case 'status':
        this.status = m.status
        break
      case 'world':
        this.learn(m.publishing, m.at)
        if (m.people.length) this.people = m.people
        this.asking = m.asking
        break
      case 'lanes':
        this.lanes = m.lanes
        this.mine = m.mine
        break
      case 'saved':
        this.settle(m.id)
        break
      case 'carrying': {
        const h = this.handing.get(m.sig)
        this.handing.delete(m.sig)
        if (m.why && !h) this.refused(m.sig, m.why)
        else if (m.why) h?.no(new Error(m.why))
        else h?.ok()
        break
      }
      case 'failed':
        this.settle(m.id, m.why)
        break
      default:
        return
    }
    this.changed()
  }

  private setStatus(s: Partial<Status>) {
    this.status = { ...this.status, ...s }
    this.say({ t: 'status', status: this.status })
    this.changed()
  }

  // --- from the server ------------------------------------------------------

  private async take(store: Store, r: Reply): Promise<boolean> {
    if (this.store !== store) return false
    this.acked = Math.max(this.acked, r.lastSeq)
    let trouble: Status['trouble'] = r.refused && r.refused !== 'slow' && r.refused !== 'gap' ? r.refused : null
    if (r.refused === 'gap') this.acked = r.lastSeq
    if (r.entries.length) {
      try {
        await store.receive(r.entries)
        this.say({ t: 'entries', entries: r.entries })
      } catch (e) {
        if (e instanceof Fenced) {
          this.demoted()
          return false
        }
        if (e instanceof DOMException) throw e // disk trouble: keep what we have, try again on the next reply
        // This copy cannot follow the log. Fetch the log again; unsent edits are kept.
        await store.rebuild()
        this.replica = store.replica
        this.say({ t: 'snapshot', saved: await store.snapshot(), status: this.status })
        trouble = null
      }
    }
    if (this.store !== store) return false
    // Carried parcels are done when every edit in them has come back in the log.
    const here = store.parcels.filter((p) => p.ops.every((o) => store.replica.state.ops.has(o.id)))
    if (here.length) {
      await store.settle(here, false)
      for (const p of here) this.delivered.delete(p)
      this.say({ t: 'snapshot', saved: await store.snapshot(), status: this.status })
    }
    if (r.beam) {
      this.tag = r.beam.tag
      await keepKeyring(this.me.ws, r.beam).catch((e: unknown) => console.error(e))
    }
    const late = (r.me === 'owner' || r.me === 'editor' || r.me === 'viewer') && r.head > store.replica.state.rev
    if (r.me !== this.status.access || trouble !== this.status.trouble || late !== (this.status.behind ?? false)) this.setStatus({ access: r.me, trouble, behind: late })
    else this.changed()

    // A reply to a question that carried a moment means the server has it (or will never take it).
    if (r.n !== undefined && r.refused !== 'slow' && this.sent === this.moment) this.moment = null
    if (r.lanes) {
      // From other devices: check every part before any of it is used.
      const clean = r.lanes.flatMap((l) => {
        const moment = parseMoment(l.moment)
        return moment && typeof l.device === 'string' && Number.isFinite(l.at) && Number.isFinite(l.age) ? [{ ...l, moment }] : []
      })
      this.lanes = clean
      this.mine = r.mine ?? []
      this.say({ t: 'lanes', lanes: clean, mine: this.mine })
      this.changed()
    } else if (r.newestLane === 0 && !this.lanes) {
      this.lanes = []
      this.changed()
    }
    if (r.lanes || (r.n !== undefined && r.newestLane !== undefined)) this.newestLane = Math.max(this.newestLane, r.newestLane ?? 0)

    const readable = r.me === 'owner' || r.me === 'editor' || r.me === 'viewer'
    if (r.people) {
      this.people = r.people
      const me = r.people.find((d) => d.id === this.me.device)
      if (me && !me.name && !this.named) {
        this.named = true
        void rename(deviceName())
      }
      this.tellWorld()
    }
    if (r.publishing) this.setPublishing(r.publishing)

    if (r.asking) {
      const answered = new Set(store.replica.pending.flatMap((o) => (o.kind === 'role' ? [o.member] : [])))
      const now = r.asking.filter((a) => typeof a.id === 'string' && typeof a.name === 'string' && typeof a.key === 'string' && !answered.has(a.id))
      if (JSON.stringify(now) !== JSON.stringify(this.asking)) {
        this.asking = now
        this.tellWorld()
        this.changed()
      }
    } else if (readable && this.asking.length) this.asking = []

    const behind = readable && r.head > store.replica.state.rev
    const unsent = r.me !== 'waiting' && !this.holding() && batch(store.replica.pending, this.acked).length > 0
    const news = readable && (r.newestLane ?? 0) > this.newestLane
    const moved = readable && this.moment !== null
    const keys = readable && r.tag !== undefined && r.tag !== this.tag && !r.beam
    return r.refused === 'slow' || (!trouble && (behind || unsent || news || moved || keys))
  }
}
