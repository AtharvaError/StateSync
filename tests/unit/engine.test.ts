// Named scenarios, including hostile clients that the random simulator (honest devices only) never produces.
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Op, SetOp, Value } from '../../src/engine/op.ts'
import type { State as StateT } from '../../src/engine/state.ts'

const dir = process.env.ENGINE_DIR ?? 'src/engine' // tests/tools/mutate.mjs points this at a broken copy
const { State } = (await import(/* @vite-ignore */ pathToFileURL(path.resolve(dir, 'state.ts')).href)) as { State: typeof StateT }

let s: StateT
let n: number
let seqs: Record<string, number>

type Extra = { base?: string | null; seen?: number; resolves?: string; id?: string }
/** Builds an op that has seen everything, unless told otherwise. */
function set(device: string, entity: string, field: string, value: Value, x: Extra = {}): SetOp {
  seqs[device] = (seqs[device] ?? 0) + 1
  const base = x.base !== undefined ? x.base : (s.field(entity, field)?.ops.at(-1) ?? null)
  return { kind: 'set', id: x.id ?? `op${++n}`, device, seq: seqs[device]!, seen: x.seen ?? s.rev, entity, field, value, base, ...(x.resolves ? { resolves: x.resolves } : {}) }
}
const env = (device: string) => ({ id: `op${++n}`, device, seq: (seqs[device] = (seqs[device] ?? 0) + 1), seen: s.rev })
const role = (member: string, r: 'owner' | 'editor' | 'viewer' | 'revoked', by = 'A') => s.accept({ ...env(by), kind: 'role', member, role: r })
const review = (target: string, accept: boolean, by = 'A') => s.accept({ ...env(by), kind: 'review', target, accept })
const put = (op: Op) => s.accept(op).status
const title = (w = 'w:1') => s.field(w, 'title')?.value

beforeEach(() => {
  s = new State('A')
  n = 0
  seqs = {}
  role('B', 'editor')
  role('C', 'editor')
  put(set('A', 'w:1', 'alive', true))
  put(set('A', 'w:1', 'title', 'start'))
})

describe('conflicts', () => {
  it('keeps base, yours and theirs when two people edit the same field', () => {
    const a = set('A', 'w:1', 'title', 'from A')
    const b = set('B', 'w:1', 'title', 'from B')
    expect([put(a), put(b)]).toEqual(['applied', 'conflict'])
    expect(title()).toBe('from A')
    expect(s.conflicts.get(b.id)).toMatchObject({ why: 'both-edited', base: 'start', theirs: 'from B', device: 'B' })
  })
  it('merges edits to different fields without asking', () => {
    const a = set('A', 'w:1', 'title', 'from A')
    const b = set('B', 'w:1', 'color', 'red')
    expect([put(a), put(b)]).toEqual(['applied', 'applied'])
  })
  it('does not bother anyone when both typed the same thing, and accepts follow-ups from either', () => {
    const a = set('A', 'w:1', 'title', 'same')
    const b = set('B', 'w:1', 'title', 'same')
    expect([put(a), put(b)]).toEqual(['applied', 'merged'])
    expect(put(set('A', 'w:1', 'title', 'next', { base: a.id }))).toBe('applied')
  })
  it('compares every part of a position', () => {
    const a = set('A', 'w:1', 'pos', { x: 1, y: 1, w: 1, h: 1 })
    const b = set('B', 'w:1', 'pos', { x: 1, y: 1, w: 1, h: 2 })
    expect([put(a), put(b)]).toEqual(['applied', 'conflict'])
  })
  it('folds ten offline edits into one conflict holding the last value', () => {
    let base = s.field('w:1', 'title')!.ops.at(-1)!
    const offline = Array.from({ length: 10 }, (_, i) => {
      const op = set('B', 'w:1', 'title', `draft ${i}`, { base })
      base = op.id
      return op
    })
    put(set('A', 'w:1', 'title', 'from A'))
    expect(offline.map(put)).toEqual(['conflict', ...Array(9).fill('folded')])
    expect([...s.conflicts.values()]).toMatchObject([{ theirs: 'draft 9' }])
  })
  it('keeps a separate conflict when the new edit is not part of the old chain', () => {
    const start = s.field('w:1', 'title')!.ops.at(-1)!
    put(set('A', 'w:1', 'title', 'A1'))
    put(set('B', 'w:1', 'title', 'B1', { base: start }))
    const seenA1 = s.field('w:1', 'title')!.ops.at(-1)!
    put(set('C', 'w:1', 'title', 'C1'))
    expect(put(set('B', 'w:1', 'title', 'B2', { base: seenA1 }))).toBe('conflict')
    expect([...s.conflicts.values()].map((c) => c.theirs)).toEqual(['B1', 'B2'])
  })
  it('does not close a conflict that changed after it was answered', () => {
    const start = s.field('w:1', 'title')!.ops.at(-1)!
    put(set('A', 'w:1', 'title', 'A1'))
    const b1 = set('B', 'w:1', 'title', 'B1', { base: start })
    put(b1)
    const answer = set('C', 'w:1', 'title', 'A1', { resolves: b1.id })
    put(set('B', 'w:1', 'title', 'B2', { base: b1.id }))
    put(answer)
    expect(s.conflicts.get(b1.id)?.theirs).toBe('B2')
  })
})

