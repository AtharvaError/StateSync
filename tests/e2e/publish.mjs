// Phase 6 end to end: publishing interrupted at every step, the public page, roles, held edits and the third answer.
// Without a URL it starts its own server, which also lets it kill that server. Usage: node tests/e2e/publish.mjs [baseUrl]   SHOTS=dir
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'

const REMOTE = process.argv[2]
const PORT = 8792
const BASE = REMOTE ?? `http://localhost:${PORT}`
const SHOTS = process.env.SHOTS
const LAST_STEP = 4
const QUICK = process.env.QUICK === '1' // fewer repeats, for finding out whether a broken program is noticed
const axe = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const ok = (n) => console.log('ok  ', n)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-'))
const profile = path.join(dir, 'laptop')
const problems = []
const pages = []
// What happened on the wire, shown only when something fails.
const wire = []
const heard = (text) => wire.push(`${new Date().toISOString().slice(14, 23)} ${text}`)
const watch = (page) => {
  const who = `page ${pages.push(page)}`
  page.on('websocket', (ws) => {
    heard(`${who} socket opened`)
    ws.on('close', () => heard(`${who} socket closed`))
    ws.on('socketerror', (e) => heard(`${who} socket error ${e}`))
    ws.on('framesent', ({ payload }) => heard(`${who} > ${String(payload).slice(0, 70)}`))
    ws.on('framereceived', ({ payload }) => heard(`${who} < ${String(payload).slice(0, 70)}`))
  })
  page.on('requestfailed', (r) => heard(`${who} failed ${r.url().slice(-20)} ${r.failure()?.errorText}`))
  page.on('requestfinished', (r) => r.url().includes('/api/') && heard(`${who} did ${r.url().slice(-20)} in ${Math.round(r.timing().responseEnd)} ms ${(r.postData() ?? '').slice(0, 60)}`))
  page.setDefaultTimeout(20_000)
  page.on('pageerror', (e) => problems.push(String(e)))
  // Interrupting things on purpose makes noise on the network. Script errors are never allowed.
  page.on('console', (m) => m.type() === 'error' && !/ERR_|Failed to fetch|WebSocket|status of (401|403|404|503|500)/.test(m.text()) && problems.push(m.text()))
  return page
}

let child
async function startServer() {
  child = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', String(PORT), '--persist-to', path.join(dir, 'state'), '--show-interactive-dev-session=false'], { stdio: 'ignore' })
  for (let i = 0; i < 120; i++) {
    await sleep(500)
    if ((await fetch(`${BASE}/api/health`).catch(() => null))?.ok) return
  }
  throw new Error('server did not start')
}
const killServer = () => spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'])

