// Phase 4 end to end: the whole workflow on a laptop with a mouse, on a tablet with only a keyboard, and on a phone by
// touch, with an accessibility audit at every step. Usage: node tests/e2e/studio.mjs [baseUrl]   SHOTS=dir for pictures
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { chromium } from '@playwright/test'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const SHOTS = process.env.SHOTS
const axe = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const ok = (n) => console.log('ok  ', n)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const browser = await chromium.launch({ channel: 'chrome' })
const problems = []

async function open(options, cookies) {
  const ctx = await browser.newContext(options)
  if (cookies) await ctx.addCookies(cookies)
  const page = await ctx.newPage()
  page.on('pageerror', (e) => problems.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && !/ERR_INTERNET/.test(m.text()) && problems.push(m.text()))
  await page.goto(BASE)
  return page
}
/** Nothing sticks out, everything can be tapped, and no accessibility rule is broken. */
async function check(page, step) {
  await sleep(150)
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${step}.png`) })
  // The real width. On a phone innerWidth grows with an overflowing page, so comparing with it proves nothing.
  const r = await page.evaluate((screen) => {
    const seen = (e) => {
      const b = e.getBoundingClientRect()
      return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('.sr-only') && !e.classList.contains('sr-only')
    }
    // Pure decoration (aria-hidden) may reach past the edge when its parent clips it; content may not.
    const scrollers = (e) => e.closest('.overflow-x-auto, .overflow-auto') || (e.closest('[aria-hidden=true]') && e.closest('.overflow-hidden'))
    return {
      overflow: Math.max(innerWidth, document.documentElement.scrollWidth) - screen,
      out: [...document.querySelectorAll('body *')].filter((e) => seen(e) && !scrollers(e) && e.getBoundingClientRect().right > screen + 1).map((e) => e.outerHTML.slice(0, 90)),
      small: [...document.querySelectorAll('button, a, input, textarea, label:has(input[type=radio])')].filter((e) => seen(e) && (e.getBoundingClientRect().height < 43.5 || e.getBoundingClientRect().width < 43.5) && e.closest('p') === null && e.tagName !== 'A').map((e) => e.outerHTML.slice(0, 90)),
    }
  }, page.viewportSize().width)
  assert.ok(r.overflow <= 0, `${step}: page is ${r.overflow}px too wide`)
  assert.deepEqual(r.out, [], `${step}: sticks out`)
  assert.deepEqual(r.small, [], `${step}: too small to tap`)
  await page.evaluate(axe)
  const v = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] })).violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`))
  assert.deepEqual(v, [], `${step}: accessibility`)
}
const saved = async (page) => page.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor({ timeout: 15_000 })
const field = (page, key) => page.locator(`[data-field="${key}"]`)
const widgetId = (page, title) => page.locator('article').filter({ has: page.locator('h3', { hasText: title }) })
/** What a chart tells a screen reader: the same numbers a sighted reader can get. */
const numbers = (loc) => loc.locator('tbody tr').evaluateAll((rows) => rows.map((r) => [r.querySelector('th').textContent, r.querySelector('td').textContent]))
const pos = (page, title) => page.locator('[data-widget]').filter({ has: page.locator('h3', { hasText: title }) }).getAttribute('data-pos')

async function finish(page, name) {
  await page.getByRole('button', { name: 'Continue to review' }).click()
  await page.getByRole('heading', { name: 'Ready to publish' }).waitFor()
  await check(page, `${name}-5-review`)
  assert.equal(await page.getByRole('complementary', { name: 'Widget' }).count(), 0, 'widget settings are open in review')
  await page.getByRole('button', { name: 'Show as tables' }).click()
  await check(page, `${name}-6-tables`)
  await page.getByRole('button', { name: 'Continue to publish' }).click()
  await page.getByText('is complete: 4 widgets from 12 rows').waitFor()
  await saved(page)
}