describe('deleting', () => {
  it('asks when the deleter had not seen an edit', () => {
    const del = set('B', 'w:1', 'alive', false)
    put(set('A', 'w:1', 'title', 'important'))
    expect(put(del)).toBe('conflict')
    expect(s.field('w:1', 'alive')!.value).toBe(true)
    expect(s.conflicts.get(del.id)!.why).toBe('deleted-after-edit')
  })
  it('keeps an edit made to something already deleted elsewhere', () => {
    const edit = set('B', 'w:1', 'title', 'important')
    put(set('A', 'w:1', 'alive', false))
    expect(put(edit)).toBe('conflict')
    expect(s.conflicts.get(edit.id)).toMatchObject({ why: 'edited-after-delete', theirs: 'important' })
  })
  it('brings the widget back when the answer keeps the edit', () => {
    const edit = set('B', 'w:1', 'title', 'important')
    put(set('A', 'w:1', 'alive', false))
    put(edit)
    expect(put(set('C', 'w:1', 'title', 'important', { resolves: edit.id }))).toBe('applied')
    expect([s.field('w:1', 'alive')!.value, title(), s.conflicts.size]).toEqual([true, 'important', 0])
  })
  it('does not bring it back for someone who never saw the delete', () => {
    const start = s.field('w:1', 'title')!.ops.at(-1)!
    put(set('A', 'w:1', 'title', 'A1'))
    const b1 = set('B', 'w:1', 'title', 'B1', { base: start })
    put(b1)
    const answer = set('C', 'w:1', 'title', 'B1', { resolves: b1.id })
    put(set('A', 'w:1', 'alive', false))
    expect(put(answer)).toBe('conflict')
    expect(s.field('w:1', 'alive')!.value).toBe(false)
  })
})

describe('permissions', () => {
  it('holds edits made after a downgrade, and applies them only if the owner accepts', () => {
    const offline = set('B', 'w:1', 'title', 'offline work')
    role('B', 'viewer')
    expect([put(offline), title()]).toEqual(['quarantined', 'start'])
    review(offline.id, true)
    expect([title(), s.quarantine.size]).toEqual(['offline work', 0])
  })
  it('drops a held edit only when the owner refuses it', () => {
    const offline = set('B', 'w:1', 'title', 'offline work')
    role('B', 'revoked')
    put(offline)
    review(offline.id, false, 'C')
    expect(s.quarantine.size).toBe(1)
    review(offline.id, false)
    expect([title(), s.quarantine.size]).toEqual(['start', 0])
  })
  it('runs the normal conflict check on an accepted edit', () => {
    const offline = set('B', 'w:1', 'title', 'offline work')
    role('B', 'viewer')
    put(offline)
    put(set('A', 'w:1', 'title', 'newer'))
    review(offline.id, true)
    expect([title(), s.conflicts.get(offline.id)?.theirs]).toEqual(['newer', 'offline work'])
  })
  it('holds edits to a widget that is itself still held', () => {
    role('B', 'viewer')
    const make = set('B', 'w:9', 'alive', true)
    put(make)
    role('B', 'editor')
    expect(put(set('B', 'w:9', 'title', 'mine'))).toBe('quarantined')
  })
  it('never loses the last owner', () => {
    expect(role('A', 'viewer').status).toBe('rejected')
    role('B', 'owner')
    expect(role('A', 'viewer').status).toBe('applied')
  })
})

