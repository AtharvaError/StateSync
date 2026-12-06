// A small calculator language over the data table. Its own parser: never eval, never Function.
//   sum(Revenue) - sum(Cost)      one number
//   Revenue - Cost                one number per row
//   [Gross profit] / 100          column names with spaces go in brackets

export type Column = { name: string; values: (number | null)[] }
export type Result = { ok: true; kind: 'one'; value: number | null } | { ok: true; kind: 'rows'; values: (number | null)[] } | { ok: false; error: string }

type Val = { rows: false; v: number | null } | { rows: true; v: (number | null)[] }
type Token = { t: 'num'; n: number } | { t: 'name'; s: string } | { t: 'op'; s: string }

class Bad extends Error {}
const MAX_DEPTH = 40

function tokens(src: string): Token[] {
  const out: Token[] = []
  // One alternative per token, all linear: no backtracking on hostile input.
  const re = /\s+|(\d+(?:\.\d+)?|\.\d+)|([A-Za-z_]\w*)|\[([^[\]]*)\]|([-+*/(),])|(.)/gsu
  for (const m of src.matchAll(re)) {
    if (m[1] !== undefined) out.push({ t: 'num', n: Number(m[1]) })
    else if (m[2] !== undefined) out.push({ t: 'name', s: m[2] })
    else if (m[3] !== undefined) out.push({ t: 'name', s: m[3].trim() })
    else if (m[4] !== undefined) out.push({ t: 'op', s: m[4] })
    else if (m[5] !== undefined) throw new Bad(`“${m[5]}” is not something this calculator understands.`)
  }
  return out
}

const finite = (n: number) => (Number.isFinite(n) ? n : null)
const both = (a: number | null, b: number | null, f: (a: number, b: number) => number) => (a === null || b === null ? null : finite(f(a, b)))

function combine(a: Val, b: Val, f: (a: number, b: number) => number): Val {
  if (!a.rows && !b.rows) return { rows: false, v: both(a.v, b.v, f) }
  const n = a.rows ? a.v.length : (b as { v: unknown[] }).v.length
  return { rows: true, v: Array.from({ length: n }, (_, i) => both(a.rows ? a.v[i]! : a.v, b.rows ? b.v[i]! : b.v, f)) }
}

const present = (v: (number | null)[]) => v.filter((x): x is number => x !== null)
const total = (v: number[]) => v.reduce((a, b) => a + b, 0)
const aggregates = new Map<string, (v: number[]) => number | null>([
  ['sum', (v) => finite(total(v))],
  ['avg', (v) => (v.length ? finite(total(v) / v.length) : null)],
  ['min', (v) => (v.length ? v.reduce((a, b) => Math.min(a, b)) : null)],
  ['max', (v) => (v.length ? v.reduce((a, b) => Math.max(a, b)) : null)],
  ['count', (v) => v.length],
])
export const FUNCTIONS = [...aggregates.keys(), 'round']

export function evaluate(src: string, columns: Column[]): Result {
  try {
    const list = tokens(src)
    if (!list.length) return { ok: false, error: 'Write a formula, for example sum(Revenue).' }
    let at = 0
    let depth = 0
    const peek = () => list[at]
    const isOp = (...s: string[]) => {
      const t = peek()
      return t?.t === 'op' && s.includes(t.s)
    }
    const expect = (s: string) => {
      if (!isOp(s)) throw new Bad(at >= list.length ? `The formula ends too early. “${s}” is missing.` : `“${s}” is missing.`)
      at++
    }
    const sum = (): Val => {
      let left = product()
      while (isOp('+', '-')) {
        const plus = (list[at++] as { s: string }).s === '+'
        left = combine(left, product(), plus ? (a, b) => a + b : (a, b) => a - b)
      }
      return left
    }
    const product = (): Val => {
      let left = unary()
      while (isOp('*', '/')) {
        const times = (list[at++] as { s: string }).s === '*'
        // Dividing by zero gives a blank, not an infinity that would wreck a chart.
        left = combine(left, unary(), times ? (a, b) => a * b : (a, b) => (b === 0 ? NaN : a / b))
      }
      return left
    }
    const unary = (): Val => {
      if (++depth > MAX_DEPTH) throw new Bad('The formula is nested too deeply.')
      try {
        if (isOp('-')) {
          at++
          return combine({ rows: false, v: 0 }, unary(), (a, b) => a - b)
        }
        return primary()
      } finally {
        depth--
      }
    }
    const primary = (): Val => {
      const t = list[at++]
      if (!t) throw new Bad('The formula ends too early.')
      if (t.t === 'num') return { rows: false, v: finite(t.n) }
      if (t.t === 'op') {
        if (t.s !== '(') throw new Bad(`“${t.s}” cannot stand here.`)
        const inner = sum()
        expect(')')
        return inner
      }
      if (isOp('(')) return call(t.s)
      const key = t.s.toLowerCase()
      const col = columns.find((c) => c.name.trim().toLowerCase() === key)
      if (!col) throw new Bad(`There is no column called “${t.s}”.`)
      return { rows: true, v: col.values }
    }
    const call = (name: string): Val => {
      const f = name.toLowerCase()
      expect('(')
      const arg = sum()
      if (f === 'round') {
        let digits = 0
        if (isOp(',')) {
          at++
          const d = sum()
          if (d.rows || d.v === null || !Number.isInteger(d.v) || d.v < 0 || d.v > 6) throw new Bad('round() takes 0 to 6 decimals.')
          digits = d.v
        }
        expect(')')
        const r = (x: number | null) => (x === null ? null : finite(Math.round(x * 10 ** digits) / 10 ** digits))
        return arg.rows ? { rows: true, v: arg.v.map(r) } : { rows: false, v: r(arg.v) }
      }
      const agg = aggregates.get(f)
      if (!agg) throw new Bad(`There is no function called “${name}”. Use ${FUNCTIONS.join(', ')}.`)
      expect(')')
      // Adding up one number gives that number back, which looks like an answer and is not one.
      if (!arg.rows) throw new Bad(`${f}() works on a column, for example ${f}(${columns[0] ? quote(columns[0].name) : 'Revenue'}). Here it was given a single number.`)
      return { rows: false, v: agg(present(arg.v)) }
    }
    const result = sum()
    if (at < list.length) {
      const t = list[at]!
      throw new Bad(`An operator is missing before “${t.t === 'num' ? t.n : t.s}”.`)
    }
    return result.rows ? { ok: true, kind: 'rows', values: result.v } : { ok: true, kind: 'one', value: result.v }
  } catch (e) {
    if (e instanceof Bad) return { ok: false, error: e.message }
    throw e
  }
}

/** How to write a column name inside a formula. */
export const quote = (name: string) => (/^[A-Za-z_]\w*$/.test(name) && !FUNCTIONS.includes(name.toLowerCase()) ? name : `[${name}]`)
