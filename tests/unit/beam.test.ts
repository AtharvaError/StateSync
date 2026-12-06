import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { encode, Receiver, STILL_MAX } from '../../src/sync/beam'

// Random bytes do not compress, so this is the worst case.
function random(n: number) {
  const b = new Uint8Array(n)
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(b.subarray(i, i + 65536))
  return b
}
const shuffle = <T>(a: T[]) =>
  a.map((v) => [Math.random(), v] as const).sort((x, y) => x[0] - y[0]).map((x) => x[1])

describe('Light Beam codec', () => {
  it('round-trips 200 random sizes, shuffled and repeated, with half of the first lap lost', async () => {
    for (let run = 0; run < 200; run++) {
      const payload = random(1 + Math.floor(Math.random() * 8000))
      const frames = await encode(payload)
      const stream = [...shuffle(frames).filter(() => Math.random() < 0.5), ...shuffle([...frames, ...frames])]
      const rx = new Receiver()
      let got: Uint8Array | undefined
      for (const f of stream) {
        const p = await rx.add(f)
        if (p.kind === 'done') {
          got = p.payload
          break
        }
      }
      expect(Buffer.from(got!).equals(Buffer.from(payload))).toBe(true)
    }
  })

  it('uses one still frame for a small handoff', async () => {
    expect(await encode(random(STILL_MAX - 20))).toHaveLength(1)
    expect((await encode(random(STILL_MAX + 100))).length).toBeGreaterThan(1)
  })

  it('never returns altered data', async () => {
    const frames = await encode(random(3000))
    for (let i = 0; i < 300; i++) {
      const bad = frames.map((f) => f.slice())
      const target = bad[i % bad.length]!
      target[13 + (i % (target.length - 13))]! ^= 1 << (i % 8)
      const rx = new Receiver()
      let last
      for (const f of bad) last = await rx.add(f)
      expect(last).toEqual({ kind: 'corrupt' })
    }
  })

  it('ignores other QR codes and nonsense headers', async () => {
    const rx = new Receiver()
    expect((await rx.add(new TextEncoder().encode('https://example.com/menu/lunch'))).kind).toBe('ignored')
    expect((await rx.add(new Uint8Array(0))).kind).toBe('ignored')
    const f = (await encode(random(3000)))[0]!.slice()
    f[11] = 200 // index beyond total
    expect((await rx.add(f)).kind).toBe('ignored')
  })

  it('restarts when the sender switches payload halfway', async () => {
    const a = await encode(random(2000))
    const payload = random(2000)
    const rx = new Receiver()
    await rx.add(a[0]!)
    await rx.add(a[1]!)
    let last
    for (const f of await encode(payload)) last = await rx.add(f)
    expect(last).toMatchObject({ kind: 'done', payload })
  })

  it('refuses a decompression bomb', async () => {
    const packed = new Uint8Array(deflateRawSync(Buffer.alloc(20_000_000)))
    const id = new Uint8Array(await crypto.subtle.digest('SHA-256', packed)).slice(0, 8)
    const total = Math.ceil(packed.length / 300)
    expect(total).toBeLessThanOrEqual(255)
    const rx = new Receiver()
    let last
    for (let i = 0; i < total; i++)
      last = await rx.add(Uint8Array.from([0x53, 0x42, 1, ...id, i, total, ...packed.subarray(i * 300, (i + 1) * 300)]))
    expect(last).toEqual({ kind: 'corrupt' })
  })

  it('rejects empty and oversized input clearly', async () => {
    await expect(encode(new Uint8Array(0))).rejects.toThrow('Nothing to send')
    await expect(encode(random(100_000))).rejects.toThrow('Use a file')
  })
})
