// "While you were away": what other devices changed between this device leaving and coming back.
import { useEffect, useState } from 'react'
import { COLUMNS, type Value } from '../engine/op'
import type { State } from '../engine/state'
import type { Session } from '../sync/session'
import { COLORS, nameOf, TYPES, type Model } from './model'

export type Change = { device: string; entity: string; field: string; value: Value; rev: number }

/**
 * Fields whose current value another device set after `from` and no later than `to`, newest first.
 * Only what still stands counts: an edit that was overwritten, or lost a conflict, is not news.
 */
export function changesSince(state: State, from: number, to: number, me: string): Change[] {
  const out: Change[] = []
  for (const [key, f] of state.fields) {
    if (f.rev <= from || f.rev > to || f.device === me) continue
    const at = key.indexOf('/')
    out.push({ device: f.device, entity: key.slice(0, at), field: key.slice(at + 1), value: f.value, rev: f.rev })
  }
  return out.sort((a, b) => b.rev - a.rev)
}

export type Group = { device: string; who: string; lines: string[]; count: number }
const MAX_LINES = 5

/** The changes in words, one group per device. Things that were added or deleted are one line, not one per field. */
export function describe(session: Session, m: Model, changes: Change[]): Group[] {
  const groups = new Map<string, Change[]>()
  for (const c of changes) groups.set(c.device, [...(groups.get(c.device) ?? []), c])
  return [...groups].map(([device, list]) => {
    const life = new Map(list.filter((c) => c.field === 'alive').map((c) => [c.entity, c.value === true]))
    const lines: string[] = []
    const name = (e: string) => String(session.get(e, e.startsWith('w:') ? 'title' : 'label') || '')
    const things = (born: boolean, prefix: string, one: string, many: string) => {
      const ids = [...life].filter(([e, b]) => b === born && e.startsWith(prefix)).map(([e]) => e)
      if (!ids.length) return
      const named = ids.map(name).filter(Boolean)
      const verb = born ? 'added' : 'deleted'
      lines.push(ids.length <= 3 && named.length === ids.length ? `${verb} ${one} ${named.map((n) => `“${n}”`).join(', ')}` : `${verb} ${ids.length} ${many}`)
    }
    things(true, 'w:', 'the widget', 'widgets')
    things(true, 'r:', 'the row', 'rows')
    things(false, 'w:', 'the widget', 'widgets')
    things(false, 'r:', 'the row', 'rows')
    const moved = new Set(list.filter((c) => c.field === 'pos' && !life.has(c.entity)).map((c) => c.entity)).size
    if (moved) lines.push(`moved or resized ${moved === 1 ? 'a widget' : `${moved} widgets`}`)
    for (const c of list) {
      if (c.field === 'alive' || c.field === 'pos' || life.has(c.entity)) continue
      lines.push(edit(c, m, name(c.entity)))
    }
    const shown = lines.slice(0, MAX_LINES)
    if (lines.length > MAX_LINES) shown.push(`and ${lines.length - MAX_LINES} more`)
    const who = nameOf(session, device)
    return { device, who: who[0]!.toUpperCase() + who.slice(1), lines: shown, count: lines.length }
  })
}

const number = (key: string) => (COLUMNS as readonly string[]).indexOf(key) + 1
const show = (v: Value) => (typeof v === 'number' ? v.toLocaleString() : v === '' ? 'empty' : `“${String(v)}”`)

function edit(c: Change, m: Model, title: string): string {
  const it = title ? `“${title}”` : c.entity.startsWith('w:') ? 'an untitled widget' : 'a row without a label'
  if (c.entity === 'app') {
    if (c.field === 'name') return `renamed the dashboard to ${show(c.value)}`
    if (c.field === 'stage') return `moved the work on to ${String(c.value)[0]!.toUpperCase()}${String(c.value).slice(1)}`
    return `renamed column ${number(c.field.slice(4))} to ${show(c.value)}`
  }
  if (c.entity.startsWith('r:')) {
    if (c.field === 'label') return `renamed a row to ${show(c.value)}`
    const column = m.columns.find((x) => x.key === c.field)?.name ?? `column ${number(c.field)}`
    return `set ${column} in row ${it} to ${show(c.value)}`
  }
  if (c.field === 'title') return `renamed a widget to ${show(c.value)}`
  if (c.field === 'formula') return `changed the formula of ${it} to ${c.value === '' ? 'nothing' : String(c.value)}`
  if (c.field === 'color') return `coloured ${it} ${COLORS[String(c.value)]?.name ?? String(c.value)}`
  if (c.field === 'type') return `turned ${it} into ${TYPES.find((t) => t.id === c.value)?.name ?? String(c.value)}`
  return `changed ${c.field} of ${it}`
}

/** Away is: this tab opened again over a copy kept from before, or the tab was hidden for a while. */
const HIDDEN_MS = 30_000
export type Span = { from: number; to: number | null }

export function useAway(session: Session) {
  const [span, setSpan] = useState<Span | null>(() => (session.openedRev ? { from: session.openedRev, to: null } : null))
  useEffect(() => {
    let hiddenAt = 0
    let rev = 0
    const look = () => {
      if (document.hidden) {
        hiddenAt = performance.now()
        rev = session.replica?.state.rev ?? 0
      } else if (hiddenAt && performance.now() - hiddenAt >= HIDDEN_MS) setSpan((s) => (s && s.to === null ? s : { from: rev, to: null }))
    }
    addEventListener('visibilitychange', look)
    return () => removeEventListener('visibilitychange', look)
  }, [session])
  // Back means doing something here. From then on, what arrives is seen as it happens, so it is not "while you were away".
  const open = span !== null && span.to === null
  useEffect(() => {
    if (!open) return
    const freeze = () => setSpan((s) => (s && s.to === null ? { ...s, to: session.replica?.state.rev ?? s.from } : s))
    const hands = ['keydown', 'pointerdown'] as const
    for (const k of hands) addEventListener(k, freeze, { capture: true })
    return () => {
      for (const k of hands) removeEventListener(k, freeze, { capture: true })
    }
  }, [open, session])
  return { span, dismiss: () => setSpan(null) }
}
export type Away = ReturnType<typeof useAway>
