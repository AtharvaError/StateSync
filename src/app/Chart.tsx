// Charts, drawn as SVG at their real pixel size. One series each, so the title says what is plotted.
// Every value is also in a table for screen readers, and can be shown as a table.
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { COLORS, compute, headline, type Model, type Widget } from './model'

const full = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
export const exact = (n: number | null) => (n === null ? 'no value' : full.format(n))
export const short = (n: number | null) => (n === null ? '–' : Math.abs(n) >= 10_000 ? compact.format(n) : full.format(n))

/** Three to five clean steps that contain zero. */
export function ticks(lo: number, hi: number): number[] {
  const min = Math.min(0, lo)
  const max = Math.max(0, hi)
  const span = max - min || 1
  const raw = span / 4
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= raw * 0.999)!
  const first = Math.floor(min / step + 1e-9)
  const last = Math.ceil(max / step - 1e-9)
  return Array.from({ length: Math.max(last, first + 1) - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)))
}

export function WidgetBody({ widget: w, model: m, interactive = false, asTable = false }: { widget: Widget; model: Model; interactive?: boolean; asTable?: boolean }) {
  const r = compute(w, m)
  if (!r.ok) return <p className="p-3 text-sm break-words text-dim">{r.error}</p>
  if (w.type === 'stat' && !asTable) {
    const v = headline(r)
    return (
      <p className="flex h-full min-h-0 items-center overflow-hidden px-3 pb-2 text-4xl font-semibold" title={exact(v)}>
        {short(v)}
      </p>
    )
  }
  const labels = r.kind === 'rows' ? m.rows.map((row) => row.label || 'Unnamed') : ['Value']
  const values = r.kind === 'rows' ? r.values : [r.value]
  if (w.type === 'table' || asTable) return <DataTable labels={labels} values={values} title={w.title} />
  if (!values.some((v) => v !== null)) return <p className="p-3 text-sm text-dim">No values to show yet.</p>
  return <Plot kind={w.type === 'line' ? 'line' : 'bar'} labels={labels} values={values} color={COLORS[w.color]?.hex ?? COLORS.blue!.hex} title={w.title} interactive={interactive} />
}

