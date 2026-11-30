// Reads the workspace as dashboards and tables, and makes the edits the screens need.
import { createContext, useContext, useMemo, useSyncExternalStore } from 'react'
import { freeSpot, problems as blockers, readDashboard, things, type Model, type Problem, type WidgetType } from '../engine/dashboard'
import { quote, type Result } from '../engine/formula'
import { COLUMNS, hasLife, STAGES, type SetOp, type Value } from '../engine/op'
import { FULL, type Session } from '../sync/session'
import { toast } from './Toast'
import { getUi, type Stage } from './ui'

export { compute, GRID, type Model, type Pos, type Problem, type Row, type Widget, type WidgetType } from '../engine/dashboard'

export const MAX_ROWS = 50
export const TYPES: { id: WidgetType; name: string }[] = [
  { id: 'bar', name: 'Bars' },
  { id: 'line', name: 'Line' },
  { id: 'stat', name: 'Number' },
  { id: 'table', name: 'Table' },
]
/** Checked by the palette validator: distinct for color-blind readers. Green and amber are pale, so values are also text. */
export const COLORS: Record<string, { name: string; hex: string }> = {
  blue: { name: 'Blue', hex: '#2a78d6' },
  green: { name: 'Green', hex: '#1baf7a' },
  red: { name: 'Red', hex: '#e34948' },
  amber: { name: 'Amber', hex: '#eda100' },
  ink: { name: 'Black', hex: '#1d2321' },
}

export const SessionContext = createContext<Session | null>(null)
export const useSession = () => useContext(SessionContext)!

export function useModel(): Model {
  const session = useSession()
  const version = useSyncExternalStore(session.subscribe, () => session.version)
  return useMemo(() => read(session), [session, version])
}

export function read(session: Session): Model {
  const r = session.replica!
  return readDashboard((e, f) => r.get(e, f), [...things(r.state), ...[...r.carried, ...r.pending].flatMap((o) => (o.kind === 'set' && o.field === 'alive' ? [o.entity] : []))])
}

/** A headline number needs one value, so a per-row formula is added up. */
export function headline(r: Result): number | null {
  if (!r.ok) return null
  if (r.kind === 'one') return r.value
  const v = r.values.filter((x): x is number => x !== null)
  return v.length ? v.reduce((a, b) => a + b, 0) : null
}

