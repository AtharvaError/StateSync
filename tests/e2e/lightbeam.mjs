// Phase 7 end to end: an offline laptop hands its unsent work to an offline phone by screen and camera, the phone carries on,
// delivers, and the laptop comes back. Every edit must be there exactly once. Usage: node tests/e2e/lightbeam.mjs [baseUrl]   SHOTS=dir
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { chromium } from '@playwright/test'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const SHOTS = process.env.SHOTS
const SIZE = 640
const axe = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const ok = (n) => console.log('ok  ', n)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightbeam-'))
const film = path.join(dir, 'cam.y4m')
const problems = []
const pages = []
const watch = (page) => {
  pages.push(page)
  page.setDefaultTimeout(20_000)
  page.on('pageerror', (e) => problems.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && !/ERR_|Failed to fetch|WebSocket|status of (401|403|503)/.test(m.text()) && problems.push(m.text()))
  return page
}
const browser = await chromium.launch({ channel: 'chrome' })
const PHONE = { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' }
const device = async (options = { viewport: { width: 1366, height: 768 } }) => {
  const ctx = await browser.newContext({ ...options, acceptDownloads: true })
  const page = watch(await ctx.newPage())
  await page.goto(BASE)
  return { ctx, page }
}
// The phone is a real profile on disk, so that it can be killed and started again, with a film as its camera.
async function phone(offline = false) {
  const camera = fs.existsSync(film) ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${film}`] : []
  const ctx = await chromium.launchPersistentContext(path.join(dir, 'phone'), { channel: 'chrome', headless: true, ...PHONE, permissions: ['camera'], args: camera })
  if (offline) await ctx.setOffline(true)
  const page = watch(ctx.pages()[0] ?? (await ctx.newPage()))
  await page.goto(BASE)
  return { ctx, page }
}
const kill = async (l) => {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `$p = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(dir)}*' }; $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; @($p).Count`], { encoding: 'utf8' })
  assert.ok(Number(r.stdout.trim()) > 0, 'nothing was killed')
  await Promise.race([l.ctx.close().catch(() => {}), sleep(2000)])
}
const field = (p, key) => p.locator(`[data-field="${key}"]`)
const stage = (p, name) => p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: new RegExp(name) }).click()
const status = (p) => p.getByTestId('saved').innerText()
const online = (p) => p.getByTestId('link').and(p.locator('[data-link=live],[data-link=http]')).waitFor()
const synced = async (p) => {
  await online(p)
  await p.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor()
}
const write = async (p, key, value) => {
  await field(p, key).fill(value)
  await field(p, key).press('Enter')
}
const panel = async (p, name) => {
  if (!(await p.getByRole('complementary', { name }).count())) await p.getByRole('button', { name, exact: true }).click()
}
const until = async (what, test, ms = 25_000) => {
  let got
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if ((got = await test().catch((e) => String(e))) === true) return
  throw new Error(`${what}: ${JSON.stringify(got)}`)
}
let host // whose screen asks whether to let the next device in
async function invite(p, kind) {
  host = p
  await panel(p, 'Devices')
  await p.getByRole('button', { name: kind }).click()
  const link = await p.getByTestId('invite').getAttribute('data-link')
  await p.keyboard.press('Escape')
  return link
}
async function join(d, link) {
  await d.page.goto(link)
  await d.page.getByRole('button', { name: 'Join' }).click()
  const code = await d.page.getByTestId('code').filter({ hasText: /\d/ }).innerText()
  const ask = host.getByTestId('asking').and(host.locator(`[data-code="${code}"]`))
  await ask.getByRole('button', { name: 'Same number, let it in' }).click()
  await d.page.getByRole('navigation', { name: 'Steps' }).waitFor()
  await synced(d.page)
}
async function check(page, name) {
  await sleep(150)
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
  const screen = page.viewportSize().width
  const r = await page.evaluate((w) => ({
    over: Math.max(innerWidth, document.documentElement.scrollWidth) - w,
    out: [...document.querySelectorAll('dialog *')].filter((e) => e.getBoundingClientRect().width && !e.closest('.sr-only') && e.getBoundingClientRect().right > w + 1).map((e) => e.outerHTML.slice(0, 90)),
    small: [...document.querySelectorAll('button, select, label.btn')].filter((e) => e.getBoundingClientRect().height > 0 && (e.getBoundingClientRect().height < 43.5 || e.getBoundingClientRect().width < 43.5)).map((e) => e.outerHTML.slice(0, 90)),
  }), screen)
  assert.ok(r.over <= 0, `${name}: page is ${r.over}px too wide`)
  assert.deepEqual(r.out, [], `${name}: sticks out`)
  assert.deepEqual(r.small, [], `${name}: too small to tap`)
  await page.evaluate(axe)
  const v = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] })).violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`))
  assert.deepEqual(v, [], `${name}: accessibility`)
}
/** What the server has: the revision, and how often each edit is in its log. */
const serverLog = (p) => p.evaluate(async () => {
  let rev = 0
  const ids = []
  for (;;) {
    const r = await (await fetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ v: 2, n: 1, rev, ops: [] }) })).json()
    if (r.refused === 'slow') { await new Promise((x) => setTimeout(x, 500)); continue }
    ids.push(...r.entries.map((e) => e.op.id))
    rev += r.entries.length
    if (rev >= r.head) return { head: r.head, ids }
  }
})
const print = async (p) => {
  await panel(p, 'Devices')
  const t = await p.getByTestId('print').innerText()
  await p.keyboard.press('Escape')
  return t
}
async function same(ps, why) {
  await until(`${why}: devices differ`, async () => {
    for (const p of ps) await synced(p)
    const all = []
    for (const p of ps) all.push(await print(p))
    return new Set(all).size === 1 && all[0] !== '' ? true : all
  })
}
/** Saves the beam as a file and closes the dialog. */
async function saveFile(p, name) {
  if (!(await p.getByTestId('beam').count())) {
    await panel(p, 'Devices')
    await p.getByRole('button', { name: 'Send by Light Beam' }).click()
  }
  const [d] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Save as a file instead' }).click()])
  const f = path.join(dir, `${name}.beam`)
  await d.saveAs(f)
  await p.getByRole('button', { name: 'Close Light Beam' }).click()
  await p.getByTestId('beam').waitFor({ state: 'detached' })
  return f
}
async function openFile(p, file) {
  await panel(p, 'Devices')
  await p.getByRole('button', { name: 'Receive by Light Beam' }).click()
  await p.getByLabel('Open a file').setInputFiles(file) // by name: the Data step has a file input of its own
}
/** Films every code on that screen, as a camera would see it: dim, tilted, noisy. */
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
  return count
}

try {
  const L = await device()
  await L.page.getByRole('button', { name: 'Create a workspace' }).click()
  await L.page.getByRole('button', { name: 'Use sample data' }).click()
  await L.page.getByRole('button', { name: 'Continue to design' }).click()
  for (const t of ['Add Bars', 'Add Number']) await L.page.getByRole('button', { name: t }).click()
  await synced(L.page)
  await L.page.evaluate(() => navigator.serviceWorker.ready)
  let P = await phone()
  await join(P, await invite(L.page, 'Add my device'))
  await P.page.evaluate(() => navigator.serviceWorker.ready)
  const G = await device({ viewport: { width: 1280, height: 720 } })
  await join(G, await invite(L.page, 'Invite someone else'))
  const bars = await L.page.locator('[data-widget]').first().getAttribute('data-widget')
  const keysOf = (p) => p.evaluate(() => new Promise((r) => { const q = indexedDB.open('ss-identity'); q.onsuccess = () => { const st = q.result.transaction('self').objectStore('self'); const all = st.getAllKeys(); all.onsuccess = () => { const k = all.result.find((x) => String(x).startsWith('beam:')); if (!k) return r(null); const g = st.get(k); g.onsuccess = () => r(g.result ? { ids: g.result.keys.map((k) => k.id), out: g.result.keys.some((k) => k.key.extractable), n: Object.keys(g.result.devices).length } : null) } } }))
  await until('keys arrive', async () => (await keysOf(L.page))?.n === 2 && (await keysOf(P.page))?.n === 2)
  const [kl, kp, kg] = [await keysOf(L.page), await keysOf(P.page), await keysOf(G.page)]
  assert.deepEqual([kl.ids, kl.out], [kp.ids, false])
  assert.ok(!kg || (kg.ids[0] !== kl.ids[0] && kg.n === 1), 'another person has this person’s key')
  ok('your devices share a key that cannot be copied out; someone else’s device has a different one')

  // ============ THE GATE: laptop offline, phone offline ============
  await sleep(1500)
  await P.ctx.close()
  const before = await serverLog(L.page)
  await L.ctx.setOffline(true)
  await L.page.getByTestId('link').and(L.page.locator('[data-link=offline]')).waitFor()
  await write(L.page, 'app/name', 'Made offline')
  await L.page.getByRole('button', { name: 'Add Line' }).click()
  const added = await L.page.locator('[data-widget]').last().getAttribute('data-widget')
  await L.page.locator(`[data-widget="${bars}"] article`).focus()
  await L.page.keyboard.press('Enter')
  const title = field(L.page, `${bars}/title`)
  await title.focus()
  await L.page.keyboard.press('Control+a')
  await L.page.keyboard.type('Quarterly rev')
  await L.page.keyboard.press('ArrowLeft')
  await L.page.getByTestId('saved').filter({ hasText: /\d+ waiting/ }).waitFor()
  const unsent = Number((await status(L.page)).match(/(\d+) waiting/)[1])
  await L.page.getByText('Only this device has').waitFor()
  await check(L.page, 'laptop-1-banner')
  const t0 = Date.now()
  await L.page.getByTestId('beam-banner').getByRole('button', { name: 'Show Light Beam' }).click()
  await L.page.getByTestId('sealed').waitFor()
  assert.deepEqual([await L.page.getByTestId('sealed').getAttribute('data-ops'), await L.page.getByTestId('sealed').getAttribute('data-left')], [String(unsent), '0'])
  await check(L.page, 'laptop-2-send')
  const codes = await filmCodes(L.page)
  await L.page.keyboard.press('Escape')
  await L.page.getByTestId('beam').waitFor({ state: 'detached' })
  assert.deepEqual(await L.page.evaluate(() => [document.activeElement.dataset?.field, document.activeElement.value, document.activeElement.selectionStart]), [`${bars}/title`, 'Quarterly rev', 12], 'showing the beam disturbed the typing')
  assert.ok((await status(L.page)).includes(`${unsent} waiting`), 'the half-typed word was saved as an edit')
  ok(`laptop offline: ${unsent} edits and a half-typed word become ${codes} codes in ${((Date.now() - t0) / 1000).toFixed(0)} s, and the typing is undisturbed`)

  P = await phone(true)
  await P.page.getByTestId('link').and(P.page.locator('[data-link=offline]')).waitFor()
  if (await P.page.getByTestId('resume').count()) await P.page.getByRole('button', { name: 'Stay where I am' }).click()
  await P.page.getByRole('button', { name: 'Devices', exact: true }).click()
  await check(P.page, 'phone-1-devices')
  await P.page.getByRole('button', { name: 'Receive by Light Beam' }).click()
  await check(P.page, 'phone-2-camera')
  const got = P.page.getByTestId('received')
  await got.waitFor({ timeout: 60_000 })
  assert.equal(await got.getAttribute('data-ops'), String(unsent))
  const said = (await got.innerText()).replace(/\s+/g, ' ')
  assert.ok(said.includes('From your Windows computer, just now') && said.includes('You were in Design, typing the title of “Revenue”') && said.includes('Quarterly rev') && said.includes('Checked, nothing was altered') && said.includes('when this device is online'), said)
  await check(P.page, 'phone-3-received')
  await P.page.getByRole('button', { name: 'Continue here' }).tap()
  const receipt = P.page.getByTestId('receipt')
  await receipt.waitFor()
  await until('restored', async () => (await receipt.getAttribute('data-match')) === 'true')
  // Permissions and unfinished actions are asked from the server, which is out of reach. The receipt says so.
  assert.equal(await receipt.getAttribute('data-done'), '6')
  assert.deepEqual(await P.page.evaluate(() => [document.activeElement.dataset?.field, document.activeElement.value, document.activeElement.selectionStart]), [`${bars}/title`, 'Quarterly rev', 12])
  assert.equal(await field(P.page, 'app/name').inputValue(), 'Made offline')
  assert.equal(await P.page.locator(`[data-widget="${added}"], li[data-anchor="${added}"]`).count() > 0, true, 'the widget made offline is not on the phone')
  assert.ok((await status(P.page)).includes(`Carrying ${unsent} from your other device.`), await status(P.page))
  await check(P.page, 'phone-4-continued')
  ok('phone offline: camera reads it, everything is checked, and the phone continues in the middle of the same word')

  // A crash of the phone must not lose what only the phone carries now.
  await sleep(1200)
  await kill(P)
  P = await phone(true)
  await P.page.getByTestId('saved').filter({ hasText: `Carrying ${unsent}` }).waitFor()
  assert.equal(await field(P.page, 'app/name').inputValue(), 'Made offline')
  ok('the phone is killed and started again without internet: it still carries everything')

  // The phone continues: it finishes the word, and renames what the laptop renamed.
  if (await P.page.getByTestId('drafts').count()) {
    const f = field(P.page, `${bars}/title`)
    if (!(await f.count())) {
      await P.page.getByTestId('drafts').click()
      await P.page.getByTestId('unfinished').getByRole('button', { name: 'Go there' }).click()
    }
    await f.fill('Quarterly revenue')
    await f.press('Enter')
  } else assert.fail('the half-typed word is gone')
  await write(P.page, 'app/name', 'Made offline, continued on the phone')
  await P.page.getByTestId('saved').filter({ hasText: `Saved on this device, 2 waiting. Carrying ${unsent} from your other device.` }).waitFor()

  await P.ctx.setOffline(false)
  await synced(P.page)
  await until('the guest sees it', async () => (await field(G.page, 'app/name').inputValue()) === 'Made offline, continued on the phone')
  await stage(G.page, 'Design')
  await G.page.locator('article h3', { hasText: 'Quarterly revenue' }).waitFor()
  assert.equal(await G.page.locator(`[data-widget="${added}"]`).count(), 1)
  assert.equal(await G.page.getByRole('button', { name: /to decide/ }).count(), 0)
  assert.equal(await P.page.getByRole('button', { name: /to decide/ }).count(), 0, 'continuing on the phone made a conflict')
  const afterPhone = await serverLog(P.page)
  assert.equal(afterPhone.head, before.head + unsent + 2)
  ok('phone online: the laptop’s edits arrive first, then the phone’s, without a single conflict, and others see them')

  await L.ctx.setOffline(false)
  await L.page.keyboard.press('Escape') // give up the half-typed word that was finished on the phone
  await synced(L.page)
  const end = await serverLog(L.page)
  assert.equal(new Set(end.ids).size, end.ids.length, 'an edit is in the log twice')
  assert.equal(end.head, afterPhone.head, 'the laptop coming back added something')
  await same([L.page, P.page, G.page], 'after the gate')
  assert.equal(await field(L.page, 'app/name').inputValue(), 'Made offline, continued on the phone')
  assert.equal(await L.page.getByRole('button', { name: /to decide/ }).count(), 0)
  ok(`THE GATE: the laptop comes back and sends everything again: ${unsent} edits, 0 duplicates, all three devices identical`)

  // ============ scanning the same thing again ============
  await L.ctx.setOffline(true)
  await L.page.getByTestId('link').and(L.page.locator('[data-link=offline]')).waitFor()
  await write(L.page, 'app/name', 'Second trip')
  const file = await saveFile(L.page, 'trip2')
  await stage(P.page, 'Data')
  await openFile(P.page, file)
  await P.page.getByTestId('received').waitFor()
  await P.page.getByText('1 edit, now on the server').waitFor()
  await check(P.page, 'phone-5-delivered')
  await P.page.getByRole('button', { name: 'Only take the edits' }).tap()
  await until('arrived', async () => (await field(G.page, 'app/name').inputValue()) === 'Second trip')
  const once = await serverLog(P.page)
  for (let k = 0; k < 3; k++) {
    await openFile(P.page, file)
    await P.page.getByText('1 edit, now on the server').waitFor()
    await P.page.getByRole('button', { name: 'Only take the edits' }).tap()
  }
  assert.deepEqual(await serverLog(P.page), once)
  await L.ctx.setOffline(false)
  await synced(L.page)
  assert.deepEqual(await serverLog(L.page), once)
  ok('the same beam taken four times, by file, and then sent by the laptop itself: once in the log')

  // ============ what must be refused ============
  const wrong = async (p, f, text) => {
    await openFile(p, f)
    await p.getByRole('alert').filter({ hasText: text }).waitFor()
    await p.getByRole('button', { name: 'Close Light Beam' }).click()
    await p.getByTestId('beam').waitFor({ state: 'detached' })
  }
  const bytes = fs.readFileSync(file)
  for (const at of [12, 30, bytes.length - 1]) {
    const bad = Buffer.from(bytes)
    bad[at] ^= 1
    fs.writeFileSync(path.join(dir, 'bad.beam'), bad)
    await wrong(P.page, path.join(dir, 'bad.beam'), 'damaged or altered')
  }
  await wrong(G.page, file, 'no key for that Light Beam')
  await wrong(L.page, file, 'own Light Beam')
  fs.writeFileSync(path.join(dir, 'cat.jpg'), Buffer.alloc(5000, 7))
  await wrong(P.page, path.join(dir, 'cat.jpg'), 'not a Light Beam')
  fs.writeFileSync(path.join(dir, 'huge.beam'), Buffer.alloc(2_000_000, 7))
  await wrong(P.page, path.join(dir, 'huge.beam'), 'too large')
  assert.ok(!bytes.includes('Second trip'), 'the file can be read without the key')
  await openFile(P.page, path.join(dir, 'cat.jpg'))
  await P.page.getByRole('alert').waitFor()
  await check(P.page, 'phone-6-refused')
  await P.page.getByRole('button', { name: 'Close Light Beam' }).click()
  ok('altered, foreign, own, unrelated and oversized files are refused with a reason, and someone else’s device cannot open it')

  // ============ the server does not trust the courier ============
  {
    await L.ctx.setOffline(true)
    await L.page.getByTestId('link').and(L.page.locator('[data-link=offline]')).waitFor()
    await write(L.page, 'app/name', 'Honest name')
    const f = await saveFile(L.page, 'evil')
    const was = await serverLog(P.page)
    await P.page.route('**/api/deliver*', async (route) => {
      const b = JSON.parse(route.request().postData())
      await route.continue({ postData: JSON.stringify({ ...b, body: b.body.replace('Honest name', 'Evil name!!') }) })
    })
    await openFile(P.page, f)
    await P.page.getByTestId('received').waitFor()
    await P.page.getByText('The server did not accept them (signature).').waitFor()
    await check(P.page, 'phone-7-tampered')
    await P.page.getByRole('button', { name: 'Only take the edits' }).tap()
    await P.page.getByText('were not accepted (signature)').waitFor()
    assert.deepEqual(await serverLog(P.page), was)
    assert.equal(await field(P.page, 'app/name').inputValue(), 'Second trip')
    await P.page.unroute('**/api/deliver*')
    await L.ctx.setOffline(false)
    await synced(L.page)
    await until('honest name', async () => (await field(P.page, 'app/name').inputValue()) === 'Honest name')
    ok('a courier that changes one word: refused by the server, undone on the phone, nothing lost on the laptop')
  }

  // ============ bad luck on the way ============
  {
    await L.ctx.setOffline(true)
    await L.page.getByTestId('link').and(L.page.locator('[data-link=offline]')).waitFor()
    await write(L.page, 'app/name', 'Bad luck')
    const f = await saveFile(L.page, 'luck')
    let n = 0
    await P.page.route('**/api/deliver*', async (route) => {
      if (++n === 1) return route.abort()
      if (n === 2) return route.fulfill({ status: 503, body: '{}' })
      if (n === 3) return void (await route.fetch(), await route.abort()) // done, but the answer is lost
      return route.continue()
    })
    await openFile(P.page, f)
    await P.page.getByTestId('received').waitFor()
    await P.page.getByRole('button', { name: 'Only take the edits' }).tap()
    await write(P.page, 'app/name', 'On top of bad luck')
    await synced(P.page)
    await until('guest', async () => (await field(G.page, 'app/name').inputValue()) === 'On top of bad luck')
    assert.equal(await P.page.getByRole('button', { name: /to decide/ }).count(), 0, 'the own edit overtook the carried one')
    assert.ok(n >= 3)
    await P.page.unroute('**/api/deliver*')
    await L.ctx.setOffline(false)
    await synced(L.page)
    const log = await serverLog(L.page)
    assert.equal(new Set(log.ids).size, log.ids.length)
    await same([L.page, P.page, G.page], 'after bad luck')
    ok('lost requests, server errors and lost answers: delivered once, and own edits wait their turn')
  }

  // ============ the laptop comes back first ============
  {
    await L.ctx.setOffline(true)
    await L.page.getByTestId('link').and(L.page.locator('[data-link=offline]')).waitFor()
    await write(L.page, 'app/name', 'Laptop first')
    const f = await saveFile(L.page, 'first')
    await P.ctx.setOffline(true)
    await P.page.getByTestId('link').and(P.page.locator('[data-link=offline]')).waitFor()
    await openFile(P.page, f)
    await P.page.getByTestId('received').waitFor()
    await P.page.getByRole('button', { name: 'Only take the edits' }).tap()
    await write(P.page, 'app/name', 'Phone second')
    await L.ctx.setOffline(false)
    await synced(L.page)
    await P.ctx.setOffline(false)
    await synced(P.page)
    await same([L.page, P.page, G.page], 'laptop first')
    assert.equal(await field(L.page, 'app/name').inputValue(), 'Phone second')
    assert.equal(await L.page.getByRole('button', { name: /to decide/ }).count(), 0)
    const log = await serverLog(L.page)
    assert.equal(new Set(log.ids).size, log.ids.length)
    ok('the laptop reconnects before the phone delivers: no duplicate, no conflict')
  }

  // ============ a second tab takes it, the first one stores it ============
  {
    const T2 = watch(await P.ctx.newPage())
    await T2.goto(BASE)
    await T2.getByRole('navigation', { name: 'Steps' }).waitFor()
    await L.ctx.setOffline(true)
    await L.page.getByTestId('link').and(L.page.locator('[data-link=offline]')).waitFor()
    await write(L.page, 'app/name', 'Through the second tab')
    const f = await saveFile(L.page, 'tab')
    if (await T2.getByTestId('resume').count()) await T2.getByRole('button', { name: 'Stay where I am' }).click()
    await openFile(T2, f)
    await T2.getByTestId('received').waitFor()
    await T2.getByRole('button', { name: 'Only take the edits' }).tap()
    await until('both tabs', async () => (await field(T2, 'app/name').inputValue()) === 'Through the second tab' && (await field(P.page, 'app/name').inputValue()) === 'Through the second tab')
    await T2.close()
    await P.page.bringToFront()
    await L.ctx.setOffline(false)
    await same([L.page, P.page, G.page], 'second tab')
    ok('taken in a second tab: the leading tab stores and delivers it, both show it')
  }

  // ============ any order, many times ============
  for (let k = 0; k < 4; k++) {
    for (const d of [L, P]) {
      await d.ctx.setOffline(true)
      await d.page.getByTestId('link').and(d.page.locator('[data-link=offline]')).waitFor()
      await stage(d.page, 'Data')
    }
    const count = 1 + Math.floor(Math.random() * 3)
    for (let i = 0; i < count; i++) await write(L.page, `r:0-0${i}/label`, `L${k}${i}`)
    if (Math.random() < 0.5) await write(P.page, 'r:0-09/label', `P${k} before`)
    const f = await saveFile(L.page, `any${k}`)
    await openFile(P.page, f)
    await P.page.getByTestId('received').waitFor()
    await P.page.getByRole('button', { name: 'Only take the edits' }).tap()
    await write(P.page, 'r:0-00/label', `P${k} on top`)
    if (Math.random() < 0.5) await write(L.page, 'r:0-08/label', `L${k} after the beam`)
    const order = Math.random() < 0.5 ? [L, P] : [P, L]
    await order[0].ctx.setOffline(false)
    if (Math.random() < 0.5) await synced(order[0].page)
    await order[1].ctx.setOffline(false)
    await same([L.page, P.page, G.page], `round ${k}`)
    assert.equal(await G.page.getByRole('button', { name: /to decide/ }).count(), 0, `round ${k}: a conflict`)
    await stage(G.page, 'Data')
    assert.equal(await field(G.page, 'r:0-00/label').inputValue(), `P${k} on top`, `round ${k}`)
    const log = await serverLog(L.page)
    assert.equal(new Set(log.ids).size, log.ids.length, `round ${k}: duplicates`)
  }
  ok('4 rounds in random order, with edits before, after and on top: identical, no duplicates, no needless conflict')

  // ============ a device that loses access ============
  await P.ctx.setOffline(true)
  await P.page.getByTestId('link').and(P.page.locator('[data-link=offline]')).waitFor()
  await write(P.page, 'app/name', 'From the lost phone')
  const lost = await saveFile(P.page, 'lost')
  const oldKey = (await keysOf(L.page)).ids[0]
  await panel(L.page, 'Devices')
  await L.page.getByRole('combobox', { name: 'What your Android phone may do' }).selectOption({ label: 'No access' })
  await L.page.getByRole('button', { name: 'Apply' }).click()
  await until('new key', async () => (await keysOf(L.page)).ids[0] !== oldKey)
  await L.page.keyboard.press('Escape')
  await wrong(L.page, lost, 'access was removed')
  ok('a device that lost access: its beams are refused and your other devices get a new key at once')

  assert.deepEqual(problems, [], 'script errors')
  ok('no script errors')
  if (!BASE.includes('localhost')) await L.page.evaluate(() => fetch('/api/erase', { method: 'POST' })).catch(() => {}) // leave nothing on the live site
} catch (e) {
  console.log(e)
  for (const p of pages) if (!p.isClosed()) console.log('---', (await Promise.race([p.locator('body').innerText().catch(String), sleep(2000)]) ?? 'no answer').replace(/\s+/g, ' ').slice(0, 600))
  process.exitCode = 1
} finally {
  await browser.close().catch(() => {})
  spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(dir)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`])
  await sleep(500)
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 })
}
process.exit(process.exitCode ?? 0)
