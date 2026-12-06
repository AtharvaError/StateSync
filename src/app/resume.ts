// Recording the moment, and rebuilding it. The check afterwards reads the real screen, not the data it was built from.
import { openDB } from 'idb'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { COLUMNS, STAGES } from '../engine/op'
import { deviceName } from '../sync/device'
import { STEPS } from '../sync/protocol'
import { FACETS, facets, fingerprint, isEmpty, parseMoment, signature, trim, type Facet, type Lane, type Moment } from '../sync/moment'
import type { Session } from '../sync/session'
import { read, type Model } from './model'
import { shownPanel } from './Panels'
import { getUi, onUi, setUi, type Stage, type Ui } from './ui'

const LINE = 100 // px from the top: what crosses this line is "where you are"
const LOCAL_MS = 150
const SEND_MS = 300
const SEND_MAX_MS = 1_000
const HANDS_MS = 2_000 // long enough for a fling to come to rest

// --- reading the screen -------------------------------------------------------

const anchors = () => [...document.querySelectorAll<HTMLElement>('[data-anchor]')]
const panelTop = () => {
  const p = document.querySelector('[data-testid=panel]')
  return p && getComputedStyle(p).position === 'fixed' ? p.getBoundingClientRect().top : innerHeight
}
/** Enough of it on screen, above any sheet, to say "this is what you are looking at". */
function visible(id: string): boolean {
  return anchors().some((e) => {
    if (e.dataset.anchor !== id) return false
    const r = e.getBoundingClientRect()
    const seen = Math.min(r.bottom, panelTop()) - Math.max(r.top, 0)
    return r.height > 0 && seen >= Math.min(40, r.height * 0.5)
  })
}
function focusedField(): HTMLInputElement | HTMLTextAreaElement | null {
  const e = document.activeElement
  return (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) && e.dataset.field ? e : null
}
function currentAnchor(): string | null {
  // The place you are typing counts more than what happens to be at the top.
  const f = focusedField()
  const own = f?.closest<HTMLElement>('[data-anchor]')?.dataset.anchor
  return own ?? topAnchor()
}
function topAnchor(): string | null {
  if (scrollY < 40) return null
  return anchors().find((e) => e.getBoundingClientRect().bottom > LINE && e.getBoundingClientRect().top < innerHeight)?.dataset.anchor ?? null
}
function currentCaret(): Moment['caret'] {
  const f = focusedField()
  return f ? { field: f.dataset.field!, start: f.selectionStart ?? f.value.length, end: f.selectionEnd ?? f.value.length } : null
}

/** Something covers the screen. What is behind it has not changed, and leaving a field for it is not finishing it. */
export const covered = () => document.querySelector('dialog[open]') !== null

export function capture(session: Session): Moment {
  const ui = getUi()
  const m = read(session)
  return trim({
    v: 1,
    name: deviceName(),
    rev: session.replica!.state.rev,
    stage: m.stage,
    view: ui.view,
    panel: shownPanel(ui, m),
    selected: ui.selected,
    anchor: currentAnchor(),
    zoom: ui.zoom,
    drafts: ui.drafts,
    caret: currentCaret(),
    calc: ui.calc,
  })
}

/** What this screen really shows, read from the page itself wherever the page shows it. */
function observe(session: Session, expected: Moment): Moment {
  const now = capture(session)
  const at = document.querySelector<HTMLElement>('main[data-view]')?.dataset.view
  const panel = document.querySelector<HTMLElement>('[data-testid=panel]')?.dataset.panel ?? null
  const input = (key: string) => document.querySelector<HTMLInputElement>(`[data-field="${CSS.escape(key)}"]`)
  const drafts = { ...now.drafts }
  for (const key of Object.keys(drafts)) {
    const shown = input(key)
    if (shown) drafts[key] = { ...drafts[key]!, text: shown.value }
  }
  const tape = [...document.querySelectorAll<HTMLElement>('[data-testid=tape] li')].map((li) => ({ src: li.dataset.src!, out: li.dataset.out! }))
  return {
    ...now,
    view: STAGES.includes(at as Stage) ? (at as Stage) : null,
    panel: panel as Moment['panel'],
    // What can be seen, whatever has the focus: a focused field far below the screen is not "where you are".
    anchor: expected.anchor !== null && visible(expected.anchor) ? expected.anchor : topAnchor(),
    drafts,
    calc: input('calc') ? { input: input('calc')!.value, tape } : now.calc,
  }
}