let current: Session | null = null
export const setCurrent = (s: Session | null) => (current = s)
/** Everything on this screen as a file, for when it cannot be stored here. */
export function saveCopy() {
  if (!current?.replica) return
  const url = URL.createObjectURL(new Blob([JSON.stringify({ dashboard: read(current), unfinished: getUi().drafts }, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'statesync-copy.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function act(work: Promise<void> | (() => Promise<void>)) {
  try {
    const p = typeof work === 'function' ? work() : work
    p.catch((e: unknown) => {
      const why = e instanceof Error ? e.message : 'something went wrong'
      toast(`Not saved: ${why}`, why === FULL ? { label: 'Save a copy', run: saveCopy } : undefined)
    })
  } catch (e) {
    toast(`Not saved: ${e instanceof Error ? e.message : 'something went wrong'}`)
  }
}

const id = (prefix: string) => `${prefix}:${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}`

export function addWidget(s: Session, m: Model, type: WidgetType, formula?: string): string {
  const w = id('w')
  const col = m.columns[0]
  const size = type === 'stat' ? { w: 3, h: 3 } : { w: 6, h: 5 }
  const f = formula ?? (col ? (type === 'stat' ? `sum(${quote(col.name)})` : quote(col.name)) : '')
  const fields: [string, Value][] = [
    ['alive', true],
    ['type', type],
    ['title', col && !formula ? (type === 'stat' ? `Total ${col.name.toLowerCase()}` : col.name) : 'Untitled'],
    ['pos', freeSpot(m.widgets, size.w, size.h)],
    ['color', 'blue'],
    ['formula', f],
  ]
  for (const [field, value] of fields) act(() => s.edit(w, field, value))
  return w
}

export function addRow(s: Session, label = ''): string {
  const r = id('r')
  act(() => s.edit(r, 'alive', true))
  if (label) act(() => s.edit(r, 'label', label))
  return r
}

/** Deleting can be undone, so it does not need a "are you sure?". */
export function remove(s: Session, entity: string, what: string) {
  act(() => s.edit(entity, 'alive', false))
  toast(`${what} deleted.`, { label: 'Undo', run: () => act(() => s.edit(entity, 'alive', true)) })
}

export function addColumn(s: Session, m: Model) {
  const used = new Set(m.columns.map((c) => c.key))
  const free = COLUMNS.find((c) => !used.has(c))
  if (free) act(() => s.edit('app', `col-${free}`, `Column ${COLUMNS.indexOf(free) + 1}`))
}

const SAMPLE: [string, number, number, number][] = [
  ['Jan', 42000, 31000, 320], ['Feb', 45500, 31800, 341], ['Mar', 51200, 34100, 388], ['Apr', 48900, 33600, 371], ['May', 55300, 35200, 420], ['Jun', 60100, 37900, 455],
  ['Jul', 58400, 38300, 442], ['Aug', 62700, 39100, 476], ['Sep', 67900, 41600, 512], ['Oct', 66200, 42000, 499], ['Nov', 73800, 44700, 561], ['Dec', 81500, 48200, 634],
]
export function addSample(s: Session) {
  const set = (e: string, f: string, v: Value) => act(() => s.edit(e, f, v))
  ;['Revenue', 'Cost', 'Orders'].forEach((n, i) => set('app', `col-${COLUMNS[i]}`, n))
  SAMPLE.forEach(([label, ...cells], i) => {
    const r = `r:0-${String(i).padStart(2, '0')}`
    set(r, 'alive', true)
    set(r, 'label', label)
    cells.forEach((v, c) => set(r, COLUMNS[c]!, v))
  })
  if (!s.get('app', 'name')) set('app', 'name', 'Yearly sales')
}

/** Back to the same start before every demonstration, on every device of the workspace. Only in chaos mode. */
export function loadDemo(s: Session) {
  const set = (e: string, f: string, v: Value) => act(() => s.edit(e, f, v))
  const old = read(s)
  for (const w of old.widgets) set(w.id, 'alive', false)
  for (const r of old.rows) if (!/^r:0-(0\d|1[01])$/.test(r.id)) set(r.id, 'alive', false)
  if (old.columns.some((c) => c.key === 'd')) set('app', 'col-d', '')
  set('app', 'name', 'Yearly sales')
  addSample(s)
  for (const t of ['bar', 'stat', 'line'] as const) addWidget(s, read(s), t)
  set('app', 'stage', 'design')
}

/** A device as people know it. */
export function nameOf(s: Session, id: string): string {
  if (id === s.me.device) return 'this device'
  const name = s.people.find((p) => p.id === id)?.name
  return name ? (s.mine.includes(id) ? `your ${name}` : name) : `device ${id.slice(0, 4)}`
}

/** Held edits as decisions. Everything about a thing that does not exist yet is one; its existence comes first, or the rest would be held again. */
export function heldGroups(s: Session): Map<string, SetOp[]> {
  const groups = new Map<string, SetOp[]>()
  const { quarantine, field } = s.replica!.state
  for (const h of quarantine.values()) {
    const key = hasLife(h.entity) && !field.call(s.replica!.state, h.entity, 'alive') ? h.entity : h.id
    const group = groups.get(key) ?? []
    if (h.field === 'alive') group.unshift(h)
    else group.push(h)
    groups.set(key, group)
  }
  return groups
}

export const stageNumber = (s: Stage) => STAGES.indexOf(s)

export const problems = (s: Session, m: Model): Problem[] => blockers(m, s.replica!.state.conflicts.size, s.replica!.state.quarantine.size)
