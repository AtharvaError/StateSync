// The dashboard. On wide screens a 12-column grid with drag, resize and arrow keys; on phones one column.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { Look } from '../engine/replica'
import { WidgetBody } from './Chart'
import { act, addWidget, GRID, remove, TYPES, useModel, useSession, type Model, type Pos, type Widget } from './model'
import { setUi, useUi } from './ui'

const ROW = 56
const GAP = 8
const PHONE = 600
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
export const fit = (p: Pos): Pos => {
  const w = clamp(p.w, 2, GRID)
  const h = clamp(p.h, 2, 20)
  return { x: clamp(p.x, 0, GRID - w), y: clamp(p.y, 0, 400), w, h }
}
const same = (a: Pos, b: Pos) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h

export function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current!
    const measure = () => setWidth(el.clientWidth)
    measure()
    const o = new ResizeObserver(measure)
    o.observe(el)
    return () => o.disconnect()
  }, [])
  return [ref, width] as const
}

export function Canvas() {
  const session = useSession()
  const m = useModel()
  const ui = useUi()
  const [ref, width] = useWidth()
  const phone = width > 0 && width < PHONE
  const inner = phone ? width : width * ui.zoom
  const add = (type: Widget['type']) => setUi({ selected: addWidget(session, m, type), panel: 'widget' })

  return (
    <section className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Add a widget">
          {TYPES.map((t) => (
            <button key={t.id} className="btn" onClick={() => add(t.id)}>
              <span className="sr-only">Add </span><span aria-hidden="true" className="mr-1">+</span>{t.name}
            </button>
          ))}
        </div>
        {!phone && (
          <div className="flex items-center" role="group" aria-label="Zoom">
            <button className="btn" aria-label="Zoom out" disabled={ui.zoom <= 0.5} onClick={() => setUi({ zoom: Math.max(0.5, ui.zoom - 0.25) })}>−</button>
            <span className="w-14 text-center text-sm" aria-live="polite">{Math.round(ui.zoom * 100)}%</span>
            <button className="btn" aria-label="Zoom in" disabled={ui.zoom >= 1.5} onClick={() => setUi({ zoom: Math.min(1.5, ui.zoom + 0.25) })}>+</button>
          </div>
        )}
      </div>
      <div ref={ref} className="relative min-w-0 overflow-x-auto" data-testid="canvas" onClick={(e) => e.target === e.currentTarget && setUi({ selected: null })}>
        {m.widgets.length === 0 && <p className="rounded-2xl border-2 border-dashed border-iris/40 bg-white/60 p-10 text-center text-dim">No widgets yet. Add bars, a line, a number or a table above.</p>}
        {width > 0 && m.widgets.length > 0 && (phone ? (
          <ul className="flex flex-col gap-2">
            {m.widgets.map((w) => (
              <li key={w.id} data-anchor={w.id} style={{ height: Math.max(w.type === 'stat' ? 120 : 220, w.pos.h * 48) }}>
                <Card widget={w} model={m} />
              </li>
            ))}
          </ul>
        ) : (
          <div
            className="relative"
            style={{ width: inner, height: (Math.max(...m.widgets.map((w) => w.pos.y + w.pos.h)) + 2) * ROW * ui.zoom }}
            onClick={(e) => e.target === e.currentTarget && setUi({ selected: null })}
          >
            {m.widgets.map((w) => <Placed key={w.id} widget={w} model={m} cell={inner / GRID} row={ROW * ui.zoom} />)}
          </div>
        ))}
      </div>
      {!phone && m.widgets.length > 0 && <p className="text-sm text-dim">Drag a title to move, the corner to resize. Or focus a widget: arrow keys move it, Shift with arrows resizes.</p>}
    </section>
  )
}

/** A widget at its place on the grid. Moves are shown at once and saved once, when they end. */
function Placed({ widget: w, model, cell, row }: { widget: Widget; model: Model; cell: number; row: number }) {
  const session = useSession()
  const [moving, setMoving] = useState<{ pos: Pos; from: Look } | null>(null)
  const latest = useRef(moving)
  latest.current = moving
  const timer = useRef(0)
  const dragged = useRef(false)
  const pos = moving?.pos ?? w.pos
  const { selected } = useUi()

  function finish() {
    clearTimeout(timer.current)
    const now = latest.current
    if (!now) return
    latest.current = null
    setMoving(null)
    if (!same(now.pos, w.pos)) act(() => session.edit(w.id, 'pos', now.pos, undefined, now.from))
  }
  const finishRef = useRef(finish)
  finishRef.current = finish
  // Leaving the screen in the middle of a keyboard move must not lose it.
  useEffect(() => () => finishRef.current(), [])

  function begin(e: PointerEvent<HTMLElement>, resize: boolean) {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const start = { x: e.clientX, y: e.clientY, pos: w.pos, from: session.look(w.id, 'pos') }
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    setUi({ selected: w.id })
    const move = (ev: globalThis.PointerEvent) => {
      const dx = Math.round((ev.clientX - start.x) / cell)
      const dy = Math.round((ev.clientY - start.y) / row)
      const p = start.pos
      const next = { pos: fit(resize ? { ...p, w: Math.min(p.w + dx, GRID - p.x), h: p.h + dy } : { ...p, x: p.x + dx, y: p.y + dy }), from: start.from }
      if (!same(next.pos, p)) dragged.current = true
      latest.current = next
      setMoving(next)
    }
    const stop = (ev: Event) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', stop)
      el.removeEventListener('pointercancel', stop)
      setTimeout(() => (dragged.current = false), 0) // after the click that follows a drag
      if (ev.type === 'pointercancel') {
        latest.current = null
        setMoving(null)
      } else finishRef.current()
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', stop)
    el.addEventListener('pointercancel', stop)
  }

  function keys(e: KeyboardEvent) {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (!d) return false
    e.preventDefault()
    const p = latest.current?.pos ?? w.pos
    const next = { pos: fit(e.shiftKey ? { ...p, w: Math.min(p.w + d[0]!, GRID - p.x), h: p.h + d[1]! } : { ...p, x: p.x + d[0]!, y: p.y + d[1]! }), from: latest.current?.from ?? session.look(w.id, 'pos') }
    latest.current = next
    setMoving(next)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => finishRef.current(), 600) as unknown as number
    return true
  }

  return (
    <div className="absolute" style={{ left: pos.x * cell + GAP / 2, top: pos.y * row + GAP / 2, width: pos.w * cell - GAP, height: pos.h * row - GAP, zIndex: moving ? 3 : selected === w.id ? 2 : undefined }} onClickCapture={(e) => dragged.current && e.stopPropagation()} data-widget={w.id} data-anchor={w.id} data-pos={`${pos.x},${pos.y},${pos.w},${pos.h}`}>
      <Card widget={w} model={model} onKeys={keys} onBlur={finish} drag={(e) => begin(e, false)} resize={(e) => begin(e, true)} place={pos} />
    </div>
  )
}

