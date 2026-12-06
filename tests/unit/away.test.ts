// "While you were away" counts only what other devices changed in the window, and only what still stands.
import { describe, expect, it } from 'vitest'
import type { Value } from '../../src/engine/op.ts'
import { State } from '../../src/engine/state.ts'
import { changesSince } from '../../src/app/away.ts'

describe('changesSince', () => {
  it('reports what others changed while away, and nothing of mine, overwritten, outvoted or later', () => {
    const s = new State('A')
    const seq: Record<string, number> = {}
    let n = 0
    const put = (device: string, entity: string, field: string, value: Value, base: string | null = s.field(entity, field)?.ops.at(-1) ?? null) => {
      const id = `op${++n}`
      s.accept({ kind: 'set', id, device, seq: (seq[device] = (seq[device] ?? 0) + 1), seen: s.rev, entity, field, value, base })
      return id
    }
    s.accept({ kind: 'role', id: 'r1', device: 'A', seq: (seq.A = 1), seen: 0, member: 'B', role: 'editor' })
    put('A', 'w:1', 'alive', true)
    put('A', 'w:1', 'title', 'start')
    const left = s.rev // A goes away here

    put('B', 'w:1', 'title', 'from B') // news
    put('B', 'r:1', 'alive', true) // news
    put('B', 'w:1', 'color', 'red')
    put('A', 'w:1', 'color', 'green') // overwritten by A's other tab: not news to A
    put('B', 'w:1', 'formula', 'x', null) // a clash with nothing: applied
    put('B', 'w:1', 'type', 'line')
    put('B', 'w:1', 'type', 'bar') // only the value that stands
    const back = s.rev
    put('B', 'w:1', 'title', 'later') // after A came back: seen as it happened

    const got = changesSince(s, left, back, 'A').map((c) => [c.entity, c.field, c.value])
    expect(got).toEqual([['w:1', 'type', 'bar'], ['w:1', 'formula', 'x'], ['r:1', 'alive', true]])
    expect(changesSince(s, left, Infinity, 'A').map((c) => c.value)).toContain('later')
    expect(changesSince(s, left, Infinity, 'B').map((c) => [c.device, c.field, c.value])).toEqual([['A', 'color', 'green']]) // for B, only A's edit is news
  })
})