// --- rebuilding ---------------------------------------------------------------

export type Line = { facet: Facet; ok: boolean; note: string }
export type Receipt = { from: string; lines: Line[]; theirs: string; ours: string; match: boolean; undo: Ui | null }

const frame = () => new Promise<void>((r) => (document.visibilityState === 'hidden' ? setTimeout(r, 16) : requestAnimationFrame(() => r())))
async function until(done: () => boolean, ms: number) {
  for (const end = performance.now() + ms; performance.now() < end; await frame()) if (done()) return true
  return done()
}

/** `interrupted`: someone has started using the screen. From then on it is theirs, and nothing more is moved or focused. */
export async function restore(session: Session, m: Moment, offerUndo: boolean, interrupted: () => boolean, already = false): Promise<Receipt> {
  const before = getUi()
  if (!already) setUi(asUi(m))
  await until(() => interrupted() || document.querySelector<HTMLElement>('main[data-view]')?.dataset.view === (m.view ?? m.stage), 2_000)
  const place = () => {
    const target = m.anchor === null ? null : anchors().find((e) => e.dataset.anchor === m.anchor)
    if (target) scrollBy(0, target.getBoundingClientRect().top - Math.min(LINE - 40, innerHeight / 4))
    else if (m.anchor === null) scrollTo(0, 0)
  }
  if (m.anchor !== null) await until(() => interrupted() || anchors().some((e) => e.dataset.anchor === m.anchor), 1_000)
  if (!interrupted()) place()
  if (interrupted()) {
    // nothing: the person is already doing something
  } else if (m.caret) {
    const field = () => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-field="${CSS.escape(m.caret!.field)}"]`)
    if ((await until(() => interrupted() || field() !== null, 1_500)) && !interrupted()) {
      const f = field()!
      f.focus({ preventScroll: true })
      f.setSelectionRange(Math.min(m.caret.start, f.value.length), Math.min(m.caret.end, f.value.length))
      // Inside a sheet only the sheet scrolls. On the page, only if the field is out of sight.
      const r = f.getBoundingClientRect()
      const sheet = f.closest('[data-testid=panel]')?.lastElementChild
      if (sheet) {
        const b = sheet.getBoundingClientRect()
        if (r.top < b.top || r.bottom > b.bottom) sheet.scrollTop += r.top - b.top - b.height / 3
      } else if (r.top < 0 || r.bottom > panelTop()) f.scrollIntoView({ block: 'center' })
    }
  } else (document.activeElement as HTMLElement | null)?.blur?.()
  await until(() => interrupted() || signature(observe(session, m)) === signature(m), 1_500)
  return check(session, m, offerUndo ? before : null)
}

async function check(session: Session, m: Moment, undo: Ui | null): Promise<Receipt> {
  const now = observe(session, m)
  const want = facets(m)
  const have = facets(now)
  const alive = (id: string | null) => id === null || session.get(id, 'alive') === true
  const note: Record<keyof typeof want, string> = {
    position: alive(m.anchor === 'app' ? null : m.anchor) ? 'not in view on this screen' : 'that item was deleted since',
    text: 'could not be fully rebuilt',
    stage: `the workflow has moved to ${now.stage}`,
    selection: 'that widget was deleted since',
    calculation: 'could not be rebuilt',
    navigation: m.panel === 'widget' && !alive(m.selected) ? 'that widget was deleted since' : 'could not be rebuilt',
  }
  const gone = !alive(m.selected)
  const lines = FACETS.map((facet): Line => {
    if (facet === 'permissions' || facet === 'actions') return { facet, ok: false, note: '' } // asked live, see asked()
    const ok = have[facet] === want[facet] && !(facet === 'selection' && gone)
    return { facet, ok, note: ok ? '' : note[facet] }
  })
  const [theirs, ours] = [await fingerprint(m), await fingerprint(now)]
  return { from: m.name, lines, theirs, ours, match: theirs === ours && !gone, undo }
}

/** Never restored: what the server says right now. Permissions may have changed, and an action may have been finished elsewhere. */
export function asked(session: Session, facet: 'permissions' | 'actions'): Line {
  const { access, link } = session.status
  const connected = access !== 'unknown' && (link === 'live' || link === 'http')
  if (facet === 'permissions') return { facet, ok: connected, note: connected ? `checked now: ${access}` : 'will be checked when connected' }
  const p = session.publishing
  if (!connected || !p) return { facet, ok: false, note: 'will be checked when connected' }
  const a = p.action
  return { facet, ok: true, note: a?.status === 'running' ? `publishing, ${a.done} of ${STEPS.length} steps done, can be continued` : 'checked now: nothing is in progress' }
}

// --- describing ---------------------------------------------------------------

const PLACE: Record<Stage, string> = { data: 'Data', design: 'Design', review: 'Review', publish: 'Publish' }
const FIELD: Record<string, string> = { title: 'the title', formula: 'the formula', label: 'the label', name: 'the dashboard name' }

export function fieldName(session: Session, m: Model, key: string): string {
  if (key === 'calc') return 'the calculator'
  const [entity = '', field = ''] = key.split('/')
  const title = String(session.get(entity, entity.startsWith('w:') ? 'title' : 'label') || '')
  if (entity === 'app') return field === 'name' ? 'the dashboard name' : `the name of column ${(COLUMNS as readonly string[]).indexOf(field.slice(4)) + 1}`
  const column = m.columns.find((c) => c.key === field)?.name
  if (entity.startsWith('r:')) return `${column ?? FIELD[field] ?? field} in row ${title ? `“${title}”` : 'without a label'}`
  return `${FIELD[field] ?? field} of ${title ? `“${title}”` : 'an untitled widget'}`
}

/** One sentence built from what is recorded. No guessing. */
export function sentence(session: Session, m: Moment): string {
  const model = read(session)
  const where = `You were in ${PLACE[m.view ?? m.stage]}`
  if (m.caret && m.caret.field !== 'calc') return `${where}, ${m.drafts[m.caret.field] ? 'typing' : 'at'} ${fieldName(session, model, m.caret.field)}.`
  if (m.caret?.field === 'calc') return `${where}, working something out.`
  const w = model.widgets.find((x) => x.id === m.selected)
  return w ? `${where}, with “${w.title || 'Untitled'}” selected.` : `${where}.`
}

export const ago = (ms: number) => (ms < 60_000 ? 'just now' : ms < 3_600_000 ? `${Math.floor(ms / 60_000)} min ago` : ms < 86_400_000 ? `${Math.floor(ms / 3_600_000)} h ago` : ms < 172_800_000 ? 'yesterday' : `${Math.floor(ms / 86_400_000)} days ago`)

/** What other devices changed after that moment, newest first. */
export function since(session: Session, lane: Pick<Lane, 'device' | 'moment'>): string[] {
  const model = read(session)
  const ops = [...session.replica!.state.ops.values()].slice(lane.moment.rev)
  const seen = new Set<string>()
  const out: string[] = []
  for (const o of ops.reverse()) {
    if (o.kind !== 'set' || o.device === lane.device || session.replica!.state.status.get(o.id) !== 'applied') continue
    const key = `${o.entity}/${o.field}`
    if (seen.has(key) || o.field === 'pos' || o.field === 'stage') continue
    seen.add(key)
    const what = o.field === 'alive' ? `${o.entity.startsWith('w:') ? 'a widget' : 'a row'} was ${o.value ? 'added' : 'deleted'}` : `${fieldName(session, model, key)} changed`
    out.push(what[0]!.toUpperCase() + what.slice(1))
  }
  return out
}

// --- keeping ------------------------------------------------------------------

const db = (ws: string) => openDB<{ m: { key: string; value: unknown } }>(`ss-moment-${ws}`, 1, { upgrade: (d) => void d.createObjectStore('m') })
/** In the tab at once, and on the device crash-safe. Always both: on a reload the tab's copy wins. */
async function keepLocally(ws: string, m: Moment) {
  try {
    sessionStorage.setItem(tabKey(ws), JSON.stringify(m))
  } catch {
    // full or blocked; the database below still keeps it
  }
  try {
    const d = await db(ws)
    await d.put('m', m, 'me')
    d.close()
  } catch (e) {
    console.warn('The moment could not be kept on this device.', e)
  }
}
async function keptLocally(ws: string): Promise<Moment | null> {
  try {
    const d = await db(ws)
    const m = parseMoment(await d.get('m', 'me'))
    d.close()
    return m
  } catch {
    return null
  }
}
const tabKey = (ws: string) => `ss-moment-${ws}`
function keptInTab(ws: string): Moment | null {
  try {
    return parseMoment(JSON.parse(sessionStorage.getItem(tabKey(ws)) ?? 'null'))
  } catch {
    return null
  }
}
const DISMISSED = (ws: string) => `ss-dismissed-${ws}`

/** What only this device can change. The shared workflow step moves by itself when another device moves it. */
const handMade = (m: Moment) => signature({ ...m, stage: 'data', view: m.view ?? 'data' })

const opened = new WeakMap<Session, Moment | null>()
const asUi = (m: Moment) => ({ view: m.view ?? m.stage, panel: m.panel, selected: m.selected, zoom: m.zoom, drafts: m.drafts, calc: m.calc })

/** Before the first paint: this tab's own moment, or this device's if no other tab is already using it. */
export async function openOwnMoment(session: Session): Promise<void> {
  if (opened.has(session)) return
  const m = keptInTab(session.me.ws) ?? (session.leading ? await keptLocally(session.me.ws) : null)
  const use = m && !isEmpty(m) ? m : null
  opened.set(session, use)
  if (use) setUi(asUi(use))
}

// --- the hook -----------------------------------------------------------------

/** Records this screen's moment, brings back its own on opening, and offers one from another device when that is newer. */
export function useResume(session: Session) {
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [offer, setOffer] = useState<Lane | null>(null)
  const lanes = useSyncExternalStore(session.subscribe, () => session.lanes)
  const ready = useRef(false)
  // Only a person moves the moment on. Rebuilding a screen, or data arriving, is not activity.
  const touched = useRef(-Infinity) // when a person last did something
  const last = useRef('')
  const soon = useRef(() => {})
  const considered = useRef(false)
  const offering = useRef(false)
  const others = useRef({ at: 0, heard: 0 }) // the newest moment of another device, and when this screen learned of it
  offering.current = offer !== null
  const newest = Math.max(0, ...(lanes ?? []).filter((l) => l.device !== session.me.device).map((l) => l.at))
  if (newest !== others.current.at) others.current = { at: newest, heard: performance.now() }

  async function bring(m: Moment, undo: boolean, already = false) {
    ready.current = false
    const began = performance.now()
    const interrupted = () => touched.current > began
    try {
      return await restore(session, m, undo, interrupted, already)
    } finally {
      // What was rebuilt is not news. But what somebody did meanwhile is, so it must not be swallowed.
      last.current = interrupted() ? handMade(m) : handMade(capture(session))
      if (!interrupted()) touched.current = -Infinity
      ready.current = true // whatever happened, or nothing would be recorded from here on
      if (interrupted()) soon.current()
    }
  }

  // Opening: the screen already shows it (see openOwnMoment); place, focus and the check remain.
  useEffect(() => {
    let live = true
    void (async () => {
      const own = opened.get(session)
      if (own) {
        const r = await bring(own, false, true)
        // Somebody who is already doing something does not need a report about it.
        if (live && touched.current < 0) setReceipt({ ...r, from: '' })
      } else {
        last.current = handMade(capture(session))
        ready.current = true
      }
    })()
    return () => {
      live = false
    }
  }, [session])

  // Recording: soon to this device, a little later to the others, and at once when the screen goes away.
  useEffect(() => {
    let local = 0
    let send = 0
    let waitingSince = 0
    let pending: Moment | null = null
    const keep = () => {
      clearTimeout(local)
      local = 0
      if (!ready.current || !session.replica || covered()) return
      const m = capture(session)
      const s = handMade(m)
      const active = performance.now() - touched.current <= HANDS_MS
      // Back here in exactly the same state is still "I was here last", if another device was used in between.
      // Only a touch after hearing of it counts. One before would claim to be later than something that came after it.
      // And only while the touch is fresh: news of something later may already be on its way.
      const own = session.lanes?.find((l) => l.device === session.me.device)?.at ?? 0
      const returned = performance.now() - touched.current < 2 * LOCAL_MS && !offering.current && others.current.at > own && touched.current > others.current.heard
      if (s === last.current && !returned) return
      last.current = s
      if (!active) return
      pending = m
      void keepLocally(session.me.ws, m)
      const now = performance.now()
      if (!waitingSince) waitingSince = now
      clearTimeout(send)
      send = setTimeout(flush, Math.max(0, Math.min(SEND_MS, SEND_MAX_MS - (now - waitingSince)))) as unknown as number
    }
    const flush = () => {
      clearTimeout(send)
      waitingSince = 0
      if (pending) session.setMoment(pending)
      pending = null
    }
    const note = () => {
      if (!local) local = setTimeout(keep, LOCAL_MS) as unknown as number
    }
    soon.current = note
    const leaving = () => {
      keep()
      flush()
    }
    const hidden = () => document.visibilityState === 'hidden' && leaving()
    const touch = (e: Event) => {
      if (!e.isTrusted) return
      touched.current = performance.now()
      note() // decided because of this touch, not when something happens to arrive later
    }
    const HANDS = ['keydown', 'pointerdown', 'wheel', 'touchmove', 'beforeinput'] as const
    for (const e of HANDS) addEventListener(e, touch, { capture: true, passive: true })
    const off = onUi(note)
    const offModel = session.subscribe(note)
    for (const e of ['selectionchange', 'focusin', 'focusout', 'input']) document.addEventListener(e, note)
    addEventListener('scroll', note, { passive: true })
    document.addEventListener('visibilitychange', hidden)
    addEventListener('pagehide', leaving)
    return () => {
      leaving()
      clearTimeout(local)
      clearTimeout(send)
      off()
      offModel()
      for (const e of ['selectionchange', 'focusin', 'focusout', 'input']) document.removeEventListener(e, note)
      for (const e of HANDS) removeEventListener(e, touch, { capture: true })
      removeEventListener('scroll', note)
      document.removeEventListener('visibilitychange', hidden)
      removeEventListener('pagehide', leaving)
    }
  }, [session])

  // Offering: once when the first news arrives, and again each time the screen comes back into view.
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') considered.current = false
    }
    document.addEventListener('visibilitychange', again)
    return () => document.removeEventListener('visibilitychange', again)
  }, [])
  useEffect(() => {
    if (!lanes || considered.current) return
    considered.current = true
    const mine = lanes.find((l) => l.device === session.me.device)?.at ?? 0
    const best = lanes.find((l) => l.device !== session.me.device && !isEmpty(l.moment))
    if (!best || best.at <= mine || best.at <= Number(localStorage.getItem(DISMISSED(session.me.ws)) ?? 0)) return
    if (signature(best.moment) === signature(capture(session))) return
    setOffer(best)
  }, [lanes, session])

  const dismiss = () => {
    if (offer) localStorage.setItem(DISMISSED(session.me.ws), String(offer.at))
    setOffer(null)
  }
  return {
    offer,
    receipt,
    /** Continues here from another device, with its newest moment. */
    take: async (device: string) => {
      const lane = session.lanes?.find((l) => l.device === device)
      setOffer(null)
      if (!lane) return
      localStorage.setItem(DISMISSED(session.me.ws), String(lane.at))
      setReceipt(null)
      setReceipt(await bring(lane.moment, true))
      // From here on this device holds the moment, so others can continue from it.
      const m = capture(session)
      void keepLocally(session.me.ws, m)
      session.setMoment(m)
    },
    /** Continues from a moment that came by Light Beam. */
    continueFrom: async (m: Moment) => {
      setOffer(null)
      setReceipt(null)
      setReceipt(await bring(m, true))
      const now = capture(session)
      void keepLocally(session.me.ws, now)
      session.setMoment(now)
    },
    undo: async () => {
      const old = receipt?.undo
      setReceipt(null)
      if (old) setUi(old)
    },
    dismiss,
    close: () => setReceipt(null),
  }
}
export type Resume = ReturnType<typeof useResume>
