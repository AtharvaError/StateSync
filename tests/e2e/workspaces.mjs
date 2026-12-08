// Several workspaces in one browser: make a second, switch back and forth with each place kept, invite into one, delete one.
// Usage: node tests/e2e/workspaces.mjs [baseUrl]
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { chromium } from '@playwright/test'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const axe = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const ok = (n) => console.log('ok  ', n)
const browser = await chromium.launch({ channel: 'chrome' })
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
const p = await ctx.newPage()
p.setDefaultTimeout(30_000)
const problems = []
p.on('pageerror', (e) => problems.push(String(e)))
const saved = (page = p) => page.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor()
const studio = (page = p) => page.getByRole('navigation', { name: 'Steps' }).waitFor()
const name = (page = p) => page.locator('[data-field="app/name"]').inputValue()
const menu = async () => {
  await p.getByRole('button', { name: 'Your workspaces' }).click()
  const d = p.getByTestId('workspaces')
  await d.getByRole('heading', { name: 'Your workspaces' }).waitFor()
  await p.waitForFunction(() => document.querySelectorAll('[data-testid=workspaces] li').length > 0)
  return d
}
const entries = async () => (await menu()).locator('li').allInnerTexts()
let failed = 0
try {
  await p.goto(BASE)
  await p.getByRole('button', { name: 'Create a workspace' }).click()
  await p.getByRole('button', { name: 'Use sample data' }).click()
  await saved()
  await p.getByRole('button', { name: 'Continue to design' }).click()
  await p.getByRole('button', { name: 'Add Bars' }).click()
  await saved()
  await p.waitForTimeout(1500) // its place is recorded

  // A second workspace, next to the first.
  let d = await menu()
  assert.deepEqual((await d.locator('li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')), ['Yearly sales Open now'])
  await p.evaluate(axe)
  const v = await p.evaluate(async () => (await window.axe.run(document.querySelector('[data-testid=workspaces]'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] })).violations.map((x) => x.id))
  assert.deepEqual(v, [], 'accessibility of the list')
  await d.getByRole('button', { name: 'New workspace' }).click()
  await p.getByRole('heading', { name: 'Start with data' }).waitFor()
  await p.getByRole('button', { name: /^City weather/ }).click()
  await saved()
  const cookies = (await ctx.cookies()).filter((c) => c.name.startsWith('ss_'))
  assert.equal(cookies.length, 2, `one sign-in per workspace: ${cookies.map((c) => c.name)}`)
  assert.ok(cookies.every((c) => c.httpOnly && c.secure && c.sameSite === 'Strict' && c.path === '/api'), 'a sign-in cookie is not locked down')
  ok('a second workspace is made next to the first, each with its own locked-down sign-in')

  // Back and forth: each opens where it was left.
  const list = (await entries()).map((t) => t.replace(/\s+/g, ' ')).sort()
  assert.deepEqual(list, ['City weather Open now', 'Yearly sales Switch'])
  await p.getByTestId('workspaces').getByRole('button', { name: /Yearly sales/ }).click()
  await studio()
  await saved()
  assert.equal(await name(), 'Yearly sales')
  await p.locator('[data-view=design]').waitFor()
  assert.equal(await p.locator('[data-widget]').count(), 1, 'the widget of the first workspace')
  await p.reload()
  await studio()
  assert.equal(await name(), 'Yearly sales', 'a reload opens the one used last')
  d = await menu()
  await d.getByRole('button', { name: /City weather/ }).click()
  await studio()
  await saved()
  assert.equal(await name(), 'City weather')
  assert.equal(await p.locator('[data-field$="/label"]').first().inputValue(), 'Jan')
  assert.equal(await p.locator('[data-widget]').count(), 0, 'a widget of the other workspace leaked in')
  ok('switching back and forth opens each workspace where it was left, and a reload keeps the last one')

  // The home page from inside a workspace, and back; making one there adds it next to the others.
  d = await menu()
  await d.getByRole('link', { name: 'StateSync home page' }).click()
  await p.getByRole('heading', { name: /Pull the plug/ }).waitFor()
  await p.getByRole('button', { name: 'Back to your workspace' }).click()
  await studio()
  assert.equal(await name(), 'City weather', 'back from the home page, but not to the same workspace')
  await p.goto(`${BASE}/home`)
  await p.getByRole('button', { name: 'Create a workspace' }).click()
  await p.getByRole('heading', { name: 'Start with data' }).waitFor()
  assert.equal(new URL(p.url()).pathname, '/', 'still on the home page address after making a workspace')
  assert.equal((await entries()).length, 3, 'making one on the home page replaced a workspace instead of adding one')
  await p.keyboard.press('Escape')
  // Not needed further: away with it, back to City weather.
  await p.getByRole('button', { name: 'Devices', exact: true }).click()
  await p.getByRole('button', { name: 'Delete this workspace' }).click()
  await p.getByLabel('Type DELETE to confirm').fill('DELETE')
  await Promise.all([p.waitForEvent('load'), p.getByRole('button', { name: 'Delete for ever' }).click()])
  await studio()
  d = await menu()
  await d.getByRole('button', { name: /City weather/ }).click()
  await studio()
  await saved()
  ok('the home page opens from the menu, leads back to the same workspace, and adds new workspaces there')

  // Another device joins the one that is open, and only that one.
  await p.getByRole('button', { name: 'Devices', exact: true }).click()
  await p.getByRole('button', { name: 'Add my device' }).click()
  const link = await p.getByTestId('invite').getAttribute('data-link')
  await p.keyboard.press('Escape')
  const phone = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true })
  const q = await phone.newPage()
  q.setDefaultTimeout(30_000)
  await q.goto(link, { waitUntil: 'commit' })
  await q.getByRole('button', { name: 'Join', exact: true }).tap()
  const code = await q.getByTestId('code').filter({ hasText: /\d/ }).innerText()
  await p.getByTestId('asking').and(p.locator(`[data-code="${code}"]`)).getByRole('button', { name: 'Same number, let it in' }).click()
  await studio(q)
  await saved(q)
  assert.equal(await name(q), 'City weather')
  await phone.close()
  ok('an invite made in one workspace brings the new device into that one only')

  // Deleting one opens the other, not the start page.
  if (!(await p.getByRole('button', { name: 'Delete this workspace' }).count())) await p.getByRole('button', { name: 'Devices', exact: true }).click()
  await p.getByRole('button', { name: 'Delete this workspace' }).click()
  await p.getByLabel('Type DELETE to confirm').fill('DELETE')
  await Promise.all([p.waitForEvent('load'), p.getByRole('button', { name: 'Delete for ever' }).click()]) // the app opens again on what is left
  await studio()
  await saved()
  assert.equal(await name(), 'Yearly sales')
  assert.deepEqual((await entries()).map((t) => t.replace(/\s+/g, ' ')), ['Yearly sales Open now'])
  assert.deepEqual((await ctx.cookies()).filter((c) => c.name.startsWith('ss')).length, 1, 'the deleted workspace left its cookie')
  ok('deleting one workspace opens the other, and takes away only its own sign-in')
  assert.deepEqual(problems, [], 'script errors')
} catch (e) {
  failed++
  console.log('FAIL', String(e.message ?? e).replace(/\s+/g, ' ').slice(0, 400))
}
await browser.close()
process.exit(failed ? 1 : 0)
