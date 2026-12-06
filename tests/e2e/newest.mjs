// Which device was used last? Two devices used within seconds of each other, in both orders.
// Usage: node tests/e2e/newest.mjs [baseUrl]
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const SLOW = BASE.includes('localhost') ? 1 : 2
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const browser = await chromium.launch({ channel: 'chrome' })
const open = async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  // Like a real network: an announcement and what it announces do not arrive together. The local server alone has no delay.
  const DELAY = Number(process.env.DELAY ?? 120)
  if (BASE.includes('localhost') && DELAY)
    await ctx.routeWebSocket((u) => u.pathname === '/api/live', (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((m) => setTimeout(() => server.send(m), DELAY))
      server.onMessage((m) => setTimeout(() => ws.send(m), DELAY))
    })
  const page = await ctx.newPage()
  page.setDefaultTimeout(20_000)
  await page.goto(BASE)
  return page
}
const stage = (p, name) => p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: new RegExp(name) }).click()
const synced = async (p) => {
  await p.getByTestId('link').and(p.locator('[data-link=live],[data-link=http]')).waitFor()
  await p.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor()
}
const offer = (p) => p.getByTestId('resume').waitFor({ timeout: 5000 * SLOW }).then(() => true, () => false)
const stay = async (p) => {
  if (await p.getByTestId('resume').count()) await p.getByRole('button', { name: 'Stay where I am' }).click()
}
try {
  const A = await open()
  await A.getByRole('button', { name: 'Create a workspace' }).click()
  await A.getByRole('button', { name: 'Use sample data' }).click()
  await A.getByRole('button', { name: 'Continue to design' }).click()
  await A.getByRole('button', { name: 'Add Bars' }).click()
  await synced(A)
  await A.getByRole('button', { name: 'Devices', exact: true }).click()
  await A.getByRole('button', { name: 'Add my device' }).click()
  const link = await A.getByTestId('invite').getAttribute('data-link')
  await A.keyboard.press('Escape')
  const B = await open()
  await B.goto('about:blank')
  await B.goto(link)
  await B.getByRole('button', { name: 'Join' }).click()
  await A.getByRole('button', { name: 'Same number, let it in' }).click()
  await synced(B)
  await sleep(2500)
  // A is touched, and shortly afterwards B is used. B was last, whatever reaches A while it still feels touched.
  for (const gap of [100, 400, 800, 1200, 1600]) {
    await stay(A)
    await stage(A, 'Data')
    await sleep(2500 * SLOW)
    await stage(B, gap % 800 ? 'Review' : 'Design')
    await sleep(2500 * SLOW)
    await stay(A)
    await A.keyboard.press('Shift') // touched, nothing changed
    await sleep(gap)
    await stage(B, gap % 800 ? 'Design' : 'Review')
    await sleep(2500 * SLOW)
    await A.reload()
    await A.getByRole('navigation', { name: 'Steps' }).waitFor()
    assert.ok(await offer(A), `B was used ${gap} ms after A, and A does not offer it`)
  }
  console.log('ok   used within two seconds of each other: the one used last is offered on the other')
  // B is used, and only then A, which ends up exactly as it was. A was last: nothing to offer on A, and A is offered on B.
  for (let k = 0; k < 3; k++) {
    await stay(A)
    await stage(A, 'Design')
    await sleep(2500 * SLOW)
    await stage(B, k % 2 ? 'Data' : 'Review')
    await sleep(2500 * SLOW)
    await stage(A, 'Review')
    await stage(A, 'Design')
    await sleep(2500 * SLOW)
    await B.reload()
    await B.getByRole('navigation', { name: 'Steps' }).waitFor()
    assert.ok(await offer(B), 'A was used last and came back to the same place, and B does not offer it')
    await stay(B)
  }
  console.log('ok   coming back to exactly the same place still counts as being there last')
  if (!BASE.includes('localhost')) await A.evaluate(() => fetch('/api/erase', { method: 'POST' })).catch(() => {}) // leave nothing on the live site
} catch (e) {
  console.log(e)
  process.exitCode = 1
} finally {
  await browser.close()
}
process.exit(process.exitCode ?? 0)