describe('hostile or broken clients', () => {
  const logged = (op: unknown) => s.accept(op as Op)
  it("cannot replace someone else's side of a conflict", () => {
    const start = s.field('w:1', 'title')!.ops.at(-1)!
    put(set('A', 'w:1', 'title', 'A1'))
    const b1 = set('B', 'w:1', 'title', 'precious', { base: start })
    put(b1)
    put(set('C', 'w:1', 'title', 'vandal', { base: b1.id }))
    expect(s.conflicts.get(b1.id)!.theirs).toBe('precious')
  })
  it('cannot close a conflict on one widget by answering on another', () => {
    const start = s.field('w:1', 'title')!.ops.at(-1)!
    put(set('A', 'w:1', 'title', 'A1'))
    const b1 = set('B', 'w:1', 'title', 'precious', { base: start })
    put(b1)
    put(set('C', 'app', 'name', 'x', { resolves: b1.id }))
    expect(s.conflicts.has(b1.id)).toBe(true)
  })
  it('cannot act before joining, promote itself, or review its own edits', () => {
    expect(put(set('Z', 'w:1', 'title', 'x'))).toBe('stranger')
    expect(role('B', 'owner', 'B').status).toBe('rejected')
    expect(review('op1', true, 'B').status).toBe('rejected')
  })
  it('ignores repeats, and refuses gaps and reused numbers, without changing anything', () => {
    const op = set('B', 'w:1', 'title', 'once')
    put(op)
    const before = s.canonical()
    expect(put(op)).toBe('duplicate')
    expect(logged({ ...op, id: 'other' }).status).toBe('fork')
    expect(logged({ ...op, device: 'C', seq: 1 }).status).toBe('fork')
    expect(logged({ ...op, id: 'later', seq: op.seq + 5 })).toEqual({ logged: false, status: 'gap', expected: op.seq + 1 })
    expect(s.canonical()).toBe(before)
  })
  it('refuses malformed ops without changing anything', () => {
    const before = s.canonical()
    const good = set('B', 'w:1', 'title', 'x')
    const bad: unknown[] = [null, undefined, 'x', [], {}, { ...good, id: '' }, { ...good, id: 'a b' }, { ...good, id: 'x'.repeat(41) }, { ...good, seq: 0 }, { ...good, seq: 1.5 }, { ...good, seq: NaN },
      { ...good, seen: -1 }, { ...good, kind: 'eval' }, { ...good, extra: 1 }, { ...good, value: null }, { ...good, value: undefined }, { ...good, value: 'x'.repeat(5000) }, { ...good, base: 5 }, { ...good, base: undefined }, { ...good, resolves: '' }, { ...good, entity: 7 }]
    for (const b of bad) expect(logged(b).status, JSON.stringify(b)).toBe('malformed')
    expect(s.canonical()).toBe(before)
  })
  it('logs but rejects values the field does not allow', () => {
    const bad: [string, string, unknown][] = [['w:1', 'title', 5], ['w:1', 'title', 'x'.repeat(201)], ['w:1', 'alive', 'yes'], ['w:1', 'color', 'url(x)'], ['w:1', 'constructor', 'x'], ['w:1', '__proto__', 'x'],
      ['w:1', 'pos', { x: 1, y: 1, w: 1 }], ['w:1', 'pos', { x: 1, y: 1, w: 1, h: 1, z: 1 }], ['w:1', 'pos', { x: -1, y: 1, w: 1, h: 1 }], ['w:1', 'pos', []], ['app', 'stage', 'hacked'], ['app', 'title', 'x'], ['w:', 'title', 'x'], ['session', 'title', 'x']]
    const before = JSON.stringify([...s.fields])
    for (const [e, f, v] of bad) expect(put(set('B', e, f, v as Value)), `${e}/${f}`).toBe('rejected')
    expect(JSON.stringify([...s.fields])).toBe(before)
  })
})

