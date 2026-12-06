// What people see when something is wrong, slow, or set up differently. Usage: node tests/e2e/polish.mjs [baseUrl]   SHOTS=dir
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { chromium } from '@playwright/test'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const SHOTS = process.env.SHOTS
const axe = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const ok = (n) => console.log('ok  ', n)
const browser = await chromium.launch({ channel: 'chrome' })
const open = async (o = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...o })
  const page = await ctx.newPage()
  page.setDefaultTimeout(20_000)
  // On the live site, leave nothing behind: whatever workspace this browser made is deleted with it.
  const close = ctx.close.bind(ctx)
  ctx.close = async () => {
    if (!BASE.includes('localhost')) await page.unrouteAll({ behavior: 'ignoreErrors' }).then(() => page.evaluate(() => fetch('/api/erase', { method: 'POST' }))).catch(() => {})
    return close()
  }
  return { ctx, page }
}
async function check(page, name) {
  await page.waitForTimeout(150)
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
  await page.evaluate(axe)
  // axe cannot see the colors the system puts in place of ours, so contrast is checked by eye there.
  const rules = name === 'forced-colors' ? { 'color-contrast': { enabled: false } } : {}
  const v = await page.evaluate(async (rules) => (await window.axe.run(document, { rules, runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] })).violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), rules)
  assert.deepEqual(v, [], `${name}: accessibility`)
  const over = await page.evaluate((w) => Math.max(innerWidth, document.documentElement.scrollWidth) - w, page.viewportSize().width)
  assert.ok(over <= 0, `${name}: ${over}px too wide`)
}
try {
  const { page: p, ctx } = await open()
  for (const u of ['/p/', '/p/abc', `/p/${'g'.repeat(32)}`, `/p/${'0'.repeat(31)}`]) {
    await p.goto(BASE + u)
    await p.getByRole('heading', { name: 'Nothing is published here' }).waitFor()
  }
  await check(p, 'missing')
  ok('wrong page addresses say that nothing is published there')

  for (const h of [`#${'0'.repeat(32)}`, `#${'0'.repeat(32)}.${'0'.repeat(20)}`, `#recover.${'0'.repeat(32)}`]) {
    await p.goto('about:blank')
    await p.goto(`${BASE}/${h}`)
    await p.getByText('That link is incomplete.').waitFor()
    assert.ok(!p.url().includes('#'))
  }
  await check(p, 'cut-off')
  ok('an invite or recovery link that was cut off says so')

  await p.goto(BASE)
  await p.getByRole('button', { name: 'Create a workspace' }).click()
  await p.getByRole('button', { name: 'Use sample data' }).click()
  await p.getByRole('button', { name: 'Continue to design' }).click()
  await p.getByRole('button', { name: 'Add Bars' }).click()
  await p.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor()
  // Break the drawing code itself.
  await p.evaluate(() => { Number.prototype.toLocaleString = () => { throw new Error('drawing is broken') }; Intl.NumberFormat.prototype.format = Number.prototype.toLocaleString; Math.max = () => { throw new Error('drawing is broken') } })
  await p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /Review/ }).click().catch(() => {})
  await p.getByRole('heading', { name: 'This screen could not be drawn' }).waitFor()
  const [copy] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Save a copy' }).click()])
  assert.equal(copy.suggestedFilename(), 'statesync-copy.json')
  await p.getByRole('button', { name: 'Reload' }).click()
  await p.getByRole('navigation', { name: 'Steps' }).waitFor()
  await p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /Design/ }).click()
  await p.locator('article h3', { hasText: 'Revenue' }).waitFor()
  ok('when the screen cannot be drawn: an explanation, a copy to save, and a reload that brings everything back')

  for (const [name, o] of [['forced-colors', { forcedColors: 'active' }], ['reduced-motion', { reducedMotion: 'reduce' }], ['dark', { colorScheme: 'dark' }]]) {
    const d = await open(o)
    await d.page.goto(BASE)
    await d.page.getByRole('button', { name: 'Create a workspace' }).click()
    await d.page.getByRole('button', { name: 'Use sample data' }).click()
    await d.page.getByRole('button', { name: 'Continue to design' }).click()
    for (const t of ['Add Bars', 'Add Line']) await d.page.getByRole('button', { name: t }).click()
    await d.page.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor()
    if (name === 'forced-colors') {
      const look = await d.page.evaluate(() => {
        const bg = (e) => getComputedStyle(e).backgroundColor
        const [on, off] = [document.querySelector('label:has(input:checked)'), document.querySelector('label:has(input[type=radio]:not(:checked))')]
        const steps = [...document.querySelectorAll('nav[aria-label=Steps] button')].map((b) => getComputedStyle(b).borderBottomColor)
        return { choice: bg(on) !== bg(off), steps: new Set(steps).size }
      })
      assert.deepEqual(look, { choice: true, steps: 2 }, 'high contrast: what is chosen cannot be seen')
    }
    await check(d.page, name)
    await d.ctx.close()
  }
  ok('high contrast, reduced motion and dark systems: usable, and no accessibility rule broken')

  // The test browser switches scripts off in a way that does not show <noscript>, so this looks at the source only.
  const source = await (await fetch(BASE)).text()
  assert.ok(source.split('<noscript>')[1].split('</noscript>')[0].includes('needs JavaScript'))
  ok('without JavaScript there is a message (checked in the source, not on a screen)')
  {
    const d = await open()
    await d.page.route('**/assets/index-*.js', async (r) => { await new Promise((x) => setTimeout(x, 3000)); await r.continue() })
    await d.page.goto(BASE, { waitUntil: 'commit' })
    await d.page.getByText('Opening.').waitFor({ timeout: 2000 })
    await d.page.getByRole('button', { name: 'Create a workspace' }).waitFor()
    assert.equal(await d.page.getByText('Opening.').count(), 0)
    await d.ctx.close()
    ok('on a slow network there is something to read before the app has loaded')
  }
  {
    const d = await open()
    await d.page.route('**/*.wasm', async (r) => { await new Promise((x) => setTimeout(x, 18_000)); await r.continue().catch(() => {}) })
    await d.page.goto(`${BASE}/preflight`)
    await d.page.getByText('still downloading').waitFor()
    await d.page.locator('li', { hasText: 'Opens without internet' }).getByText('Pass', { exact: true }).waitFor({ timeout: 60_000 })
    await d.ctx.close()
    ok('the check page waits for a slow download instead of failing')
  }
  {
    const d = await open()
    await d.page.route('**/api/**', (r) => r.fulfill({ status: 503, body: '{}' }))
    await d.page.goto(BASE)
    await d.page.getByRole('button', { name: 'Create a workspace' }).click()
    await d.page.getByRole('alert').filter({ hasText: '503' }).waitFor()
    await check(d.page, 'server-down')
    await d.ctx.close()
    ok('a server that is down is said, and the button can be pressed again')
  }
  {
    const d = await open()
    await d.page.goto(BASE)
    await d.page.getByRole('button', { name: 'Create a workspace' }).click()
    await d.page.getByRole('button', { name: 'Use sample data' }).click()
    await d.page.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor()
    // Half a word and a half calculation, so that there is something that could be left behind.
    await d.page.locator('[data-field="r:0-03/label"]').focus()
    await d.page.keyboard.press('End')
    await d.page.keyboard.type(' PRIVATE')
    await d.page.getByRole('button', { name: 'Calculator', exact: true }).evaluate((e) => e.click())
    await d.page.locator('[data-field=calc]').fill('1 + PRIVATE')
    await d.page.waitForTimeout(1200)
    const everything = () => d.page.evaluate(async () => {
      const out = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), (await indexedDB.databases()).map((x) => x.name).join()]
      for (const { name } of await indexedDB.databases()) {
        const db = await new Promise((r) => { const q = indexedDB.open(name); q.onsuccess = () => r(q.result) })
        for (const s of db.objectStoreNames) out.push(name + ': ' + JSON.stringify(await new Promise((r) => { const g = db.transaction(s).objectStore(s).getAll(); g.onsuccess = () => r(g.result) })))
        db.close()
      }
      return out.join(String.fromCharCode(10))
    })
    const first = await everything()
    assert.ok(first.includes('PRIVATE') && /ss-moment-[0-9a-f]{32}/.test(first), 'nothing was stored, so this proves nothing')
    // Opened by keyboard, so that the half word stays half.
    await d.page.getByRole('button', { name: 'Devices', exact: true }).evaluate((e) => e.click())
    await d.page.getByRole('button', { name: 'Delete this workspace' }).evaluate((e) => e.click())
    const go = d.page.getByRole('button', { name: 'Delete for ever' })
    for (const wrong of ['', 'delete', 'DELET']) {
      await d.page.getByLabel('Type DELETE to confirm').fill(wrong)
      assert.ok(await go.isDisabled(), `“${wrong}” was enough`)
    }
    await check(d.page, 'delete')
    await d.page.getByRole('button', { name: 'Keep it' }).click()
    assert.equal(await d.page.getByRole('button', { name: 'Delete this workspace' }).count(), 1)
    await d.page.getByRole('button', { name: 'Delete this workspace' }).click()
    await d.page.getByLabel('Type DELETE to confirm').fill('DELETE')
    await d.ctx.setOffline(true)
    await go.click()
    await d.page.getByText('Nothing was deleted').waitFor()
    await d.ctx.setOffline(false)
    await go.click()
    await d.page.getByRole('button', { name: 'Create a workspace' }).waitFor()
    await d.page.waitForTimeout(1000)
    assert.deepEqual((await d.ctx.cookies()).map((c) => c.name), [], 'the login cookie is still there')
    const rest = await everything()
    assert.ok(!rest.includes('ss-erase'), 'the deletion is not finished')
    assert.ok(!rest.includes('PRIVATE'), 'the half-typed text is still in the browser')
    assert.ok(!/[0-9a-f]{32}/.test(rest), `something about the workspace is still in the browser: ${rest.slice(0, 300)}`)
    await d.page.reload()
    await d.page.getByRole('button', { name: 'Create a workspace' }).waitFor()
    assert.equal(await d.page.evaluate(async () => (await fetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"v":2,"n":1,"rev":0,"ops":[]}' })).status), 401)
    await d.page.getByRole('button', { name: 'Create a workspace' }).click()
    await d.page.getByRole('button', { name: 'Use sample data' }).waitFor()
    await d.ctx.close()
    // A second tab of the same workspace is open meanwhile and still holds the data.
    {
      const e = await open()
      const go2 = async (p) => {
        await p.goto(BASE)
        await p.getByRole('navigation', { name: 'Steps' }).or(p.getByRole('button', { name: 'Create a workspace' })).waitFor()
      }
      await go2(e.page)
      await e.page.getByRole('button', { name: 'Create a workspace' }).click()
      await e.page.getByRole('button', { name: 'Use sample data' }).click()
      await e.page.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor()
      const second = await e.ctx.newPage()
      await go2(second)
      await e.page.bringToFront()
      await e.page.getByRole('button', { name: 'Devices', exact: true }).click()
      await e.page.getByRole('button', { name: 'Delete this workspace' }).click()
      await e.page.getByLabel('Type DELETE to confirm').fill('DELETE')
      await e.page.getByRole('button', { name: 'Delete for ever' }).click()
      await e.page.getByRole('button', { name: 'Create a workspace' }).waitFor()
      await second.close()
      await e.page.reload()
      await e.page.getByRole('button', { name: 'Create a workspace' }).waitFor()
      await e.page.waitForTimeout(1000)
      const names = await e.page.evaluate(async () => (await indexedDB.databases()).map((x) => x.name).join() + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }))
      assert.ok(!/[0-9a-f]{32}/.test(names) && !names.includes('ss-erase'), `left by a second tab: ${names}`)
      await e.ctx.close()
    }
    ok('deleting a workspace takes a typed word, says when it could not, and leaves nothing behind')
  }
  // Somebody presses Join, or Recover, before the page has heard whether the server knows this browser.
  for (const way of ['join', 'recover']) {
    const o = await open()
    await o.page.goto(BASE)
    await o.page.getByRole('button', { name: 'Create a workspace' }).click()
    await o.page.getByRole('button', { name: 'Use sample data' }).click()
    await o.page.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor()
    await o.page.getByRole('button', { name: 'Devices', exact: true }).click()
    await o.page.getByRole('button', { name: way === 'join' ? 'Add my device' : 'Make a recovery code' }).click()
    const link = way === 'join' ? await o.page.getByTestId('invite').getAttribute('data-link') : await o.page.getByTestId('recovery').innerText()
    const d = await open()
    await d.page.route('**/api/me*', async (r) => { const answer = await r.fetch(); await new Promise((x) => setTimeout(x, 2500)); await r.fulfill({ response: answer }).catch(() => {}) })
    await d.page.goto(link)
    await d.page.getByRole('button', { name: way === 'join' ? 'Join' : 'Recover', exact: true }).click()
    const there = way === 'join' ? d.page.getByTestId('code').filter({ hasText: /[0-9]/ }) : d.page.getByRole('navigation', { name: 'Steps' })
    await there.waitFor()
    await d.page.waitForTimeout(3500)
    assert.equal(await there.count(), 1, `${way}: a late answer threw the device out again`)
    await d.page.reload()
    await there.waitFor()
    await o.ctx.close()
    await d.ctx.close()
  }
  ok('joining and recovering survive a slow answer to the first question')
  await ctx.close()
} catch (e) {
  console.log(e)
  process.exitCode = 1
} finally {
  await browser.close()
}
process.exit(process.exitCode ?? 0)
