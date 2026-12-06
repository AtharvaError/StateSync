// End-to-end check of phases 0 and 1 against a running server, in installed Chrome with a simulated camera.
// Usage: node tests/e2e/live.mjs [baseUrl]
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const SIZE = 640
const TICKS = 3 // at 10 fps, each code is visible for 300 ms
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-'))
const film = path.join(dir, 'cam.y4m')
const ok = (name) => console.log('ok  ', name)

// --- server rules ---
assert.equal((await fetch(`${BASE}/api/nope`)).status, 404)
assert.equal((await fetch(`${BASE}/api/health`, { method: 'POST', headers: { Origin: BASE } })).status, 405)
assert.equal((await fetch(`${BASE}/api/ws`)).status, 426)
const page0 = await fetch(`${BASE}/send`)
assert.equal(page0.status, 200)
assert.match(page0.headers.get('content-security-policy') ?? '', /default-src 'none'/)
ok('unknown routes, methods, plain requests to the socket, and security headers')

const browser = await chromium.launch({ channel: 'chrome' })
const ctx = await browser.newContext()
const page = await ctx.newPage()
const problems = []
page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
page.on('pageerror', (e) => problems.push(String(e)))

// --- preflight ---
await page.goto(`${BASE}/preflight`)
for (const name of ['Server', 'Live connection', 'Saving on this device', 'Opens without internet']) {
  await page.locator('li', { hasText: name }).getByText('Pass', { exact: true }).waitFor({ timeout: 20_000 })
  ok(`preflight: ${name}`)
}
const other = await ctx.newPage()
await other.route('https://evil.example/', (r) => r.fulfill({ body: '<p>x', contentType: 'text/html' }))
await other.goto('https://evil.example/')
const foreign = await other.evaluate(
  (u) => new Promise((r) => { const w = new WebSocket(u); w.onopen = () => r('open'); w.onerror = () => r('refused') }),
  `${BASE.replace(/^http/, 'ws')}/api/ws`,
)
assert.equal(foreign, 'refused')
ok('socket from another website is refused')
await other.close()

const big = await page.evaluate(
  () => new Promise((r) => {
    const w = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/ws`)
    w.onopen = () => w.send('x'.repeat(70_000))
    w.onclose = (e) => r(e.code)
    setTimeout(() => r('never closed'), 5000)
  }),
)
assert.equal(big, 1009)
ok('oversized socket message is refused')

// --- film ten payloads off the send screen, tilted, blurred, noisy and unevenly lit ---
await page.getByRole('link', { name: 'Send' }).click()
const out = fs.openSync(film, 'w')
fs.writeSync(out, `YUV4MPEG2 W${SIZE} H${SIZE} F10:1 Ip A1:1 C420jpeg\n`)
const sent = []
for (let i = 0; i < 10; i++) {
  await page.getByRole('button', { name: /Start test|Next: test/ }).click()
  await page.waitForTimeout(250)
  sent.push(await page.locator('#text').inputValue())
  const count = Number(await page.getByTestId('frames').getAttribute('data-count'))
  if (i < 3) console.log(`     test ${i + 1}: ${count} code(s)`)
  const shots = new Map()
  for (let spin = 0; shots.size < count; spin++) {
    assert.ok(spin < 1500, 'send screen did not show every code')
    const n = Number((await page.locator('canvas').getAttribute('aria-label')).match(/code (\d+)/)[1])
    if (!shots.has(n)) {
      const y = await page.evaluate(([size, seed]) => {
        const src = document.querySelector('canvas')
        const c = document.createElement('canvas')
        c.width = c.height = size
        const g = c.getContext('2d')
        g.fillStyle = '#777'
        g.fillRect(0, 0, size, size)
        g.filter = 'blur(0.6px) contrast(0.75)'
        g.translate(size / 2, size / 2)
        g.rotate(((seed % 7) - 3) * 0.04)
        g.transform(1, 0.04, -0.06, 0.95, 0, 0)
        const s = size * 0.84
        g.drawImage(src, -s / 2, -s / 2, s, s)
        g.setTransform(1, 0, 0, 1, 0, 0)
        g.filter = 'none'
        const glare = g.createLinearGradient(0, 0, size, size)
        glare.addColorStop(0, 'rgba(255,255,255,.3)')
        glare.addColorStop(1, 'rgba(0,0,0,.25)')
        g.fillStyle = glare
        g.fillRect(0, 0, size, size)
        const px = g.getImageData(0, 0, size, size).data
        const y = new Uint8Array(size * size)
        for (let k = 0; k < y.length; k++) y[k] = Math.max(0, Math.min(255, px[k * 4] + (Math.random() - 0.5) * 40))
        let s64 = ''
        for (let k = 0; k < y.length; k += 8192) s64 += String.fromCharCode(...y.subarray(k, k + 8192))
        return btoa(s64)
      }, [SIZE, i + n])
      // The code may have advanced while reading; keep the shot only if it did not.
      const after = Number((await page.locator('canvas').getAttribute('aria-label')).match(/code (\d+)/)[1])
      if (after === n) shots.set(n, Buffer.from(y, 'base64'))
    }
    await page.waitForTimeout(20)
  }
  const grey = Buffer.alloc((SIZE * SIZE) / 2, 128)
  for (let lap = 0; lap < 2; lap++)
    for (const n of [...shots.keys()].sort((a, b) => a - b))
      for (let t = 0; t < TICKS; t++) {
        fs.writeSync(out, 'FRAME\n')
        fs.writeSync(out, shots.get(n))
        fs.writeSync(out, grey)
      }
}
fs.closeSync(out)
await page.setViewportSize({ width: 375, height: 812 })
for (const p of ['/', '/preflight', '/sync', '/send', '/receive']) {
  await page.goto(BASE + p)
  await page.waitForTimeout(400)
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  assert.ok(over <= 0, `${p} overflows phone width by ${over}px`)
}
ok('no sideways scrolling at phone width')
await browser.close()

// --- receive with no network at all ---
const phone = await chromium.launch({
  channel: 'chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${film}`],
})
const pctx = await phone.newContext({ permissions: ['camera'] })
const rx = await pctx.newPage()
rx.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
rx.on('pageerror', (e) => problems.push(String(e)))
await rx.goto(`${BASE}/preflight`)
await rx.locator('li', { hasText: 'Opens without internet' }).getByText('Pass', { exact: true }).waitFor({ timeout: 20_000 })
await pctx.setOffline(true)
await rx.goto(`${BASE}/receive`)
const leaks = []
rx.on('request', (r) => !r.url().startsWith(BASE) && leaks.push(r.url()))
await rx.getByRole('button', { name: 'Start camera' }).click()
await rx.getByTestId('passed').getByText('10 passed').waitFor({ timeout: 240_000 }).catch(async () => {
  throw new Error(`only: ${await rx.getByTestId('passed').innerText()} | ${await rx.getByRole('status').innerText()}`)
})
const got = new Set(await rx.getByTestId('text').allTextContents())
assert.equal(got.size, 10)
for (const s of sent) assert.ok(got.has(s), 'a received payload differs from what was sent')
ok('offline receiver decoded 10 of 10 payloads, identical to what was sent')
assert.deepEqual(leaks, [])
ok('no request left our own origin')
console.log('     scan times:', (await rx.locator('ol li span:first-child').allTextContents()).map((t) => t.match(/in (.*)/)[1]).join(', '))
await phone.close()
fs.rmSync(dir, { recursive: true, force: true })
const real = problems.filter((p) => !/ERR_INTERNET_DISCONNECTED|WebSocket connection/.test(p))
assert.deepEqual(real, [], 'console errors')
ok('no console errors')
