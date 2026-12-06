// Phase 3 end to end: real Worker, real Chrome, separate devices. Without a URL it starts its own server,
// which also lets it kill and restart that server. Usage: node tests/e2e/sync.mjs [baseUrl]
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'

const REMOTE = process.argv[2]
const PORT = 8790
const BASE = REMOTE ?? `http://localhost:${PORT}`
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-'))
const ok = (name) => console.log('ok  ', name)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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

const browser = await chromium.launch({ channel: 'chrome' })
const problems = []
async function device(setup) {
  const ctx = await browser.newContext()
  await setup?.(ctx)
  return { ctx, page: await tab(ctx) }
}
async function tab(ctx, url = '/sync') {
  const page = await ctx.newPage()
  page.on('pageerror', (e) => problems.push(String(e)))
  await page.goto(BASE + url)
  return page
}
const read = (p) =>
  p.evaluate(() => {
    const t = (id) => document.querySelector(`[data-testid=${id}]`)?.textContent ?? ''
    return { print: t('print'), rev: Number(t('rev')), saved: t('saved'), link: document.querySelector('[data-testid=link]')?.dataset.link, conflicts: document.querySelectorAll('[data-testid=conflicts] li').length, role: t('role') }
  })
/** Waits until every page shows the same non-empty data with nothing waiting. */
async function same(pages, why, ms = 25_000) {
  const end = Date.now() + ms
  let all
  while (Date.now() < end) {
    all = await Promise.all(pages.map(read))
    if (all.every((s) => s.print && s.print === all[0].print && s.rev === all[0].rev && s.saved.startsWith('All'))) return all[0]
    await sleep(100)
  }
  throw new Error(`${why}: devices differ after ${ms} ms: ${JSON.stringify(all)}`)
}
const name = (p) => p.getByLabel('Dashboard name')
async function type(p, text, label = 'Dashboard name') {
  await p.getByLabel(label, { exact: true }).fill(text)
  await p.getByLabel(label, { exact: true }).blur()
}
let host
async function inviteLink(p) {
  host = p
  const old = await p.getByTestId('invite').getAttribute('data-link', { timeout: 300 }).catch(() => '')
  await p.getByRole('button', { name: /Show invite code|New code/ }).click()
  for (let i = 0; i < 100; i++) {
    const link = await p.getByTestId('invite').getAttribute('data-link', { timeout: 300 }).catch(() => '')
    if (link && link !== old) return link
    await sleep(50)
  }
  throw new Error('no invite appeared')
}
/** `mode`: what the person at the first device does. */
async function joinWith(d, link, mode = 'let in') {
  await d.page.goto('about:blank')
  await d.page.goto(link)
  await d.page.getByRole('button', { name: 'Join' }).click()
  if (mode === 'nothing') return
  const code = await d.page.getByTestId('code').filter({ hasText: /\d/ }).innerText()
  await host.getByTestId('asking').and(host.locator(`[data-code="${code}"]`)).getByRole('button', { name: 'Same number, let it in' }).click()
}