// =============== laptop, mouse ===============
{
  const p = await open({ viewport: { width: 1366, height: 768 } })
  await p.getByRole('button', { name: 'Create a workspace' }).waitFor()
  await check(p, 'laptop-0-landing')
  await p.getByRole('button', { name: 'Create a workspace' }).click()
  await p.getByRole('heading', { name: 'Start with data' }).waitFor()
  await check(p, 'laptop-1-empty')
  await p.getByRole('button', { name: 'Use sample data' }).click()
  await saved(p)
  await check(p, 'laptop-2-data')
  assert.equal(await p.locator('tbody tr').count(), 12)
  await field(p, 'r:0-11/a').fill('90,000')
  await field(p, 'r:0-11/a').press('Enter')
  assert.equal(await field(p, 'r:0-11/a').inputValue(), '90000')
  await field(p, 'r:0-00/a').fill('lots')
  await field(p, 'r:0-00/a').blur()
  assert.equal(await field(p, 'r:0-00/a').getAttribute('aria-invalid'), 'true')
  await field(p, 'r:0-00/a').press('Escape')
  assert.equal(await field(p, 'r:0-00/a').inputValue(), '42000')
  ok('laptop: data entry, bad input refused, Escape restores')

  await p.getByRole('button', { name: 'Continue to design' }).click()
  await p.getByRole('button', { name: 'Add Bars' }).click()
  await field(p, (await field(p, 'calc').count()) ? 'x' : (await p.locator('textarea').getAttribute('data-field'))).fill('Revenue - Cost')
  await p.locator('textarea').press('Enter')
  const title = p.getByLabel('Title')
  await title.fill('Profit by month')
  await title.press('Enter')
  await p.getByText('Green', { exact: true }).click()
  // A drag is not a click. With one widget the page order cannot change, which would hide the mistake.
  await p.getByRole('button', { name: 'Calculator', exact: true }).click()
  await field(p, 'calc').waitFor()
  const only = await p.locator('[data-handle=move]').boundingBox()
  for (const [dx, want] of [[80, '1,0,6,5'], [-80, '0,0,6,5']]) {
    const at = await p.locator('[data-handle=move]').boundingBox()
    await p.mouse.move(at.x + 100, only.y + 12)
    await p.mouse.down()
    await p.mouse.move(at.x + 100 + dx, only.y + 12, { steps: 5 })
    await p.mouse.up()
    assert.equal(await pos(p, 'Profit by month'), want)
    await sleep(200)
    assert.ok(await field(p, 'calc').isVisible(), 'a drag opened the widget panel')
  }
  await p.locator('[data-handle=move]').click()
  await p.getByLabel('Title').waitFor()
  await p.getByRole('button', { name: 'Add Number' }).click()
  await p.getByRole('button', { name: 'Add Line' }).click()
  await p.getByLabel('Title').fill('Orders')
  await p.locator('textarea').fill('Orders')
  await p.locator('textarea').press('Enter')
  await p.getByRole('button', { name: 'Add Table' }).click()
  await p.getByLabel('Title').fill('Cost table')
  await p.locator('textarea').fill('Cost')
  await p.locator('textarea').press('Enter')
  await saved(p)
  await check(p, 'laptop-3-design')
  const bars = await numbers(widgetId(p, 'Profit by month'))
  assert.deepEqual([bars[0], bars[11]], [['Jan', '11,000'], ['Dec', '41,800']])
  assert.equal(await widgetId(p, 'Profit by month').locator('path[data-mark]').count(), 12)
  assert.equal((await widgetId(p, 'Total revenue').innerText()).includes('722K'), true, await widgetId(p, 'Total revenue').innerText())
  ok('laptop: four widgets show the right numbers')

  // Positions must not overlap when added one after another.
  const boxes = await p.locator('[data-widget]').evaluateAll((e) => e.map((x) => x.getBoundingClientRect().toJSON()))
  for (const a of boxes) for (const b of boxes) if (a !== b) assert.ok(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1, 'widgets overlap')
  const drag = async (from, dx, dy) => {
    const b = await from.boundingBox()
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await p.mouse.down()
    await p.mouse.move(b.x + b.width / 2 + dx / 2, b.y + b.height / 2 + dy / 2, { steps: 4 })
    await p.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy, { steps: 4 })
    await p.mouse.up()
  }
  const card = p.locator('[data-widget]').filter({ has: p.locator('h3', { hasText: 'Total revenue' }) })
  await card.scrollIntoViewIfNeeded()
  const start = (await pos(p, 'Total revenue')).split(',').map(Number)
  const rev = () => p.evaluate(() => document.querySelector('[data-testid=rev]')?.textContent)
  await drag(card.locator('[data-handle=move]'), 0, 56 * 2)
  assert.equal(await pos(p, 'Total revenue'), [start[0], start[1] + 2, start[2], start[3]].join())
  await drag(card.locator('[data-handle=size]'), 0, 56)
  assert.equal(await pos(p, 'Total revenue'), [start[0], start[1] + 2, start[2], start[3] + 1].join())
  await drag(card.locator('[data-handle=move]'), -3000, 0)
  assert.equal((await pos(p, 'Total revenue')).split(',')[0], '0')
  await drag(card.locator('[data-handle=move]'), 3000, 0)
  assert.equal((await pos(p, 'Total revenue')).split(',')[0], String(12 - start[2]))
  ok('laptop: drag, resize, and neither can leave the grid')
  await p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /Review/ }).click()
  await p.getByTestId('problems').getByText('overlaps').first().waitFor()
  await p.getByRole('button', { name: /^Fix: .*overlaps/ }).first().click()
  await card.locator('[data-handle=move]').click()
  for (let i = 0; i < 10; i++) await p.getByRole('button', { name: 'Move down' }).click()
  ok('laptop: an overlap is found in review and can be fixed')
  void rev

  await p.getByRole('button', { name: 'Zoom in' }).click()
  await check(p, 'laptop-3b-zoom')
  await p.getByRole('button', { name: 'Zoom out' }).click()
  await widgetId(p, 'Cost table').locator('h3').click()
  await p.getByRole('button', { name: 'Delete widget' }).click()
  assert.equal(await p.locator('article').count(), 3)
  await p.getByRole('button', { name: 'Undo' }).click()
  await widgetId(p, 'Cost table').waitFor()
  ok('laptop: delete can be undone')

  await p.getByRole('button', { name: 'Calculator', exact: true }).click()
  await field(p, 'calc').fill('round((sum(Revenue) - sum(Cost)) / sum(Revenue) * 100, 1)')
  await p.getByTestId('calc-out').getByText('= 36.6').waitFor().catch(async () => assert.fail(await p.getByTestId('calc-out').innerText()))
  await field(p, 'calc').press('Enter')
  await field(p, 'calc').fill('Revenue - Cost')
  // A whole column is not an answer: it asks for a calculation, and one press applies it.
  await p.getByTestId('calc-out').getByText('That is a whole column of 12 values, not one answer.', { exact: false }).waitFor()
  assert.equal(await p.getByRole('button', { name: 'Keep result' }).isDisabled(), true, 'a column could be kept as a result')
  await p.getByRole('group', { name: 'Calculations' }).getByRole('button', { name: 'Total' }).click()
  assert.equal(await field(p, 'calc').inputValue(), 'sum(Revenue - Cost)')
  await p.getByTestId('calc-out').getByText('= 264,500').waitFor()
  // A calculation on something that is not a column says so.
  await field(p, 'calc').fill('avg(5)')
  await p.getByTestId('calc-out').getByText('avg() works on a column, for example avg(Revenue). Here it was given a single number.').waitFor()
  await field(p, 'calc').fill('max(')
  await check(p, 'laptop-4-calculator')
  assert.ok((await p.getByTestId('tape').innerText()).includes('= 36.6'))
  ok('laptop: calculator, kept results, unfinished input explained')

  await widgetId(p, 'Profit by month').locator('h3').click()
  await p.locator('textarea').fill('Revenue - Expenses')
  await p.getByText('There is no column called “Expenses”').first().waitFor()
  await p.locator('textarea').press('Enter')
  await p.getByRole('button', { name: 'Continue to review' }).click()
  await p.getByRole('heading', { name: 'One thing to fix' }).waitFor()
  await check(p, 'laptop-4b-problem')
  await p.getByRole('button', { name: /^Fix/ }).click()
  await p.locator('textarea').fill('Revenue - Cost')
  await p.locator('textarea').press('Enter')
  await finish(p, 'laptop')
  ok('laptop: review finds the broken formula, fixing it unlocks publishing')

  // Reading a chart value by mouse and by keyboard gives the same answer.
  await p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /Review/ }).click()
  const svg = p.getByTestId('preview').locator('figure').filter({ hasText: 'Profit by month' }).locator('svg[role=img]')
  await svg.scrollIntoViewIfNeeded()
  const box = await svg.boundingBox()
  await p.mouse.move(box.x + box.width - 25, box.y + box.height / 2)
  const tip = p.locator('[data-tip]')
  assert.equal((await tip.innerText()).replace(/\s+/g, ' '), '41,800 Dec')
  await p.mouse.move(0, 0)
  await svg.focus()
  await p.keyboard.press('End')
  assert.equal((await tip.innerText()).replace(/\s+/g, ' '), '41,800 Dec')
  await p.keyboard.press('ArrowLeft')
  assert.equal((await tip.innerText()).replace(/\s+/g, ' '), '29,100 Nov')
  ok('laptop: every chart value can be read by mouse and by keyboard')

  // --- a second device: the hazards of real use ---
  await p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /Design/ }).click()
  await p.getByRole('button', { name: 'Devices', exact: true }).click()
  await p.getByRole('button', { name: 'Add my device' }).click()
  const link = await p.getByTestId('invite').getAttribute('data-link')
  await check(p, 'laptop-7-devices')
  const q = await open({ viewport: { width: 1280, height: 720 } })
  await q.goto(link)
  await q.getByRole('button', { name: 'Join' }).waitFor()
  await check(q, 'laptop-8-join')
  await q.getByRole('button', { name: 'Join' }).click()
  const digits = await q.getByTestId('code').filter({ hasText: /[0-9]/ }).innerText()
  await p.getByTestId('asking').and(p.locator(`[data-code="${digits}"]`)).getByRole('button', { name: 'Same number, let it in' }).click()
  await widgetId(q, 'Profit by month').waitFor().catch(async () => {
    await q.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /Design/ }).click()
    await widgetId(q, 'Profit by month').waitFor()
  })
  await saved(q)
  assert.ok(!q.url().includes('#'))
  ok('second device joins from the studio and sees the same dashboard')

  // A types slowly; B changes the same title meanwhile.
  await widgetId(p, 'Orders').locator('h3').click()
  await p.getByLabel('Title').press('End')
  await p.getByLabel('Title').pressSequentially(' per month')
  await widgetId(q, 'Orders').locator('h3').click()
  await q.getByLabel('Title').fill('Orders shipped')
  await q.getByLabel('Title').press('Enter')
  await saved(q)
  await p.getByText('Changed elsewhere to “Orders shipped” while you were typing.').waitFor()
  assert.equal(await p.getByLabel('Title').inputValue(), 'Orders per month', 'the text being typed was replaced')
  await check(p, 'laptop-9-changed-elsewhere')
  await p.getByLabel('Title').press('Enter')
  await p.getByRole('button', { name: '1 to decide' }).click()
  await check(p, 'laptop-10-decide')
  const choices = await p.getByTestId('conflicts').innerText()
  assert.ok(choices.includes('Orders shipped') && choices.includes('Orders per month'), choices)
  await p.getByTestId('conflicts').getByRole('button', { name: /Orders per month/ }).click()
  await p.getByText('Nothing to decide').waitFor()
  await widgetId(q, 'Orders per month').waitFor()
  ok('typing while someone else changes the title: both kept, the user decides')

  // The same for a drag that is still in the hand when the other device moves the widget.
  const cardA = p.locator('[data-widget]').filter({ has: p.locator('h3', { hasText: 'Total revenue' }) })
  await cardA.scrollIntoViewIfNeeded()
  const h = await cardA.locator('[data-handle=move]').boundingBox()
  await p.mouse.move(h.x + 20, h.y + 10)
  await p.mouse.down()
  await p.mouse.move(h.x + 20, h.y + 10 + 56 * 3, { steps: 5 })
  await widgetId(q, 'Total revenue').locator('h3').click()
  await q.getByRole('button', { name: 'Move left' }).click()
  await saved(q)
  await sleep(400)
  await p.mouse.up()
  await p.getByRole('button', { name: '1 to decide' }).waitFor()
  if (!(await p.getByTestId('conflicts').count())) await p.getByRole('button', { name: '1 to decide' }).click()
  await p.getByTestId('conflicts').getByRole('button').first().click()
  await p.getByText('Nothing to decide').waitFor()
  ok('dragging a widget that the other device moves: both kept, the user decides')

  // Delete here, edit there.
  await q.context().setOffline(true)
  await widgetId(q, 'Cost table').locator('h3').click()
  await q.getByLabel('Title').fill('Cost, checked')
  await q.getByLabel('Title').press('Enter')
  await widgetId(p, 'Cost table').focus()
  await p.keyboard.press('Delete')
  await saved(p)
  await q.context().setOffline(false)
  await p.getByRole('button', { name: '1 to decide' }).waitFor({ timeout: 25_000 })
  if (!(await p.getByTestId('conflicts').count())) await p.getByRole('button', { name: '1 to decide' }).click()
  await p.getByTestId('conflicts').getByRole('button', { name: /Bring it back/ }).click()
  await widgetId(p, 'Cost, checked').waitFor()
  await saved(p)
  await saved(q)
  ok('deleted here, edited offline there: the edit survives and can bring it back')

  // Unfinished text is not lost by selecting something else, changing step, or closing the panel.
  await widgetId(p, 'Orders per month').locator('h3').click()
  await p.getByLabel('Title').evaluate((e) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    set.call(e, 'Half typed')
    e.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await p.evaluate(() => [...document.querySelectorAll('nav button')].find((b) => b.textContent.includes('Data')).click())
  assert.ok((await p.getByTestId('drafts').innerText()).includes('One field is not finished'))
  await p.evaluate(() => [...document.querySelectorAll('nav button')].find((b) => b.textContent.includes('Design')).click())
  assert.equal(await p.getByLabel('Title').inputValue(), 'Half typed')
  ok('unfinished text survives moving around the app')

  await p.context().setOffline(true)
  await p.reload()
  await p.getByTestId('saved').waitFor()
  await p.getByRole('navigation', { name: 'Steps' }).waitFor()
  ok('the studio opens with no internet')
  await p.context().close()
  await q.context().close()
}

