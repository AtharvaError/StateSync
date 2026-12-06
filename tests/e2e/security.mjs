// Phase 8 end to end: the security table, row by row, in real browsers, and the chaos panel. What needs no browser is in
// attack.mjs and the unit tests. Usage: node tests/e2e/security.mjs [baseUrl]   SHOTS=dir
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const SHOTS = process.env.SHOTS
const axe = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const ok = (n) => console.log('ok  ', n)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'security-'))
const problems = []
const pages = []
const browser = await chromium.launch({ channel: 'chrome' })
const PHONE = { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' }
async function device(options = { viewport: { width: 1280, height: 800 } }, url = BASE) {
  const ctx = await browser.newContext({ ...options, acceptDownloads: true })
  const page = await ctx.newPage()
  pages.push(page)
  page.setDefaultTimeout(20_000)
  page.on('pageerror', (e) => problems.push(String(e)))
  await page.goto(url)
  return { ctx, page }
}
const field = (p, key) => p.locator(`[data-field="${key}"]`)
const stage = (p, name) => p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: new RegExp(name) }).click()
const online = (p) => p.getByTestId('link').and(p.locator('[data-link=live],[data-link=http]')).waitFor()
const synced = async (p) => {
  await online(p)
  await p.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor()
}
const write = async (p, key, value) => {
  await field(p, key).fill(value)
  await field(p, key).press('Enter')
}
const until = async (what, test, ms = 25_000) => {
  let got
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if ((got = await test().catch((e) => String(e))) === true) return
  throw new Error(`${what}: ${JSON.stringify(got)}`)
}
const panel = async (p, name) => {
  if (!(await p.getByRole('complementary', { name }).count())) await p.getByRole('button', { name, exact: true }).click()
}
async function invite(p, kind = 'Add my device') {
  await panel(p, 'Devices')
  await p.getByRole('button', { name: kind }).click()
  const link = await p.getByTestId('invite').getAttribute('data-link')
  await p.keyboard.press('Escape')
  return link
}
const join = async (d, link) => {
  await d.page.goto('about:blank')
  await d.page.goto(link)
  await d.page.getByRole('button', { name: 'Join' }).click()
}
const codeOf = (p) => p.getByTestId('code').filter({ hasText: /\d/ }).innerText()
const asking = (p) => p.getByTestId('asking')
async function check(page, name) {
  await sleep(150)
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
  const screen = page.viewportSize().width
  const r = await page.evaluate((w) => ({
    over: Math.max(innerWidth, document.documentElement.scrollWidth) - w,
    small: [...document.querySelectorAll('button, select')].filter((e) => e.getBoundingClientRect().height > 0 && (e.getBoundingClientRect().height < 43.5 || e.getBoundingClientRect().width < 43.5)).map((e) => e.outerHTML.slice(0, 90)),
  }), screen)
  assert.ok(r.over <= 0, `${name}: page is ${r.over}px too wide`)
  assert.deepEqual(r.small, [], `${name}: too small to tap`)
  await page.evaluate(axe)
  const v = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] })).violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`))
  assert.deepEqual(v, [], `${name}: accessibility`)
}

try {
  const L = await device()
  await L.page.getByRole('button', { name: 'Create a workspace' }).click()
  await L.page.getByRole('button', { name: 'Use sample data' }).click()
  await synced(L.page)

  // ============ row: stolen pairing code ============
  const link = await invite(L.page)
  await field(L.page, 'app/name').focus()
  await L.page.keyboard.press('End')
  await L.page.keyboard.type(' half')
  const thief = await device()
  await join(thief, link)
  const thiefCode = await codeOf(thief.page)
  await asking(L.page).waitFor()
  assert.equal(await asking(L.page).getAttribute('data-code'), thiefCode, 'the two screens show different numbers')
  assert.deepEqual(await L.page.evaluate(() => [document.activeElement.dataset.field, document.activeElement.value]), ['app/name', 'Yearly sales half'], 'the question took the focus away from someone typing')
  await check(L.page, 'laptop-1-asking')
  await check(thief.page, 'thief-1-waiting')
  // The real phone comes second: its code is used up, so it shows no number. That is how the person notices.
  const P = await device(PHONE)
  await join(P, link)
  await P.page.getByText('already used or is older').waitFor()
  assert.equal(await P.page.getByTestId('code').count(), 0)
  await sleep(1500)
  assert.ok(!(await thief.page.locator('body').innerText()).includes('Yearly sales'), 'the thief sees the dashboard without being let in')
  const read = await thief.page.evaluate(async () => (await (await fetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ v: 2, n: 1, rev: 0, ops: [], lanes: 0, beam: '' }) })).json()))
  assert.deepEqual([read.me, read.entries, read.lanes, read.beam, read.people], ['waiting', [], undefined, undefined, undefined])
  await asking(L.page).getByRole('button', { name: 'Refuse' }).click()
  await asking(L.page).waitFor({ state: 'detached' })
  await thief.page.getByText('This device was not let in.').waitFor()
  assert.ok(!(await thief.page.locator('body').innerText()).includes('Yearly sales'))
  ok('stolen code: the thief waits behind a number, sees nothing, is refused; the real phone notices at once')

  await join(P, await invite(L.page))
  const code = await codeOf(P.page)
  await check(P.page, 'phone-1-waiting')
  assert.match(code, /^\d{3} \d{3}$/)
  assert.equal(await asking(L.page).getAttribute('data-code'), code)
  // Nothing happens by itself, and not by Enter or Escape either.
  await L.page.locator('body').press('Escape')
  await sleep(2500)
  assert.equal(await P.page.getByTestId('code').count(), 1)
  await asking(L.page).getByRole('button', { name: 'Same number, let it in' }).click()
  await synced(P.page)
  await until('phone sees it', async () => (await field(P.page, 'app/name').inputValue()).startsWith('Yearly sales'))
  ok('the right device: same six digits on both screens, let in only by pressing the button')

  // ============ row: XSS ============
  const bombs = ['<img src=x onerror="window.__x=1">', '"><script>window.__x=1</script>', "'-window.__x=1-'", '<svg onload=window.__x=1>', 'javascript:window.__x=1']
  await write(L.page, 'app/name', bombs[0])
  await write(L.page, 'app/col-a', '<b onclick=__x=1>')
  for (let i = 0; i < 4; i++) await write(L.page, `r:0-0${i}/label`, bombs[i + 1].slice(0, 60))
  await L.page.getByRole('button', { name: 'Continue to design' }).click()
  for (const t of ['Add Bars', 'Add Table', 'Add Line', 'Add Number']) await L.page.getByRole('button', { name: t }).click()
  for (const [i, w] of (await L.page.locator('[data-widget]').evaluateAll((e) => e.map((x) => x.dataset.widget))).entries()) {
    await L.page.locator(`[data-widget="${w}"] article`).focus()
    await L.page.keyboard.press('Enter')
    await write(L.page, `${w}/title`, bombs[i])
    await write(L.page, `${w}/formula`, i === 3 ? 'count(Cost)' : 'Cost')
  }
  await synced(L.page)
  for (const s of ['Data', 'Design', 'Review']) {
    await stage(L.page, s)
    await stage(P.page, s)
    await sleep(300)
  }
  await stage(L.page, 'Publish')
  await L.page.getByRole('main').getByRole('button', { name: 'Publish', exact: true }).click()
  const published = L.page.getByTestId('published')
  await published.waitFor()
  const url = await published.getByRole('link').getAttribute('href')
  const V = await device(undefined, url)
  await V.page.getByTestId('public').waitFor()
  await V.page.getByRole('button', { name: 'Show as tables' }).click()
  await sleep(500)
  for (const d of [L, P, V]) assert.equal(await d.page.evaluate(() => window.__x), undefined, 'injected code ran')
  assert.equal(await V.page.getByRole('heading', { level: 1 }).innerText(), bombs[0])
  assert.equal(await V.page.title(), bombs[0])
  assert.equal(await V.page.locator('main img, main script, main svg[onload]').count(), 0)
  ok('XSS: hostile names, labels, columns, titles and formulas are shown as text everywhere, also on the public page')

  // Even if something slipped through, the policy stops it.
  for (const d of [L, V]) {
    const r = await d.page.evaluate(async () => {
      const seen = []
      document.addEventListener('securitypolicyviolation', (e) => seen.push(e.effectiveDirective))
      const s = document.createElement('script')
      s.textContent = 'window.__y = 1'
      document.body.append(s)
      const b = document.createElement('button')
      b.setAttribute('onclick', 'window.__y = 2')
      document.body.append(b)
      b.click()
      b.remove()
      // From the page's own loop: what a test tool runs directly is exempt from the policy.
      const evaled = await new Promise((r) => setTimeout(() => { try { (0, eval)('1'); r('ran') } catch { r('blocked') } }, 50))
      const out = await fetch('https://example.com/steal', { mode: 'no-cors' }).then(() => 'sent', () => 'blocked')
      const img = await new Promise((r) => { const i = new Image(); i.onload = () => r('sent'); i.onerror = () => r('blocked'); i.src = 'https://example.com/x.png' })
      const f = await new Promise((r) => { const i = document.createElement('iframe'); i.src = 'https://example.com/'; document.body.append(i); setTimeout(() => { i.remove(); r(seen.includes('frame-src') ? 'blocked' : 'loaded') }, 400) })
      return { y: window.__y, evaled, out, img, f, seen: seen.length }
    })
    assert.deepEqual([r.y, r.evaled, r.out, r.img, r.f], [undefined, 'blocked', 'blocked', 'blocked', 'blocked'])
  }
  const outside = await browser.newContext()
  const evil = await outside.newPage()
  await evil.route('https://evil.example/', (r) => r.fulfill({ contentType: 'text/html', body: `<iframe src="${BASE}/"></iframe>` }))
  await evil.goto('https://evil.example/').catch(() => {})
  await sleep(1500)
  const inner = evil.frames().find((f) => f !== evil.mainFrame())
  assert.ok(!inner || !(await inner.locator('body').innerText().catch(() => '')).includes('Create a workspace'), 'the app can be put into a frame on another site')
  await outside.close()
  ok('the policy blocks inline scripts, handlers, eval, sending data elsewhere, and being framed by another site')

  // ============ row: headers ============
  const head = async (p) => (await fetch(BASE + p)).headers
  const home = await head('/')
  for (const [k, v] of [['content-security-policy', "default-src 'none'"], ['x-content-type-options', 'nosniff'], ['referrer-policy', 'no-referrer'], ['cross-origin-opener-policy', 'same-origin'], ['strict-transport-security', 'max-age'], ['permissions-policy', 'microphone=()']]) assert.ok((home.get(k) ?? '').includes(v), `/ lacks ${k}`)
  for (const p of ['/api/health', '/api/me', '/api/nope', `/api/page/${'0'.repeat(32)}`]) {
    const h = await head(p)
    assert.equal(h.get('x-content-type-options'), 'nosniff', p)
    assert.ok(h.get('content-security-policy').includes("default-src 'none'"), p)
  }
  ok('security headers on pages and on every API answer')

  // ============ row: sensitive data in captured state ============
  {
    await stage(L.page, 'Data')
    const sent = []
    L.page.on('request', (r) => sent.push(r.postData() ?? ''))
    await L.page.evaluate(() => {
      const send = WebSocket.prototype.send
      window.__sent = []
      WebSocket.prototype.send = function (d) { window.__sent.push(String(d)); return send.call(this, d) }
      const f = document.createElement('form')
      f.id = 'probe'
      f.innerHTML = '<label>p<input type="password" name="password"></label><label>c<input name="card" autocomplete="cc-number"></label><textarea name="note"></textarea>'
      document.querySelector('main').prepend(f)
    })
    for (const n of ['password', 'card', 'note']) {
      await L.page.locator(`#probe [name=${n}]`).click()
      await L.page.keyboard.type(`SECRET-${n}-4111`)
      await sleep(1300)
    }
    await field(L.page, 'r:0-05/label').focus()
    await L.page.keyboard.type('x')
    await sleep(1600)
    const kept = await L.page.evaluate(async () => {
      const out = [...window.__sent, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })]
      for (const { name } of await indexedDB.databases()) {
        const db = await new Promise((r) => { const q = indexedDB.open(name); q.onsuccess = () => r(q.result) })
        for (const s of db.objectStoreNames) {
          const all = await new Promise((r) => { const g = db.transaction(s).objectStore(s).getAll(); g.onsuccess = () => r(g.result) })
          try { out.push(JSON.stringify(all)) } catch { /* keys */ }
        }
        db.close()
      }
      return out.join('\n')
    })
    assert.ok(kept.includes('"caret"'), 'nothing was captured at all, so this proves nothing')
    assert.ok(!kept.includes('SECRET-') && !sent.join('\n').includes('SECRET-'), 'text from a field that was not opted in was captured')
    const cookies = await L.page.evaluate(() => document.cookie)
    assert.equal(cookies, '', 'scripts can read a cookie')
    await L.page.evaluate(() => document.querySelector('#probe').remove())
    await field(L.page, 'r:0-05/label').focus()
    await L.page.keyboard.press('Escape')
    ok('captured state: passwords, card numbers and other fields that did not opt in are never stored or sent; no cookie is readable')
  }

  // ============ row: stale permissions, and a revoked device that comes back ============
  await stage(P.page, 'Data')
  await P.ctx.setOffline(true)
  await P.page.getByTestId('link').and(P.page.locator('[data-link=offline]')).waitFor()
  await write(P.page, 'r:0-07/label', 'Made after removal')
  await panel(L.page, 'Devices')
  await L.page.getByRole('combobox', { name: 'What your Android phone may do' }).selectOption({ label: 'No access' })
  await L.page.getByRole('button', { name: 'Apply' }).click()
  await L.page.getByRole('button', { name: 'Apply' }).waitFor({ state: 'detached' })
  await synced(L.page)
  await P.ctx.setOffline(false)
  await P.page.getByText('Access was removed').waitFor()
  await L.page.getByRole('button', { name: '1 to decide' }).click()
  await L.page.getByTestId('held').getByText('Made after removal').waitFor()
  assert.notEqual(await field(L.page, 'r:0-07/label').inputValue(), 'Made after removal')
  await L.page.getByTestId('held').getByRole('button', { name: /^Refuse/ }).click()
  ok('a removed device comes back with edits: held for the owner, never applied by themselves')
  await P.page.evaluate(() => new Promise((r) => { const q = indexedDB.open('ss-moments'); q.onerror = r; q.onsuccess = () => r(q.result.close()) }))
  await P.page.reload()
  await P.page.getByText('Access was removed').waitFor()
  assert.equal(await P.page.getByRole('button', { name: /^Publish again$/ }).count(), 0)
  ok('stale permissions: reloading brings back the moment, but the rights are asked from the server')

  // ============ row: all devices lost ============
  await panel(L.page, 'Devices')
  await L.page.getByRole('button', { name: 'Make a recovery code' }).click()
  const recovery = await L.page.getByTestId('recovery').innerText()
  assert.match(recovery, /\/#recover\.[0-9a-f]{32}\.[0-9a-f]{32}$/)
  await check(L.page, 'laptop-2-recovery')
  await L.page.keyboard.press('Escape')
  await synced(L.page)
  const N = await device(undefined, recovery)
  await check(N.page, 'new-1-recover')
  await N.page.getByRole('button', { name: 'Recover', exact: true }).click()
  await synced(N.page)
  assert.ok(!N.page.url().includes('recover'))
  await until('data is back', async () => (await field(N.page, 'app/name').inputValue()) === bombs[0])
  await L.page.getByTestId('link').and(L.page.locator('[data-link=signed-out]')).waitFor()
  await write(N.page, 'app/name', 'Recovered')
  await synced(N.page)
  const again = await device(undefined, recovery)
  await again.page.getByRole('button', { name: 'Recover', exact: true }).click()
  await again.page.getByText('already used, or a newer one was made').waitFor()
  ok('all devices lost: a recovery code opens the workspace once, the lost device is signed out, a second use fails')

  // ============ chaos panel ============
  assert.equal(await N.page.getByTestId('chaos').count(), 0, 'the chaos panel is shown without ?chaos')
  const C = await device(undefined, `${BASE}/?chaos`)
  await C.page.getByRole('button', { name: 'Create a workspace' }).click()
  await C.page.getByRole('button', { name: 'Use sample data' }).click()
  await synced(C.page)
  const D = await device(PHONE, `${BASE}/?chaos`)
  await join(D, await invite(C.page))
  await codeOf(D.page)
  await asking(C.page).getByRole('button', { name: 'Same number, let it in' }).click()
  await synced(D.page)
  for (const p of [C.page, D.page]) await p.getByTestId('chaos').getByRole('button', { name: /^Chaos/ }).click()
  await check(C.page, 'chaos-1-laptop')
  await check(D.page, 'chaos-2-phone')
  const toggle = (p, name) => p.getByTestId('chaos').getByRole('button', { name }).click()
  const verdict = async (p) => {
    await p.getByRole('button', { name: 'Was anything lost?' }).click()
    await p.getByTestId('verdict').filter({ hasText: /edits|cannot|answered/ }).waitFor()
    return p.getByTestId('verdict').innerText()
  }
  const fine = async (p, why) => until(why, async () => {
    const v = await verdict(p)
    return /, 0 of them twice\. .* 0 waiting and 0 lost\. This device is identical\.$/.test(v) ? true : v
  }, 60_000)
  await stage(C.page, 'Data')
  await stage(D.page, 'Data')
  let n = 0
  for (const fault of ['Lose a third of all messages', 'Send everything twice', 'Deliver out of order', 'Clock one day wrong', 'Cut the network']) {
    await toggle(C.page, fault)
    if (n % 2) await toggle(D.page, fault)
    for (let i = 0; i < 4; i++) {
      await write(C.page, `r:0-0${i}/label`, `C ${n} ${i}`)
      await write(D.page, `r:0-0${i + 5}/label`, `D ${n} ${i}`)
      await sleep(200)
    }
    if (fault === 'Cut the network') await C.page.getByTestId('link').and(C.page.locator('[data-link=offline]')).waitFor()
    await toggle(C.page, fault)
    if (n % 2) await toggle(D.page, fault)
    await fine(C.page, `${fault}, laptop`)
    await fine(D.page, `${fault}, phone`)
    n++
  }
  ok('chaos: messages lost, doubled, reordered, a wrong clock, no network: nothing lost, nothing twice, both identical')
  for (const f of ['Lose a third of all messages', 'Send everything twice', 'Deliver out of order', 'Clock one day wrong']) for (const p of [C.page, D.page]) await toggle(p, f)
  for (let k = 0; k < 3; k++) {
    await write(C.page, 'r:0-02/label', `before crash ${k}`)
    await C.page.getByTestId('saved').filter({ hasText: /^(All|Saved)/ }).waitFor()
    await field(C.page, 'r:0-03/label').focus()
    await C.page.keyboard.type(`half ${k}`)
    await sleep(500)
    await Promise.all([C.page.waitForEvent('load'), toggle(C.page, 'Crash this tab')])
    await C.page.getByRole('navigation', { name: 'Steps' }).waitFor()
    assert.ok((await field(C.page, 'r:0-03/label').inputValue()).includes(`half ${k}`), 'half-typed text did not survive the crash')
    assert.equal(await field(C.page, 'r:0-02/label').inputValue(), `before crash ${k}`)
    await field(C.page, 'r:0-03/label').focus()
    await C.page.keyboard.press('Escape')
    await C.page.getByTestId('chaos').getByRole('button', { name: /^Chaos/ }).click()
  }
  for (const f of ['Lose a third of all messages', 'Send everything twice', 'Deliver out of order', 'Clock one day wrong']) for (const p of [C.page, D.page]) await toggle(p, f)
  await fine(C.page, 'everything at once, laptop')
  await fine(D.page, 'everything at once, phone')
  ok('chaos: all faults at once and three crashes while typing: nothing lost, half-typed text still there')

  await toggle(C.page, 'Fill the disk')
  await write(C.page, 'r:0-04/label', 'No room')
  await C.page.getByText('Not saved: the storage of this device is full').waitFor()
  const [copy] = await Promise.all([C.page.waitForEvent('download'), C.page.getByRole('button', { name: 'Save a copy' }).click()])
  await copy.saveAs(path.join(dir, 'copy.json'))
  assert.ok(fs.readFileSync(path.join(dir, 'copy.json'), 'utf8').includes('No room'))
  await toggle(C.page, 'Fill the disk')
  await write(C.page, 'r:0-05/label', 'Room again')
  await fine(C.page, 'after a full disk')
  await until('the edit from the full disk arrived too', async () => (await field(D.page, 'r:0-04/label').inputValue()) === 'No room' && (await field(D.page, 'r:0-05/label').inputValue()) === 'Room again')
  ok('chaos: a full disk is said plainly, a copy can be saved, and nothing is missing once there is room')

  await C.page.getByRole('button', { name: 'Leave chaos mode' }).click()
  await C.page.getByRole('navigation', { name: 'Steps' }).waitFor()
  assert.equal(await C.page.getByTestId('chaos').count(), 0)
  assert.deepEqual(problems.filter((p) => !/Failed to fetch/.test(p)), [], 'script errors')
  ok('leaving chaos mode, and no script errors')
  if (!BASE.includes('localhost')) await C.page.evaluate(() => fetch('/api/erase', { method: 'POST' })).catch(() => {}) // leave nothing on the live site
  if (!BASE.includes('localhost')) await N.page.evaluate(() => fetch('/api/erase', { method: 'POST' })).catch(() => {}) // leave nothing on the live site
} catch (e) {
  console.log(e)
  for (const p of pages) if (!p.isClosed()) console.log('---', (await Promise.race([p.locator('body').innerText().catch(String), sleep(2000)]) ?? 'no answer').replace(/\s+/g, ' ').slice(0, 450))
  if (SHOTS) for (const [i, p] of pages.entries()) await p.screenshot({ path: path.join(SHOTS, `fail-${i}.png`) }).catch(() => {})
  process.exitCode = 1
} finally {
  await browser.close().catch(() => {})
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 })
}
process.exit(process.exitCode ?? 0)
