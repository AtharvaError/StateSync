// Saves one device's copy in IndexedDB. A promise that resolves here means the data survives a crash.
// Every save writes all that is not on disk yet, so one failed save (disk full) can never leave a hole.
import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb'
import type { Op } from './op.ts'
import { Replica, type Entry, type Saved } from './replica.ts'

type Names = 'meta' | 'entries' | 'pending'
/** Edits handed over by another device: exactly the text it signed, so that the server can check it again. */
export type Carried = { body: string; sig: string; ops: Op[] }
type Me = { owner: string; device: string; seq: number; epoch?: number }
interface Schema extends DBSchema {
  meta: { key: 'me' | 'carried'; value: Me | Carried[] }
  entries: { key: number; value: Entry }
  pending: { key: number; value: Op }
}
type Tx = IDBPTransaction<Schema, Names[], 'readwrite'>

/** Another tab has taken over. This one must stop writing. */
export class Fenced extends Error {
  override name = 'Fenced'
}

export class Store {
  private db: IDBPDatabase<Schema>
  replica: Replica
  private epoch: number
  private savedSeq: number // highest own edit on disk
  parcels: Carried[] = []
  private unsaved: Entry[] = [] // log lines applied in memory but not on disk yet

  private constructor(db: IDBPDatabase<Schema>, replica: Replica, epoch: number) {
    this.db = db
    this.replica = replica
    this.epoch = epoch
    this.savedSeq = replica.seq
  }

  /**
   * Opens the saved copy and takes over as the only writer: any tab that opened it earlier is refused from now on.
   * `fresh.seq` is the server's count for this device, so numbers are not reused if local data was cleared.
   */
  static async open(name: string, fresh: { owner: string; device: string; seq?: number }): Promise<Store> {
    const db = await openDB<Schema>(name, 1, {
      upgrade(d) {
        d.createObjectStore('meta')
        d.createObjectStore('entries', { keyPath: 'rev' })
        d.createObjectStore('pending', { keyPath: 'seq' })
      },
      // Another tab is deleting this workspace's copy, after the workspace itself was deleted: let go, or the copy stays on the device.
      blocking: (_now, _next, e) => (e.target as IDBDatabase).close(),
    })
    const tx = db.transaction(['meta', 'entries', 'pending'], 'readwrite', { durability: 'strict' })
    const [saved, epoch, parcels] = await atomic(tx, async (): Promise<[Saved, number, Carried[]]> => {
      const old = ((await tx.objectStore('meta').get('me')) as Me | undefined) ?? { owner: fresh.owner, device: fresh.device, seq: fresh.seq ?? 0 }
      const me = { ...old, epoch: (old.epoch ?? 0) + 1 }
      await tx.objectStore('meta').put(me, 'me')
      // Both come back in key order: by revision and by sequence number.
      const entries = await tx.objectStore('entries').getAll()
      const pending = await tx.objectStore('pending').getAll()
      const parcels = ((await tx.objectStore('meta').get('carried')) as Carried[] | undefined) ?? []
      return [{ owner: me.owner, device: me.device, seq: me.seq, entries, pending }, me.epoch, parcels]
    })
    const store = new Store(db, new Replica(saved), epoch)
    store.parcels = parcels
    for (const p of parcels) store.replica.carry(p.ops)
    return store
  }

  /** Saves new edits and the sequence counter together. Only after this may the app say "saved". */
  async add(op: Op): Promise<void> {
    if (op.seq <= this.savedSeq) return // a neighbouring save already included it
    const ops = this.replica.pending.filter((o) => o.seq > this.savedSeq)
    const seq = this.replica.seq
    await this.write(async (tx, me) => {
      for (const o of ops) await tx.objectStore('pending').put(o)
      // Never move the counter back: a reused number would look like a cloned device.
      await tx.objectStore('meta').put({ ...me, seq: Math.max(me.seq, seq) }, 'me')
    })
    this.savedSeq = Math.max(this.savedSeq, ...ops.map((o) => o.seq))
  }