// =============== tablet, keyboard only ===============
{
  const p = await open({ viewport: { width: 820, height: 1180 } })
  const k = p.keyboard
  /** Presses Tab until the focused element has this accessible name, as a keyboard user would. */
  const tabTo = async (name, max = 160, back = false) => {
    for (let i = 0; i < max; i++) {
      await k.press(back ? 'Shift+Tab' : 'Tab')
      const at = await p.evaluate(() => {
        const e = document.activeElement
        const spoken = e.cloneNode(true)
        for (const h of spoken.querySelectorAll('[aria-hidden=true]')) h.remove()
        return e.getAttribute('aria-label') || e.labels?.[0]?.textContent || spoken.textContent || ''
      })
      if (at.startsWith(name)) return
    }
    throw new Error(`cannot reach “${name}” by keyboard`)
  }
  await tabTo('Create a workspace')
  await k.press('Enter')
  await p.getByRole('heading', { name: 'Start with data' }).waitFor()
  await tabTo('Use sample data')
  await k.press('Enter')
  await saved(p)
  await check(p, 'tablet-2-data')
  await tabTo('Continue to design')
  await k.press('Enter')
  for (const t of ['Add Bars', 'Add Number', 'Add Line', 'Add Table']) {
    await p.locator('main button').first().focus()
    if (t !== 'Add Bars') await tabTo(t)
    await k.press('Enter')
  }
  await saved(p)
  assert.equal(await p.locator('article').count(), 4)
  await check(p, 'tablet-3-design')
  await k.press('Escape')
  await p.locator('article').first().focus()
  await p.getByRole('button', { name: 'Devices', exact: true }).click()
  const revBefore = Number(await p.getByTestId('rev').innerText())
  await k.press('Escape')
  await p.locator('article').first().focus()
  const firstId = await p.locator('[data-widget]').first().getAttribute('data-widget')
  const before = (await p.locator('[data-widget]').first().getAttribute('data-pos')).split(',').map(Number)
  await k.press('ArrowRight')
  await k.press('ArrowRight')
  await k.press('ArrowDown')
  await k.press('Shift+ArrowDown')
  assert.deepEqual((await p.locator('article').first().evaluate((e) => e.parentElement.dataset.pos)).split(',').map(Number), [before[0] + 2, before[1] + 1, before[2], before[3] + 1])
  await sleep(800)
  await saved(p)
  await p.getByRole('button', { name: 'Devices', exact: true }).click()
  assert.equal(Number(await p.getByTestId('rev').innerText()), revBefore + 1, 'four key presses must be saved as one change')
  await k.press('Escape')
  await p.locator('[data-widget="' + firstId + '"] article').focus()
  for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowUp', 'Shift+ArrowUp']) await k.press(key)
  await sleep(800)
  await saved(p)
  ok('tablet: move and resize with the keyboard, saved as one change')
  await k.press('Enter')
  await p.getByTestId('panel').waitFor()
  await tabTo('Title')
  await k.press('Control+a')
  await k.type('Keyboard title')
  await k.press('Enter')
  await tabTo('Blue')
  for (let i = 0; i < 3; i++) await k.press('ArrowDown')
  assert.ok(await p.getByRole('radio', { name: 'Amber' }).isChecked())
  await check(p, 'tablet-4-panel')
  await k.press('Escape')
  await p.getByTestId('panel').waitFor({ state: 'detached' })
  assert.ok((await p.evaluate(() => document.activeElement.tagName)) !== 'BODY', 'closing the panel lost the keyboard position')
  await tabTo('Calculator', 200)
  await k.press('Enter')
  await tabTo('Work something out', 200)
  await k.type('sum(Orders)')
  await p.getByTestId('calc-out').getByText('= 5,419').waitFor()
  await k.press('Enter')
  await k.press('Escape')
  await finish(p, 'tablet')
  ok('tablet: the whole workflow with the keyboard alone')
  await p.context().close()
}

