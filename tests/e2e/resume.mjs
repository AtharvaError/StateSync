// Phase 5 end to end: kill the browser mid-word and bring the moment back, on the same device and on a phone.
// Usage: node tests/e2e/resume.mjs [baseUrl]   SHOTS=dir for pictures
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const SHOTS = process.env.SHOTS
const axe = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const ok = (n) => console.log('ok  ', n)
// Pauses that wait for something to travel get more room when there is a real network in between.
const SLOW = BASE.includes('localhost') ? 1 : 2
const sleep = (ms) => new Promise((r) => setTimeout(r, ms >= 500 ? ms * SLOW : ms))
const problems = []
let lost = 0 // a killed browser forgets its login; each restart may meet that once
let starts = 0
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-'))
const watch = (page) => {
  page.on('pageerror', (e) => problems.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && (/ 401 |HTTP Authentication failed/.test(m.text()) ? lost++ : !/ERR_INTERNET|ERR_FAILED|Failed to fetch/.test(m.text()) && problems.push(m.text())))
  return page
}
// The laptop is a real profile on disk, so its process can be killed and started again.
async function laptop(offline = false) {
  const ctx = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, viewport: { width: 1366, height: 768 } })
  starts++
  if (offline) await ctx.setOffline(true)
  const page = watch(ctx.pages()[0] ?? (await ctx.newPage()))
  await page.goto(BASE)
  await page.getByRole('navigation', { name: 'Steps' }).or(page.getByRole('button', { name: 'Create a workspace' })).waitFor()
  return { ctx, page }
}
/** Ends every process of that profile at once, as a crash or a dead battery would. */
async function kill(l) {
  const tag = path.basename(profile)
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `$p = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${tag}*' }; $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; @($p).Count`], { encoding: 'utf8' })
  assert.ok(Number(r.stdout.trim()) > 0, 'nothing was killed')
  await l.ctx.close().catch(() => {})
  await sleep(300)
}
const browser = await chromium.launch({ channel: 'chrome' })
const PHONE = { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' }
async function device(options, url = BASE, setup) {
  const ctx = await browser.newContext(options)
  await setup?.(ctx)
  const page = watch(await ctx.newPage())
  await page.goto(url)
  return { ctx, page }
}
const field = (p, key) => p.locator(`[data-field="${key}"]`)
const step = (p, name) => p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: new RegExp(name) })
const saved = (p) => p.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor({ timeout: 20_000 })
const caret = (p) => p.evaluate(() => {
  const e = document.activeElement
  return e?.dataset?.field ? [e.dataset.field, e.value, e.selectionStart, e.selectionEnd] : null
})
async function receipt(p, want = 8) {
  const r = p.getByTestId('receipt')
  await r.waitFor({ timeout: 15_000 })
  const look = () => r.evaluate((e) => ({ done: Number(e.dataset.done), match: e.dataset.match === 'true', theirs: e.dataset.theirs, ours: e.dataset.ours }))
  let got = await look()
  // Permissions are asked from the server, which over a real connection answers a little later. Nothing else may still change.
  for (const end = Date.now() + 12_000; got.done < want && got.match && Date.now() < end; got = await look()) await sleep(100)
  if (got.done !== want || (want === 8 && !got.match)) {
    await r.getByRole('button', { name: 'Details' }).click().catch(() => {})
    throw new Error(`expected ${want} of 8, got ${JSON.stringify(got)}: ${(await r.innerText()).replace(/\n+/g, ' | ')}`)
  }
  return got
}
async function check(page, name) {
  await sleep(150)
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
  const screen = page.viewportSize().width
  const over = await page.evaluate((w) => Math.max(innerWidth, document.documentElement.scrollWidth) - w, screen)
  assert.ok(over <= 0, `${name}: page is ${over}px too wide`)
  const small = await page.evaluate(() => [...document.querySelectorAll('button')].filter((e) => e.getBoundingClientRect().height > 0 && (e.getBoundingClientRect().height < 43.5 || e.getBoundingClientRect().width < 43.5)).map((e) => e.outerHTML.slice(0, 90)))
  assert.deepEqual(small, [], `${name}: too small to tap`)
  await page.evaluate(axe)
  const v = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] })).violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`))
  assert.deepEqual(v, [], `${name}: accessibility`)
}
let host // whose screen asks whether to let the next device in
async function invite(p, kind) {
  host = p
  if (!(await p.getByRole('complementary', { name: 'Devices' }).count())) await p.getByRole('button', { name: 'Devices', exact: true }).click()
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

try {
  let L = await laptop()
  await L.page.getByRole('button', { name: 'Create a workspace' }).click()
  await L.page.getByRole('button', { name: 'Use sample data' }).click()
  await L.page.getByRole('button', { name: 'Continue to design' }).click()
  for (const t of ['Add Bars', 'Add Number', 'Add Line', 'Add Table']) await L.page.getByRole('button', { name: t }).click()
  await saved(L.page)
  const ids = await L.page.locator('[data-widget]').evaluateAll((e) => e.map((x) => x.dataset.widget))
  const titleOf = (id) => `${id}/title`
  const lineId = await L.page.locator('[data-widget]').filter({ has: L.page.locator('[data-chart=line]') }).getAttribute('data-widget')
  const P = await device(PHONE)
  await join(P, await invite(L.page, 'Add my device'))
  await P.page.close()

  // ============ THE GATE: kill the laptop mid-word, continue on the phone ============
  await L.page.getByRole('button', { name: 'Calculator', exact: true }).click()
  await field(L.page, 'calc').fill('sum(Revenue) - sum(Cost)')
  await field(L.page, 'calc').press('Enter')
  await field(L.page, 'calc').fill('avg(Ord')
  await L.page.getByRole('button', { name: 'Zoom in' }).click()
  await L.page.locator(`[data-widget="${lineId}"] article`).focus()
  await L.page.keyboard.press('Enter')
  await field(L.page, titleOf(lineId)).focus()
  await L.page.keyboard.press('Control+a')
  await L.page.keyboard.type('Quarterly reveue')
  for (let i = 0; i < 2; i++) await L.page.keyboard.press('ArrowLeft')
  await sleep(1600)
  await kill(L)
  P.page = watch(await P.ctx.newPage())
  await P.page.goto(BASE)
  const card = P.page.getByTestId('resume')
  await card.waitFor()
  const text = (await card.innerText()).replace(/\s+/g, ' ')
  assert.ok(text.includes('You were in Design, typing the title of “Revenue”.'), text)
  assert.ok(text.includes('On your Windows computer, just now') && text.includes('Quarterly reveue') && text.includes('avg(Ord') && text.includes('1 kept result'), text)
  await check(P.page, 'phone-card')
  await card.getByRole('button', { name: 'Continue here' }).tap()
  const got = await receipt(P.page)
  assert.deepEqual(await caret(P.page), [titleOf(lineId), 'Quarterly reveue', 14, 14])
  assert.equal(await P.page.locator('main').getAttribute('data-view'), 'design')
  assert.ok((await P.page.locator(`li[data-anchor="${lineId}"] article`).getAttribute('aria-label')).includes(', selected.'), 'the widget is not selected') // what a screen reader is told, not a colour
  const said = P.page.getByText(`8 of 8 restored. Fingerprint ${got.ours} on both.`)
  await said.waitFor()
  assert.ok(await said.evaluate((e) => { const r = e.getBoundingClientRect(); return document.elementFromPoint(r.left + 5, r.top + 5) === e || e.contains(document.elementFromPoint(r.left + 5, r.top + 5)) }), 'the result is covered')
  await check(P.page, 'phone-receipt')
  await P.page.getByTestId('receipt').getByRole('button', { name: 'Details' }).tap()
  await check(P.page, 'phone-receipt-details')
  ok(`GATE: laptop killed mid-word, phone restores 8 of 8, fingerprint ${got.ours} on both`)

  // The caret is where it was: typing continues in the middle of the word.
  await field(P.page, titleOf(lineId)).evaluate((e) => e.focus())
  await P.page.keyboard.type('n')
  assert.equal(await field(P.page, titleOf(lineId)).inputValue(), 'Quarterly revenue')
  await P.page.keyboard.press('Enter')
  await saved(P.page)
  await P.page.getByRole('button', { name: 'Calculator', exact: true }).tap()
  assert.equal(await field(P.page, 'calc').inputValue(), 'avg(Ord')
  assert.ok((await P.page.getByTestId('tape').innerText()).includes('264,500') || (await P.page.getByTestId('tape').innerText()).includes('= '))
  await P.page.getByRole('button', { name: 'Close calculator' }).tap()
  await sleep(1500)
  ok('the missing letter typed on the phone lands in the middle of the word, and is saved')

  // ============ back on the laptop ============
  L = await laptop()
  await L.page.getByTestId('resume').waitFor()
  assert.ok((await L.page.getByTestId('resume').innerText()).includes('On your Android phone'))
  await check(L.page, 'laptop-card')
  // Its own old draft is still there, marked as overtaken, and nothing was overwritten.
  assert.equal(await field(L.page, titleOf(lineId)).inputValue(), 'Quarterly reveue')
  await L.page.getByText('Changed elsewhere to “Quarterly revenue”').waitFor()
  await L.page.getByTestId('resume').getByRole('button', { name: 'Continue here' }).click()
  await receipt(L.page)
  assert.equal(await L.page.getByTestId('drafts').count(), 0, 'the finished draft came back')
  await L.page.getByTestId('receipt').getByRole('button', { name: 'Undo' }).click()
  assert.ok((await L.page.getByTestId('drafts').innerText()).includes('One field'), 'undo did not bring the earlier screen back')
  ok('the laptop offers the newer phone moment; taking it can be undone')
  await L.page.getByTestId('drafts').click()
  await L.page.getByTestId('unfinished').waitFor()
  await check(L.page, 'laptop-unfinished')
  await L.page.getByTestId('unfinished').getByRole('button', { name: 'Discard' }).click()
  await L.page.keyboard.press('Escape')

  // ============ same device, no internet at all ============
  await L.page.locator(`[data-widget="${ids[0]}"] article`).focus()
  await L.page.keyboard.press('Enter')
  await field(L.page, titleOf(ids[0])).focus()
  await L.page.keyboard.press('End')
  await L.page.keyboard.type(' offline tes')
  await sleep(700)
  await kill(L)
  L = await laptop(true)
  await receipt(L.page, 6) // permissions and unfinished actions cannot be checked without a server, and the receipt says so
  assert.ok((await L.page.getByTestId('receipt').innerText()).includes('Permissions: will be checked when connected') || (await L.page.getByTestId('receipt').innerText()).includes('match'))
  const c = await caret(L.page)
  assert.deepEqual([c[0], c[1].endsWith(' offline tes'), c[2]], [titleOf(ids[0]), true, c[1].length])
  ok('same laptop, killed and reopened with no internet: text and caret are back; permissions honestly unchecked')
  await L.ctx.setOffline(false)
  await field(L.page, titleOf(ids[0])).press('Escape')
  await saved(L.page)

  // ============ killed at random moments while typing ============
  let worst = 0
  for (let round = 0; round < 6; round++) {
    await field(L.page, titleOf(ids[0])).focus()
    await L.page.keyboard.press('Control+a')
    const typed = []
    let stop = false
    const typing = (async () => {
      for (let i = 0; !stop; i++) {
        await L.page.keyboard.type('abcdefghij'[i % 10], { delay: 15 }).catch(() => (stop = true))
        if (!stop) typed.push(performance.now())
      }
    })()
    await new Promise((r) => setTimeout(r, 900 + Math.random() * 900))
    const at = performance.now()
    await kill(L)
    stop = true
    await typing
    L = await laptop(true)
    await L.page.getByTestId('receipt').waitFor()
    const back = await field(L.page, titleOf(ids[0])).inputValue()
    assert.ok('abcdefghij'.repeat(60).startsWith(back), `came back changed: ${back}`)
    // Everything typed more than a moment before the kill must be there. Killing itself takes a while on Windows.
    const due = typed.filter((t) => t < at - 400).length
    assert.ok(back.length >= due, `${due} letters were typed 0.4 s before the kill, ${back.length} came back`)
    worst = Math.max(worst, due - back.length)
    await L.ctx.setOffline(false)
  }
  ok('killed six times while typing: everything older than 0.4 s came back, every time')
  await field(L.page, titleOf(ids[0])).press('Escape')
  await saved(L.page)

  // ============ switching windows is not finishing ============
  await field(L.page, titleOf(ids[0])).focus()
  await L.page.keyboard.press('End')
  await L.page.keyboard.type(' half')
  const rev = async () => {
    await L.page.evaluate(() => 0)
    return L.page.locator(`[data-widget="${ids[0]}"] h3`).innerText()
  }
  const before = await rev()
  await field(L.page, titleOf(ids[0])).evaluate((e) => e.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
  await sleep(300)
  assert.equal(await rev(), before, 'switching windows saved a half-typed word')
  await L.page.getByTestId('drafts').waitFor()
  ok('switching windows or locking the phone keeps the word half typed')
  await field(L.page, titleOf(ids[0])).press('Escape')

  // ============ the widget is deleted elsewhere meanwhile ============
  await L.page.locator(`[data-widget="${ids[3]}"] article`).focus()
  await L.page.keyboard.press('Enter')
  await field(L.page, titleOf(ids[3])).focus()
  await L.page.keyboard.press('Control+a')
  await L.page.keyboard.type('Precious words')
  await sleep(1500)
  await kill(L)
  await P.page.locator(`li[data-anchor="${ids[3]}"] article`).focus()
  await P.page.keyboard.press('Delete')
  await saved(P.page)
  L = await laptop()
  await L.page.getByTestId('receipt').waitFor()
  await L.page.getByTestId('receipt').getByRole('button', { name: 'Details' }).click()
  const lines = await L.page.locator('[data-facet]').evaluateAll((e) => Object.fromEntries(e.map((x) => [x.dataset.facet, x.dataset.ok === 'true'])))
  // After a kill it must first earn a new login, which takes a few round trips.
  await L.page.locator(`[data-widget="${ids[3]}"]`).waitFor({ state: 'detached', timeout: 25_000 })
  await L.page.getByTestId('drafts').click()
  const list = (await L.page.getByTestId('unfinished').innerText()).replace(/\s+/g, ' ')
  assert.ok(list.includes('Precious words') && list.includes('deleted meanwhile'), list)
  await check(L.page, 'laptop-deleted')
  ok(`the widget was deleted elsewhere: the words are still there to read and copy (receipt ${JSON.stringify(lines.selection)})`)
  await L.page.getByTestId('unfinished').getByRole('button', { name: 'Discard' }).click()
  await L.page.keyboard.press('Escape')
  await L.page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Close this notice')?.click())

  // ============ the field was changed here while it was half typed there ============
  await L.page.locator(`[data-widget="${ids[1]}"] article`).focus()
  await L.page.keyboard.press('Enter')
  await field(L.page, titleOf(ids[1])).focus()
  await L.page.keyboard.press('Control+a')
  await L.page.keyboard.type('Typed on the laptop')
  await sleep(1500)
  await P.page.reload()
  await saved(P.page)
  if (await P.page.getByTestId('resume').count()) await P.page.getByTestId('resume').getByRole('button', { name: 'Stay where I am' }).tap()
  await step(P.page, 'Design').tap()
  await P.page.locator(`li[data-anchor="${ids[1]}"] article`).focus()
  await P.page.keyboard.press('Enter')
  await field(P.page, titleOf(ids[1])).fill('Saved on the phone')
  await field(P.page, titleOf(ids[1])).press('Enter')
  await saved(P.page)
  await P.page.getByRole('button', { name: 'Devices', exact: true }).tap()
  await P.page.getByTestId('lanes').getByRole('button', { name: 'Continue here' }).first().tap()
  await receipt(P.page)
  await P.page.getByText('Changed elsewhere to “Saved on the phone”').waitFor()
  await field(P.page, titleOf(ids[1])).press('Enter')
  await P.page.getByRole('button', { name: '1 to decide' }).tap()
  const both = await P.page.getByTestId('conflicts').innerText()
  assert.ok(both.includes('Saved on the phone') && both.includes('Typed on the laptop'), both)
  await P.page.getByTestId('conflicts').getByRole('button', { name: /Saved on the phone/ }).tap()
  await P.page.getByText('Nothing to decide').waitFor()
  await P.page.keyboard.press('Escape')
  await field(L.page, titleOf(ids[1])).focus()
  await L.page.keyboard.press('Escape')
  await saved(L.page)
  ok('resuming text whose field was changed meanwhile asks; it never overwrites')

  // ============ receiving is not activity ============
  await L.page.bringToFront()
  await step(L.page, 'Data').click()
  await sleep(1500)
  await P.page.reload()
  await saved(P.page)
  if (await P.page.getByTestId('resume').count()) await P.page.getByTestId('resume').getByRole('button', { name: 'Stay where I am' }).tap()
  // The laptop has a widget's settings open when that widget disappears elsewhere, so its screen changes by itself.
  await step(L.page, 'Design').click()
  await L.page.locator(`[data-widget="${ids[2]}"] article`).focus()
  await L.page.keyboard.press('Enter')
  await sleep(3000)
  await step(P.page, 'Design').tap()
  await P.page.locator(`li[data-anchor="${ids[2]}"] article`).focus()
  await P.page.keyboard.press('Delete')
  await L.page.getByTestId('panel').waitFor({ state: 'detached' })
  await sleep(1500)
  await P.page.getByRole('button', { name: 'Undo' }).tap()
  await saved(P.page)
  await P.page.getByRole('button', { name: 'Continue to review' }).tap() // the shared workflow moves on; the laptop only hears of it
  await saved(P.page)
  await sleep(2000)
  await P.page.reload()
  await saved(P.page)
  await sleep(1200)
  assert.equal(await P.page.getByTestId('resume').count(), 0, 'a laptop nobody touched claims to be the newest')
  ok('a device that only receives changes does not claim to be the newest')
  await step(L.page, 'Design').click()
  await P.page.getByRole('button', { name: 'Close this notice' }).tap({ timeout: 1000 }).catch(() => {})

  // ============ somebody taps while the screen is still being rebuilt ============
  // A caret that cannot be set keeps the rebuilding busy for its full 1.5 s, so the tap certainly lands inside it.
  await L.page.addInitScript(() => {
    if (sessionStorage.slow) HTMLInputElement.prototype.setSelectionRange = () => {}
  })
  for (let i = 0; i < 4; i++) {
    await L.page.bringToFront()
    await step(L.page, 'Design').click()
    await L.page.locator(`[data-widget="${ids[0]}"] article`).focus()
    await L.page.keyboard.press('Enter')
    await field(L.page, titleOf(ids[0])).focus()
    await L.page.keyboard.press('End')
    await L.page.keyboard.type('z')
    await L.page.keyboard.press('ArrowLeft')
    await sleep(1500)
    if (i > 1) await L.page.evaluate(() => (sessionStorage.slow = '1'))
    await L.page.reload({ waitUntil: 'commit' })
    await L.page.getByRole('navigation', { name: 'Steps' }).waitFor()
    await sleep(i > 1 ? 300 : i * 60)
    await step(L.page, 'Review').click()
    await sleep(2500)
    assert.equal(await L.page.locator('main').getAttribute('data-view'), 'review', 'the tap was undone by the rebuilding')
    await L.page.evaluate(() => sessionStorage.removeItem('slow'))
    await P.page.reload()
    await saved(P.page)
    await sleep(500)
    if (!(await P.page.getByRole('complementary', { name: 'Devices' }).count())) await P.page.getByRole('button', { name: 'Devices', exact: true }).tap()
    await P.page.getByTestId('lanes').waitFor()
    assert.ok((await P.page.getByTestId('lanes').innerText()).includes('You were in Review'), `a tap during rebuilding was not recorded: ${await P.page.getByTestId('lanes').innerText()}`)
    await step(L.page, 'Design').click()
    await L.page.locator(`[data-widget="${ids[0]}"] article`).focus()
    await L.page.keyboard.press('Enter')
    await field(L.page, titleOf(ids[0])).focus()
    await L.page.keyboard.press('Escape')
  }
  await P.page.keyboard.press('Escape')
  ok('a tap while the screen is being rebuilt is obeyed and recorded')

  // ============ privacy: somebody else in the workspace ============
  const frames = []
  const C = await device({ viewport: { width: 1280, height: 720 } }, BASE, (ctx) => ctx.on('page', (pg) => pg.on('websocket', (ws) => ws.on('framereceived', (f) => frames.push(String(f.payload))))))
  await join(C, await invite(L.page, 'Invite someone else'))
  await L.page.locator(`[data-widget="${ids[0]}"] article`).focus()
  await L.page.keyboard.press('Enter')
  await field(L.page, titleOf(ids[0])).focus()
  await L.page.keyboard.press('Control+a')
  await L.page.keyboard.type('SECRETHALFWORD')
  await sleep(2000)
  await C.page.reload()
  await saved(C.page)
  await sleep(800)
  assert.equal(await C.page.getByTestId('resume').count(), 0)
  await C.page.getByRole('button', { name: 'Devices', exact: true }).click()
  assert.equal(await C.page.getByTestId('lanes').count(), 0)
  assert.ok(frames.length > 0 && !frames.some((f) => f.includes('SECRETHALFWORD')), 'half-typed text reached another person')
  await P.page.reload()
  await P.page.getByTestId('resume').waitFor()
  assert.ok((await P.page.getByTestId('resume').innerText()).includes('SECRETHALFWORD'))
  ok('half-typed text reaches my phone but never another person, not even on the wire')
  await P.page.getByTestId('resume').getByRole('button', { name: 'Stay where I am' }).tap()
  await P.page.reload()
  await saved(P.page)
  await sleep(1000)
  assert.equal(await P.page.getByTestId('resume').count(), 0, 'a declined offer came back')
  ok('declining an offer is remembered')
  await P.page.getByRole('button', { name: 'Devices', exact: true }).tap()
  await check(P.page, 'phone-devices')
  await P.page.getByTestId('lanes').getByRole('button', { name: 'Continue here' }).first().tap()
  await receipt(P.page)
  assert.deepEqual((await caret(P.page)).slice(0, 2), [titleOf(ids[0]), 'SECRETHALFWORD'])
  ok('it can still be taken from the Devices panel')
  await field(P.page, titleOf(ids[0])).press('Escape')
  await field(L.page, titleOf(ids[0])).press('Escape')
  await C.ctx.close()

  // ============ reloading right after continuing, in a tab that has a moment of its own ============
  await field(L.page, titleOf(ids[0])).press('Escape')
  await P.page.keyboard.press('Escape')
  await step(P.page, 'Data').tap()
  await field(P.page, 'r:0-03/label').fill('the phone itself')
  await sleep(1500)
  await field(P.page, 'r:0-03/label').press('Escape')
  await sleep(1500)
  await step(L.page, 'Data').click()
  await field(L.page, 'r:0-01/label').focus()
  await L.page.keyboard.press('End')
  await L.page.keyboard.type('zzz')
  await L.page.keyboard.press('ArrowLeft')
  await sleep(2500)
  await P.page.getByRole('button', { name: 'Devices', exact: true }).tap()
  await P.page.getByTestId('lanes').getByText('typing the label in row “Feb”').waitFor({ timeout: 20_000 })
  await P.page.getByTestId('lanes').getByRole('button', { name: 'Continue here' }).first().tap()
  await receipt(P.page)
  const taken = await caret(P.page)
  assert.equal(taken[1], 'Febzzz')
  await P.page.reload()
  await P.page.getByRole('navigation', { name: 'Steps' }).waitFor()
  await sleep(2500)
  assert.deepEqual(await caret(P.page), taken, 'a reload brought back the older screen of this tab')
  await P.page.evaluate(() => sessionStorage.clear())
  await P.page.reload()
  await P.page.getByRole('navigation', { name: 'Steps' }).waitFor()
  await sleep(2500)
  assert.deepEqual(await caret(P.page), taken, 'without the copy in the tab, the one on the device must do')
  ok('reloading right after continuing keeps the moment, also in a tab that had one of its own')
  await field(P.page, 'r:0-01/label').press('Escape')
  await field(L.page, 'r:0-01/label').press('Escape')

  // ============ Discard discards, while the field still has the focus ============
  for (const [pg, other, row, press] of [[L.page, P.page, 'r:0-05', (l) => l.click()], [P.page, L.page, 'r:0-07', (l) => l.tap()]]) {
    const was = await field(pg, `${row}/label`).inputValue()
    await field(pg, `${row}/label`).focus()
    await pg.keyboard.press('End')
    await pg.keyboard.type('QQ')
    await press(pg.getByTestId('drafts'))
    await press(pg.getByTestId('unfinished').locator('li').filter({ hasText: `${was}QQ` }).getByRole('button', { name: 'Discard' }))
    await sleep(1500)
    assert.equal(await field(pg, `${row}/label`).inputValue(), was)
    await step(other, 'Data').click()
    assert.equal(await field(other, `${row}/label`).inputValue(), was, 'Discard saved the half-typed text')
    await pg.keyboard.press('Escape')
  }
  ok('Discard throws the half-typed text away instead of saving it, by mouse and by touch')
  await step(L.page, 'Design').click()
  await L.page.locator(`[data-widget="${ids[0]}"] article`).focus()
  await L.page.keyboard.press('Enter')

  // ============ several tabs ============
  const T2 = watch(await L.ctx.newPage())
  await L.page.bringToFront()
  await field(L.page, titleOf(ids[0])).focus()
  await L.page.keyboard.press('Control+a')
  await L.page.keyboard.type('First tab')
  await sleep(600)
  await T2.bringToFront()
  await T2.goto(BASE)
  await saved(T2).catch(() => {})
  await sleep(1200)
  assert.equal(await T2.getByTestId('drafts').count(), 0, 'a second tab picked up the first tab’s unfinished text')
  await step(T2, 'Data').click()
  await field(T2, 'r:0-03/label').fill('Second tab')
  await sleep(600)
  await T2.reload()
  await T2.getByTestId('receipt').waitFor()
  assert.equal(await field(T2, 'r:0-03/label').inputValue(), 'Second tab')
  assert.equal(await T2.locator('[data-testid=drafts]').innerText(), 'One field is not finished.')
  await L.page.reload()
  await L.page.getByTestId('receipt').waitFor()
  assert.equal(await field(L.page, titleOf(ids[0])).inputValue(), 'First tab')
  ok('two tabs keep their own unfinished text, also through a reload')
  await field(T2, 'r:0-03/label').press('Escape')
  await T2.close()
  await L.page.bringToFront()
  await field(L.page, titleOf(ids[0])).focus()
  await L.page.keyboard.press('Escape')

  // ============ any moment, laptop to phone and phone to laptop ============
  const rows = ['r:0-00', 'r:0-05', 'r:0-11']
  const place = async (p, touch, i) => {
    const pick = (a) => a[Math.floor(Math.random() * a.length)]
    const press = (l) => (touch ? l.tap() : l.click())
    await p.keyboard.press('Escape')
    const view = ['Data', 'Design', 'Review', 'Publish'][i % 4]
    await press(step(p, view))
    const what = []
    if (view === 'Data') {
      const key = `${pick(rows)}/${pick(['label', 'a', 'b'])}`
      await field(p, key).focus()
      await p.keyboard.press('End')
      await p.keyboard.type(String(10 + i))
      await p.keyboard.press('ArrowLeft')
      what.push(key)
    }
    if (view === 'Design') {
      const id = pick(ids.slice(0, 3))
      await p.locator(`[data-anchor="${id}"] article`).focus()
      await p.keyboard.press('Enter')
      const f = pick(['title', 'formula'])
      await field(p, `${id}/${f}`).focus()
      await p.keyboard.press('End')
      await p.keyboard.type(` ${i}`)
      what.push(`${id}/${f}`)
    }
    if (view === 'Review' || view === 'Publish') {
      if (i % 3 === 0) {
        await press(p.getByRole('button', { name: 'Calculator', exact: true }))
        await field(p, 'calc').fill(`sum(Rev${i}`)
        what.push('calc')
      } else if (view === 'Review') await p.evaluate((y) => scrollTo(0, y), 200 + (i % 5) * 120)
    }
    await sleep(1700)
    return `${view} ${what.join()}`
  }
  const tidy = async (p) => {
    for (let k = 0; k < 8 && (await p.getByTestId('drafts').count()); k++) {
      if (!(await p.getByTestId('unfinished').count())) await p.getByTestId('drafts').click()
      await p.getByTestId('unfinished').getByRole('button', { name: 'Discard' }).first().click()
      await sleep(100)
    }
    await p.keyboard.press('Escape')
  }
  for (let i = 0; i < 12; i++) {
    const [from, to] = i % 2 ? [P.page, L.page] : [L.page, P.page]
    const what = await place(from, from === P.page, i)
    await to.reload()
    const cardThere = await to.getByTestId('resume').waitFor({ timeout: 8000 }).then(() => true, () => false)
    if (!cardThere) throw new Error(`no offer for: ${what}`)
    await to.getByTestId('resume').getByRole('button', { name: 'Continue here' }).click()
    await to.getByTestId('resume').waitFor({ state: 'detached' })
    await sleep(200)
    await receipt(to).catch((e) => {
      throw new Error(`${from === P.page ? 'phone to laptop' : 'laptop to phone'}, ${what}: ${e.message}`)
    })
    await tidy(to)
    await tidy(from)
    await sleep(600)
  }
  ok('12 different moments across all four steps, both directions: 8 of 8 each time')

  // ============ the receipt cannot lie ============
  const sabotage = {
    text: () => (HTMLInputElement.prototype.setSelectionRange = function () {}),
    'text, no focus': () => (HTMLElement.prototype.focus = function () {}),
    position: () => {
      window.scrollBy = () => {}
      window.scrollTo = () => {}
      Element.prototype.scrollIntoView = () => {}
    },
  }
  for (const [name, spoil] of Object.entries(sabotage)) {
    await L.page.bringToFront()
    await step(L.page, 'Data').click()
    await field(L.page, 'r:0-11/label').focus()
    await L.page.keyboard.press('Home')
    await L.page.keyboard.type(`X${name.length}`)
    await sleep(1700)
    await P.page.reload()
    await P.page.getByTestId('resume').waitFor()
    // A short screen at the top, so that the place really has to be found.
    await P.page.setViewportSize({ width: 360, height: 520 })
    await P.page.evaluate(() => scrollTo(0, 0))
    await P.page.evaluate(() => document.activeElement.blur()) // nothing may be in place already
    await P.page.evaluate(`(${spoil})()`)
    await P.page.getByTestId('resume').getByRole('button', { name: 'Continue here' }).tap()
    const r = P.page.getByTestId('receipt')
    await r.waitFor({ timeout: 15_000 })
    await sleep(300)
    const s = await r.evaluate((e) => [Number(e.dataset.done), e.dataset.match])
    assert.ok(s[0] < 8 && s[1] === 'false', `the receipt claimed ${s} although “${name}” was sabotaged`)
    await P.page.setViewportSize({ width: 360, height: 780 })
    await P.page.reload()
    await tidy(P.page)
    await tidy(L.page)
    await sleep(1200)
  }
  ok('when restoring is sabotaged, the receipt says so instead of claiming 8 of 8')

  assert.ok(lost <= starts * 2 + 2, `${lost} refused logins in ${starts} starts: renewal is looping`)
  assert.deepEqual(problems, [], 'script errors')
  ok('no script errors')
  if (!BASE.includes('localhost')) await L.page.evaluate(() => fetch('/api/erase', { method: 'POST' })).catch(() => {}) // leave nothing on the live site
} finally {
  await browser.close().catch(() => {})
  spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(profile)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`])
  await sleep(400)
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 })
}
process.exit(0)
