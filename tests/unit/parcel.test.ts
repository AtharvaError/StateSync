import { beforeAll, describe, expect, it } from 'vitest'
import type { Op } from '../../src/engine/op.ts'
import { encode, Receiver } from '../../src/sync/beam.ts'
import type { Moment } from '../../src/sync/moment.ts'
import { MAX_PARCEL_OPS, open, parseBody, seal, signable, SIGN, toB64, type Keyring } from '../../src/sync/parcel.ts'

const WS = '1'.repeat(32)
const LAPTOP = 'a'.repeat(32)
const PHONE = 'b'.repeat(32)
const moment: Moment = { v: 1, name: 'Windows computer', rev: 4, stage: 'design', view: 'design', panel: null, selected: 'w:1', anchor: null, zoom: 1, drafts: { 'w:1/title': { text: 'Quarterly rev', from: { base: 'x1', seen: 4 } } }, caret: { field: 'w:1/title', start: 5, end: 5 }, calc: { input: '', tape: [] } }
const ops = (n: number, big = 0): Op[] => Array.from({ length: n }, (_, i) => ({ kind: 'set', id: crypto.randomUUID().replaceAll('-', ''), device: LAPTOP, seq: i + 1, seen: 3, entity: 'app', field: 'name', value: 'Edit ' + i + 'x'.repeat(big), base: null }))
let laptop: CryptoKeyPair, stranger: CryptoKeyPair, ring: Keyring
const me = { ws: WS, device: LAPTOP }
const phone = { ws: WS, device: PHONE }
const role = () => 'owner' as const
const aes = () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']) as Promise<CryptoKey>
beforeAll(async () => {
  const make = () => crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as Promise<CryptoKeyPair>
  ;[laptop, stranger] = [await make(), await make()]
  ring = { ws: WS, tag: 't', keys: [{ id: '0123456789abcdef', key: await aes() }], devices: { [LAPTOP]: toB64(new Uint8Array(await crypto.subtle.exportKey('raw', laptop.publicKey))) } }
})
const made = async (n = 10, o: { key?: CryptoKey; ring?: Keyring; m?: Moment | null } = {}) => (await seal(me, o.ring ?? ring, o.key ?? laptop.privateKey, ops(n), o.m === undefined ? moment : o.m, 1234)).bytes

