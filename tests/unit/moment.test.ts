import { describe, expect, it } from 'vitest'
import { facets, fingerprint, MAX_MOMENT, parseMoment, signature, trim, type Moment } from '../../src/sync/moment.ts'

const good: Moment = {
  v: 1, name: 'Windows computer', rev: 42, stage: 'design', view: null, panel: 'widget', selected: 'w:abc', anchor: 'w:abc', zoom: 1.25,
  drafts: { 'w:abc/title': { text: 'Quarterly rev', from: { base: 'op1', seen: 40 } }, 'app/name': { text: '', from: { base: null, seen: 0 } } },
  caret: { field: 'w:abc/title', start: 13, end: 13 },
  calc: { input: 'sum(Rev', tape: [{ src: '1+1', out: '2' }] },
}
const bend = (change: (m: any) => void) => {
  const m = structuredClone(good) as any
  change(m)
  return m
}

describe('moments', () => {
  it('survives the trip unchanged', () => expect(parseMoment(JSON.parse(JSON.stringify(good)))).toEqual(good))

  it('drops anything it does not know, and never keeps foreign objects', () => {
    const p = parseMoment(bend((m) => ((m.extra = 'x'), (m.role = 'owner'), (m.drafts['app/name'].html = '<b>'), (m.calc.tape[0].evil = 1))))!
    expect(p).toEqual(good)
    expect(JSON.stringify(p)).not.toMatch(/owner|html|evil/)
  })

  it.each<[string, (m: any) => void]>([
    ['not an object', (m) => Object.keys(m).forEach((k) => delete m[k])], ['another version', (m) => (m.v = 2)], ['long name', (m) => (m.name = 'x'.repeat(41))], ['negative rev', (m) => (m.rev = -1)], ['fraction rev', (m) => (m.rev = 1.5)],
    ['unknown stage', (m) => (m.stage = 'admin')], ['unknown view', (m) => (m.view = 'admin')], ['unknown panel', (m) => (m.panel = 'secret')], ['selector as selection', (m) => (m.selected = 'w:a"] , body [x="')], ['html anchor', (m) => (m.anchor = '<img src=x>')],
    ['zoom 0', (m) => (m.zoom = 0)], ['zoom huge', (m) => (m.zoom = 1e9)], ['zoom text', (m) => (m.zoom = '1')], ['drafts list', (m) => (m.drafts = [])], ['drafts null', (m) => (m.drafts = null)],
    ['draft key', (m) => (m.drafts['__proto__/x'] = m.drafts['app/name'])], ['draft path', (m) => (m.drafts['../x'] = m.drafts['app/name'])], ['draft calc', (m) => (m.drafts.calc = m.drafts['app/name'])], ['draft number', (m) => (m.drafts['app/name'] = 5)], ['draft text', (m) => (m.drafts['app/name'].text = 5)], ['draft long', (m) => (m.drafts['app/name'].text = 'x'.repeat(501))],
    ['draft without from', (m) => delete m.drafts['app/name'].from], ['draft base', (m) => (m.drafts['app/name'].from.base = 'a b')], ['draft seen', (m) => (m.drafts['app/name'].from.seen = -1)],
    ['too many drafts', (m) => { for (let i = 0; i < 61; i++) m.drafts[`w:${i}/title`] = m.drafts['app/name'] }],
    ['caret field', (m) => (m.caret.field = 'x"]')], ['caret negative', (m) => (m.caret.start = -1)], ['caret far', (m) => (m.caret.end = 501)], ['caret text', (m) => (m.caret = 'here')],
    ['calc missing', (m) => delete m.calc], ['calc long', (m) => (m.calc.input = 'x'.repeat(501))], ['tape object', (m) => (m.calc.tape = {})], ['tape long', (m) => (m.calc.tape = Array(21).fill(m.calc.tape[0]))], ['tape entry', (m) => (m.calc.tape = [null])],
  ])('refuses %s', (_, change) => expect(parseMoment(bend(change))).toBeNull())

  it('refuses non-objects', () => {
    for (const x of [null, undefined, 5, 'x', [], true]) expect(parseMoment(x)).toBeNull()
  })

  it('every part that matters changes the fingerprint, and nothing else does', async () => {
    const base = await fingerprint(good)
    const matter: ((m: any) => void)[] = [
      (m) => (m.anchor = null), (m) => (m.zoom = 1), (m) => (m.drafts['w:abc/title'].text += 'i'), (m) => (m.drafts['w:abc/title'].from.base = 'op2'), (m) => (m.drafts['w:abc/title'].from.seen = 41), (m) => delete m.drafts['app/name'],
      (m) => (m.caret.start = 12), (m) => (m.caret.end = 14), (m) => (m.caret = null), (m) => (m.stage = 'review'), (m) => (m.selected = null), (m) => (m.calc.input = ''), (m) => (m.calc.tape = []), (m) => (m.calc.tape[0].out = '3'), (m) => (m.view = 'data'), (m) => (m.panel = null),
    ]
    for (const change of matter) expect(await fingerprint(bend(change)), change.toString()).not.toBe(base)
    for (const change of [(m: any) => (m.name = 'Android phone'), (m: any) => (m.rev = 99), (m: any) => (m.drafts = Object.fromEntries(Object.entries(m.drafts).reverse()))]) expect(await fingerprint(bend(change))).toBe(base)
  })

  it('following the workflow and standing on the same step are the same place', () => {
    expect(facets(bend((m) => (m.view = 'design'))).navigation).toBe(facets(good).navigation)
  })

  it('forgets old results before anything else when it grows too large', () => {
    const big = bend((m) => {
      m.calc.tape = Array.from({ length: 20 }, (_, i) => ({ src: `${i}`.padEnd(500, 'x'), out: '1' }))
      for (let i = 0; i < 40; i++) m.drafts[`w:${i}/formula`] = { text: 'y'.repeat(400), from: { base: 'op', seen: 1 } }
    }) as Moment
    const t = trim(big)
    expect(new TextEncoder().encode(JSON.stringify(t)).length).toBeLessThanOrEqual(MAX_MOMENT)
    expect(Object.keys(t.drafts)).toHaveLength(42)
    expect(t.calc.tape.length).toBeGreaterThan(0)
    expect(t.calc.tape.at(-1)).toEqual(big.calc.tape.at(-1))
    expect(signature(trim(good))).toBe(signature(good))
  })
})
