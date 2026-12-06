// Random-schedule simulator. Usage: node tests/tools/sim.ts [schedules] [firstSeed] [engineDir]
// Devices edit while messages are dropped, repeated and reordered, and while browsers and the server crash.
//
// The oracle below does NOT use the engine's own `base` or `seen`. It records what each device had really
// received when it made each edit, and checks that nothing a person wrote is replaced by someone who had not seen it.
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Op, Role, SetOp, Value } from '../../src/engine/op.ts'
import type { Entry, Replica as ReplicaT, Saved } from '../../src/engine/replica.ts'
import type { State as StateT } from '../../src/engine/state.ts'

const [, , countArg = '10000', firstArg = '1', dirArg = 'src/engine'] = process.argv
const load = (f: string) => import(pathToFileURL(path.resolve(dirArg, f)).href)
const { State } = (await load('state.ts')) as { State: typeof StateT }
const { Replica } = (await load('replica.ts')) as { Replica: typeof ReplicaT }

const tally: Record<string, number> = {}
const count = (k: string) => (tally[k] = (tally[k] ?? 0) + 1)

class Violation extends Error {}
const must = (ok: unknown, what: string) => {
  if (!ok) throw new Violation(what)
}

function schedule(seed: number) {
  // mulberry32: same seed, same run, so every failure can be replayed
  let s = seed >>> 0
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const below = (n: number) => Math.floor(rand() * n)
  const pick = <T>(a: readonly T[]) => a[below(a.length)]!
  const chance = (p: number) => rand() < p

  let ids = 0
  const makeId = () => `op${++ids}`
  const names = ['A', 'B', 'C', 'D'].slice(0, 2 + below(3))

  // --- server: durable log plus a state that a crash throws away ---
  const log: Entry[] = []
  let server = new State('A')

  // --- oracle ---
  const knew = new Map<string, Set<string>>() // op id -> ops its author could see, or had made, by then
  const plain = new Set<string>() // edits made with nothing else of the author's waiting on that widget
  const shown = new Map<string, string | null>() // edit id -> the edit whose value its author was looking at
  const authored = new Map<string, Op>() // ops that were durably saved on the author's device
  const trueRole = new Map<string, Role>([['A', 'owner']])

  function serve(op: Op): 'ok' | 'gap' {
    const before = {
      fields: new Map([...server.fields].map(([k, f]) => [k, { value: f.value, ops: [...f.ops] }])),
      conflicts: new Map([...server.conflicts].map(([k, c]) => [k, { ops: [...c.ops], entity: c.entity }])),
      quarantine: new Map(server.quarantine),
      text: server.canonical(),
    }
    const copy = structuredClone(op) // the wire
    const r = server.accept(copy)
    count(r.status)
    if (!r.logged) {
      must(r.status === 'duplicate' || r.status === 'gap', `healthy device was refused: ${r.status}`)
      must(server.canonical() === before.text, 'a refused op changed state')
      return r.status === 'gap' ? 'gap' : 'ok'
    }
    log.push({ rev: server.rev, op: copy })
    must(log.length === server.rev, 'revision numbers skipped')
    must(log.filter((e) => e.op.id === op.id).length === 1, 'op logged twice')

    const role = trueRole.get(op.device)!
    const mayWrite = role === 'owner' || role === 'editor'
    if (op.kind === 'set') must(r.status !== 'rejected', 'valid edit was rejected')
    if (!mayWrite) must(JSON.stringify([...server.fields]) === JSON.stringify([...before.fields].map(([k]) => [k, server.fields.get(k)])) && [...server.fields].every(([k, f]) => JSON.stringify(f.ops) === JSON.stringify(before.fields.get(k)?.ops)), 'someone without permission changed a field')
    if (op.kind !== 'set' && role !== 'owner') must(r.status === 'rejected', 'non-owner performed an owner action')
    if (op.kind === 'role' && r.status === 'applied') trueRole.set(op.member, op.role)
    must([...trueRole.values()].includes('owner'), 'no owner left')

    // Whose edit caused any change: the sender, or the held edit an owner just accepted.
    const cause = op.kind === 'review' ? before.quarantine.get(op.target) : op.kind === 'set' ? op : undefined
    const seen = cause && knew.get(cause.id)!
    for (const [key, was] of before.fields) {
      const now = server.fields.get(key)!
      must(now, 'a field vanished')
      const replaced = JSON.stringify(now.value) !== JSON.stringify(was.value)
      if (replaced) must(seen && was.ops.some((id) => seen.has(id)), `unseen edit on ${key} was overwritten`)
      if (key.endsWith('/alive') && was.value === true && now.value === false) {
        const entity = key.slice(0, -'/alive'.length)
        for (const [k, f] of before.fields)
          if (k.startsWith(`${entity}/`)) must(f.ops.some((id) => seen!.has(id) || authored.get(id)!.device === cause!.device), `delete hid an unseen edit on ${k}`)
      }
    }
    for (const [id, was] of before.conflicts) {
      const now = server.conflicts.get(id)
      if (!now) must(cause && was.ops.every((o) => seen!.has(o) || authored.get(o)!.device === cause.device), 'conflict was closed by someone who had not seen all of it')
      else must(was.ops.every((o) => now.ops.includes(o)), 'an edit fell out of a conflict')
    }
    for (const [id, was] of before.conflicts) if (!server.conflicts.has(id)) must(cause!.entity === was.entity, 'an answer closed a conflict on a different widget')
    for (const [id] of before.quarantine)
      if (!server.quarantine.has(id)) must(op.kind === 'review' && op.target === id, 'held edit vanished without a review')
    // Every edit the server took must be findable: live, replaced by someone who saw it, in conflict, held or refused.
    if (cause) {
      const st = server.status.get(cause.id)
      const key = `${cause.entity}/${cause.field}`
      const aliveKey = `${cause.entity}/alive`
      const wasAlive = before.fields.get(aliveKey)
      if (st === 'applied' || st === 'merged') {
        must(server.fields.get(key)?.ops.includes(cause.id), 'applied edit is not in the field')
        must(JSON.stringify(server.fields.get(key)!.value) === JSON.stringify(cause.value), 'field does not hold the value that was written')
        if (cause.field !== 'alive' && cause.entity !== 'app') {
          must(server.fields.get(aliveKey)?.value === true, 'edit landed on a deleted widget')
          if (wasAlive!.value === false) must(cause.resolves && wasAlive!.ops.some((o) => seen!.has(o)), 'widget came back without its delete having been seen')
        }
      }
      // Nobody conflicts with the very value they were editing, including their own unsent edits.
      if (op.kind === 'set' && mayWrite && !(cause.field === 'alive' && cause.value === false)) {
        const was = before.fields.get(key)
        const ready = cause.entity === 'app' || cause.field === 'alive' || wasAlive?.value === true
        if (ready && was && was.ops.includes(shown.get(op.id) ?? '')) {
          must(st === 'applied' || st === 'merged', `needless ${st}: the author was editing the current value`)
          count('edit of current value')
        }
      }
      // No false alarms: someone up to date, with permission, must simply succeed.
      if (op.kind === 'set' && mayWrite && plain.has(op.id)) {
        const was = before.fields.get(key)
        const sawField = !was || was.ops.some((o) => seen!.has(o))
        const sawAll = [...before.fields].every(([k, f]) => !k.startsWith(`${cause.entity}/`) || f.ops.some((o) => seen!.has(o)))
        const ready = cause.entity === 'app' || cause.field === 'alive' ? true : wasAlive?.value === true
        const fine = sawField && ready && (cause.field === 'alive' && cause.value === false ? sawAll : true)
        if (fine) must(st === 'applied' || st === 'merged', `needless ${st} for someone who had seen everything`)
        if (fine) count('up-to-date edit')
      }
      if (op.kind === 'review' && !op.accept && role === 'owner') must(st === 'rejected' && JSON.stringify([...before.fields].map(([k, f]) => [k, f.ops])) === JSON.stringify([...server.fields].map(([k, f]) => [k, f.ops])), 'a refused edit had an effect')
      if (st === 'applied' || st === 'merged') return 'ok'
      if (st === 'conflict' || st === 'folded') must([...server.conflicts.values()].some((c) => c.ops.at(-1) === cause.id && JSON.stringify(c.theirs) === JSON.stringify(cause.value)), 'conflicting edit is not in a conflict')
      else if (st === 'quarantined') must(server.quarantine.has(cause.id), 'held edit is not in quarantine')
      else must(st === 'rejected' && op.kind === 'review' && !op.accept, `edit ended as ${st}`)
    }
    return 'ok'
  }

  // --- devices: `disk` survives a crash, `live` does not ---
  // Someone who started typing in a field and has not finished. Changes may arrive meanwhile.
  type Typing = { e: string; f: string; from: ReturnType<ReplicaT["look"]>; known: Set<string>; at: string | null }
  type Device = { typing?: Typing; name: string; live: ReplicaT; disk: Saved; online: boolean; carried: Op[] }
  const devices = names.map((name): Device => {
    const disk: Saved = { owner: 'A', device: name, seq: 0, entries: [], pending: [] }
    return { name, disk, live: new Replica(structuredClone(disk), makeId), online: true, carried: [] }
  })
  const save = (d: Device) => {
    d.disk.seq = d.live.seq
    d.disk.pending = structuredClone(d.live.pending)
  }
  const crash = (d: Device) => {
    d.typing = undefined
    d.live = new Replica(structuredClone(d.disk), makeId)
    d.live.carry(structuredClone(d.carried)) // carried edits are on disk too
  }
  const take = (d: Device, e: Entry) => {
    const r = d.live.receive(structuredClone(e))
    if (r === 'ok') {
      d.disk.entries.push(structuredClone(e))
      save(d)
    }
    return r
  }

  // --- network: anything can be lost, repeated or late ---
  const up: Op[] = []
  const down: { to: Device; entry: Entry }[] = []
  const send = (q: Op[]) => q.forEach((op) => up.push(structuredClone(op)))
  const broadcast = (from: number) =>
    log.slice(from).forEach((entry) => devices.forEach((to) => to.online && down.push({ to, entry })))

  /** Carried edits are delivered one after another and confirmed, before the carrier sends anything of its own. */
  function deliver(d: Device) {
    const from = log.length
    for (const op of d.carried.splice(0)) serve(op)
    broadcast(from)
  }

  function edit(d: Device) {
    const st = d.live.state
    // Held and refused edits are not visible on any field, so knowing their id does not count as having seen them.
    const visible = [...st.ops.keys()].filter((id) => !['quarantined', 'rejected'].includes(st.status.get(id)!))
    const known = new Set([...visible, ...d.live.pending.map((o) => o.id), ...d.live.carried.map((o) => o.id)])
    const widgets = ['w:1', 'w:2', 'w:3'].filter((w) => d.live.get(w, 'alive') !== undefined)
    const living = widgets.filter((w) => d.live.get(w, 'alive') === true)
    const waiting = new Set(d.live.pending.map((o) => (o.kind === 'set' ? o.entity : o.kind)))
    const looking = (e: string, f: string) => d.live.pending.findLast((o) => o.kind === 'set' && o.entity === e && o.field === f)?.id ?? d.live.carried.findLast((o) => o.kind === 'set' && o.entity === e && o.field === f)?.id ?? st.field(e, f)?.ops.at(-1) ?? null
    let lookedAt: string | null = null
    const dice = rand()
    let op: Op | undefined
    let expect: [string, string, Value] | undefined
    const set = (e: string, f: string, v: Value, resolves?: string) => {
      lookedAt = looking(e, f)
      op = d.live.edit(e, f, v, resolves)
      expect = [e, f, v]
    }
    const typing = d.typing
    if (typing && chance(0.5)) {
      d.typing = undefined
      if (typing.f === 'title' && d.live.get(typing.e, 'alive') !== true) return
      op = d.live.edit(typing.e, typing.f, `typed ${below(50)}`, undefined, typing.from)
      count('slow typing')
      return finishEdit(typing)
    }
    if (!typing && chance(0.12)) {
      const [e, f] = living.length && chance(0.7) ? [pick(living), 'title'] : ['app', 'name']
      d.typing = { e, f, from: d.live.look(e, f), known, at: looking(e, f) }
      return
    }
    const word = () => pick(['red', 'blue', 'q4', 'draft', `t${below(50)}`])
    if (dice < 0.08) set(pick(['w:1', 'w:2', 'w:3']), 'alive', true)
    else if (dice < 0.16 && living.length) set(pick(living), 'alive', false)
    else if (dice < 0.28 && st.conflicts.size) {
      const c = pick([...st.conflicts.values()])
      if (chance(0.1) && living.length) return set(pick(living), 'title', word(), c.id), finishEdit()
      const dead = c.field !== 'alive' && c.entity !== 'app' && d.live.get(c.entity, 'alive') === false
      if (dead && chance(0.5)) set(c.entity, 'alive', false, c.id)
      else if (c.field === 'alive') set(c.entity, 'alive', chance(0.5), c.id)
      else set(c.entity, c.field, chance(0.5) ? c.theirs : (d.live.get(c.entity, c.field) ?? c.theirs), c.id)
    } else if (dice < 0.36 && st.roles.get(d.name) === 'owner' && st.quarantine.size) op = d.live.review(pick([...st.quarantine.keys()]), chance(0.6))
    else if (dice < 0.42 && chance(st.roles.get(d.name) === 'owner' ? 1 : 0.15)) op = d.live.setRole(pick(names), pick(['owner', 'editor', 'editor', 'viewer', 'revoked'] as const))
    else if (dice < 0.55) {
      if (chance(0.5)) set('app', 'name', word())
      else set('app', 'stage', pick(['data', 'design', 'review', 'publish']))
    } else if (living.length) {
      const w = pick(living)
      const f = pick(['title', 'title', 'pos', 'color', 'formula'])
      set(w, f, f === 'pos' ? { x: below(3), y: 0, w: 2, h: 2 } : f === 'color' ? pick(['red', 'blue', 'ink']) : word())
    } else set(pick(['w:1', 'w:2', 'w:3']), 'alive', true)
    finishEdit()
    function finishEdit(typed?: Typing) {
    if (!op) return
    if (expect) must(JSON.stringify(d.live.get(expect[0], expect[1])) === JSON.stringify(expect[2]), 'own edit is not visible at once')
    if (chance(0.04)) return crash(d), count('crash before save') // never confirmed to the user, so it may vanish
    save(d)
    authored.set(op.id, op)
    knew.set(op.id, typed ? typed.known : known)
    shown.set(op.id, typed ? typed.at : lookedAt)
    if (!typed && op.kind === 'set' && !waiting.has(op.entity) && !waiting.has('review') && !d.live.carried.length) plain.add(op.id)
    if (op.kind === 'set' && d.live.carried.some((o) => o.id === shown.get(op!.id))) count('edit of a carried value')
    if (d.online && !d.carried.length) send([op]) // own edits wait for the ones they may build on
    }
  }

  // The owner invites everyone first.
  const owner = devices[0]!
  for (const n of names.slice(1)) {
    const op = owner.live.setRole(n, pick(['editor', 'editor', 'editor', 'viewer']))
    save(owner)
    authored.set(op.id, op)
    knew.set(op.id, new Set())
    serve(op)
  }
  broadcast(0)

  const steps = 40 + below(80)
  for (let i = 0; i < steps; i++) {
    const d = pick(devices)
    const dice = rand()
    if (dice < 0.4) edit(d)
    else if (dice < 0.72) {
      // deliver something, not necessarily the oldest
      if (chance(0.5) && up.length) {
        const at = chance(0.7) ? 0 : below(up.length)
        const op = up[at]!
        if (!chance(0.15)) up.splice(at, 1) // else it stays queued: a repeat later
        const from = log.length
        if (!chance(0.1)) serve(op) // else lost
        broadcast(from)
      } else if (down.length) {
        const at = chance(0.7) ? 0 : below(down.length)
        const { to, entry } = down[at]!
        if (!chance(0.15)) down.splice(at, 1)
        if (to.online && !chance(0.1) && take(to, entry) === 'gap') log.slice(to.live.state.rev).forEach((e) => take(to, e))
      }
    } else if (dice < 0.8) d.online = !d.online
    else if (dice < 0.88 && d.online && !d.carried.length) send(d.live.pending) // retry
    else if (dice < 0.92) crash(d), count('browser crash')
    else if (dice < 0.94) {
      count('server crash')
      const was = server.canonical()
      server = new State('A')
      for (const e of log) must(server.accept(structuredClone(e.op)).logged, 'log did not replay')
      must(server.canonical() === was, 'server changed after a restart')
    } else if (dice < 0.97) {
      // Light Beam: another device carries this one's waiting edits
      const courier = pick(devices)
      if (courier !== d) {
        courier.carried.push(...structuredClone(d.live.pending))
        courier.live.carry(structuredClone(d.live.pending))
        const shows = d.live.pending.findLast((o) => o.kind === 'set')
        if (shows?.kind === 'set' && !courier.live.pending.some((o) => o.kind === 'set' && o.entity === shows.entity && o.field === shows.field) && !server.ops.has(shows.id) && courier.live.carried.every((o) => o.device === d.name || o.kind !== 'set' || o.entity !== shows.entity || o.field !== shows.field))
          must(JSON.stringify(courier.live.get(shows.entity, shows.field)) === JSON.stringify(shows.value), 'a carried edit is not shown')
        count('beam')
      }
    } else if (d.online) deliver(d)
  }

  // --- everyone comes back ---
  for (let round = 0; ; round++) {
    must(round < 12, 'devices never finished syncing')
    for (const d of devices) {
      d.online = true
      for (const op of [...d.carried.splice(0), ...d.live.pending]) serve(op)
    }
    for (const d of devices) log.slice(d.live.state.rev).forEach((e) => take(d, e))
    if (devices.every((d) => d.live.pending.length === 0)) break
  }
  const truth = server.canonical()
  for (const d of devices) {
    log.slice(d.live.state.rev).forEach((e) => take(d, e))
    must(d.live.state.canonical() === truth, `${d.name} disagrees with the server`)
    must(d.live.carried.length === 0, 'an edit is still shown as carried although it has arrived')
    crash(d)
    must(d.live.state.canonical() === truth, `${d.name} disagrees after a restart`)
  }
  for (const id of authored.keys()) must(server.ops.has(id), `saved edit ${id} never arrived`)
  for (const [id, o] of server.ops) if (o.kind === 'set') must(server.status.get(id), 'edit has no outcome')
  return { edits: authored.size, log: log.length }
}

let edits = 0
const started = Date.now()
const first = Number(firstArg)
for (let seed = first; seed < first + Number(countArg); seed++) {
  try {
    edits += schedule(seed).edits
  } catch (e) {
    console.log(`FAILED at seed ${seed}: ${e instanceof Violation ? e.message : (e as Error).stack}`)
    process.exit(1)
  }
}
console.log(`ok   ${countArg} schedules, ${edits} edits, ${((Date.now() - started) / 1000).toFixed(0)} s`)
console.log(JSON.stringify(tally))
export type { SetOp }
