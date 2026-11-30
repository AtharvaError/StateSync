// One device's copy: what the server confirmed, plus edits still waiting to be sent.
import { validValue, wellFormed, type Op, type Role, type SetOp, type Value } from './op.ts'
import { State } from './state.ts'

/** One line of the server's log. */
export type Entry = { rev: number; op: Op }
/** `carried`: edits another device made and handed over by Light Beam, which the server does not have yet. */
export type Saved = { owner: string; device: string; seq: number; entries: Entry[]; pending: Op[]; carried?: Op[] }

type Without<T, K extends string> = T extends Op ? Omit<T, K> : never
/** An edit that has no number yet. Any tab can make one; only the leading tab numbers it. */
export type Draft = Without<Op, 'device' | 'seq'>
/** What someone was looking at when they began to edit a field. */
export type Look = { base: string | null; seen: number }
type Body = Without<Op, 'id' | 'device' | 'seq' | 'seen'>

const newId = () => crypto.randomUUID().replaceAll('-', '')

export class Replica {
  readonly state: State
  pending: Op[]
  carried: Op[]
  seq: number
  readonly device: string
  readonly owner: string
  private makeId: () => string

  constructor(saved: Saved, makeId: () => string = newId) {
    this.device = saved.device
    this.owner = saved.owner
    this.seq = saved.seq
    this.pending = [...saved.pending]
    this.carried = [...(saved.carried ?? [])]
    this.state = new State(saved.owner)
    this.makeId = makeId
    for (const e of saved.entries) if (this.receive(e) !== 'ok') throw new Error(`Saved log is damaged at ${e.rev}.`)
  }

  /** What the user sees: confirmed state, then edits carried for another device, then their own waiting edits on top. */
  get(entity: string, field: string): Value | undefined {
    return this.waiting(entity, field)?.value ?? this.state.field(entity, field)?.value
  }

  private waiting(entity: string, field: string): SetOp | undefined {
    const on = (o: Op): o is SetOp => o.kind === 'set' && o.entity === entity && o.field === field
    return this.pending.findLast(on) ?? this.carried.findLast(on)
  }

  /** Shows another device's edits before the server has them. Ones already known are skipped. */
  carry(ops: Op[]) {
    const known = new Set(this.carried.map((o) => o.id))
    this.carried.push(...ops.filter((o) => !known.has(o.id) && !this.state.ops.has(o.id)))
  }
  /** The server will never take these. */
  drop(ids: Set<string>) {
    this.carried = this.carried.filter((o) => !ids.has(o.id))
  }

  /** Take this when editing begins and pass it when it ends, so that changes arriving in between are not overwritten. */
  look(entity: string, field: string): Look {
    return { base: this.waiting(entity, field)?.id ?? this.state.field(entity, field)?.ops.at(-1) ?? null, seen: this.state.rev }
  }

  draftEdit(entity: string, field: string, value: Value, resolves?: string, from: Look = this.look(entity, field)): Draft {
    if (!validValue(entity, field, value)) throw new Error(`Not a valid value for ${field}.`)
    const draft = this.draft({ kind: 'set', entity, field, value, base: from.base, ...(resolves === undefined ? {} : { resolves }) })
    return { ...draft, seen: from.seen }
  }

  draftReview(target: string, accept: boolean): Draft {
    return this.draft({ kind: 'review', target, accept })
  }

  draftRole(member: string, role: Role): Draft {
    return this.draft({ kind: 'role', member, role })
  }

  private draft(body: Body): Draft {
    return { ...body, id: this.makeId(), seen: this.state.rev } as Draft
  }

  /** Numbers a draft. Committing the same draft twice gives the same op, so a retry is safe. */
  commit(draft: Draft): Op {
    const done = this.pending.find((p) => p.id === draft.id) ?? this.state.ops.get(draft.id)
    if (done) return done
    const op = { ...draft, device: this.device, seq: this.seq + 1 } as Op
    if (!wellFormed(op)) throw new Error('That edit is not valid.')
    this.seq++
    this.pending.push(op)
    return op
  }

  // Shorthand for a tab that both drafts and numbers. Save the result before telling the user it is safe.
  edit(entity: string, field: string, value: Value, resolves?: string, from?: Look): Op {
    return this.commit(this.draftEdit(entity, field, value, resolves, from))
  }
  review(target: string, accept: boolean): Op {
    return this.commit(this.draftReview(target, accept))
  }
  setRole(member: string, role: Role): Op {
    return this.commit(this.draftRole(member, role))
  }

  // The next three are for tabs that do not lead. Their copy is a picture and is never saved or sent.

  /** Shows an edit at once, before the leading tab has numbered it. */
  preview(draft: Draft) {
    if (this.state.ops.has(draft.id) || this.pending.some((p) => p.id === draft.id)) return
    this.pending.push({ ...draft, device: this.device, seq: 0 } as Op)
  }
  /** Takes back a preview that could not be saved. */
  retract(id: string) {
    this.pending = this.pending.filter((p) => p.id !== id)
  }
  /** Shows an op that the leading tab numbered. */
  mirror(op: Op) {
    if (this.state.ops.has(op.id)) return
    const at = this.pending.findIndex((p) => p.id === op.id)
    if (at < 0) this.pending.push(op)
    else this.pending[at] = op
    this.seq = Math.max(this.seq, op.seq)
  }

  /** Applies one log line. 'gap' means ask the server for what is missing. */
  receive({ rev, op }: Entry): 'ok' | 'old' | 'gap' {
    if (rev <= this.state.rev) return 'old'
    if (rev > this.state.rev + 1) return 'gap'
    const r = this.state.accept(op)
    if (!r.logged) throw new Error(`This copy disagrees with the server at ${rev} (${r.status}). Reload from the server.`)
    this.pending = this.pending.filter((p) => p.id !== op.id)
    if (this.carried.length) this.carried = this.carried.filter((p) => p.id !== op.id)
    return 'ok'
  }
}
