// Reads the workspace as dashboards and tables, and makes the edits the screens need.
import { createContext, useContext, useMemo, useSyncExternalStore } from 'react'
import { freeSpot, problems as blockers, readDashboard, things, type Model, type Problem, type WidgetType } from '../engine/dashboard'
import { quote, type Result } from '../engine/formula'
import { COLUMNS, hasLife, STAGES, type SetOp, type Value } from '../engine/op'
import { FULL, type Session } from '../sync/session'
import type { Table } from './csv'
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

type Sample = { name: string; about: string; columns: [string, string, string]; rows: [string, number, number, number][] }
export const SAMPLES = {
  sales: {
    name: 'Yearly sales', about: '12 months of revenue, cost and orders', columns: ['Revenue', 'Cost', 'Orders'],
    rows: [
      ['Jan', 42000, 31000, 320], ['Feb', 45500, 31800, 341], ['Mar', 51200, 34100, 388], ['Apr', 48900, 33600, 371], ['May', 55300, 35200, 420], ['Jun', 60100, 37900, 455],
      ['Jul', 58400, 38300, 442], ['Aug', 62700, 39100, 476], ['Sep', 67900, 41600, 512], ['Oct', 66200, 42000, 499], ['Nov', 73800, 44700, 561], ['Dec', 81500, 48200, 634],
    ],
  },
  traffic: {
    name: 'Website traffic', about: '12 weeks of visitors, sign-ups and page views', columns: ['Visitors', 'Sign-ups', 'Page views'],
    rows: [
      ['Week 1', 3200, 96, 9800], ['Week 2', 3550, 104, 10900], ['Week 3', 3480, 99, 10400], ['Week 4', 4120, 131, 12700], ['Week 5', 4380, 140, 13600], ['Week 6', 4010, 118, 12100],
      ['Week 7', 4870, 162, 15300], ['Week 8', 5230, 177, 16400], ['Week 9', 6940, 251, 22800], ['Week 10', 6120, 214, 19700], ['Week 11', 6650, 236, 21200], ['Week 12', 7310, 268, 23900],
    ],
  },
  cafe: {
    name: 'Café week', about: '7 days of coffees, pastries and takings', columns: ['Coffees', 'Pastries', 'Takings'],
    rows: [['Mon', 182, 64, 702], ['Tue', 175, 58, 668], ['Wed', 196, 71, 761], ['Thu', 204, 77, 798], ['Fri', 248, 95, 972], ['Sat', 311, 142, 1287], ['Sun', 266, 128, 1118]],
  },
  energy: {
    name: 'Home energy', about: '12 months of solar, grid use and the bill', columns: ['Solar kWh', 'Grid kWh', 'Bill'],
    rows: [
      ['Jan', 95, 410, 118], ['Feb', 140, 365, 104], ['Mar', 235, 300, 86], ['Apr', 330, 230, 66], ['May', 410, 185, 53], ['Jun', 455, 160, 46],
      ['Jul', 470, 170, 49], ['Aug', 420, 175, 50], ['Sep', 320, 215, 62], ['Oct', 210, 290, 83], ['Nov', 120, 370, 106], ['Dec', 80, 425, 122],
    ],
  },
  running: {
    name: 'Running log', about: '10 weeks of distance, runs and calories', columns: ['Km', 'Runs', 'Calories'],
    rows: [
      ['Week 1', 12, 3, 820], ['Week 2', 15, 3, 1010], ['Week 3', 14, 3, 960], ['Week 4', 18, 4, 1220], ['Week 5', 20, 4, 1360],
      ['Week 6', 17, 3, 1150], ['Week 7', 23, 4, 1560], ['Week 8', 25, 5, 1700], ['Week 9', 21, 4, 1430], ['Week 10', 28, 5, 1900],
    ],
  },
  exams: {
    name: 'Exam results', about: '8 students, marks in maths, science and English', columns: ['Maths', 'Science', 'English'],
    rows: [['Asha', 78, 85, 72], ['Ben', 64, 70, 81], ['Chen', 91, 88, 79], ['Dara', 55, 62, 74], ['Eli', 83, 76, 90], ['Fatima', 88, 93, 85], ['Gabe', 70, 58, 66], ['Hana', 95, 90, 88]],
  },
  weather: {
    name: 'City weather', about: '12 months of rain, sunshine and temperature', columns: ['Rain mm', 'Sun hours', 'Avg °C'],
    rows: [
      ['Jan', 78, 62, 4], ['Feb', 61, 79, 5], ['Mar', 55, 115, 8], ['Apr', 48, 160, 11], ['May', 52, 198, 15], ['Jun', 45, 205, 18],
      ['Jul', 40, 220, 20], ['Aug', 51, 200, 20], ['Sep', 58, 150, 17], ['Oct', 82, 108, 13], ['Nov', 90, 70, 8], ['Dec', 86, 52, 5],
    ],
  },
} satisfies Record<string, Sample>
export type SampleName = keyof typeof SAMPLES

