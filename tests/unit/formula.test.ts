import { describe, expect, it } from 'vitest'
import { evaluate, quote, type Column } from '../../src/engine/formula.ts'

const cols: Column[] = [
  { name: 'Revenue', values: [100, 200, 300] },
  { name: 'Cost', values: [40, 50, null] },
  { name: 'Gross profit', values: [1, 2, 3] },
  { name: 'sum', values: [7, 8, 9] },
]
const one = (s: string) => {
  const r = evaluate(s, cols)
  return r.ok && r.kind === 'one' ? r.value : r
}
const rows = (s: string) => {
  const r = evaluate(s, cols)
  return r.ok && r.kind === 'rows' ? r.values : r
}
const error = (s: string) => {
  const r = evaluate(s, cols)
  return r.ok ? `no error: ${JSON.stringify(r)}` : r.error
}

describe('formulas', () => {
  it.each<[string, number | null]>([
    ['1 + 2 * 3', 7], ['(1 + 2) * 3', 9], ['10 - 4 - 3', 3], ['100 / 10 / 2', 5], ['-2 * -3', 6], ['--5', 5], ['2 - -3', 5], ['.5 + 0.25', 0.75],
    ['sum(Revenue)', 600], ['sum(revenue) - sum(COST)', 510], ['avg(Cost)', 45], ['min(Revenue) + max(Revenue)', 400], ['count(Cost)', 2],
    ['sum(Revenue - Cost)', 210], ['round(10 / 3, 2)', 3.33], ['round(2.5)', 3], ['sum([Gross profit])', 6], ['sum([sum])', 24],
    ['1 / 0', null], ['0 / 0', null], ['sum(Revenue / 0)', 0], ['avg(Revenue / 0)', null], ['9'.repeat(400), null],
  ])('%s = %s', (s, v) => expect(one(s)).toBe(v))

  it('works per row, and a blank stays blank', () => {
    expect(rows('Revenue - Cost')).toEqual([60, 150, null])
    expect(rows('Revenue / sum(Revenue)')).toEqual([100 / 600, 200 / 600, 0.5])
    expect(rows('round(Revenue / 3, 1)')).toEqual([33.3, 66.7, 100])
    expect(rows('-Revenue')).toEqual([-100, -200, -300])
  })
  it('handles an empty table', () => {
    const empty = [{ name: 'Revenue', values: [] }]
    expect(evaluate('sum(Revenue)', empty)).toEqual({ ok: true, kind: 'one', value: 0 })
    expect(evaluate('max(Revenue)', empty)).toEqual({ ok: true, kind: 'one', value: null })
    expect(evaluate('Revenue * 2', empty)).toEqual({ ok: true, kind: 'rows', values: [] })
  })
  it.each([
    ['', 'Write a formula'], ['   ', 'Write a formula'], ['1 +', 'ends too early'], ['sum(Revenue', 'ends too early'], ['(1', 'ends too early'], ['1 2', 'operator is missing'], ['sum', 'no error'],
    ['Profit', 'no column called “Profit”'], ['foo(1)', 'no function called “foo”'], ['sum()', 'cannot stand here'], ['* 2', 'cannot stand here'], ['1 $ 2', 'not something'], ['sum(1,2)', '“)” is missing'],
    ['sum(5)', 'works on a column, for example sum(Revenue)'], ['avg(sum(Revenue))', 'given a single number'], ['count(1 + 2)', 'given a single number'],
    ['round(1, 9)', '0 to 6'], ['round(1, Revenue)', '0 to 6'], ['[Revenue', 'not something'], ['a = 1', 'not something'], ['"x"', 'not something'],
  ])('explains what is wrong with %s', (s, why) => expect(error(s)).toContain(why))

  it('cannot reach anything but columns and its own functions', () => {
    for (const s of ['constructor', '__proto__', 'toString', 'window', 'globalThis', 'this', 'Function', 'alert(1)', 'constructor(1)', '__proto__(1)', 'toString(1)', 'eval(1)', '[constructor]', 'Revenue.length', 'Revenue[0]', 'sum`x`', '1;2'])
      expect(evaluate(s, cols).ok, s).toBe(false)
  })
  it('stays fast and calm on hostile input', () => {
    const t = performance.now()
    for (const s of ['('.repeat(500), '-'.repeat(500) + '1', '['.repeat(500), '1'.repeat(500), ('1+'.repeat(250)), '((((1))))'.repeat(50), 'sum('.repeat(120), ' '.repeat(500), '\u{1F600}'.repeat(200)]) evaluate(s, cols)
    expect(performance.now() - t).toBeLessThan(200)
    expect(error('('.repeat(100) + '1' + ')'.repeat(100))).toContain('nested too deeply')
  })
  it('never throws and never returns a non-finite number, on 20,000 random formulas', () => {
    const bits = ['1', '2.5', '0', 'Revenue', 'Cost', '[Gross profit]', 'sum(', 'avg(', 'round(', 'max(', ')', '(', '+', '-', '*', '/', ',', ' ', 'x', '$', '[', ']', '1e9', '99999999999999999999']
    let fine = 0
    for (let i = 0; i < 20_000; i++) {
      const s = Array.from({ length: 1 + Math.floor(Math.random() * 9) }, () => bits[Math.floor(Math.random() * bits.length)]).join('')
      const r = evaluate(s, cols)
      if (!r.ok) expect(r.error.length).toBeGreaterThan(5)
      else {
        fine++
        for (const v of r.kind === 'one' ? [r.value] : r.values) expect(v === null || Number.isFinite(v), s).toBe(true)
      }
    }
    expect(fine).toBeGreaterThan(500)
  })
  it('agrees with a second, independent calculation on 5,000 random expressions', () => {
    const make = (d: number): [string, number] => {
      if (d === 0 || Math.random() < 0.25) {
        const n = 1 + Math.floor(Math.random() * 9)
        return [String(n), n]
      }
      const [a, x] = make(d - 1)
      const [b, y] = make(d - 1)
      const op = '+-*'[Math.floor(Math.random() * 3)]!
      return [`(${a} ${op} ${b})`, op === '+' ? x + y : op === '-' ? x - y : x * y]
    }
    for (let i = 0; i < 5000; i++) {
      const [s, v] = make(5)
      const got = one(s) as number
      expect(Object.is(got, v) || got === v, s).toBe(true)
    }
  })
  it('quotes names that need it', () => {
    expect([quote('Revenue'), quote('Gross profit'), quote('sum'), quote('2024')]).toEqual(['Revenue', '[Gross profit]', '[sum]', '[2024]'])
  })
})
