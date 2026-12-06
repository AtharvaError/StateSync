// Operations: the only way shared state changes. No React, no DOM, no clock.

export type Role = 'owner' | 'editor' | 'viewer' | 'revoked'
export type Value = string | number | boolean | { x: number; y: number; w: number; h: number }

type Envelope = {
  id: string // random; a repeat is ignored
  device: string
  seq: number // 1, 2, 3... per device. A gap means something is missing
  seen: number // last server revision the author had when making this
}
export type SetOp = Envelope & {
  kind: 'set'
  entity: string
  field: string
  value: Value
  base: string | null // last op the author saw on this field
  resolves?: string // conflict this answers
}
export type ReviewOp = Envelope & { kind: 'review'; target: string; accept: boolean }
export type RoleOp = Envelope & { kind: 'role'; member: string; role: Role }
export type Op = SetOp | ReviewOp | RoleOp

export const STAGES = ['data', 'design', 'review', 'publish'] as const
const ID = /^[A-Za-z0-9_-]{1,40}$/
const WIDGET = /^w:[A-Za-z0-9_-]{1,40}$/
const ROW = /^r:[A-Za-z0-9_-]{1,40}$/

const text = (max: number) => (v: unknown) => typeof v === 'string' && v.length <= max
const oneOf = (list: readonly string[]) => (v: unknown) => typeof v === 'string' && list.includes(v)
const int = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi
const POS: [string, number, number][] = [['x', 0, 10_000], ['y', 0, 10_000], ['w', 1, 10_000], ['h', 1, 10_000]]
const pos = (v: unknown) =>
  typeof v === 'object' && v !== null && !Array.isArray(v) &&
  Object.keys(v).length === POS.length &&
  POS.every(([k, lo, hi]) => int((v as Record<string, unknown>)[k], lo, hi))

// Maps, not objects: a field called "constructor" must not find anything.
const widgetFields = new Map<string, (v: unknown) => boolean>([
  ['alive', (v) => typeof v === 'boolean'],
  ['type', oneOf(['bar', 'line', 'stat', 'table'])],
  ['title', text(200)],
  ['pos', pos],
  ['color', oneOf(['ink', 'blue', 'green', 'red', 'amber'])],
  ['formula', text(500)],
])
const cell = (v: unknown) => v === '' || (typeof v === 'number' && Math.abs(v) <= 1e12) // also false for NaN and the infinities
export const COLUMNS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'] as const
const rowFields = new Map<string, (v: unknown) => boolean>([
  ['alive', (v) => typeof v === 'boolean'],
  ['label', text(60)],
  ...COLUMNS.map((c): [string, (v: unknown) => boolean] => [c, cell]),
])
const appFields = new Map<string, (v: unknown) => boolean>([
  ['name', text(120)],
  ...COLUMNS.map((c): [string, (v: unknown) => boolean] => [`col-${c}`, text(30)]),
  ['stage', oneOf(STAGES)],
])

/** Things that can be created and deleted. */
export const hasLife = (entity: string) => WIDGET.test(entity) || ROW.test(entity)

/** Is the envelope good enough to log at all? */
export function wellFormed(op: unknown): op is Op {
  if (typeof op !== 'object' || op === null) return false
  const o = op as Record<string, unknown>
  const id = (v: unknown) => typeof v === 'string' && ID.test(v)
  if (!id(o.id) || !id(o.device) || !int(o.seq, 1, 2 ** 40) || !int(o.seen, 0, 2 ** 40)) return false
  const keys = ['id', 'device', 'seq', 'seen', 'kind']
  if (o.kind === 'set') {
    keys.push('entity', 'field', 'value', 'base', 'resolves')
    if (typeof o.entity !== 'string' || o.entity.length > 42 || typeof o.field !== 'string' || o.field.length > 20) return false
    if (o.base !== null && !id(o.base)) return false
    if (o.resolves !== undefined && !id(o.resolves)) return false
    if (o.value === null || !['string', 'number', 'boolean', 'object'].includes(typeof o.value) || JSON.stringify(o.value).length > 4096) return false
  } else if (o.kind === 'review') {
    keys.push('target', 'accept')
    if (!id(o.target) || typeof o.accept !== 'boolean') return false
  } else if (o.kind === 'role') {
    keys.push('member', 'role')
    if (!id(o.member) || !['owner', 'editor', 'viewer', 'revoked'].includes(o.role as string)) return false
  } else return false
  return Object.keys(o).every((k) => keys.includes(k))
}

/** Is the value allowed in that field? */
export function validValue(entity: string, field: string, value: unknown): boolean {
  const schema = entity === 'app' ? appFields : WIDGET.test(entity) ? widgetFields : ROW.test(entity) ? rowFields : undefined
  return schema?.get(field)?.(value) ?? false
}

export function sameValue(a: Value, b: Value): boolean {
  if (typeof a === 'object' && typeof b === 'object') return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
  return a === b
}