function DataTable({ labels, values, title, hidden }: { labels: string[]; values: (number | null)[]; title: string; hidden?: boolean }) {
  const table = (
    <table className="w-full text-sm">
      <caption className="sr-only">{title}</caption>
      <tbody>
        {labels.map((l, i) => (
          <tr key={i} className="border-t border-line">
            <th scope="row" className="max-w-0 truncate px-3 py-1 text-left font-normal text-dim">{l}</th>
            <td className="px-3 py-1 text-right">{values[i] === null ? '–' : full.format(values[i]!)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
  return hidden ? <div className="sr-only">{table}</div> : (
    <div className="relative h-full overflow-auto" tabIndex={0} role="region" aria-label={`${title}, table`}>
      {table}
    </div>
  )
}

type PlotProps = { kind: 'bar' | 'line'; labels: string[]; values: (number | null)[]; color: string; title: string; interactive: boolean }

function Plot({ kind, labels, values, color, title, interactive }: PlotProps) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [at, setAt] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = box.current!
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const o = new ResizeObserver(measure)
    o.observe(el)
    return () => o.disconnect()
  }, [])

  const nums = values.filter((v): v is number => v !== null)
  const marks = ticks(nums.reduce((a, b) => Math.min(a, b)), nums.reduce((a, b) => Math.max(a, b)))
  const lo = marks[0]!
  const hi = marks.at(-1)!
  const big = Math.max(Math.abs(lo), Math.abs(hi)) >= 10_000
  const tick = (n: number) => (big ? compact.format(n) : full.format(n))
  const left = Math.max(...marks.map((t) => tick(t).length)) * 7 + 14
  const pad = { top: 18, right: 12, bottom: 24 }
  const W = Math.max(0, size.w - left - pad.right)
  const H = Math.max(0, size.h - pad.top - pad.bottom)
  const n = values.length
  const band = n ? W / n : 0
  const cx = (i: number) => left + band * (i + 0.5)
  const y = (v: number) => pad.top + H * (1 - (v - lo) / (hi - lo))
  const bar = Math.max(1, Math.min(24, band - 2)) // never fill the slot: air between bars
  const every = Math.max(1, Math.ceil((Math.max(1, ...labels.map((l) => Math.min(l.length, 8))) * 6.5 + 8) / Math.max(1, band)))
  const steps = H < 90 ? marks.filter((_, i) => i % 2 === 0) : marks
  const best = values.indexOf(nums.reduce((a, b) => Math.max(a, b)))
  const named = kind === 'bar' ? best : values.findLastIndex((v) => v !== null) // label one mark, not all of them

  const near = (e: PointerEvent<SVGSVGElement>) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left
    setAt(x < left || x > left + W ? null : Math.max(0, Math.min(n - 1, Math.floor((x - left) / band))))
  }
  const keys = (e: KeyboardEvent) => {
    if (!interactive) return
    const move = { ArrowRight: 1, ArrowLeft: -1, Home: -Infinity, End: Infinity }[e.key]
    if (move !== undefined) {
      e.preventDefault()
      setAt((i) => Math.max(0, Math.min(n - 1, i === null ? (move > 0 && move !== Infinity ? 0 : n - 1) : i + move)))
    } else if (e.key === 'Escape') setAt(null)
  }
  // Rounded at the data end, square at the baseline.
  const column = (i: number, v: number) => {
    const x = cx(i) - bar / 2
    const base = y(0)
    const end = y(v)
    const r = Math.min(4, bar / 2, Math.abs(base - end))
    const s = v >= 0 ? 1 : -1
    return `M${x} ${base}V${end + r * s}Q${x} ${end} ${x + r} ${end}H${x + bar - r}Q${x + bar} ${end} ${x + bar} ${end + r * s}V${base}Z`
  }
  // A gap in the data is a gap in the line.
  let path = ''
  values.forEach((v, i) => {
    if (v !== null) path += `${i > 0 && values[i - 1] !== null ? 'L' : 'M'}${cx(i)} ${y(v)}`
  })
  const tipLeft = at === null ? 0 : Math.max(4, Math.min(size.w - 124, cx(at) - 60))

  return (
    <div ref={box} className="relative h-full min-h-0 w-full" data-chart={kind}>
      {size.w > 60 && size.h > 50 && (
        <svg
          width={size.w}
          height={size.h}
          role="img"
          aria-label={`${title || 'Untitled'}: ${kind === 'bar' ? 'bar' : 'line'} chart with ${n} values, highest ${exact(values[best]!)} at ${labels[best]}.${interactive ? ' Use the arrow keys to read each value.' : ''}`}
          tabIndex={interactive ? 0 : undefined}
          onPointerMove={near}
          onPointerDown={near}
          onPointerLeave={() => setAt(null)}
          onKeyDown={keys}
          onBlur={() => setAt(null)}
          className="block select-none"
        >
          {steps.map((t) => (
            <g key={t}>
              <line x1={left} x2={left + W} y1={y(t)} y2={y(t)} stroke={t === 0 ? 'var(--color-dim)' : 'var(--color-line)'} />
              <text x={left - 8} y={y(t) + 4} textAnchor="end" fontSize="12" fill="var(--color-dim)">{tick(t)}</text>
            </g>
          ))}
          {labels.map((l, i) => i % every === 0 && (
            <text key={i} x={cx(i)} y={size.h - 7} textAnchor="middle" fontSize="12" fill="var(--color-dim)">{l.length > 8 ? `${l.slice(0, 7)}…` : l}</text>
          ))}
          {kind === 'bar'
            ? values.map((v, i) => v !== null && <path key={i} data-mark="" d={column(i, v)} fill={color} opacity={at === null || at === i ? 1 : 0.45} />)
            : (
              <>
                {at !== null && <line x1={cx(at)} x2={cx(at)} y1={pad.top} y2={pad.top + H} stroke="var(--color-dim)" />}
                <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {values.map((v, i) => v !== null && (i === named || i === at || (values[i - 1] ?? null) === null && (values[i + 1] ?? null) === null) && (
                  <circle key={i} data-mark="" cx={cx(i)} cy={y(v)} r={5} fill={color} stroke="#fff" strokeWidth={2} />
                ))}
              </>
            )}
          {at === null && values[named] !== null && named >= 0 && (
            <text x={Math.min(cx(named), size.w - 24)} y={y(Math.max(values[named]!, kind === 'bar' ? 0 : values[named]!)) - 7} textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--color-ink)">
              {short(values[named]!)}
            </text>
          )}
        </svg>
      )}
      {at !== null && (
        <p className="pointer-events-none absolute top-0 z-10 w-30 border border-line bg-white px-2 py-1 text-sm" style={{ left: tipLeft }} aria-live="polite" data-tip="">
          <strong className="block">{values[at] === null ? 'No value' : full.format(values[at]!)}</strong>
          <span className="block truncate text-dim">{labels[at]}</span>
        </p>
      )}
      <DataTable hidden labels={labels} values={values} title={title} />
    </div>
  )
}