try {
  if (!REMOTE) await startServer()

  // --- create, invite, join ---
  const A = await device()
  await A.page.getByRole('button', { name: 'Create a workspace' }).click()
  await A.page.getByTestId('link').and(A.page.locator('[data-link=live]')).waitFor()
  await type(A.page, 'Quarterly review')
  await A.page.getByRole('button', { name: 'Add widget' }).click()
  await type(A.page, 'Revenue', 'Widget 1')
  const B = await device()
  const link = await inviteLink(A.page)
  await joinWith(B, link)
  await same([A.page, B.page], 'after joining')
  assert.equal(await name(B.page).inputValue(), 'Quarterly review')
  assert.ok(!B.page.url().includes('#'), 'the invite is still in the address bar')
  ok('second device joins by invite and gets everything')

  const thief = await device()
  await joinWith(thief, link, 'nothing')
  await thief.page.getByText('already used or is older').waitFor()
  ok('a used invite does not work again')
  await thief.ctx.close()

  const t0 = Date.now()
  await type(B.page, 'Live edit')
  while ((await name(A.page).inputValue()) !== 'Live edit') await sleep(5)
  ok(`live edit crosses devices in ${Date.now() - t0} ms`)

  // --- the gate: both offline, both edit, reconnect ---
  await A.ctx.setOffline(true)
  await B.ctx.setOffline(true)
  await type(A.page, 'Offline on A')
  await type(B.page, 'Offline on B')
  await type(A.page, 'Revenue by region', 'Widget 1')
  await B.page.getByRole('button', { name: 'Add widget' }).click()
  await A.page.getByText('Saved on this device, 2 waiting').waitFor()
  await B.page.getByText('Saved on this device, 2 waiting').waitFor()
  await A.page.reload().catch(() => {})
  await A.page.getByText('Saved on this device, 2 waiting').waitFor()
  assert.equal(await name(A.page).inputValue(), 'Offline on A')
  ok('offline edits survive a reload with no internet')
  await A.ctx.setOffline(false)
  await B.ctx.setOffline(false)
  const s = await same([A.page, B.page], 'after both were offline')
  assert.equal(s.conflicts, 1, 'the clashing name must become one conflict')
  assert.equal(await B.page.getByRole('button', { name: /Delete widget/ }).count(), 2)
  ok('both offline, both edit: identical after reconnect, one conflict, nothing lost')
  await B.page.getByRole('button', { name: 'Use the other' }).click()
  await B.page.getByTestId('conflicts').waitFor({ state: 'detached' })
  assert.equal((await same([A.page, B.page], 'after the answer')).conflicts, 0)
  ok('answering a conflict closes it on both')

  // --- several tabs on one device ---
  const A2 = await tab(A.ctx)
  const A3 = await tab(A.ctx)
  await same([A.page, A2, A3, B.page], 'three tabs')
  await type(A2, 'From a second tab')
  await same([A.page, A2, A3, B.page], 'second tab edit')
  assert.equal(await name(B.page).inputValue(), 'From a second tab')
  const roles = async (pages) => (await Promise.all(pages.map(read))).filter((r) => r.role.startsWith('This')).length
  assert.equal(await roles([A.page, A2, A3]), 1, 'exactly one tab must lead')
  ok('three tabs share one copy and one connection')
  await Promise.all([A.page, A2, A3].map((p, i) => p.getByLabel('Widget 1', { exact: true }).fill(`tab ${i}`)))
  await same([A.page, A2, A3, B.page], 'tabs typing at once')
  ok('three tabs editing at the same moment stay identical')
  for (const p of [A.page, A2, A3]) {
    const t = Date.now()
    const text = `quick ${t}`
    await type(p, text)
    while ((await name(B.page).inputValue()) !== text) {
      assert.ok(Date.now() - t < 1500, 'an edit from a tab took too long')
      await sleep(5)
    }
  }
  ok('edits from every tab cross devices within 1.5 s')

  const tabs = [A.page, A2, A3]
  const leads = await Promise.all(tabs.map(async (p) => (await read(p)).role.startsWith('This')))
  const leader = tabs[leads.indexOf(true)]
  const rest = tabs.filter((p) => p !== leader)
  await leader.close()
  await type(rest[0], 'After the leader closed')
  await same([...rest, B.page], 'leader closed')
  ok('closing the leading tab: another takes over')

  // Freeze the leader for real: its script stops running, as on a phone that suspends a tab.
  const lead2 = (await read(rest[0])).role.startsWith('This') ? rest[0] : rest[1]
  const other = rest.find((p) => p !== lead2)
  const cdp = await A.ctx.newCDPSession(lead2)
  await cdp.send('Debugger.enable')
  await cdp.send('Debugger.pause')
  lead2.evaluate(() => 1).catch(() => {})
  await other.bringToFront()
  await other.getByLabel('Dashboard name').fill('Leader is frozen')
  await other.getByLabel('Dashboard name').blur()
  await other.waitForTimeout(150)
  assert.equal((await read(other)).saved, 'Saving.', 'the page claims more than it knows')
  await same([other, B.page], 'frozen leader')
  assert.equal(await name(B.page).inputValue(), 'Leader is frozen')
  await cdp.send('Debugger.resume').catch(() => {})
  await cdp.send('Debugger.disable').catch(() => {})
  await type(other, 'And awake again')
  await same([lead2, other, B.page], 'frozen leader woke up')
  assert.equal(await roles([lead2, other]), 1, 'the woken tab must not lead too')
  ok('a frozen leading tab is replaced, and steps back when it wakes')
  await lead2.close()
  A.page = other

  // --- sockets blocked: plain HTTP ---
  const C = await device(async (ctx) => {
    await ctx.addInitScript(() => {
      window.WebSocket = class {
        static OPEN = 1
        readyState = 0
        constructor() { setTimeout(() => this.onerror?.(new Event('error')), 20) }
        close() {}
        send() {}
      }
    })
  })
  await joinWith(C, await inviteLink(A.page))
  await same([A.page, B.page, C.page], 'HTTP device joins')
  assert.equal((await read(C.page)).link, 'http')
  await type(C.page, 'Sent over HTTP')
  await same([A.page, B.page, C.page], 'HTTP edit')
  await type(A.page, 'Answer over socket')
  await same([A.page, B.page, C.page], 'edit towards the HTTP device')
  ok('a device whose network blocks sockets syncs over plain HTTP')

  // Sockets that connect but swallow every message, as some proxies do.
  const D = await device(async (ctx) => {
    await ctx.addInitScript(() => {
      window.WebSocket = class {
        static OPEN = 1
        readyState = 0
        constructor() { setTimeout(() => ((this.readyState = 1), this.onopen?.(new Event('open'))), 20) }
        close() { this.readyState = 3 }
        send() {}
      }
    })
  })
  await joinWith(D, await inviteLink(A.page))
  await same([A.page, B.page, D.page], 'black-hole socket', 40_000)
  assert.equal((await read(D.page)).link, 'http')
  ok('sockets that swallow messages also fall back to HTTP')
  const F = await device(async (ctx) => {
    await ctx.addInitScript(() => {
      window.WebSocket = class {
        static OPEN = 1
        readyState = 0
        close() {}
        send() {}
      }
    })
  })
  await joinWith(F, await inviteLink(A.page))
  await same([A.page, F.page], 'socket that never opens', 40_000)
  assert.equal((await read(F.page)).link, 'http')
  ok('sockets that never finish opening also fall back to HTTP')
  await F.ctx.close()
  await D.ctx.close()

  // --- server restart ---
  if (!REMOTE) {
    killServer()
    await type(A.page, 'While the server was down')
    await type(B.page, 'B during the outage', 'Widget 1')
    await A.page.getByText('Saved on this device, 1 waiting').waitFor()
    await startServer()
    await same([A.page, B.page, C.page], 'server restart', 60_000)
    assert.equal(await name(C.page).inputValue(), 'While the server was down')
    ok('server killed and restarted: nothing lost, all devices identical')
  }

  // --- cleared local data: the cookie survives, the log comes back, numbers are not reused ---
  await type(B.page, 'Before clearing')
  await same([A.page, B.page], 'before clearing')
  await B.page.goto('about:blank')
  await B.page.goto(`${BASE}/icon.svg`)
  await B.page.evaluate(async () => {
    localStorage.clear()
    for (const d of await indexedDB.databases()) await new Promise((r) => (indexedDB.deleteDatabase(d.name).onsuccess = r))
  })
  await B.page.goto(`${BASE}/sync`)
  await same([A.page, B.page], 'after clearing')
  await type(B.page, 'After clearing')
  await same([A.page, B.page], 'edit after clearing')
  ok('browser data cleared (as Safari does after 7 days): everything is restored and editing continues')

  // --- back after several days: far more to fetch and to send than fits in one message ---
  const post = (p, body, cookie) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) })
  const made = await post('/api/workspace', {})
  const cookie = made.headers.get('set-cookie').split(';')[0]
  const { device: me } = await made.json()
  for (let k = 0; k < 13; k++) {
    const ops = Array.from({ length: 50 }, (_, j) => ({ kind: 'set', id: `o${k * 50 + j + 1}`, device: me, seq: k * 50 + j + 1, seen: 0, entity: 'app', field: 'name', value: `old ${k * 50 + j + 1}`, base: k + j ? `o${k * 50 + j}` : null }))
    const r = await (await post('/api/sync', { v: 2, n: 1, rev: 9999, ops: [] }, cookie)).json()
    assert.equal((await (await post('/api/sync', { v: 2, n: 1, rev: r.head, ops }, cookie)).json()).head, (k + 1) * 50)
  }
  const G = await browser.newContext()
  const [cookieName, cookieValue] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)] // ss_<ws>=<device>.<secret>
  await G.addCookies([{ name: cookieName, value: cookieValue, url: `${BASE}/api`, httpOnly: true, secure: true, sameSite: 'Strict' }])
  const g = await tab(G)
  for (let i = 0; i < 100 && (await read(g)).rev < 650; i++) await sleep(100)
  assert.equal((await read(g)).rev, 650)
  assert.equal(await name(g).inputValue(), 'old 650')
  await G.setOffline(true)
  for (let i = 0; i < 130; i++) await g.getByRole('button', { name: 'Add widget' }).click({ force: true })
  await g.getByText('Saved on this device, 130 waiting').waitFor()
  await G.setOffline(false)
  for (let i = 0; i < 200 && !(await read(g)).saved.startsWith('All'); i++) await sleep(100)
  assert.deepEqual([(await read(g)).saved, (await read(g)).rev], ['All changes synced.', 780])
  ok('650 missed changes are fetched and 130 unsent edits are sent, none lost')
  await G.close()

  // --- long random session ---
  const pages = [A.page, B.page, C.page]
  const ctxs = [A.ctx, B.ctx, C.ctx]
  let edits = 0
  const end = Date.now() + 45_000
  while (Date.now() < end) {
    const i = Math.floor(Math.random() * 3)
    const r = Math.random()
    if (r < 0.65) {
      const labels = await pages[i].locator('input').count()
      await pages[i].locator('input').nth(Math.floor(Math.random() * labels)).fill(`r${edits++}`).catch(() => {})
      if (Math.random() < 0.5) await pages[i].locator('input').first().blur().catch(() => {})
    } else if (r < 0.72) await pages[i].getByRole('button', { name: 'Add widget' }).click()
    else if (r < 0.76) await pages[i].getByRole('button', { name: /Delete widget/ }).first().click({ timeout: 500 }).catch(() => {})
    else if (r < 0.86) await ctxs[i].setOffline(Math.random() < 0.5)
    else if (r < 0.9) await pages[i].reload({ timeout: 4000 }).catch(() => {})
    else await pages[i].getByRole('button', { name: /Keep current|Use the other/ }).first().click({ timeout: 300 }).catch(() => {})
    await sleep(60)
  }
  for (const c of ctxs) await c.setOffline(false)
  const last = await same(pages, 'after the random session', 60_000)
  ok(`45 s of random editing, dropping and reloading on 3 devices: identical at revision ${last.rev} after ${edits} edits`)
  // Long unbroken text and a conflict on screen, at phone width.
  await A.ctx.setOffline(true)
  await B.ctx.setOffline(true)
  await type(A.page, 'A'.repeat(118))
  await type(B.page, 'B'.repeat(118))
  await A.ctx.setOffline(false)
  await B.ctx.setOffline(false)
  await same([A.page, B.page], 'long text')
  await B.page.setViewportSize({ width: 360, height: 780 })
  if (process.env.SHOT) await B.page.screenshot({ path: process.env.SHOT, fullPage: false })
  assert.ok((await B.page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'page is wider than a phone')
  assert.ok((await B.page.evaluate(() => Math.max(...[...document.querySelectorAll('main *')].map((e) => e.getBoundingClientRect().right)))) <= 360, 'something sticks out on a phone')
  ok('fits a phone with long text and a conflict on screen')
  assert.deepEqual(problems, [], 'script errors')
  ok('no script errors on any device')
} finally {
  await browser.close().catch(() => {})
  if (!REMOTE && child) killServer()
  await sleep(500)
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 })
}