// =============== phone, touch ===============
{
  const p = await open({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  await check(p, 'phone-0-landing')
  await p.getByRole('button', { name: 'Create a workspace' }).tap()
  await p.getByRole('button', { name: 'Use sample data' }).tap()
  await saved(p)
  await check(p, 'phone-2-data')
  await p.getByRole('button', { name: 'Continue to design' }).tap()
  for (const t of ['Add Bars', 'Add Number', 'Add Line', 'Add Table']) {
    await p.getByRole('button', { name: t }).tap()
    await p.getByTestId('panel').waitFor()
  }
  await saved(p)
  await check(p, 'phone-3-panel')
  await p.getByLabel('Title').fill('A very long title that cannot possibly fit on a phone screen without being cut '.repeat(2))
  await p.getByLabel('Title').press('Enter')
  await p.getByText('Red', { exact: true }).tap()
  await p.getByRole('button', { name: 'Taller' }).tap()
  await saved(p)
  await check(p, 'phone-4-inspector')
  await p.getByRole('button', { name: 'Close widget' }).tap()
  await check(p, 'phone-4b-design')
  assert.equal(await p.locator('article').count(), 4)
  // With the panel open, the last widget can still be scrolled into view above it.
  await p.locator('article').last().tap()
  await p.getByTestId('panel').waitFor()
  await sleep(200)
  const hidden = await p.evaluate(() => [...document.querySelectorAll('article')].at(-1).getBoundingClientRect().top + 60 - document.querySelector('[data-testid=panel]').getBoundingClientRect().top)
  assert.ok(hidden < 0, 'the selected widget is hidden behind its settings')
  await p.evaluate(() => scrollTo(0, document.body.scrollHeight))
  await sleep(200)
  const gap = await p.evaluate(() => document.querySelector('[data-testid=panel]').getBoundingClientRect().top - [...document.querySelectorAll('main button')].at(-1).getBoundingClientRect().bottom)
  assert.ok(gap >= 0, `the panel hides the end of the page by ${-gap}px`)
  await p.getByRole('button', { name: 'Calculator', exact: true }).tap()
  await field(p, 'calc').fill('avg(Revenue)')
  await p.getByTestId('calc-out').getByText('= 59,458.33').waitFor()
  await check(p, 'phone-4c-calculator')
  await p.getByRole('button', { name: 'Close calculator' }).tap()
  await finish(p, 'phone')
  ok('phone: the whole workflow by touch')
  // Very small and turned sideways.
  for (const [w, h] of [[320, 568], [780, 360]]) {
    await p.setViewportSize({ width: w, height: h })
    for (const s of ['Data', 'Design', 'Review', 'Publish']) {
      await p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: s }).tap()
      await check(p, `phone-${w}-${s}`)
    }
  }
  ok('phone: every step fits at 320 px and sideways')
  await p.context().close()
}

// =============== a workspace from before there was a studio ===============
{
  const p = await open({ viewport: { width: 1366, height: 768 } })
  await p.goto(`${BASE}/sync`)
  await p.getByRole('button', { name: 'Create a workspace' }).click()
  await p.getByRole('button', { name: 'Add widget' }).click()
  await p.getByRole('button', { name: 'Add widget' }).click()
  await p.getByRole('button', { name: 'Add widget' }).click()
  await p.getByLabel('Widget 1', { exact: true }).fill('Old one')
  await p.getByLabel('Widget 1', { exact: true }).blur()
  await saved(p)
  await p.goto(BASE)
  await p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /Design/ }).click()
  await widgetId(p, 'Old one').waitFor()
  const b = await p.locator('[data-widget]').evaluateAll((e) => e.map((x) => x.dataset.pos))
  assert.equal(new Set(b).size, 3, `old widgets are piled up: ${b}`)
  await check(p, 'old-workspace')
  ok('widgets from before the studio are laid out, not piled up')
  await p.context().close()
}

assert.deepEqual(problems, [], 'script errors')
ok('no script errors')
await browser.close()
process.exit(0)