describe('Light Beam parcels', () => {
  it('through codes, shuffled and repeated, to the other device: everything comes out exactly', async () => {
    for (const n of [0, 1, 10, 50, 200]) {
      const list = ops(n)
      const frames = await encode((await seal(me, ring, laptop.privateKey, list, moment, 1234)).bytes)
      const rx = new Receiver()
      let got: Uint8Array<ArrayBuffer> | undefined
      for (const f of [...frames, ...frames].sort(() => Math.random() - 0.5)) {
        const p = await rx.add(f)
        if (p.kind === 'done') got = p.payload
      }
      const p = await open(got!, phone, ring, role)
      expect([p.ops, p.moment, p.device, p.at]).toEqual([list, moment, LAPTOP, 1234])
      expect(await crypto.subtle.verify(SIGN, laptop.publicKey, Buffer.from(p.sig, 'base64url'), signable(p.body))).toBe(true)
      console.log('      ', n, 'edits:', frames.length, 'codes')
    }
  })
  it('every single changed byte is noticed, and nothing is taken', async () => {
    const good = await made()
    for (let i = 0; i < good.length; i++) {
      const bad = good.slice()
      bad[i]! ^= 1 << (i % 8)
      await expect(open(bad, phone, ring, role), `byte ${i}`).rejects.toThrow()
    }
    for (const n of [0, 1, 10, good.length - 1]) await expect(open(good.slice(0, n), phone, ring, role)).rejects.toThrow()
  })
  it('whoever films it sees nothing, and the same edits look different each time', async () => {
    const list = ops(3)
    const [x, y] = [(await seal(me, ring, laptop.privateKey, list, moment, 1)).bytes, (await seal(me, ring, laptop.privateKey, list, moment, 1)).bytes]
    for (const s of ['Edit', 'Quarterly', WS, LAPTOP]) expect(Buffer.from(x).includes(s)).toBe(false)
    expect(Buffer.from(x.slice(11)).equals(Buffer.from(y.slice(11)))).toBe(false)
    await expect(open(x, phone, { ...ring, keys: [{ id: '0123456789abcdef', key: await aes() }] }, role)).rejects.toThrow('damaged or altered')
    await expect(open(x, phone, { ...ring, keys: [] }, role)).rejects.toThrow('no key')
    await expect(open(x, phone, null, role)).rejects.toThrow('no key')
    await expect(open(x, { ws: '2'.repeat(32), device: PHONE }, ring, role)).rejects.toThrow('no key')
  })
  it('never uses a nonce twice: with AES-GCM that would give the key away', async () => {
    const list = ops(1)
    const nonces = await Promise.all(Array.from({ length: 300 }, async () => Buffer.from((await seal(me, ring, laptop.privateKey, list, null, 1)).bytes.slice(11, 23)).toString('hex')))
    expect(new Set(nonces).size).toBe(300)
  })
  it('one of your own devices cannot pretend to be another', async () => {
    await expect(open(await made(3, { key: stranger.privateKey }), phone, ring, role)).rejects.toThrow('damaged or altered')
  })
  it('its own beam, a removed device, an unknown device, another workspace', async () => {
    const b = await made()
    await expect(open(b, me, ring, role)).rejects.toThrow('own Light Beam')
    await expect(open(b, phone, ring, () => 'revoked')).rejects.toThrow('access was removed')
    await expect(open(b, phone, ring, () => undefined)).rejects.toThrow('not one of yours')
    await expect(open(b, phone, { ...ring, devices: {} }, role)).rejects.toThrow('not one of yours')
    const foreign = (await seal({ ws: '2'.repeat(32), device: LAPTOP }, { ...ring, ws: '2'.repeat(32) }, laptop.privateKey, ops(1), null, 1)).bytes
    await expect(open(foreign, phone, ring, role)).rejects.toThrow('damaged or altered')
  })
  it('an older key still opens what was sealed with it', async () => {
    const b = await made()
    const newer: Keyring = { ...ring, keys: [{ id: 'fedcba9876543210', key: await aes() }, ...ring.keys] }
    expect((await open(b, phone, newer, role)).ops).toHaveLength(10)
  })
  it('a moment that is not valid is left out, and the edits still arrive', async () => {
    const p = await open(await made(2, { m: { ...moment, zoom: 99 } }), phone, ring, role)
    expect([p.moment, p.ops.length]).toEqual([null, 2])
  })
  it('too much for one parcel: the oldest edits first, and it says how many are left', async () => {
    const r = await seal(me, ring, laptop.privateKey, ops(700), moment, 1)
    expect([r.ops, r.left]).toEqual([MAX_PARCEL_OPS, 700 - MAX_PARCEL_OPS])
    expect((await open(r.bytes, phone, ring, role)).ops.map((o) => o.seq)).toEqual(Array.from({ length: MAX_PARCEL_OPS }, (_, i) => i + 1))
    const fat = await seal(me, ring, laptop.privateKey, ops(400, 3000), null, 1)
    expect(fat.ops).toBeLessThan(400)
    expect(fat.ops + fat.left).toBe(400)
    expect(await open(fat.bytes, phone, ring, role)).toBeTruthy()
  })
  it('bodies that are not one device in unbroken order are refused', () => {
    const body = (o: unknown[], x: object = {}) => JSON.stringify({ v: 1, ws: WS, device: LAPTOP, ops: o, ...x })
    const [a, b, c] = ops(3)
    expect(parseBody(body([a, b, c]))!.ops).toHaveLength(3)
    for (const bad of [body([a, c]), body([b, a]), body([a, a]), body([{ ...a, device: PHONE }]), body([null]), body([{ ...a, extra: 1 }]), body([a], { v: 2 }), body([a], { ws: 'x' }), body([a], { device: 5 }), body(ops(MAX_PARCEL_OPS + 1)), 'x', 'null', '5', '{}'])
      expect(parseBody(bad), bad.slice(0, 80)).toBeNull()
  })
  it('a tiny hostile parcel cannot unpack into gigabytes', async () => {
    const { deflate } = await import('../../src/sync/beam.ts')
    const good = await made(1)
    // A valid parcel, padded: only its unpacked size is wrong.
    const inside = await open(good, phone, ring, role)
    const plain = await deflate(new TextEncoder().encode(JSON.stringify({ body: inside.body, sig: inside.sig, moment: null, at: 1 }) + ' '.repeat(20_000_000)) as Uint8Array<ArrayBuffer>)
    const head = good.slice(0, 11), iv = good.slice(11, 23)
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: head }, ring.keys[0]!.key, plain))
    await expect(open(new Uint8Array([...head, ...iv, ...sealed]), phone, ring, role)).rejects.toThrow('damaged or altered')
  })
})