async function laptop() {
  const ctx = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, viewport: { width: 1366, height: 768 } })
  const page = watch(ctx.pages()[0] ?? (await ctx.newPage()))
  await page.goto(BASE)
  await page.getByRole('navigation', { name: 'Steps' }).or(page.getByRole('button', { name: 'Create a workspace' })).waitFor()
  return { ctx, page }
}
/** Ends every process of that profile at once, as a crash or a dead battery would. */
async function kill(l) {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `$p = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(dir)}*' }; $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; @($p).Count`], { encoding: 'utf8' })
  assert.ok(Number(r.stdout.trim()) > 0, 'nothing was killed')
  await Promise.race([l.ctx.close().catch(() => {}), sleep(2000)]) // a command that is never answered can keep close() waiting
  await sleep(300)
}
const browser = await chromium.launch({ channel: 'chrome' })
const PHONE = { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' }
async function device(options = {}, url = BASE) {
  const ctx = await browser.newContext(options)
  const page = watch(await ctx.newPage())
  await page.goto(url)
  return { ctx, page }
}
const field = (p, key) => p.locator(`[data-field="${key}"]`)
const stage = (p, name) => p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: new RegExp(name) }).click()
const saved = (p) => p.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor()
const rename = async (p, name) => {
  // Editing before having caught up would rightly be a conflict, and publishing would rightly wait for it.
  await p.getByTestId('link').and(p.locator('[data-link=live],[data-link=http]')).waitFor()
  if (REMOTE) await sleep(700)
  await field(p, 'app/name').fill(name)
  await field(p, 'app/name').press('Enter')
  await saved(p)
}
const panel = async (p, name) => {
  if (!(await p.getByRole('complementary', { name }).count())) await p.getByRole('button', { name, exact: true }).click()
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
  await saved(d.page)
}
async function until(what, test, ms = 25_000) {
  let got
  for (const end = Date.now() + ms; Date.now() < end; await sleep(REMOTE ? 400 : 100)) if ((got = await test().catch((e) => String(e))) === true) return
  throw new Error(`${what}: ${JSON.stringify(got)}`)
}
async function check(page, name) {
  await sleep(150)
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
  const screen = page.viewportSize().width
  const r = await page.evaluate((w) => ({
    over: Math.max(innerWidth, document.documentElement.scrollWidth) - w,
    out: [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().width && !e.closest('.overflow-x-auto, .overflow-auto, .sr-only') && e.getBoundingClientRect().right > w + 1).map((e) => e.outerHTML.slice(0, 90)),
    small: [...document.querySelectorAll('button, select, input')].filter((e) => e.getBoundingClientRect().height > 0 && !e.closest('.sr-only') && (e.getBoundingClientRect().height < 43.5 || e.getBoundingClientRect().width < 43.5)).map((e) => e.outerHTML.slice(0, 90)),
  }), screen)
  assert.ok(r.over <= 0, `${name}: page is ${r.over}px too wide`)
  assert.deepEqual(r.out, [], `${name}: sticks out`)
  assert.deepEqual(r.small, [], `${name}: too small to tap`)
  await page.evaluate(axe)
  const v = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] })).violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`))
  assert.deepEqual(v, [], `${name}: accessibility`)
}

let address = ''
/** What the world sees, asked without any login. */
const world = async () => {
  if (!address) return null
  const r = await fetch(`${BASE}/api/page/${address}`)
  if (r.status === 429) return sleep(5000).then(world) // the page protects itself from being asked this often
  return r.status === 404 ? null : r.json()
}
const ledger = (p) => p.evaluate(async () => (await (await fetch('/api/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ do: 'step', id: '0'.repeat(32), step: 1 }) })).json()))
/** Cuts one command off: before it leaves, or after the server did it but before the answer arrives. */
async function cut(page, which, when) {
  let hit
  const done = new Promise((r) => (hit = r))
  const gone = new Set()
  await page.route('**/api/publish*', async (route) => {
    const c = JSON.parse(route.request().postData() ?? '{}')
    if ((c.do === 'start' ? 0 : c.step) !== which || gone.has(which)) return route.continue().catch(() => {})
    if (when === 'after') await route.fetch().catch(() => {})
    hit() // and never answer
  })
  return { hit: done } // in an object, or awaiting this function would await the hit too
}

try {
  if (!REMOTE) await startServer()
  let L = await laptop()
  await L.page.getByRole('button', { name: 'Create a workspace' }).click()
  await L.page.getByRole('button', { name: 'Use sample data' }).click()
  await L.page.getByRole('button', { name: 'Continue to design' }).click()
  for (const t of ['Add Bars', 'Add Number', 'Add Line', 'Add Table']) await L.page.getByRole('button', { name: t }).click()
  await saved(L.page)
  const P = await device(PHONE)
  await join(P, await invite(L.page, 'Add my device'))
  // Saved devices carry names now, on both sides.
  await panel(L.page, 'Devices')
  await L.page.getByRole('complementary', { name: 'Devices' }).getByText('your Android phone').waitFor()
  await L.page.keyboard.press('Escape')
  ok('devices are called by name')

  // ============ plain publish ============
  await stage(L.page, 'Publish')
  await check(L.page, 'laptop-1-publish')
  await stage(P.page, 'Publish')
  await check(P.page, 'phone-1-publish')
  await L.page.getByRole('main').getByRole('button', { name: 'Publish', exact: true }).click()
  await L.page.getByTestId('steps').waitFor()
  await L.page.getByRole('heading', { name: 'Publishing', exact: true }).waitFor()
  await P.page.getByRole('heading', { name: 'Publishing on another device' }).waitFor()
  await check(L.page, 'laptop-2-running')
  await check(P.page, 'phone-2-running')
  // Every step is seen, in order.
  const seen = new Set()
  await until('four steps', async () => {
    const d = await L.page.getByTestId('steps').getAttribute('data-done', { timeout: 300 }).catch(() => null)
    if (d !== null) seen.add(Number(d))
    return (await L.page.getByTestId('published').count()) === 1
  })
  assert.deepEqual([...seen].sort(), [...seen], 'steps went backwards')
  assert.ok(seen.size >= 3, `only saw ${[...seen]}`)
  address = (await L.page.getByTestId('published').getByRole('link').innerText()).trim().match(/\/p\/([0-9a-f]{32})$/)[1]
  await check(L.page, 'laptop-3-published')
  await P.page.getByTestId('published').waitFor()
  await check(P.page, 'phone-3-published')
  assert.equal((await world()).version, 1)
  ok('publishing: four visible steps, one page, and the other device follows along')

  // ============ the public page, in a browser that has never been here ============
  for (const [name, options] of [['laptop', { viewport: { width: 1366, height: 768 } }], ['phone', PHONE]]) {
    const V = await device(options, `${BASE}/p/${address}`)
    await V.page.getByTestId('public').waitFor()
    assert.equal(await V.page.title(), 'Yearly sales')
    assert.equal(await V.page.getByRole('heading', { level: 1 }).innerText(), 'Yearly sales')
    await check(V.page, `${name}-4-public`)
    await V.page.getByRole('button', { name: 'Show as tables' }).click()
    const rows = await V.page.locator('table').first().locator('tbody tr').evaluateAll((r) => r.map((x) => [x.querySelector('th').textContent, x.querySelector('td').textContent]))
    assert.deepEqual([rows.length, rows[0], rows[11]], [12, ['Jan', '42,000'], ['Dec', '81,500']])
    await check(V.page, `${name}-5-public-table`)
    assert.deepEqual(await V.ctx.cookies(), [], 'a visitor got a cookie')
    assert.equal(await V.page.locator('input, textarea').count(), 0, 'a visitor can type')
    assert.equal(await V.page.evaluate(async () => (await indexedDB.databases()).filter((d) => d.name.startsWith('ss-')).length), 0, 'a visitor got a workspace')
    await V.page.goto(`${BASE}/p/${'0'.repeat(32)}`)
    await V.page.getByRole('heading', { name: 'Nothing is published here' }).waitFor()
    await V.ctx.close()
  }
  ok('the public page shows the right numbers to a stranger, on a laptop and a phone, and gives them nothing else')

  // ============ later edits stay private ============
  await rename(L.page, 'Secret plans')
  await L.page.getByText('1 change since then is not in it.').waitFor()
  assert.equal((await world()).dashboard.name, 'Yearly sales')
  await rename(L.page, 'Yearly sales')
  ok('edits after publishing do not reach the page, and the screen says how many there are')

  // ============ THE GATE: kill the browser at every step, before and after the server did it ============
  let version = 1
  const times = []
  for (const when of ['before', 'after'])
    for (let which = 0; which <= LAST_STEP; which++) {
      if (QUICK && !(which === 1 || (which === 2 && when === 'after'))) continue
      const on = (which + (when === 'after' ? 1 : 0)) % 2 ? 'phone' : 'laptop'
      const title = `Report ${when} ${which}`
      await stage(L.page, 'Publish')
      await stage(P.page, 'Data')
      await rename(L.page, title)
      const { hit } = await cut(L.page, which, when)
      await L.page.getByRole('button', { name: 'Publish again' }).click()
      await Promise.race([hit, sleep(25_000).then(() => Promise.reject(new Error(`step ${which} never came`)))])
      await kill(L)
      const before = await world()
      const t0 = Date.now()
      const started = which > 0 || when === 'after'
      if (!started || (which === LAST_STEP && when === 'after')) {
        // Nothing had begun, or everything was already done. Either way there is nothing to carry on.
        version += started ? 1 : 0
        L = await laptop()
        await stage(L.page, 'Publish')
        await L.page.getByTestId('published').and(L.page.locator(`[data-version="${version}"]`)).waitFor()
        await sleep(1500)
        assert.equal((await world()).version, version)
        if (!started) {
          await L.page.getByRole('button', { name: 'Publish again' }).click()
          await until('published', async () => (await world()).version === version + 1)
          version++
        }
      } else {
        // The page shows the old version or the new one. Never anything else.
        assert.ok([version, version + 1].includes(before.version))
        assert.ok(before.version === version ? before.dashboard.name !== title : before.dashboard.name === title)
        if (on === 'phone') {
          await rename(P.page, 'Edited after the crash') // must not get into what was reviewed
          const banner = P.page.getByTestId('publish-banner')
          await banner.getByRole('button', { name: 'Continue publishing' }).click()
        } else L = await laptop() // carries on by itself
        await until('published', async () => (await world()).version === version + 1)
        version++
        const who = on === 'phone' ? P : L
        await stage(who.page, 'Publish')
        await who.page.getByTestId('published').and(who.page.locator(`[data-version="${version}"]`)).waitFor()
        if (on === 'phone') L = await laptop()
      }
      times.push(Date.now() - t0)
      const now = await world()
      assert.deepEqual([now.version, now.dashboard.name], [version, title])
      // Nothing is still trying, anywhere.
      await sleep(1600)
      const state = await ledger(P.page)
      assert.deepEqual([state.action.status, state.action.done, state.page.version, state.page.id, (await world()).version], ['done', 4, version, address, version])
      console.log(`     killed ${when} step ${which}, continued on the ${on}: version ${version}`)
    }
  ok(`the browser was killed 10 times, before and after every step: exactly one new version each time, at one address`)

  // ============ random moments ============
  for (let i = 0; i < (QUICK ? 1 : 4); i++) {
    const title = `Random ${i}`
    await stage(L.page, 'Publish')
    await rename(L.page, title)
    await L.page.getByRole('button', { name: 'Publish again' }).click()
    await L.page.getByTestId('steps').waitFor()
    await sleep(Math.random() * 5000)
    await kill(L)
    L = await laptop()
    await until('published', async () => (await world()).version === version + 1)
    version++
    await sleep(1600)
    assert.deepEqual([(await world()).version, (await world()).dashboard.name], [version, title])
  }
  ok('killed at 4 random moments: one version each')

  // ============ lost answers, without any crash ============
  {
    await stage(L.page, 'Publish')
    await L.page.getByTestId('published').waitFor()
    await rename(L.page, 'Bad network')
    let dropped = 0
    const count = new Map()
    await L.page.route('**/api/publish*', async (route) => {
      const key = route.request().postData()
      const c = JSON.parse(key)
      const n = (count.get(key) ?? 0) + 1
      count.set(key, n)
      if (c.do !== 'step' || n > 2) return route.continue()
      dropped++
      if (n === 1) await route.fetch() // done on the server, answer lost
      return route.abort()
    })
    await L.page.getByRole('button', { name: 'Publish again' }).click()
    await until('published', async () => (await world()).version === version + 1, 60_000)
    version++
    await L.page.getByTestId('published').and(L.page.locator(`[data-version="${version}"]`)).waitFor()
    assert.ok(dropped >= 4, `only ${dropped} dropped`)
    assert.deepEqual([(await world()).version, (await world()).dashboard.name], [version, 'Bad network'])
    await L.page.unroute('**/api/publish*')
    ok(`${dropped} answers and requests lost on the way: one version`)
  }

  // ============ a request that is never answered at all ============
  for (const which of [0, 2, 3]) {
    await L.page.getByTestId('published').waitFor()
    await rename(L.page, `Swallowed ${which}`)
    let swallowed = 0
    await L.page.route('**/api/publish*', async (route) => {
      const c = JSON.parse(route.request().postData())
      if ((c.do === 'start' ? 0 : c.step) === which && !swallowed++) return // neither sent nor refused: silence
      return route.continue()
    })
    const t = Date.now()
    await L.page.getByRole('button', { name: 'Publish again' }).click()
    await until(`step ${which} swallowed`, async () => (await world()).version === version + 1, 14_000)
    version++
    assert.equal(swallowed >= 1, true)
    assert.equal(await L.page.getByText('No answer from the server').count(), 0, 'it gave up and then published')
    console.log(`     request ${which} swallowed: published after ${((Date.now() - t) / 1000).toFixed(1)} s`)
    await L.page.unroute('**/api/publish*')
  }
  ok('a request that is never answered costs seconds, not the publish')

  // ============ two devices at the same instant, and a double press ============
  for (let i = 0; i < (QUICK ? 2 : 4); i++) {
    await rename(L.page, `Together ${i}`)
    await stage(P.page, 'Publish')
    await saved(P.page)
    const [a, b] = [L.page, P.page].map((p) => p.getByRole('button', { name: 'Publish again' }))
    await Promise.all([a.waitFor(), b.waitFor()])
    await until('both see the new name', async () => (await field(P.page, 'app/name').inputValue()) === `Together ${i}`)
    // Pressed directly. Playwright's click would wait for the button to come back after publishing, and press it then.
    const press = (p, n) => p.evaluate((n) => { const e = [...document.querySelectorAll('button')].find((x) => x.textContent === 'Publish again'); for (let k = 0; k < n; k++) e.click() }, n)
    if (i % 2) await press(L.page, 2)
    else await Promise.all([press(L.page, 1), press(P.page, 1)])
    await until('published', async () => (await world()).version === version + 1)
    version++
    await sleep(2500)
    assert.equal((await world()).version, version, `round ${i}`)
    await L.page.getByTestId('published').waitFor()
    await P.page.getByTestId('published').waitFor()
  }
  ok('two devices at the same instant, and double presses: one version each time')

  // ============ a real double click, at any speed, where Cancel appears under the pointer ============
  for (const gap of [0, 60, 150, 300, 450]) {
    await L.page.getByTestId('published').waitFor()
    await L.page.evaluate(() => {
      window.cancel = []
      const o = new MutationObserver(() => {
        const e = [...document.querySelectorAll('button')].find((x) => x.textContent === 'Cancel')
        if (e) (window.cancel.push(e.disabled), o.disconnect())
      })
      o.observe(document.body, { subtree: true, childList: true })
    })
    const box = await L.page.getByRole('button', { name: 'Publish again' }).boundingBox()
    await L.page.mouse.click(box.x + 20, box.y + 20)
    const steps = L.page.getByTestId('steps')
    await steps.waitFor()
    assert.deepEqual(await L.page.evaluate(() => window.cancel), [true], 'Cancel could be pressed the moment it appeared')
    await sleep(gap)
    const c = await L.page.getByRole('button', { name: 'Cancel' }).boundingBox()
    if (c && gap <= 300) await L.page.mouse.click(c.x + c.width / 2, c.y + c.height / 2)
    await until('published in spite of the second click', async () => (await world()).version === version + 1)
    version++
  }
  await L.page.getByTestId('published').waitFor()
  ok('a double click publishes once and does not hit Cancel')

  // ============ the network goes away in the middle ============
  {
    await rename(L.page, 'Cut cable')
    await L.page.getByRole('button', { name: 'Publish again' }).click()
    await L.page.locator('[data-testid=steps][data-done="1"]').waitFor()
    await L.ctx.setOffline(true)
    await L.page.getByText('No connection. It goes on by itself when there is one.').waitFor()
    await check(L.page, 'laptop-6-offline')
    await sleep(3000)
    assert.equal((await world()).version, version)
    await L.ctx.setOffline(false)
    await until('published', async () => (await world()).version === version + 1, 45_000)
    version++
    await L.page.getByTestId('published').waitFor()
    await L.ctx.setOffline(true)
    await L.page.getByText('Publishing needs a connection.').waitFor()
    assert.ok(await L.page.getByRole('button', { name: 'Publish again' }).isDisabled())
    await L.ctx.setOffline(false)
    await L.page.getByTestId('link').and(L.page.locator('[data-link=live],[data-link=http]')).waitFor()
    ok('the network goes away in the middle: it waits, says so, and finishes by itself')
  }

  // ============ cancel ============
  {
    await rename(L.page, 'Cancelled')
    await L.page.getByRole('button', { name: 'Publish again' }).click()
    await L.page.getByRole('button', { name: 'Cancel' }).click()
    await L.page.getByTestId('published').waitFor()
    await sleep(3000)
    assert.equal((await world()).version, version)
    // Past the point of no return the button is gone.
    await L.page.getByRole('button', { name: 'Publish again' }).click()
    await L.page.locator('[data-testid=steps][data-done="3"]').waitFor()
    assert.equal(await L.page.getByRole('button', { name: 'Cancel' }).count(), 0)
    await until('published', async () => (await world()).version === version + 1)
    version++
    ok('cancelling works until the page is written, and is not offered after that')
  }

  // ============ the interrupted publish on the other device's screens, and in its resume card ============
  {
    // The phone is used, then the laptop again, which ends up exactly as it was. It is still where the person was last.
    await stage(L.page, 'Publish')
    await L.page.getByTestId('published').waitFor()
    await sleep(1600)
    await stage(P.page, 'Design')
    await sleep(1600)
    await rename(L.page, 'Interrupted')
    const { hit } = await cut(L.page, 2, 'before')
    await L.page.getByRole('button', { name: 'Publish again' }).click()
    await hit
    await sleep(1600)
    await kill(L)
    await P.page.getByText('Publishing stopped after 1 of 4 steps.').waitFor()
    await check(P.page, 'phone-7-banner')
    await P.page.reload()
    const card = P.page.getByTestId('resume')
    await card.waitFor()
    await P.page.getByText('Publishing stopped after 1 of 4 steps.').waitFor()
    await check(P.page, 'phone-8-card')
    await card.getByRole('button', { name: 'Continue here' }).tap()
    const receipt = P.page.getByTestId('receipt')
    await receipt.waitFor()
    await until('8 of 8', async () => (await receipt.getAttribute('data-done')) === '8')
    await receipt.getByRole('button', { name: 'Details' }).tap()
    await receipt.getByText('publishing, 1 of 4 steps done, can be continued').waitFor()
    await check(P.page, 'phone-9-receipt')
    await P.page.getByRole('heading', { name: 'Publishing was interrupted' }).waitFor()
    await P.page.getByRole('button', { name: 'Continue publishing' }).tap()
    await until('published', async () => (await world()).version === version + 1)
    version++
    await receipt.getByText('checked now: nothing is in progress').waitFor()
    L = await laptop()
    ok('an interrupted publish is offered on the other device, and the receipt reads the real ledger')
  }

  // ============ the leader tab dies while the other tab carries the publish ============
  {
    const T2 = watch(await L.ctx.newPage())
    await T2.goto(BASE)
    await T2.getByRole('navigation', { name: 'Steps' }).waitFor()
    await stage(T2, 'Publish')
    await stage(L.page, 'Publish')
    await rename(T2, 'From the second tab')
    await saved(T2)
    await T2.getByRole('button', { name: 'Publish again' }).click()
    await L.page.locator('[data-testid=steps][data-done="1"]').waitFor()
    await T2.close()
    await until('published', async () => (await world()).version === version + 1, 30_000)
    version++
    await L.page.getByTestId('published').and(L.page.locator(`[data-version="${version}"]`)).waitFor()
    const T3 = watch(await L.ctx.newPage())
    await T3.goto(BASE)
    await stage(T3, 'Publish')
    await T3.getByTestId('published').and(T3.locator(`[data-version="${version}"]`)).waitFor()
    await T3.close()
    ok('started in a second tab that is closed half way: the first tab finishes it')
  }

  // ============ the server dies in the middle ============
  if (!REMOTE)
    for (const at of QUICK ? [2] : [1, 2, 3]) {
      await rename(L.page, `Server dies at ${at}`)
      await L.page.getByRole('button', { name: 'Publish again' }).click()
      await L.page.locator(`[data-testid=steps][data-done="${at}"]`).waitFor()
      killServer()
      await sleep(1000)
      await startServer()
      await until('published', async () => (await world()).version === version + 1, 60_000)
      version++
      await sleep(2000)
      assert.deepEqual([(await world()).version, (await world()).dashboard.name], [version, `Server dies at ${at}`])
      await L.page.getByTestId('published').waitFor()
    }
  if (!REMOTE) ok('the server was killed after steps 1, 2 and 3: one version each time')

  // ============ take down, and back up at the same address ============
  await stage(P.page, 'Publish')
  await P.page.getByTestId('published').waitFor()
  assert.equal(await P.page.getByRole('button', { name: 'Take it down' }).count(), 0, 'an editor is offered to take it down')
  await L.page.getByRole('button', { name: 'Take it down' }).click()
  await until('down', async () => (await world()) === null)
  await P.page.getByTestId('published').waitFor({ state: 'detached' })
  await L.page.getByRole('main').getByRole('button', { name: 'Publish', exact: true }).click()
  await until('up again', async () => (await world())?.version === version + 1)
  version++
  ok('only the owner can take it down; publishing again brings it back at the same address with the next version')

  // ============ an answer that arrives long after it was true ============
  {
    await rename(L.page, 'Late answer')
    await until('phone sees it', async () => (await field(P.page, 'app/name').inputValue()) === 'Late answer')
    let late
    await P.page.route('**/api/publish*', async (route) => {
      const c = JSON.parse(route.request().postData())
      if (c.step !== LAST_STEP) return route.continue()
      const answer = await route.fetch()
      late = async () => route.fulfill({ response: answer })
    })
    await P.page.getByRole('button', { name: 'Publish again' }).tap()
    await until('published', async () => (await world())?.version === version + 1)
    version++
    await L.page.getByRole('button', { name: 'Take it down' }).click()
    await until('down', async () => (await world()) === null)
    await P.page.getByTestId('published').waitFor({ state: 'detached' })
    // Even for an instant: the next word from the server would put it right and hide the mistake.
    await P.page.evaluate(() => {
      window.lied = 0
      new MutationObserver(() => document.querySelector('[data-testid=published]') && window.lied++).observe(document.body, { subtree: true, childList: true })
    })
    const arrived = P.page.waitForResponse('**/api/publish*')
    await late()
    await arrived
    await sleep(800)
    assert.equal(await P.page.evaluate(() => window.lied), 0, 'a late answer made the phone believe the page is still up')
    await P.page.unroute('**/api/publish*')
    await L.page.getByRole('main').getByRole('button', { name: 'Publish', exact: true }).click()
    await until('up again', async () => (await world())?.version === version + 1)
    version++
    ok('an answer that arrives after things changed is recognised as old')
  }

  // ============ roles and held edits ============
  const G = await device({ viewport: { width: 1280, height: 720 } })
  await join(G, await invite(L.page, 'Invite someone else'))
  const rights = L.page.getByRole('combobox', { name: 'What Windows computer may do' })
  await panel(L.page, 'Devices')
  const pick = async (role) => {
    await rights.selectOption({ label: role })
    await L.page.getByRole('button', { name: 'Apply' }).click()
    await L.page.getByRole('button', { name: 'Apply' }).waitFor({ state: 'detached' })
  }
  // Choosing alone changes nothing: a keyboard passes through every entry.
  await rights.selectOption({ label: 'No access' })
  await check(L.page, 'laptop-10-roles')
  await sleep(800)
  await rename(G.page, 'Guest was here')
  await pick('Can view')
  await G.page.getByText('View only. Edits are held for the owner.').waitFor()
  await stage(G.page, 'Publish')
  await G.page.getByText('Only owners and editors can publish.').waitFor()
  assert.ok(await G.page.getByRole('button', { name: 'Publish again' }).isDisabled())
  await check(G.page, 'guest-11-viewer')
  for (const s of ['Data', 'Design', 'Review']) {
    await stage(G.page, s)
    await G.page.getByRole('button', { name: /^Continue to/ }).click()
  }
  await saved(G.page)
  await sleep(500)
  assert.equal(await L.page.getByRole('button', { name: /to decide/ }).count(), 0, 'walking through the steps as a viewer made a held edit')
  ok('roles: choosing needs Apply, a viewer is told so, cannot publish, and looking around leaves no trace')

  await rename(G.page, 'Viewer title')
  await L.page.getByRole('button', { name: '1 to decide' }).click()
  const held = L.page.getByTestId('held')
  await held.getByText('Viewer title').waitFor()
  assert.equal(await field(L.page, 'app/name').inputValue(), 'Guest was here')
  await check(L.page, 'laptop-12-held')
  await stage(L.page, 'Publish')
  await L.page.getByText('One thing needs fixing before this can be published.').waitFor()
  await L.page.getByRole('button', { name: 'Back to review' }).click()
  await L.page.getByText('One thing to fix').waitFor()
  if (!(await held.count())) await L.page.getByRole('button', { name: '1 to decide' }).click()
  await held.getByRole('button', { name: /^Accept/ }).click()
  await until('accepted', async () => (await field(L.page, 'app/name').inputValue()) === 'Viewer title')
  await until('guest sees it', async () => (await field(G.page, 'app/name').inputValue()) === 'Viewer title')
  await rename(G.page, 'Refuse me')
  await held.getByText('Refuse me').waitFor()
  await held.getByRole('button', { name: /^Refuse/ }).click()
  await until('refused everywhere', async () => (await field(G.page, 'app/name').inputValue()) === 'Viewer title' && (await field(L.page, 'app/name').inputValue()) === 'Viewer title')
  await L.page.getByText('Nothing to decide.').waitFor()
  ok('held edits: accepted ones apply everywhere, refused ones disappear everywhere, and publishing waits for the decision')

  // A whole new widget is one decision, not six.
  const widgets = () => L.page.locator('[data-widget]').count()
  await stage(L.page, 'Design')
  const n = await widgets()
  await stage(G.page, 'Design')
  for (const accept of [true, false]) {
    await G.page.getByRole('button', { name: 'Add Number' }).click()
    await saved(G.page)
    await held.getByText('New widget “Total revenue”').waitFor()
    await until('all parts arrived', async () => (await held.getByText('sum(Revenue)').count()) === 1 && (await L.page.getByRole('button', { name: '1 to decide' }).count()) === 1)
    assert.equal(await held.locator('li').count(), 1)
    if (accept) await check(L.page, 'laptop-13-held-widget')
    await held.getByRole('button', { name: accept ? /^Accept/ : /^Refuse/ }).click()
    await L.page.getByText('Nothing to decide.').waitFor()
    await until('widgets', async () => (await widgets()) === n + 1)
    await until('guest agrees', async () => (await G.page.locator('[data-widget]').count()) === n + 1)
  }
  ok('a new widget from a viewer is one decision: accepting brings all of it, refusing none of it')

  // ============ losing access ============
  await panel(L.page, 'Devices')
  await pick('No access')
  await G.page.getByText(/Access was removed|signed out/).first().waitFor()
  await check(G.page, 'guest-14-revoked')
  await rename(L.page, 'After removal')
  await sleep(1200)
  assert.notEqual(await field(G.page, 'app/name').inputValue(), 'After removal')
  await pick('Can edit')
  await until('let in again', async () => {
    if ((await field(G.page, 'app/name').inputValue()) === 'After removal') return true
    await G.page.reload()
    await sleep(1500)
    return false
  })
  ok('a removed device sees nothing new; given access again, it continues')

  // ============ conflicts: the third answer, for text and for numbers ============
  await G.ctx.setOffline(true)
  await rename(L.page, 'Laptop title')
  await stage(L.page, 'Data')
  await field(L.page, 'r:0-00/a').fill('111')
  await field(L.page, 'r:0-00/a').press('Enter')
  await field(G.page, 'app/name').fill('Guest title')
  await field(G.page, 'app/name').press('Enter')
  await stage(G.page, 'Data')
  await field(G.page, 'r:0-00/a').fill('222')
  await field(G.page, 'r:0-00/a').press('Enter')
  await saved(L.page)
  await G.ctx.setOffline(false)
  await L.page.getByRole('button', { name: '2 to decide' }).click()
  const conflicts = L.page.getByTestId('conflicts')
  await conflicts.getByText('From Windows computer').first().waitFor()
  await check(L.page, 'laptop-15-conflicts')
  const title = conflicts.locator('li').filter({ hasText: 'name changed in two places' })
  await title.getByLabel('Or write something else').fill('Both titles')
  await title.getByRole('button', { name: 'Use' }).click()
  await title.waitFor({ state: 'detached' })
  const number = conflicts.locator('li').filter({ hasText: 'number changed' })
  await number.getByLabel('Or write something else').fill('not a number')
  assert.ok(await number.getByRole('button', { name: 'Use' }).isDisabled(), 'text was accepted as a number')
  await number.getByLabel('Or write something else').fill('333')
  await number.getByRole('button', { name: 'Use' }).click()
  await L.page.getByText('Nothing to decide.').waitFor()
  for (const p of [L.page, G.page, P.page])
    await until('agreed', async () => {
      await stage(p, 'Data')
      return (await field(p, 'app/name').inputValue()) === 'Both titles' && (await field(p, 'r:0-00/a').inputValue()).replace(/\D/g, '') === '333'
    })
  ok('a conflict can be settled with a third answer, and every device gets it')

  // ============ a phone can do all of it too ============
  await panel(P.page, 'Devices')
  await check(P.page, 'phone-16-devices')
  await P.page.keyboard.press('Escape')

  assert.deepEqual(problems, [], 'script errors')
  ok('no script errors')
  if (!BASE.includes('localhost')) await L.page.evaluate(() => fetch('/api/erase', { method: 'POST' })).catch(() => {}) // leave nothing on the live site
  console.log(`     ${version} versions published in all`)
} catch (e) {
  // What every screen showed when it went wrong.
  console.log(e)
  heard('FAILED')
  console.log(wire.slice(-120).join(String.fromCharCode(10)))
  for (const p of pages) if (!p.isClosed()) console.log('---', new Date().toISOString(), p.url().slice(-12), (await Promise.race([p.locator('body').innerText().catch(String), sleep(2000)]) ?? 'no answer').replace(/s+/g, ' ').slice(0, 500))
  process.exitCode = 1
} finally {
  await browser.close().catch(() => {})
  spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(dir)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`])
  if (!REMOTE && child) killServer()
  await sleep(600)
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 })
}
process.exit(process.exitCode ?? 0)
