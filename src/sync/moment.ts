// A moment: where someone was and what they had in their hands. Each device writes only its own, so moments never conflict.
// Permissions are not in here on purpose. They are asked from the server every time and never restored.
import { STAGES } from '../engine/op.ts'
import type { Look } from '../engine/replica.ts'

export type Stage = (typeof STAGES)[number]
export const PANELS = ['widget', 'calc', 'devices', 'conflicts', 'drafts'] as const
export type Panel = (typeof PANELS)[number] | null

export type Moment = {
  v: 1
  name: string // "Windows computer", for people
  rev: number // how much of the shared log this device had seen
  stage: Stage // shared workflow stage it was looking at
  view: Stage | null // null: following the workflow
  panel: Panel
  selected: string | null
  anchor: string | null // what was at the top of the screen: a thing, not a pixel position
  zoom: number
  drafts: Record<string, { text: string; from: Look }>
  caret: { field: string; start: number; end: number } | null
  calc: { input: string; tape: { src: string; out: string }[] }
}

/** A moment as the server hands it out. */
export type Lane = { device: string; at: number; age: number; online: boolean; moment: Moment }

export const MAX_MOMENT = 24 * 1024

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const int = (v: unknown, hi: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= hi
const plain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const nullable = <T>(v: unknown, ok: (x: unknown) => x is T): v is T | null => v === null || ok(v)
const ENTITY = /^(app|[wr]:[A-Za-z0-9_-]{1,40})$/
const FIELD = /^(app|[wr]:[A-Za-z0-9_-]{1,40})\/[a-z-]{1,20}$/
const isEntity = (v: unknown): v is string => str(v, 60) && ENTITY.test(v)
const isField = (v: unknown): v is string => str(v, 80) && (v === 'calc' || FIELD.test(v))
const isStage = (v: unknown): v is Stage => STAGES.includes(v as Stage)

/** Checks everything. It comes from another device through a server, so nothing in it is trusted. */
export function parseMoment(raw: unknown): Moment | null {
  if (!plain(raw) || raw.v !== 1) return null
  const { name, rev, stage, view, panel, selected, anchor, zoom, drafts, caret, calc } = raw
  if (!str(name, 40) || !int(rev, 2 ** 40) || !isStage(stage) || !nullable(view, isStage)) return null
  if (panel !== null && !PANELS.includes(panel as never)) return null
  if (!nullable(selected, isEntity) || !nullable(anchor, isEntity)) return null
  if (typeof zoom !== 'number' || ![0.5, 0.75, 1, 1.25, 1.5].includes(zoom)) return null
  if (!plain(drafts) || Object.keys(drafts).length > 60) return null
  const cleanDrafts: Moment['drafts'] = {}
  for (const [key, d] of Object.entries(drafts)) {
    if (!isField(key) || key === 'calc' || !plain(d) || !str(d.text, 500) || !plain(d.from)) return null
    const { base, seen } = d.from
    if (!nullable(base, (x): x is string => str(x, 40) && /^[A-Za-z0-9_-]+$/.test(x)) || !int(seen, 2 ** 40)) return null
    cleanDrafts[key] = { text: d.text, from: { base, seen } }
  }
  let cleanCaret: Moment['caret'] = null
  if (caret !== null) {
    if (!plain(caret) || !isField(caret.field) || !int(caret.start, 500) || !int(caret.end, 500)) return null
    cleanCaret = { field: caret.field, start: caret.start, end: caret.end }
  }
  if (!plain(calc) || !str(calc.input, 500) || !Array.isArray(calc.tape) || calc.tape.length > 20) return null
  const tape: Moment['calc']['tape'] = []
  for (const t of calc.tape) {
    if (!plain(t) || !str(t.src, 500) || !str(t.out, 80)) return null
    tape.push({ src: t.src, out: t.out })
  }
  return { v: 1, name, rev, stage, view, panel: panel as Panel, selected, anchor, zoom, drafts: cleanDrafts, caret: cleanCaret, calc: { input: calc.input, tape } }
}

/** Keeps a moment inside the size limit by forgetting the oldest kept results first, never unfinished text. */
export function trim(m: Moment): Moment {
  let tape = m.calc.tape
  const size = () => new TextEncoder().encode(JSON.stringify({ ...m, calc: { ...m.calc, tape } })).length
  while (tape.length && size() > MAX_MOMENT) tape = tape.slice(1)
  return tape === m.calc.tape ? m : { ...m, calc: { ...m.calc, tape } }
}

/** The eight kinds of state the problem statement names, in its words and order. */
export const FACETS = ['position', 'text', 'stage', 'selection', 'calculation', 'navigation', 'permissions', 'actions'] as const
export type Facet = (typeof FACETS)[number]

/** One text per restorable part. Equal text means equal state, on any device and screen size. */
export function facets(m: Moment): Record<Exclude<Facet, 'permissions' | 'actions'>, string> {
  const drafts = Object.entries(m.drafts).map(([k, d]) => [k, d.text, d.from.base, d.from.seen]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1))
  return {
    position: JSON.stringify([m.anchor, m.zoom]),
    text: JSON.stringify([drafts, m.caret && [m.caret.field, m.caret.start, m.caret.end]]),
    stage: JSON.stringify(m.stage),
    selection: JSON.stringify(m.selected),
    calculation: JSON.stringify([m.calc.input, m.calc.tape.map((t) => [t.src, t.out])]),
    navigation: JSON.stringify([m.view ?? m.stage, m.panel]),
  }
}

export const signature = (m: Moment) => JSON.stringify(facets(m))

export async function fingerprint(m: Moment): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature(m))))
  return Array.from(d.slice(0, 4), (b) => b.toString(16).padStart(2, '0')).join(' ')
}

/** Is there anything in it worth continuing? */
export const isEmpty = (m: Moment) =>
  !Object.keys(m.drafts).length && !m.calc.input && !m.calc.tape.length && !m.selected && (m.view ?? m.stage) === 'data' && !m.caret
