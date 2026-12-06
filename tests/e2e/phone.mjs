// Phone check for the receiver: camera ON, portrait 1080x1920, CPU slowed, the code held in view for a long time.
// Catches what tests/e2e/live.mjs cannot: frozen screens and layout that only breaks once the video has a size.
// Usage: node tests/e2e/phone.mjs [baseUrl] [--report]   (--report prints numbers without failing)
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'
import QRCode from 'qrcode'
import { encode } from '../../src/sync/beam.ts'

const args = process.argv.slice(2)
const report = args.includes('--report')
const BASE = args.find((a) => a.startsWith('http')) ?? 'http://localhost:8787'
const SLOW = 6 // Chrome's own multiplier for a mid-range phone is 4
const W = 1080
const H = 1920
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-'))
const film = path.join(dir, 'cam.y4m')

// Half the film is plain noise (aiming), half is one still code (scanned, then left in view).
const ops = Array.from({ length: 10 }, (_, seq) => ({ id: crypto.randomUUID(), seq, field: 'title', value: 'Revenue by region' }))
const [frame] = await encode(new TextEncoder().encode(JSON.stringify(ops)))
const qr = QRCode.create([{ data: frame, mode: 'byte' }], { errorCorrectionLevel: 'L' })
const scale = Math.floor(800 / qr.modules.size)
const left = (W - qr.modules.size * scale) >> 1
const top = (H - qr.modules.size * scale) >> 1
const out = fs.openSync(film, 'w')
fs.writeSync(out, `YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`)
for (let f = 0; f < 60; f++) {
  const y = Buffer.alloc(W * H)
  for (let i = 0; i < y.length; i++) y[i] = 150 + ((Math.random() * 40) | 0)
  if (f >= 30)
    for (let r = 0; r < qr.modules.size * scale; r++)
      for (let c = 0; c < qr.modules.size * scale; c++)
        y[(top + r) * W + left + c] = qr.modules.get((r / scale) | 0, (c / scale) | 0) ? 60 : 210
  fs.writeSync(out, 'FRAME\n')
  fs.writeSync(out, y)
  fs.writeSync(out, Buffer.alloc((W * H) / 2, 128))
}
fs.closeSync(out)

const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${film}`],
})
const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera'] })
const page = await ctx.newPage()
await page.addInitScript(() => {
  window.__long = []
  new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(e.duration))).observe({ entryTypes: ['longtask'] })
})
await page.goto(`${BASE}/receive`)
const cdp = await ctx.newCDPSession(page)
await cdp.send('Emulation.setCPUThrottlingRate', { rate: SLOW })
await page.getByRole('button', { name: 'Start camera' }).click()
await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0, null, { timeout: 30_000 })
await page.waitForTimeout(1500)
const measure = () => page.evaluate(() => {
  const b = document.querySelector('video').parentElement.getBoundingClientRect()
  return { width: Math.round(b.width), height: Math.round(b.height), screen: innerWidth, page: document.documentElement.scrollWidth }
})
const before = await measure()
await page.getByTestId('passed').getByText('1 passed').waitFor({ timeout: 60_000 })
await page.waitForTimeout(1000)
const box = await measure() // the scanned text is now on the page
const m = await page.evaluate(async () => {
  const v = document.querySelector('video')
  window.__long.length = 0
  let shown = 0
  let ticks = 0
  let worst = 0
  let last = performance.now()
  const end = last + 12_000
  const onFrame = () => (shown++, v.requestVideoFrameCallback(onFrame))
  v.requestVideoFrameCallback(onFrame)
  await new Promise((done) => {
    const tick = (t) => {
      ticks++
      worst = Math.max(worst, t - last)
      last = t
      t < end ? requestAnimationFrame(tick) : done()
    }
    requestAnimationFrame(tick)
  })
  return { shownPerSecond: shown / 12, screenUpdatesPerSecond: ticks / 12, worstFreezeMs: Math.round(worst), blockedPercent: Math.round((window.__long.reduce((a, b) => a + b, 0) / 12_000) * 100) }
})
console.log({ before, after: box, ...m })
const t0 = Date.now()
const stopped = await page.getByRole('button', { name: 'Stop camera' }).click({ timeout: 20_000 }).then(() => true, () => false)
const tapMs = stopped ? Date.now() - t0 : 'could not tap Stop in 20 s'
const passed = await page.getByTestId('passed').innerText()
console.log({ passed, tapMs })
await browser.close()
fs.rmSync(dir, { recursive: true, force: true })
if (report) process.exit()
assert.ok(stopped, 'the Stop button could not be tapped')
assert.equal(passed, '1 passed')
assert.ok(box.page <= box.screen, 'page is wider than the screen while the camera is on')
assert.deepEqual(box, before, 'layout changed after a scan')
assert.ok(m.worstFreezeMs < 250, 'screen froze')
assert.ok(m.blockedPercent < 25, 'main thread is too busy')
console.log('ok   receiver stays smooth and fits the screen on a slow phone')
