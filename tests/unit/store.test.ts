import { describe, expect, it } from 'vitest'
import { Replica, type Entry } from '../../src/engine/replica.ts'
import { Store } from '../../src/engine/store.ts'

const entry = (rev: number): Entry => ({ rev, op: { kind: 'set', id: 'x' + rev, device: 'A', seq: rev, seen: 0, entity: 'app', field: 'name', value: 'v' + rev, base: rev > 1 ? 'x' + (rev - 1) : null } })

describe('the picture a second tab gets', () => {
  it('is complete even if an edit is confirmed while the picture is being taken', async () => {
    const replica = new Replica({ owner: 'A', device: 'A', seq: 2, entries: [entry(1)], pending: [entry(2).op] })
    const disk = [entry(1)]
    let first = true
    const store = {
      replica,
      unsaved: [] as Entry[],
      db: {
        getAll: async () => {
          const read = [...disk]
          if (first) {
            first = false
            // The server confirms edit 2 between reading the disk and looking at what is waiting.
            replica.receive(entry(2))
            disk.push(entry(2))
          }
          return read
        },
      },
    }
    const saved = await Store.prototype.snapshot.call(store as never)
    expect(new Replica(saved).get('app', 'name')).toBe('v2')
  })
})
