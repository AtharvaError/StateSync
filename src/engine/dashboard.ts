// What a dashboard is and when it is complete. The server uses this same code before it publishes anything.
import { evaluate, type Column, type Result } from './formula.ts'
import { COLUMNS, type STAGES, type Value } from './op.ts'
import type { State } from './state.ts'

export type Stage = (typeof STAGES)[number]
export type Pos = { x: number; y: number; w: number; h: number }
export type WidgetType = 'bar' | 'line' | 'stat' | 'table'
export type Widget = { id: string; type: WidgetType; title: string; pos: Pos; color: string; formula: string }
export type Row = { id: string; label: string; cells: (number | null)[] }
export type Model = { name: string; stage: Stage; columns: { key: string; name: string }[]; rows: Row[]; widgets: Widget[]; table: Column[] }

export const GRID = 12

type Get = (entity: string, field: string) => Value | undefined

/** Builds the dashboard from whatever answers for a field: a device's copy with its waiting edits, or the server's log. */
export function readDashboard(get: Get, ids: Iterable<string>): Model {
  const alive = [...new Set(ids)].filter((id) => get(id, 'alive') === true).sort()
  const text = (e: string, f: string, or = '') => String(get(e, f) ?? or)

  const columns = COLUMNS.map((c) => ({ key: c as string, name: text('app', `col-${c}`).trim() })).filter((c) => c.name)
  const rows = alive
    .filter((id) => id.startsWith('r:'))
    .map((id): Row => ({
      id,
      label: text(id, 'label'),
      cells: columns.map((c) => {
        const v = get(id, c.key)
        return typeof v === 'number' ? v : null
      }),
    }))
  // Widgets made before there was a canvas have no place yet. Give each a free one, the same on every device.
  const placed = alive.flatMap((id) => (get(id, 'pos') ? [{ pos: get(id, 'pos') as Pos }] : []))
  const place = (id: string): Pos => {
    const known = get(id, 'pos') as Pos | undefined
    if (known) return known
    const pos = freeSpot(placed, 6, 5)
    placed.push({ pos })
    return pos
  }
  const widgets = alive
    .filter((id) => id.startsWith('w:'))
    .map((id): Widget => ({
      id,
      type: text(id, 'type', 'bar') as WidgetType,
      title: text(id, 'title'),
      pos: place(id),
      color: text(id, 'color', 'blue'),
      formula: text(id, 'formula'),
    }))
    .sort((a, b) => a.pos.y - b.pos.y || a.pos.x - b.pos.x || (a.id < b.id ? -1 : 1))
  return {
    name: text('app', 'name'),
    stage: text('app', 'stage', 'data') as Stage,
    columns,
    rows,
    widgets,
    table: columns.map((c, i) => ({ name: c.name, values: rows.map((row) => row.cells[i]!) })),
  }
}

export const things = (s: State) => [...s.fields.keys()].flatMap((k) => (k.endsWith('/alive') ? [k.slice(0, -6)] : []))
export const fromState = (s: State) => readDashboard((e, f) => s.field(e, f)?.value, things(s))

export const compute = (w: Pick<Widget, 'formula'>, m: Pick<Model, 'table'>): Result => evaluate(w.formula, m.table)

const clash = (a: Pos, b: Pos) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
/** The first place, reading left to right and down, where nothing is in the way. */
export function freeSpot(widgets: { pos: Pos }[], w: number, h: number): Pos {
  for (let y = 0; y < 500; y++)
    for (let x = 0; x + w <= GRID; x++) {
      const p = { x, y, w, h }
      if (!widgets.some((o) => clash(p, o.pos))) return p
    }
  return { x: 0, y: 500, w, h }
}

export type Problem = { text: string; go?: { view: Stage; widget?: string } }
/** What still stands between this dashboard and publishing. */
export function problems(m: Model, conflicts: number, held: number): Problem[] {
  const out: Problem[] = []
  if (!m.name.trim()) out.push({ text: 'The dashboard has no name.', go: { view: 'data' } })
  if (!m.columns.length || !m.rows.length) out.push({ text: 'There is no data yet.', go: { view: 'data' } })
  if (!m.widgets.length) out.push({ text: 'There are no widgets yet.', go: { view: 'design' } })
  for (const w of m.widgets) {
    const name = w.title.trim() || 'An untitled widget'
    if (!w.title.trim()) out.push({ text: 'A widget has no title.', go: { view: 'design', widget: w.id } })
    const r = compute(w, m)
    if (!r.ok) out.push({ text: `${name}: ${r.error}`, go: { view: 'design', widget: w.id } })
  }
  m.widgets.forEach((a, i) => {
    const b = m.widgets.slice(i + 1).find((o) => clash(a.pos, o.pos))
    if (b) out.push({ text: `${a.title.trim() || 'A widget'} overlaps ${b.title.trim() || 'another widget'}.`, go: { view: 'design', widget: b.id } })
  })
  if (conflicts) out.push({ text: conflicts === 1 ? 'One change needs your decision.' : `${conflicts} changes need your decision.` })
  if (held) out.push({ text: held === 1 ? 'One edit is held for review.' : `${held} edits are held for review.` })
  return out
}