describe('editing takes time', () => {
  const load = async () => {
    const { Replica } = (await import(/* @vite-ignore */ pathToFileURL(path.resolve(dir, 'replica.ts')).href)) as typeof import('../../src/engine/replica.ts')
    const r = new Replica({ owner: 'A', device: 'A', seq: 0, entries: [], pending: [] })
    const log = new State('A')
    const land = (op: Op) => {
      expect(log.accept(structuredClone(op)).logged).toBe(true)
      r.receive({ rev: log.rev, op })
    }
    land(r.setRole('B', 'editor'))
    land(r.edit('w:1', 'alive', true))
    land(r.edit('w:1', 'title', 'start'))
    let seq = 0
    const fromB = (field: string, value: Value) =>
      land({ kind: 'set', id: `b${++seq}`, device: 'B', seq, seen: log.rev, entity: 'w:1', field, value, base: log.field('w:1', field)?.ops.at(-1) ?? null })
    return { r, log, land, fromB }
  }
  it('a title typed while another device changes it becomes a conflict, not an overwrite', async () => {
    const { r, log, land, fromB } = await load()
    const from = r.look('w:1', 'title')
    fromB('title', 'from B')
    land(r.edit('w:1', 'title', 'from A', undefined, from))
    expect([log.field('w:1', 'title')!.value, [...log.conflicts.values()][0]?.theirs]).toEqual(['from B', 'from A'])
  })
  it('a delete decided before a change arrived asks first', async () => {
    const { r, log, land, fromB } = await load()
    const from = r.look('w:1', 'alive')
    fromB('title', 'important')
    land(r.edit('w:1', 'alive', false, undefined, from))
    expect([log.field('w:1', 'alive')!.value, log.conflicts.size]).toEqual([true, 1])
  })
  it('without a change in between it simply applies', async () => {
    const { r, log, land } = await load()
    const from = r.look('w:1', 'title')
    land(r.edit('w:1', 'title', 'from A', undefined, from))
    expect([log.field('w:1', 'title')!.value, log.conflicts.size]).toEqual(['from A', 0])
  })
})

describe('data rows', () => {
  it('cells hold a finite number of reasonable size, or nothing', () => {
    put(set('A', 'r:1', 'alive', true))
    for (const v of [0, -5, 1.5, 1e12, '']) expect(put(set('A', 'r:1', 'a', v)), String(v)).toBe('applied')
    for (const v of [Infinity, -Infinity, NaN, 1.1e12, '5', 'x', true]) expect(put(set('A', 'r:1', 'a', v)), String(v)).toBe('rejected')
    expect(s.field('r:1', 'a')!.value).toBe('')
  })
  it('labels and column names are limited, and unknown fields refused', () => {
    put(set('A', 'r:1', 'alive', true))
    const tries: [string, string, Value, string][] = [['r:1', 'label', 'Jan', 'applied'], ['r:1', 'label', 'x'.repeat(61), 'rejected'], ['r:1', 'j', 1, 'applied'], ['r:1', 'k', 1, 'rejected'], ['r:1', 'title', 'x', 'rejected'], ['app', 'col-a', 'Revenue', 'applied'], ['app', 'col-a', 'x'.repeat(31), 'rejected'], ['app', 'col-k', 'x', 'rejected'], ['r:', 'a', 1, 'rejected']]
    for (const [e, f, v, want] of tries) expect(put(set('A', e, f, v)), `${e}/${f}`).toBe(want)
  })
  it('a row deleted while someone edits it asks, in both orders', () => {
    put(set('A', 'r:1', 'alive', true))
    const edit = set('B', 'r:1', 'a', 5)
    put(set('A', 'r:1', 'alive', false))
    expect([put(edit), s.conflicts.get(edit.id)?.why]).toEqual(['conflict', 'edited-after-delete'])
    put(set('A', 'r:2', 'alive', true))
    const del = set('C', 'r:2', 'alive', false)
    put(set('A', 'r:2', 'a', 7))
    expect([put(del), s.conflicts.get(del.id)?.why]).toEqual(['conflict', 'deleted-after-edit'])
  })
  it('different cells of one row merge, the same cell asks', () => {
    put(set('A', 'r:1', 'alive', true))
    const [a, b, c] = [set('A', 'r:1', 'a', 1), set('B', 'r:1', 'b', 2), set('C', 'r:1', 'a', 3)]
    expect([put(a), put(b), put(c)]).toEqual(['applied', 'applied', 'conflict'])
  })
})