type CardProps = {
  widget: Widget
  model: Model
  onKeys?: (e: KeyboardEvent) => boolean
  onBlur?: () => void
  drag?: (e: PointerEvent<HTMLElement>) => void
  resize?: (e: PointerEvent<HTMLElement>) => void
  place?: Pos
}

function Card({ widget: w, model, onKeys, onBlur, drag, resize, place }: CardProps) {
  const session = useSession()
  const { selected, panel } = useUi()
  const on = selected === w.id
  const card = useRef<HTMLElement>(null)
  // On small screens the settings cover the lower part, so bring the widget they belong to above them.
  useEffect(() => {
    if (on && panel === 'widget' && matchMedia('(width < 64rem)').matches) card.current?.scrollIntoView({ block: 'start' })
  }, [on, panel])
  const kind = TYPES.find((t) => t.id === w.type)!.name.toLowerCase()
  const open = () => setUi({ selected: w.id, panel: 'widget' })
  return (
    <article
      ref={card}
      tabIndex={0}
      aria-label={`${w.title || 'Untitled'}, ${kind}${place ? `, column ${place.x + 1}, row ${place.y + 1}, ${place.w} wide, ${place.h} high` : ''}${on ? ', selected' : ''}. Press Enter to edit.`}
      className={`relative flex h-full scroll-mt-3 flex-col overflow-hidden rounded-xl border bg-white transition-shadow duration-200 ${on ? 'border-violet shadow-lg shadow-violet/20 outline-2 -outline-offset-2 outline-violet' : 'border-line shadow-sm hover:shadow-md'}`}
      onClick={open}
      onBlur={onBlur}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || onKeys?.(e)) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          open()
        } else if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault()
          remove(session, w.id, w.title || 'Widget')
          if (on) setUi({ selected: null })
        }
      }}
    >
      <h3 className={`min-h-11 shrink-0 truncate px-3 pt-2.5 text-sm font-semibold ${drag ? 'cursor-grab touch-none select-none active:cursor-grabbing' : ''}`} onPointerDown={drag} data-handle="move">
        {w.title || <span className="font-normal text-dim">Untitled</span>}
      </h3>
      <div className="min-h-0 flex-1">
        <WidgetBody widget={w} model={model} />
      </div>
      {resize && (
        <span className="absolute right-0 bottom-0 flex size-8 cursor-nwse-resize touch-none items-end justify-end p-1" onPointerDown={resize} data-handle="size" aria-hidden="true">
          <svg width="10" height="10" viewBox="0 0 10 10" stroke="var(--color-dim)"><path d="M9 1 1 9M9 5 5 9" /></svg>
        </span>
      )}
    </article>
  )
}

/** The finished dashboard: nothing can be moved, every value can be read. */
export function Preview({ model: m, asTable }: { model: Model; asTable: boolean }) {
  const [ref, width] = useWidth()
  const phone = width < PHONE
  return (
    <div ref={ref} className="min-w-0" data-testid="preview">
      {width > 0 && (
        <div className={phone ? 'flex flex-col gap-2' : 'relative'} style={phone ? undefined : { height: Math.max(0, ...m.widgets.map((w) => w.pos.y + w.pos.h)) * ROW }}>
          {m.widgets.map((w) => (
            <figure
              key={w.id}
              data-anchor={w.id}
              className="flex flex-col overflow-hidden rounded-xl border border-line bg-white shadow-sm"
              style={phone ? { height: Math.max(w.type === 'stat' && !asTable ? 120 : 220, w.pos.h * 48) } : { position: 'absolute', left: (w.pos.x * width) / GRID + GAP / 2, top: w.pos.y * ROW + GAP / 2, width: (w.pos.w * width) / GRID - GAP, height: w.pos.h * ROW - GAP }}
            >
              <figcaption className="shrink-0 truncate px-3 pt-2 pb-1 text-sm font-semibold">{w.title || 'Untitled'}</figcaption>
              <div className="min-h-0 flex-1">
                <WidgetBody widget={w} model={m} interactive asTable={asTable} />
              </div>
            </figure>
          ))}
        </div>
      )}
    </div>
  )
}
