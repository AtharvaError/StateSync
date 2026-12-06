// Rare situations found by reading the code, each with the smallest scene that shows it. Usage: node tests/e2e/edge.mjs [baseUrl] [only]
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const only = process.argv[3]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const browser = await chromium.launch({ channel: 'chrome' })
const contexts = []
const open = async (setup, url = BASE) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  contexts.push(ctx)
  const page = await ctx.newPage()
  page.setDefaultTimeout(20_000)
  await setup?.(page)
  if (url) await page.goto(url, { waitUntil: 'commit' })
  return { ctx, page }
}
const synced = (p) => p.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor()
const create = async (p) => {
  await p.getByRole('button', { name: 'Create a workspace' }).click()
  await p.getByRole('button', { name: 'Use sample data' }).click()
  await synced(p)
}
const devices = (p) => p.getByRole('button', { name: 'Devices', exact: true }).click()
const online = (p) => p.getByTestId('link').and(p.locator('[data-link=live],[data-link=http]')).waitFor({ timeout: 30_000 })

const scenes = {
  'a second tab that missed something stays usable while it catches up': async () => {
    const { ctx, page: A } = await open()
    await create(A)
    const B = await ctx.newPage()
    B.setDefaultTimeout(20_000)
    await B.goto(BASE)
    await B.getByRole('navigation', { name: 'Steps' }).waitFor()
    await sleep(800)
    // The first tab is busy for a while, and the second one hears of an edit far ahead of what it has.
    await B.evaluate(async () => {
      const name = (await indexedDB.databases()).map((d) => d.name).find((x) => /^ss-[0-9a-f]{32}$/.test(x))
      window.__name = name
    })
    // Silent for a moment, as a tab in the background is.
    await A.evaluate(() => { const post = BroadcastChannel.prototype.postMessage; BroadcastChannel.prototype.postMessage = () => {}; setTimeout(() => (BroadcastChannel.prototype.postMessage = post), 1500) })
    await B.evaluate(() => {
      const c = new BroadcastChannel(window.__name)
      c.postMessage({ t: 'entries', entries: [{ rev: 99999, op: { kind: 'set', id: 'zz', device: 'x', seq: 1, seen: 0, entity: 'app', field: 'name', value: 'x', base: null } }] })
      return new Promise((r) => setTimeout(() => {
        // shortly after it arrived, the person presses something
        ;[...document.querySelectorAll('nav[aria-label=Steps] button')].at(-1).click()
        setTimeout(r, 0)
      }, 300))
    })
    await sleep(300)
    assert.equal(await B.getByRole('heading', { name: 'This screen could not be drawn' }).count(), 0, 'the second tab broke down')
    await sleep(4500)
    await B.getByRole('navigation', { name: 'Steps' }).waitFor()
    assert.equal(await B.getByRole('heading', { name: 'This screen could not be drawn' }).count(), 0, 'the second tab broke down')
    await B.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /Data/ }).click()
    await B.locator('[data-field="app/name"]').fill('Still working')
    await B.locator('[data-field="app/name"]').press('Enter')
    await synced(B)
  },

  'a lost login on a shaky network is renewed as soon as the network is back': async () => {
    const { ctx, page } = await open()
    await create(page)
    await sleep(1500)
    await ctx.clearCookies()
    let cut = true
    await page.route('**/api/challenge*', (r) => (cut ? r.abort() : r.continue()))
    await page.reload()
    await page.getByRole('navigation', { name: 'Steps' }).waitFor()
    await sleep(6000)
    cut = false
    // Nobody touches anything: no reload, no switching of windows.
    await online(page)
  },

  'a lost login on a busy server is renewed as soon as it answers': async () => {
    const { ctx, page } = await open()
    await create(page)
    await sleep(1500)
    await ctx.clearCookies()
    let busy = true
    await page.route('**/api/challenge*', (r) => (busy ? r.fulfill({ status: 429, body: '{}' }) : r.continue()))
    await page.reload()
    await page.getByRole('navigation', { name: 'Steps' }).waitFor()
    await sleep(4000)
    busy = false
    await online(page)
  },

  'a page that hangs does not keep the start page away': async () => {
    const { page } = await open((p) => p.route('**/api/me*', () => {}))
    await page.getByRole('button', { name: 'Create a workspace' }).waitFor({ timeout: 15_000 })
    await create(page)
  },

  'a request that hangs gives the button back': async () => {
    // Before the page is opened: switched on while it loads, the interception sometimes does not work.
    const { page } = await open((p) => p.route('**/api/workspace*', () => {}))
    const b = page.getByRole('button', { name: 'Create a workspace' })
    await b.click()
    await page.getByRole('alert').waitFor({ timeout: 30_000 })
    const said = await page.getByRole('alert').innerText()
    assert.ok(/internet|connection/i.test(said), `it says: ${said}`)
    assert.ok(await b.isEnabled())
  },

  'deleting: when the answer is lost, it does not claim that nothing was deleted': async () => {
    const { page } = await open()
    await create(page)
    await devices(page)
    await page.getByRole('button', { name: 'Delete this workspace' }).click()
    await page.getByLabel('Type DELETE to confirm').fill('DELETE')
    let n = 0
    await page.route('**/api/erase*', async (r) => {
      if (n++) return r.continue()
      await r.fetch() // done on the server
      await r.abort() // but the answer never arrives
    })
    await page.getByRole('button', { name: 'Delete for ever' }).click()
    await sleep(1500)
    assert.equal(await page.getByText('Nothing was deleted').count(), 0, 'it says nothing was deleted, and everything was')
    await page.getByRole('button', { name: 'Delete for ever' }).click()
    await page.getByRole('button', { name: 'Create a workspace' }).waitFor()
  },

  'recovering: when the answer is lost, the code is not lost with it': async () => {
    const { page } = await open()
    await create(page)
    await devices(page)
    await page.getByRole('button', { name: 'Make a recovery code' }).click()
    const link = await page.getByTestId('recovery').innerText()
    let n = 0
    const N = await open((p) => p.route('**/api/recover*', async (r) => {
      if (n++ >= 3) return r.continue() // more than the page tries by itself
      await r.fetch()
      await r.abort()
    }), link)
    await N.page.getByRole('button', { name: 'Recover', exact: true }).click()
    await sleep(5000)
    if (await N.page.getByRole('button', { name: 'Recover', exact: true }).count()) await N.page.getByRole('button', { name: 'Recover', exact: true }).click()
    await N.page.getByRole('navigation', { name: 'Steps' }).waitFor()
    await synced(N.page)
  },

  'joining without a connection: the invite is still there when it is back': async () => {
    const { page } = await open()
    await create(page)
    await devices(page)
    const token = page.waitForResponse('**/api/invite*').then((r) => r.json())
    await page.getByRole('button', { name: 'Invite someone else' }).click()
    const { ws, token: t } = await token
    let cut = true
    const N = await open((p) => p.route('**/api/join*', (r) => (cut ? r.abort() : r.continue())), `${BASE}/#${ws}.${t}`)
    await N.page.getByRole('button', { name: 'Join', exact: true }).click()
    await N.page.getByRole('alert').waitFor()
    cut = false
    await N.page.getByRole('button', { name: 'Join', exact: true }).click()
    await N.page.getByTestId('code').filter({ hasText: /[0-9]/ }).waitFor()
    assert.equal(await N.page.getByRole('button', { name: 'Create a workspace' }).count(), 0)
  },

  'a device that keeps losing its connection can always open a new one': async () => {
    const { page } = await open()
    await create(page)
    const r = await page.evaluate(async () => {
      const all = []
      for (let i = 0; i < 12; i++) {
        const w = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/live`)
        all.push(w)
        await new Promise((ok) => { w.onopen = w.onerror = ok })
      }
      await new Promise((x) => setTimeout(x, 800))
      const last = all.at(-1)
      const answered = last.readyState === 1 && (await new Promise((ok) => { last.onmessage = () => ok(true); last.send(JSON.stringify({ v: 2, n: 1, rev: 0, ops: [] })); setTimeout(() => ok(false), 3000) }))
      return { answered }
    })
    assert.equal(r.answered, true, 'the newest connection was refused because of old, dead ones')
  },

  'closing a panel whose opener vanished meanwhile keeps the keyboard position': async () => {
    const { page: p } = await open()
    await create(p)
    const k = p.keyboard
    await p.getByRole('button', { name: 'Continue to design' }).click()
    await p.getByRole('button', { name: 'Add Bars' }).click()
    const id = await p.locator('[data-widget]').first().getAttribute('data-widget')
    const title = p.locator(`[data-field="${id}/title"]`)
    await title.click()
    await k.press('End')
    await k.type(' half')
    // To another step without leaving the field: the text stays unfinished.
    await p.evaluate(() => [...document.querySelectorAll('nav button')].find((b) => b.textContent.includes('Data')).click())
    await p.getByTestId('drafts').focus()
    await k.press('Enter') // the list of unfinished fields, opened by that button
    await p.getByRole('button', { name: 'Go there' }).click() // the panel switches to the widget
    await p.waitForFunction((f) => document.activeElement?.dataset.field === f, `${id}/title`)
    await k.press('Escape') // gives the half text up, so the button that opened the panel disappears
    await p.getByTestId('drafts').waitFor({ state: 'detached' })
    await k.press('Escape') // closes the panel
    await p.getByTestId('panel').waitFor({ state: 'detached' })
    await sleep(200)
    assert.notEqual(await p.evaluate(() => document.activeElement.tagName), 'BODY', 'focus fell on the bare page')
  },

  'the message for a refused action names the right action': async () => {
    const { page } = await open()
    await create(page)
    await devices(page)
    await page.route('**/api/recovery*', (r) => r.fulfill({ status: 403, body: '{}' }))
    await page.getByRole('button', { name: 'Make a recovery code' }).click()
    await sleep(700)
    assert.equal(await page.getByText('Only the owner can invite devices').count(), 0, 'asked for a recovery code, told about inviting')
  },
}
let failed = 0
for (const [name, scene] of Object.entries(scenes)) {
  if (only && !name.includes(only)) continue
  try {
    await scene()
    console.log('ok  ', name)
  } catch (e) {
    failed++
    console.log('FAIL', name, '|', String(e.message ?? e).split('\n')[0].slice(0, 160))
  }
  for (const c of contexts.splice(0)) await c.close().catch(() => {})
}
await browser.close()
process.exit(failed ? 1 : 0)