  /** Applies log lines in order and saves them, removing confirmed edits in the same step. */
  async receive(incoming: Entry[]): Promise<'ok' | 'gap'> {
    let gap = false
    for (const e of incoming) {
      const r = this.replica.receive(e)
      if (r === 'ok') this.unsaved.push(e)
      else if (r === 'gap') {
        gap = true
        break
      }
    }
    const batch = [...this.unsaved]
    if (batch.length) {
      await this.write(async (tx) => {
        for (const e of batch) {
          await tx.objectStore('entries').put(e)
          if (e.op.device === this.replica.device) await tx.objectStore('pending').delete(e.op.seq)
        }
      })
      this.unsaved = this.unsaved.filter((e) => !batch.includes(e))
    }
    return gap ? 'gap' : 'ok'
  }

  /** Takes over another device's edits. When this resolves they survive a crash of this device too. */
  async carry(p: Carried): Promise<void> {
    const parcels = [...this.parcels.filter((x) => x.sig !== p.sig), p]
    await this.write(async (tx) => void (await tx.objectStore('meta').put(parcels, 'carried')))
    this.parcels = parcels
    this.replica.carry(p.ops)
  }
  /** Stops carrying parcels: because they have arrived, or because the server will never take them. */
  async settle(gone: Carried[], lost: boolean): Promise<void> {
    const parcels = this.parcels.filter((p) => !gone.includes(p))
    await this.write(async (tx) => void (await tx.objectStore('meta').put(parcels, 'carried')))
    this.parcels = parcels
    if (lost) {
      const still = new Set(parcels.flatMap((p) => p.ops.map((o) => o.id)))
      this.replica.drop(new Set(gone.flatMap((p) => p.ops.map((o) => o.id)).filter((id) => !still.has(id))))
    }
  }

  /** Forgets the confirmed log so it can be fetched again. Own unsent edits and the counter are kept. */
  async rebuild(): Promise<void> {
    await this.write(async (tx) => void (await tx.objectStore('entries').clear()))
    const { owner, device, seq, pending } = this.replica
    this.unsaved = []
    this.replica = new Replica({ owner, device, seq, pending, entries: [], carried: this.parcels.flatMap((p) => p.ops) })
  }

  /** Everything another tab needs to show the same thing. */
  async snapshot(): Promise<Saved> {
    // An edit may be confirmed while the disk is being read. It would then be missing from both halves, so look again.
    let entries: Entry[] = []
    for (let k = 0; k < 50; k++) {
      const onDisk = await this.db.getAll('entries')
      const last = onDisk.at(-1)?.rev ?? 0
      entries = [...onDisk, ...this.unsaved.filter((e) => e.rev > last)]
      if ((entries.at(-1)?.rev ?? 0) === this.replica.state.rev) break
    }
    const { owner, device, seq, pending, carried } = this.replica
    return { owner, device, seq, pending, entries, carried }
  }

  private async write(work: (tx: Tx, me: Me) => Promise<void>) {
    const tx = this.db.transaction(['meta', 'entries', 'pending'], 'readwrite', { durability: 'strict' })
    await atomic(tx, async () => {
      const me = (await tx.objectStore('meta').get('me')) as Me
      if (me.epoch !== this.epoch) throw new Fenced('Another tab has taken over.')
      await work(tx, me)
    })
  }

  close() {
    this.db.close()
  }
}

/** Runs one all-or-nothing step. Without the abort, a throw halfway would still save the first half. */
async function atomic<T>(tx: Tx, work: () => Promise<T>): Promise<T> {
  tx.done.catch(() => {}) // reported below; this stops a second "unhandled" report
  try {
    const result = await work()
    await tx.done
    return result
  } catch (e) {
    try {
      tx.abort()
    } catch {
      // already finished or aborted
    }
    throw e
  }
}