/** The same row ids on every device: two devices that load a sample at once end up with one table, not two. */
export function addSample(s: Session, which: SampleName = 'sales') {
  const sample: Sample = SAMPLES[which]
  const set = (e: string, f: string, v: Value) => act(() => s.edit(e, f, v))
  sample.columns.forEach((n, i) => set('app', `col-${COLUMNS[i]}`, n))
  sample.rows.forEach(([label, ...cells], i) => {
    const r = `r:0-${String(i).padStart(2, '0')}`
    set(r, 'alive', true)
    set(r, 'label', label)
    cells.forEach((v, c) => set(r, COLUMNS[c]!, v))
  })
  if (!s.get('app', 'name')) set('app', 'name', sample.name)
}

/** Puts a table from a file in place of the current one. One Undo brings the old table back. */
export function importTable(s: Session, t: Table, file: string) {
  const set = (e: string, f: string, v: Value) => act(() => s.edit(e, f, v))
  const old = read(s)
  const names = COLUMNS.map((c) => String(s.get('app', `col-${c}`) ?? ''))
  for (const r of old.rows) set(r.id, 'alive', false)
  COLUMNS.forEach((c, i) => {
    if (names[i] !== (t.columns[i] ?? '')) set('app', `col-${c}`, t.columns[i] ?? '')
  })
  const made = t.rows.map(([label, ...values]) => {
    const r = addRow(s, label)
    values.forEach((v, i) => v !== '' && set(r, COLUMNS[i]!, v))
    return r
  })
  if (!s.get('app', 'name')) set('app', 'name', file.replace(/\.[^.]*$/, '').slice(0, 120))
  const said = `Loaded ${made.length} ${made.length === 1 ? 'row' : 'rows'} and ${t.columns.length} ${t.columns.length === 1 ? 'column' : 'columns'} from ${file}.`
  toast([said, ...t.notes].join(' '), {
    label: 'Undo',
    run: () => {
      for (const r of made) set(r, 'alive', false)
      for (const r of old.rows) set(r.id, 'alive', true)
      COLUMNS.forEach((c, i) => String(s.get('app', `col-${c}`) ?? '') !== names[i] && set('app', `col-${c}`, names[i]!))
    },
  })
}

/** Back to the same start before every demonstration, on every device of the workspace. Only in chaos mode. */
export function loadDemo(s: Session) {
  const set = (e: string, f: string, v: Value) => act(() => s.edit(e, f, v))
  const old = read(s)
  for (const w of old.widgets) set(w.id, 'alive', false)
  for (const r of old.rows) if (!/^r:0-(0\d|1[01])$/.test(r.id)) set(r.id, 'alive', false)
  // Only the sample's own columns stay; any added since are taken away again.
  for (const c of old.columns) if ((COLUMNS as readonly string[]).indexOf(c.key) >= SAMPLES.sales.columns.length) set('app', `col-${c.key}`, '')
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
