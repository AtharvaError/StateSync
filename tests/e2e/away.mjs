// "While you were away", end to end: a teammate edits while this device is closed; on opening, it says what changed.
// Usage: node tests/e2e/away.mjs [baseUrl]
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { chromium } from '@playwright/test'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const axe = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const browser = await chromium.launch({ channel: 'chrome' })
const saved = (p) => p.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor({ timeout: 30_000 })
const open = async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await ctx.newPage()
  page.setDefaultTimeout(20_000)
  return { ctx, page }
}
let failed = 0
try {
  const A = await open()
  await A.page.goto(BASE)
  await A.page.getByRole('button', { name: 'Create a workspace' }).click()
  await A.page.getByRole('button', { name: 'Use sample data' }).click()
  await saved(A.page)

  // B joins as someone else, sees the table, and closes the tab: its copy stays on the device.
  await A.page.getByRole('button', { name: 'Devices', exact: true }).click()
  await A.page.getByRole('button', { name: 'Invite someone else' }).click()
  const link = await A.page.getByTestId('invite').getAttribute('data-link')
  await A.page.keyboard.press('Escape')
  const B = await open()
  await B.page.goto(link)
  await B.page.getByRole('button', { name: 'Join', exact: true }).click()
  const code = await B.page.getByTestId('code').filter({ hasText: /\d/ }).innerText()
  await A.page.getByTestId('asking').and(A.page.locator(`[data-code="${code}"]`)).getByRole('button', { name: 'Same number, let it in' }).click()
  await B.page.getByRole('navigation', { name: 'Steps' }).waitFor()
  await saved(B.page)
  assert.equal(await B.page.getByTestId('away').count(), 0, 'a device that just joined was told it had been away')
  await B.page.close()

  // Meanwhile on A: a number, a new widget, a new name.
  await A.page.locator('[data-field="r:0-00/a"]').fill('99999')
  await A.page.locator('[data-field="r:0-00/a"]').press('Enter')
  await A.page.locator('[data-field="app/name"]').fill('Sales 2026')
  await A.page.locator('[data-field="app/name"]').press('Enter')
  await A.page.getByRole('button', { name: 'Continue to design' }).click()
  await A.page.getByRole('button', { name: 'Add Bars' }).click()
  await saved(A.page)
  assert.equal(await A.page.getByTestId('away').count(), 0, 'A was told about its own edits')

  // B comes back.
  const page = await B.ctx.newPage()
  page.setDefaultTimeout(20_000)
  await page.goto(BASE)
  const card = page.getByTestId('away')
  await card.waitFor({ timeout: 30_000 })
  await page.waitForTimeout(1500) // everything that was waiting on the server has arrived
  const said = await card.textContent()
  for (const want of ['While you were away', '99,999', '“Sales 2026”', 'Added the widget “Revenue”', 'Moved the work on to Design'])
    assert.ok(said.includes(want), `missing “${want}” in: ${said}`)
  await page.evaluate(axe)
  const v = await page.evaluate(async () => (await window.axe.run(document.querySelector('[data-testid=away]'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] })).violations.map((x) => x.id))
  assert.deepEqual(v, [], 'accessibility of the card')
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/away.png` })
  await card.getByRole('button', { name: 'Got it' }).click()
  await card.waitFor({ state: 'detached' })
  console.log('ok   a teammate’s edits made while this device was closed are listed on opening, and the list can be put away')
} catch (e) {
  failed++
  console.log('FAIL', String(e.message ?? e).split('\n')[0].slice(0, 300))
}
await browser.close()
process.exit(failed ? 1 : 0)
