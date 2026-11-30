// Light Beam codec: bytes -> QR frames -> bytes. No DOM, no network.
// Frame: 'S' 'B' version | 8-byte SHA-256 prefix of the packed payload | index | total | chunk
const MAGIC = [0x53, 0x42, 1] as const
const DIGEST = 8
const HEADER = MAGIC.length + DIGEST + 2
export const CHUNK = 300 // about QR version 12: coarse enough for a hand-held phone
export const STILL_MAX = 500 // fits one denser code, shown without animation
const MAX_FRAMES = 255
const MAX_UNPACKED = 1_000_000

export type Bytes = Uint8Array<ArrayBuffer>

function concat(parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

// Reads with a running cap so a tiny hostile code cannot inflate into gigabytes.
async function pipe(data: Bytes, stream: CompressionStream | DecompressionStream, limit: number): Promise<Bytes> {
  const reader = new Blob([data]).stream().pipeThrough(stream).getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return concat(parts)
    size += value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => {})
      throw new Error('Payload is too large.')
    }
    parts.push(value)
  }
}

export const deflate = (data: Bytes) => pipe(data, new CompressionStream('deflate-raw'), Infinity)
export const inflate = (data: Bytes, limit: number) => pipe(data, new DecompressionStream('deflate-raw'), limit)

const digest = async (data: Bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', data)).slice(0, DIGEST)
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

export async function encode(payload: Bytes): Promise<Bytes[]> {
  if (payload.length === 0) throw new Error('Nothing to send.')
  if (payload.length > MAX_UNPACKED) throw new Error('Too large for Light Beam. Use a file instead.')
  const packed = await deflate(payload)
  const size = packed.length <= STILL_MAX ? STILL_MAX : CHUNK
  const total = Math.ceil(packed.length / size)
  if (total > MAX_FRAMES) throw new Error('Too large for Light Beam. Use a file instead.')
  const id = await digest(packed)
  return Array.from({ length: total }, (_, i) =>
    concat([Uint8Array.from([...MAGIC, ...id, i, total]), packed.subarray(i * size, (i + 1) * size)]),
  )
}

export type Progress =
  | { kind: 'ignored' }
  | { kind: 'partial'; have: number; total: number }
  | { kind: 'done'; id: string; payload: Bytes }
  | { kind: 'corrupt' }

/** Accepts frames in any order, with repeats, and restarts if the sender shows something new. */
export class Receiver {
  private id = ''
  private total = 0
  private chunks = new Map<number, Uint8Array>()

  async add(frame: Uint8Array): Promise<Progress> {
    if (frame.length <= HEADER || MAGIC.some((b, i) => frame[i] !== b)) return { kind: 'ignored' }
    const id = hex(frame.subarray(MAGIC.length, MAGIC.length + DIGEST))
    const index = frame[HEADER - 2]!
    const total = frame[HEADER - 1]!
    if (total === 0 || index >= total) return { kind: 'ignored' }
    if (id !== this.id || total !== this.total) {
      this.reset()
      this.id = id
      this.total = total
    }
    this.chunks.set(index, frame.slice(HEADER))
    if (this.chunks.size < total) return { kind: 'partial', have: this.chunks.size, total }

    const packed = concat(Array.from({ length: total }, (_, i) => this.chunks.get(i)!))
    this.reset()
    if (hex(await digest(packed)) !== id) return { kind: 'corrupt' }
    try {
      return { kind: 'done', id, payload: await inflate(packed, MAX_UNPACKED) }
    } catch {
      return { kind: 'corrupt' }
    }
  }

  reset() {
    this.id = ''
    this.total = 0
    this.chunks.clear()
  }
}
