// The four-minute demo (DEMO.md), step by step, again and again on the same two devices.
// Usage: node tests/e2e/demo.mjs [baseUrl] [rounds]
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const ROUNDS = Number(process.argv[3] ?? 10)
const SIZE = 640
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-'))
const film = path.join(dir, 'cam.y4m')
const problems = []
const PHONE = { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' }
let pages = {}
const watch = (page, name) => {
  pages[name] = page
  page.setDefaultTimeout(25_000)
  page.on('dialog', (d) => void d.accept())
  page.on('pageerror', (e) => problems.push(`${name}: ${e}`))
  return page
}
/** Both are real profiles on disk, so that they can really be killed. */
async function start(name, offline = false) {
  const camera = name === 'phone' && fs.existsSync(film) ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${film}`] : []
  const ctx = await chromium.launchPersistentContext(path.join(dir, name), { channel: 'chrome', headless: true, args: camera, ...(name === 'phone' ? { ...PHONE, permissions: ['camera'] } : { viewport: { width: 1366, height: 768 } }) })
  if (offline) await ctx.setOffline(true)
  const page = watch(ctx.pages()[0] ?? (await ctx.newPage()), name)
  await page.goto(`${BASE}/?chaos`)
  return { ctx, page, name }
}
/** Ends every process of one device at once, as a crash or a dead battery would. */
async function kill(d) {
  const tag = `${path.basename(dir)}\\${d.name}`
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `$p = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine.Contains('${tag}') }; $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; @($p).Count`], { encoding: 'utf8' })
  assert.ok(Number(r.stdout.trim()) > 0, `nothing was killed for ${d.name}`)
  await Promise.race([d.ctx.close().catch(() => {}), sleep(2000)])
}
const field = (p, key) => p.locator(`[data-field="${key}"]`)
const stage = (p, name) => p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: new RegExp(name) }).click()
const online = (p) => p.getByTestId('link').and(p.locator('[data-link=live],[data-link=http]')).waitFor({ timeout: 40_000 })
const isOffline = (p) => p.getByTestId('link').and(p.locator('[data-link=offline]')).waitFor()
const synced = async (p) => {
  await online(p)
  await p.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor({ timeout: 40_000 })
}
const write = async (p, key, value) => {
  await field(p, key).fill(value)
  await field(p, key).press('Enter')
}
const until = async (what, test, ms = 40_000) => {
  let got
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if ((got = await test().catch((e) => String(e))) === true) return
  throw new Error(`${what}: ${JSON.stringify(got)}`)
}
const panel = async (p, name) => {
  if (!(await p.getByRole('complementary', { name }).count())) await p.getByRole('button', { name, exact: true }).click()
}
const stay = async (p) => {
  if (await p.getByTestId('resume').count()) await p.getByRole('button', { name: 'Stay where I am' }).click()
}
const chaos = async (p) => {
  const bar = p.getByTestId('chaos').getByRole('button', { name: /^Chaos/ })
  if ((await bar.getAttribute('aria-expanded')) !== 'true') await bar.click()
}
const hide = async (p) => {
  const bar = p.getByTestId('chaos').getByRole('button', { name: /^Chaos/ })
  if ((await bar.getAttribute('aria-expanded')) === 'true') await bar.click()
}
const caret = (p) => p.evaluate(() => [document.activeElement.dataset?.field, document.activeElement.value, document.activeElement.selectionStart])
async function receipt(p, want) {
  const r = p.getByTestId('receipt')
  await r.waitFor()
  await until(`${want} of 8`, async () => {
    const s = [await r.getAttribute('data-done'), await r.getAttribute('data-match')]
    return s[0] === String(want) && s[1] === 'true' ? true : `${s} ${(await r.innerText()).replace(/\s+/g, ' ')}`
  })
}
const serverLog = (p) => p.evaluate(async () => {
  let rev = 0
  const ids = []
  for (;;) {
    const r = await (await fetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ v: 2, n: 1, rev, ops: [] }) })).json()
    if (r.refused === 'slow') { await new Promise((x) => setTimeout(x, 700)); continue }
    ids.push(...r.entries.map((e) => e.op.id))
    rev += r.entries.length
    if (rev >= r.head) return ids
  }
})
async function filmCodes(page) {
  const count = Number(await page.getByTestId('frames').getAttribute('data-count'))
  const shots = new Map()
  const canvas = page.getByTestId('beam').locator('canvas')
  for (let spin = 0; shots.size < count; spin++) {
    assert.ok(spin < 1500, 'the screen did not show every code')
    const read = async () => Number((await canvas.getAttribute('aria-label')).match(/code (\d+)/)[1])
    const n = await read()
    if (!shots.has(n)) {
      const y = await page.evaluate(([size, seed]) => {
        const c = document.createElement('canvas')
        c.width = c.height = size
        const g = c.getContext('2d')
        g.fillStyle = '#777'
        g.fillRect(0, 0, size, size)
        g.filter = 'blur(0.6px) contrast(0.75)'
        g.translate(size / 2, size / 2)
        g.rotate(((seed % 7) - 3) * 0.04)
        g.drawImage(document.querySelector('dialog canvas'), -size * 0.42, -size * 0.42, size * 0.84, size * 0.84)
        const px = g.getImageData(0, 0, size, size).data
        const y = new Uint8Array(size * size)
        for (let k = 0; k < y.length; k++) y[k] = Math.max(0, Math.min(255, px[k * 4] + (Math.random() - 0.5) * 40))
        let s = ''
        for (let k = 0; k < y.length; k += 8192) s += String.fromCharCode(...y.subarray(k, k + 8192))
        return btoa(s)
      }, [SIZE, n])
      if ((await read()) === n) shots.set(n, Buffer.from(y, 'base64'))
    }
    await sleep(20)
  }
  const out = fs.openSync(film, 'w')
  fs.writeSync(out, `YUV4MPEG2 W${SIZE} H${SIZE} F10:1 Ip A1:1 C420jpeg\n`)
  const grey = Buffer.alloc((SIZE * SIZE) / 2, 128)
  for (const n of [...shots.keys()].sort((a, b) => a - b)) for (let t = 0; t < 3; t++) for (const part of ['FRAME\n', shots.get(n), grey]) fs.writeSync(out, part)
  fs.closeSync(out)
}

let L, P, step
const version = async (p) => Number((await p.getByTestId('published').getAttribute('data-version', { timeout: 1500 }).catch(() => '0')) ?? 0)

async function round(k) {
  step = 'reset: Load the demo dashboard'
  await stay(L.page)
  await chaos(L.page)
  await L.page.getByRole('button', { name: 'Load the demo dashboard' }).click()
  await hide(L.page)
  await synced(L.page)
  await until('the demo dashboard', async () => (await stage(L.page, 'Design'), (await L.page.locator('[data-widget]').count()) === 3))
  assert.equal(await L.page.getByRole('button', { name: /to decide/ }).count(), 0, 'left over from the round before')
  const bars = await L.page.locator('[data-widget]').first().getAttribute('data-widget')
  const title = `${bars}/title`
  await until('phone has it too', async () => (await P.page.getByTestId('saved').innerText()) === 'All changes synced.' && (await field(P.page, 'app/name').inputValue()) === 'Yearly sales')
  await P.ctx.close()

  step = '0:00 half a title, a calculation left open'
  await L.page.getByRole('button', { name: 'Calculator', exact: true }).click()
  await field(L.page, 'calc').fill('sum(Revenue) - sum(Co')
  await L.page.locator(`[data-widget="${bars}"] article`).focus()
  await L.page.keyboard.press('Enter')
  await field(L.page, title).focus()
  await L.page.keyboard.press('Control+a')
  await L.page.keyboard.type('Revenue by mnth')
  for (let i = 0; i < 3; i++) await L.page.keyboard.press('ArrowLeft')
  await sleep(2000)

  step = '0:40 the laptop dies, the phone continues'
  await kill(L)
  P = await start('phone')
  await P.page.getByTestId('resume').waitFor()
  const card = (await P.page.getByTestId('resume').innerText()).replace(/\s+/g, ' ')
  assert.ok(card.includes('You were in Design, typing the title of “Revenue”') && card.includes('Revenue by mnth') && card.includes('sum(Revenue) - sum(Co'), card)
  await P.page.getByTestId('resume').getByRole('button', { name: 'Continue here' }).tap()
  await receipt(P.page, 8)
  assert.deepEqual(await caret(P.page), [title, 'Revenue by mnth', 12])
  await P.page.keyboard.type('o')
  await P.page.keyboard.press('Enter')
  await synced(P.page)
  await sleep(1500)

  step = '1:20 the laptop, offline, hands its work over by light'
  L = await start('laptop')
  await synced(L.page)
  // The laptop still holds the half-typed title. The phone is further, so continue from the phone.
  await L.page.getByTestId('resume').getByRole('button', { name: 'Continue here' }).click()
  await receipt(L.page, 8)
  await until('the laptop has the finished title', async () => (await L.page.locator('article h3', { hasText: 'Revenue by month' }).count()) === 1)
  assert.equal(await L.page.getByTestId('drafts').count(), 0, 'the old half-typed title is still open')
  await L.page.keyboard.press('Escape')
  await P.ctx.close()
  const before = (await serverLog(L.page)).length
  await L.ctx.setOffline(true)
  await isOffline(L.page)
  await write(L.page, 'app/name', `Offline ${k}`)
  await L.page.locator(`[data-widget="${bars}"] article`).focus()
  await L.page.keyboard.press('Enter')
  await L.page.getByRole('radio', { name: 'Green' }).or(L.page.getByText('Green', { exact: true })).first().click()
  await L.page.getByTestId('saved').filter({ hasText: /2 waiting/ }).waitFor()
  await L.page.getByTestId('beam-banner').getByRole('button', { name: 'Show Light Beam' }).click()
  await L.page.getByTestId('sealed').waitFor()
  await until('codes', async () => Number(await L.page.getByTestId('frames').getAttribute('data-count')) > 0)
  await filmCodes(L.page)
  await L.page.getByRole('button', { name: 'Close Light Beam' }).click()
  P = await start('phone', true)
  await isOffline(P.page)
  await stay(P.page)
  await panel(P.page, 'Devices')
  await P.page.getByRole('button', { name: 'Receive by Light Beam' }).click()
  await P.page.getByTestId('received').waitFor({ timeout: 60_000 })
  await P.page.getByRole('button', { name: 'Continue here' }).tap()
  await receipt(P.page, 6)
  assert.equal(await field(P.page, 'app/name').inputValue(), `Offline ${k}`)
  await P.ctx.setOffline(false)
  await synced(P.page)
  await L.ctx.setOffline(false)
  await synced(L.page)
  const log = await serverLog(L.page)
  assert.deepEqual([log.length, new Set(log).size], [before + 2, log.length], 'lost or doubled by Light Beam')

  step = '2:10 both offline, both change the same title'
  await stay(P.page)
  await P.page.keyboard.press('Escape')
  await L.page.keyboard.press('Escape')
  for (const d of [L, P]) await d.ctx.setOffline(true)
  for (const d of [L, P]) await isOffline(d.page)
  await write(L.page, 'app/name', `Laptop ${k}`)
  await write(P.page, 'app/name', `Phone ${k}`)
  await L.ctx.setOffline(false)
  await synced(L.page)
  await P.ctx.setOffline(false)
  await online(P.page)
  await L.page.getByRole('button', { name: '1 to decide' }).click()
  const text = await L.page.getByTestId('conflicts').innerText()
  for (const t of [`Offline ${k}`, `Laptop ${k}`, `Phone ${k}`]) assert.ok(text.includes(t), `the conflict does not show ${t}: ${text}`)
  await L.page.getByTestId('conflicts').locator('button.choice').filter({ hasText: `Phone ${k}` }).click()
  await L.page.getByRole('button', { name: /to decide/ }).waitFor({ state: 'detached' })
  for (const d of [L, P]) await until('decided everywhere', async () => (await field(d.page, 'app/name').inputValue()) === `Phone ${k}`)
  await synced(L.page)
  await L.page.keyboard.press('Escape')

  step = '2:45 publish, the laptop dies at step 2, the phone finishes'
  await stage(L.page, 'Publish')
  const was = await version(L.page)
  await L.page.getByRole('main').getByRole('button', { name: /^Publish( again)?$/ }).click()
  await L.page.locator('[data-testid=steps][data-done="1"]').waitFor()
  await kill(L)
  await P.page.bringToFront()
  await stage(P.page, 'Design')
  await P.page.getByTestId('publish-banner').getByRole('button', { name: 'Continue publishing' }).click({ timeout: 30_000 })
  await stage(P.page, 'Publish')
  await until('exactly one new version', async () => (await version(P.page)) === was + 1 || (await version(P.page)))
  const url = await P.page.getByTestId('published').getByRole('link').getAttribute('href')
  await sleep(1500)
  const shown = await (await fetch(url.replace('/p/', '/api/page/'))).json()
  assert.deepEqual([shown.version, shown.dashboard.name], [was + 1, `Phone ${k}`])

  step = '3:15 the judge breaks everything'
  L = await start('laptop')
  await synced(L.page)
  await stay(L.page)
  await stage(L.page, 'Data')
  await chaos(L.page)
  const faults = ['Lose a third of all messages', 'Send everything twice', 'Deliver out of order']
  for (const f of faults) await L.page.getByTestId('chaos').getByRole('button', { name: f }).click()
  for (let i = 0; i < 4; i++) await write(L.page, `r:0-0${i}/label`, `Judge ${k}.${i}`)
  await L.page.getByTestId('saved').filter({ hasText: /^(All|Saved|Fetching)/ }).waitFor()
  await field(L.page, 'r:0-05/label').focus()
  await L.page.keyboard.type('half')
  await sleep(600)
  await Promise.all([L.page.waitForEvent('load'), L.page.getByRole('button', { name: 'Crash this tab' }).click()])
  await L.page.getByRole('navigation', { name: 'Steps' }).waitFor()
  await until('the half word is still there', async () => (await stage(L.page, 'Data'), (await field(L.page, 'r:0-05/label').inputValue()).includes('half')))
  await field(L.page, 'r:0-05/label').focus()
  await L.page.keyboard.press('Escape')
  await chaos(L.page)
  for (const f of faults) await L.page.getByTestId('chaos').getByRole('button', { name: f }).click()
  await until('nothing lost, nothing twice, identical', async () => {
    await L.page.getByRole('button', { name: 'Was anything lost?' }).click()
    await L.page.getByTestId('verdict').filter({ hasText: /edits|cannot|answered/ }).waitFor()
    const v = await L.page.getByTestId('verdict').innerText()
    return /, 0 of them twice\. .* 0 waiting and 0 lost\. This device is identical\.$/.test(v) ? true : v
  }, 60_000)
  await hide(L.page)
  await synced(P.page)
  assert.deepEqual(problems, [], 'script errors')
}

let passed = 0
try {
  step = 'setting up two devices'
  L = await start('laptop')
  await L.page.getByRole('button', { name: 'Create a workspace' }).click()
  await L.page.getByRole('button', { name: 'Use sample data' }).click()
  await synced(L.page)
  await L.page.evaluate(() => navigator.serviceWorker.ready)
  await panel(L.page, 'Devices')
  await L.page.getByRole('button', { name: 'Add my device' }).click()
  const link = await L.page.getByTestId('invite').getAttribute('data-link')
  await L.page.keyboard.press('Escape')
  P = await start('phone')
  await P.page.goto('about:blank')
  await P.page.goto(link.replace('/#', '/?chaos#'))
  await P.page.getByRole('button', { name: 'Join' }).click()
  await P.page.getByTestId('code').filter({ hasText: /\d/ }).waitFor()
  await L.page.getByRole('button', { name: 'Same number, let it in' }).click()
  await synced(P.page)
  await P.page.evaluate(() => navigator.serviceWorker.ready)
  await sleep(4000)
  for (let k = 1; k <= ROUNDS; k++) {
    const t = Date.now()
    await round(k)
    passed++
    console.log(`ok   rehearsal ${k} of ${ROUNDS}, ${Math.round((Date.now() - t) / 1000)} s`)
  }
  console.log(`ok   the demo passed ${passed} times in a row`)
  if (!BASE.includes('localhost')) await L.page.evaluate(() => fetch('/api/erase', { method: 'POST' })).catch(() => {}) // leave nothing on the live site
} catch (e) {
  console.log(`FAILED in rehearsal ${passed + 1}, at "${step}"`)
  console.log(e)
  for (const [n, p] of Object.entries(pages)) if (!p.isClosed()) console.log('---', n, (await Promise.race([p.locator('body').innerText().catch(String), sleep(2000)]) ?? 'no answer').replace(/\s+/g, ' ').slice(0, 600))
  process.exitCode = 1
} finally {
  for (const d of [L, P]) if (d) await Promise.race([d.ctx.close().catch(() => {}), sleep(2000)])
  spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(dir)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`])
  await sleep(500)
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 })
}
process.exit(process.exitCode ?? 0)
