// The rules. Server and browser both run this exact code over the same log, so they cannot disagree.
import { hasLife, sameValue, validValue, wellFormed, type Op, type Role, type SetOp, type Value } from './op.ts'

/** The current value of one field. `ops` are all ops that wrote this same value. */
export type Field = { value: Value; ops: string[]; rev: number; device: string }

export type Conflict = {
  id: string // id of the op that started it
  why: 'both-edited' | 'edited-after-delete' | 'deleted-after-edit'
  entity: string
  field: string
  device: string
  ops: string[] // the chain of edits folded into this conflict
  theirs: Value // the incoming value; "yours" is whatever the field holds now
  base: Value | null
  rev: number // last time `theirs` changed
}

export type Status = 'applied' | 'merged' | 'conflict' | 'folded' | 'quarantined' | 'rejected' | 'noop'
export type Outcome =
  | { logged: true; status: Status; reason?: string }
  | { logged: false; status: 'duplicate' | 'gap' | 'fork' | 'malformed' | 'stranger'; expected?: number }

const keyOf = (entity: string, field: string) => `${entity}/${field}`

// ponytail: every op and its status stays in memory. Fine to ~100k ops; add log compaction beyond that.
export class State {
  rev = 0
  fields = new Map<string, Field>()
  conflicts = new Map<string, Conflict>() // open ones only
  quarantine = new Map<string, SetOp>()
  roles = new Map<string, Role>()
  lastSeq = new Map<string, number>()
  ops = new Map<string, Op>()
  status = new Map<string, Status>()

  constructor(owner: string) {
    this.roles.set(owner, 'owner')
  }

  field(entity: string, field: string) {
    return this.fields.get(keyOf(entity, field))
  }

  /** Decides what happens to one op. Changes state only when the result is `logged`. */
  accept(op: Op): Outcome {
    if (!wellFormed(op)) return { logged: false, status: 'malformed' }
    const role = this.roles.get(op.device)
    if (!role) return { logged: false, status: 'stranger' }
    const last = this.lastSeq.get(op.device) ?? 0
    const known = this.ops.get(op.id)
    if (known) return { logged: false, status: known.device === op.device && known.seq === op.seq ? 'duplicate' : 'fork' }
    if (op.seq <= last) return { logged: false, status: 'fork' } // same number, different op: a cloned device
    if (op.seq > last + 1) return { logged: false, status: 'gap', expected: last + 1 }

    this.rev++
    this.lastSeq.set(op.device, op.seq)
    this.ops.set(op.id, op)
    const result = this.decide(op, role)
    this.status.set(op.id, result.status)
    return { logged: true, ...result }
  }

  private decide(op: Op, role: Role): { status: Status; reason?: string } {
    if (op.kind === 'set') {
      if (!validValue(op.entity, op.field, op.value)) return { status: 'rejected', reason: 'That value is not allowed here.' }
      if (role !== 'owner' && role !== 'editor') return this.hold(op)
      return { status: this.set(op) }
    }
    if (role !== 'owner') return { status: 'rejected', reason: 'Only an owner can do that.' }
    if (op.kind === 'role') {
      const owners = [...this.roles].filter(([, r]) => r === 'owner')
      if (op.role !== 'owner' && owners.length === 1 && owners[0]![0] === op.member)
        return { status: 'rejected', reason: 'A workspace needs at least one owner.' }
      this.roles.set(op.member, op.role)
      return { status: 'applied' }
    }
    const held = this.quarantine.get(op.target)
    if (!held) return { status: 'noop' } // someone else already reviewed it
    this.quarantine.delete(op.target)
    this.status.set(op.target, op.accept ? this.set(held) : 'rejected')
    return { status: 'applied' }
  }

  private hold(op: SetOp): { status: Status } {
    this.quarantine.set(op.id, op)
    return { status: 'quarantined' }
  }

  private set(op: SetOp): Status {
    const key = keyOf(op.entity, op.field)
    const current = this.fields.get(key)

    if (hasLife(op.entity) && op.field !== 'alive') {
      const alive = this.field(op.entity, 'alive')
      if (!alive) return this.hold(op).status // the widget itself is still waiting for review
      if (alive.value === false) {
        // Fields cannot change while deleted, so having seen the delete means having seen every field too.
        const revives = op.resolves !== undefined && op.seen >= alive.rev
        if (!revives) return this.dispute(op, 'edited-after-delete')
        this.write(keyOf(op.entity, 'alive'), op, true)
        return this.finish(op, this.write(key, op, op.value))
      }
    }

    if (!current) return this.finish(op, this.write(key, op, op.value))
    if (current.ops.includes(op.base ?? '')) {
      if (op.field === 'alive' && op.value === false && this.unseenEdits(op)) return this.dispute(op, 'deleted-after-edit')
      return this.finish(op, this.write(key, op, op.value))
    }
    if (sameValue(current.value, op.value)) {
      current.ops.push(op.id)
      const own = this.ownConflict(op)
      if (own) this.conflicts.delete(own.id) // the author came round to the current value
      return this.finish(op, 'merged')
    }
    return this.dispute(op, 'both-edited')
  }

  /** Did someone else change this widget after the author last looked? */
  private unseenEdits(op: SetOp) {
    for (const [key, f] of this.fields)
      if (key.startsWith(`${op.entity}/`) && f.rev > op.seen && f.device !== op.device) return true
    return false
  }

  private write(key: string, op: SetOp, value: Value): Status {
    this.fields.set(key, { value, ops: [op.id], rev: this.rev, device: op.device })
    return 'applied'
  }

  /** Closes the conflict this op answers, unless it changed after the author looked at it. */
  private finish(op: SetOp, status: Status): Status {
    const c = op.resolves === undefined ? undefined : this.conflicts.get(op.resolves)
    if (c && c.entity === op.entity && op.seen >= c.rev) this.conflicts.delete(c.id)
    return status
  }

  private ownConflict(op: SetOp) {
    for (const c of this.conflicts.values())
      if (c.device === op.device && c.entity === op.entity && c.field === op.field && c.ops.includes(op.base ?? '')) return c
    return undefined
  }

  private dispute(op: SetOp, why: Conflict['why']): Status {
    const own = this.ownConflict(op)
    if (own) {
      own.ops.push(op.id)
      own.theirs = op.value
      own.rev = this.rev
      return 'folded'
    }
    const base = op.base === null ? undefined : this.ops.get(op.base)
    this.conflicts.set(op.id, {
      id: op.id, why, entity: op.entity, field: op.field, device: op.device,
      ops: [op.id], theirs: op.value, base: base?.kind === 'set' ? base.value : null, rev: this.rev,
    })
    return 'conflict'
  }

  /** Same text on two machines means same state. Ignores the order things were inserted in. */
  canonical(): string {
    const sorted = (m: Map<string, unknown>) => [...m].sort(([a], [b]) => (a < b ? -1 : 1))
    return JSON.stringify([
      this.rev, sorted(this.fields), sorted(this.conflicts), sorted(this.quarantine),
      sorted(this.roles), sorted(this.lastSeq), sorted(this.status),
    ])
  }
}
