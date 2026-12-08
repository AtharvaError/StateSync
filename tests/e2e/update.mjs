// A new version arrives while someone is typing. Local only: it pretends by changing the service worker file that is served.
// Usage: node tests/tools/with-server.mjs tests/e2e/update.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium } from '@playwright/test'

const BASE = process.argv[2]
const SW = 'dist/sw.js'
const original = fs.readFileSync(SW, 'utf8')
const browser = await chromium.launch({ channel: 'chrome' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
try {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
  p.setDefaultTimeout(30_000)
  await p.goto(BASE)
  await p.getByRole('button', { name: 'Create a workspace' }).click()
  await p.getByRole('button', { name: 'Use sample data' }).click()
  const synced = () => p.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor()
  await synced()
  await p.evaluate(() => navigator.serviceWorker.ready)
  const head = () => p.evaluate(async () => (await (await fetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ v: 2, n: 1, rev: 0, ops: [] }) })).json()).head)
  const label = p.locator('[data-field="r:0-03/label"]')
  for (const [k, finish] of [['mouse', () => p.getByRole('button', { name: 'Reload' }).click()], ['keyboard', null]]) {
    await label.focus()
    await p.keyboard.press('End')
    await p.keyboard.type(' half')
    const before = await head()
    fs.writeFileSync(SW, `${original}\n// a newer version, ${k}`)
    // The local server needs a moment to serve the changed file, so ask until it does.
    for (let i = 0; i < 25 && !(await p.getByText('A new version is ready').count()); i++) {
      await p.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update())
      await sleep(800)
    }
    await p.getByText('A new version is ready').waitFor()
    assert.deepEqual(await p.evaluate(() => [document.activeElement.dataset.field, document.activeElement.value]), ['r:0-03/label', 'Apr half'], `${k}: the notice disturbed the typing`)
    await sleep(600)
    if (!finish) break
    await Promise.all([p.waitForEvent('load'), finish()])
    await p.getByRole('navigation', { name: 'Steps' }).waitFor()
    await synced()
    await sleep(1500)
    assert.equal(await label.inputValue(), 'Apr half', `${k}: the half word is gone`)
    assert.equal(await head(), before, `${k}: the half word was saved as an edit by pressing Reload`)
    assert.equal(await p.getByTestId('drafts').count(), 1)
    await label.focus()
    await p.keyboard.press('Escape')
    assert.equal(await label.inputValue(), 'Apr')
  }
  console.log('ok   an update while typing: the notice does not disturb, and Reload keeps the half word half')
  // The other buttons that can appear by themselves while someone is typing.
  await p.goto(`${BASE}/?chaos`)
  await p.getByTestId('chaos').getByRole('button', { name: /^Chaos/ }).waitFor()
  await label.focus()
  await p.keyboard.press('Escape') // the half word from above
  await p.keyboard.press('End')
  await p.keyboard.type(' half')
  const before = await head()
  await p.getByTestId('chaos').getByRole('button', { name: /^Chaos/ }).click()
  await p.getByTestId('chaos').getByRole('button', { name: 'Clock one day wrong' }).click()
  await p.getByTestId('chaos').getByRole('button', { name: 'Clock one day wrong' }).click()
  await sleep(1500)
  assert.deepEqual([await label.inputValue(), await head()], ['Apr half', before], 'pressing in the chaos panel saved the half word')
  console.log('ok   the chaos panel does not end what is being typed')

  // Opened again from a link, nothing touched yet: the newer version is taken at once, without asking.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const first = await ctx.newPage()
  await first.goto(BASE)
  await first.getByRole('button', { name: 'Create a workspace' }).waitFor()
  await first.evaluate(() => navigator.serviceWorker.ready)
  await first.close()
  fs.writeFileSync(SW, `${original}\n// a newer version, opened from a link`)
  const q = await ctx.newPage()
  q.setDefaultTimeout(30_000)
  const loads = []
  q.on('load', () => loads.push(Date.now()))
  await q.goto(BASE)
  for (let i = 0; i < 25 && loads.length < 2; i++) {
    await q.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update()).catch(() => {}) // the local server needs a moment to serve the changed file
    await sleep(800)
  }
  assert.ok(loads.length >= 2, 'the page stayed on the old version')
  await q.getByRole('button', { name: 'Create a workspace' }).waitFor()
  assert.equal(await q.getByText('A new version is ready').count(), 0, 'it asked instead of updating')
  console.log('ok   opened again with nothing touched yet: the newer version is taken at once')
} catch (e) {
  console.log(e)
  process.exitCode = 1
} finally {
  fs.writeFileSync(SW, original)
  await browser.close()
}
process.exit(process.exitCode ?? 0)
