// Kills the whole browser process while it is saving, reopens the same profile, and checks that every
// edit it had reported as saved is still there. Usage: node tests/e2e/crash.mjs [rounds]
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'
import { State } from '../../src/engine/state.ts'

const ROUNDS = Number(process.argv[2] ?? 15)
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-'))
const page0 = '<!doctype html><title>crash</title>'
const vite = await createServer({
  configFile: false,
  logLevel: 'error',
  optimizeDeps: { include: ['idb'], noDiscovery: true },
  server: { port: 5199, strictPort: true, host: '127.0.0.1', hmr: false },
  plugins: [{ name: 'blank', configureServer: (s) => void s.middlewares.use('/blank', (_q, r) => (r.setHeader('content-type', 'text/html'), r.end(page0))) }],
})
await vite.listen()

// The stand-in server keeps its log here, outside the browser.
const server = new State('A')
const log = []
let savedTotal = 0
const promised = new Map() // op id -> op, for every edit the page reported as saved

async function open() {
  const ctx = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true })
  const page = ctx.pages()[0] ?? (await ctx.newPage())
  await page.exposeBinding('reportSaved', (_s, op) => void promised.set(op.id, op))
  await page.exposeBinding('sync', (_s, ops) => {
    for (const op of ops) if (server.accept(structuredClone(op)).logged) log.push({ rev: server.rev, op })
    return log
  })
  await page.goto('http://127.0.0.1:5199/blank')
  await page.evaluate(async () => {
    const { Store } = await import('/src/engine/store.ts')
    window.store = await Store.open('ws', { owner: 'A', device: 'A' })
  })
  return { ctx, page }
}
const inside = (page) =>
  page.evaluate(() => ({ pending: window.store.replica.pending, seq: window.store.replica.seq, rev: window.store.replica.state.rev, text: window.store.replica.state.canonical() }))

/** Every Chrome process using this throwaway profile, and no other. */
function killBrowser() {
  const tag = path.basename(profile)
  const r = spawnSync('powershell', ['-NoProfile', '-Command',
    `$p = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${tag}*' }; $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; @($p).Count`], { encoding: 'utf8' })
  return Number(r.stdout.trim())
}

// --- a full disk: one save fails, the next works. There must be no hole after reopening. ---
{
  const { ctx, page } = await open()
  const result = await page.evaluate(async () => {
    const { Store } = await import('/src/engine/store.ts')
    const { State } = await import('/src/engine/state.ts')
    const put = IDBObjectStore.prototype.put
    let failing = ''
    IDBObjectStore.prototype.put = function (...a) {
      if (this.name === failing) throw new DOMException('disk full', 'QuotaExceededError')
      return put.apply(this, a)
    }
    const me = { owner: 'A', device: 'A' }
    const tried = async (p) => p.then(() => 'saved', () => 'failed')
    let s = await Store.open('full', me)
    const steps = []
    const make = async () => steps.push(await tried(s.add(s.replica.edit('w:1', 'alive', true))))
    await make()
    failing = 'pending'
    await make()
    failing = ''
    await make()
    s.close()
    s = await Store.open('full', me)
    const seqs = s.replica.pending.map((o) => o.seq)
    // Same for log lines.
    const st = new State('A')
    const log = s.replica.pending.map((op) => (st.accept(op), { rev: st.rev, op }))
    steps.push(await tried(s.receive(log.slice(0, 1))))
    failing = 'entries'
    steps.push(await tried(s.receive(log.slice(1, 2))))
    failing = ''
    steps.push(await tried(s.receive(log.slice(2, 3))))
    s.close()
    s = await Store.open('full', me)
    const out = { steps, seqs, rev: s.replica.state.rev, left: s.replica.pending.length }
    s.close()
    // The edit is written but its counter is not: nothing of that save may remain.
    s = await Store.open('half', me)
    await tried(s.add(s.replica.edit('w:1', 'alive', true)))
    failing = 'meta'
    out.half = [await tried(s.add(s.replica.edit('w:1', 'alive', false)))]
    failing = ''
    s.close()
    s = await Store.open('half', me)
    out.half.push(s.replica.seq, ...s.replica.pending.map((o) => o.seq))
    s.close()
    IDBObjectStore.prototype.put = put
    return out
  })
  await ctx.close()
  assert.deepEqual(result, { steps: ['saved', 'failed', 'saved', 'saved', 'failed', 'saved'], seqs: [1, 2, 3], rev: 3, left: 0, half: ['failed', 1, 1] })
  console.log('ok   a failed save leaves no hole, and the next save repairs it')
}

// --- two tabs: once a second tab has opened the store, the first can never write again ---
{
  const { ctx, page } = await open()
  const result = await page.evaluate(async () => {
    const { Store } = await import('/src/engine/store.ts')
    const me = { owner: 'A', device: 'A', seq: 0 }
    const counted = await Store.open('counted', { ...me, seq: 7 })
    const first = counted.replica.edit('w:1', 'alive', true).seq
    counted.close()
    const tried = async (p) => p.then(() => 'saved', (e) => e.name)
    const old = await Store.open('two', me)
    const out = [await tried(old.add(old.replica.edit('w:1', 'alive', true)))]
    const fresh = await Store.open('two', me)
    out.push(await tried(old.add(old.replica.edit('app', 'name', 'late write'))))
    out.push(await tried(old.receive([{ rev: 1, op: old.replica.pending[0] }])))
    out.push(await tried(old.rebuild()))
    out.push(await tried(fresh.add(fresh.replica.edit('app', 'name', 'new leader'))))
    old.close()
    fresh.close()
    const again = await Store.open('two', me)
    out.push(again.replica.state.rev, ...again.replica.pending.map((o) => `${o.seq} ${o.value}`))
    // A forgotten log is fetched again; unsent edits and the counter stay.
    await again.receive([{ rev: 1, op: again.replica.pending[0] }])
    await again.rebuild()
    out.push(`in memory ${again.replica.pending.length} unsent`)
    again.close()
    const last = await Store.open('two', me)
    out.push(last.replica.state.rev, last.replica.pending.length, last.replica.seq)
    // The same draft committed twice, as after a crash of the leading tab, is one edit.
    const d = last.replica.draftEdit('app', 'name', 'once')
    out.push(last.replica.commit(d).seq, last.replica.commit(d).seq)
    last.close()
    return [...out, first]
  })
  await ctx.close()
  assert.deepEqual(result, ['saved', 'Fenced', 'Fenced', 'Fenced', 'saved', 0, '1 true', '2 new leader', 'in memory 1 unsent', 0, 1, 2, 3, 3, 8])
  console.log('ok   a tab that lost the lead cannot write, and numbers continue from the server count')
}

let midWrite = 0
for (let round = 1; round <= ROUNDS; round++) {
  const { ctx, page } = await open()
  const now = await inside(page)
  // Everything reported as saved must be in the log or still waiting, with nothing duplicated.
  for (const [id, op] of promised) {
    const waiting = now.pending.filter((p) => p.id === id)
    assert.ok(server.ops.has(id) || waiting.length === 1, `round ${round}: saved edit ${id} (number ${op.seq}) is gone`)
    if (waiting.length) assert.deepEqual(waiting[0], op, 'saved edit came back different')
  }
  const top = Math.max(0, ...[...promised.values()].map((o) => o.seq))
  assert.ok(now.seq >= top, 'the counter went backwards')
  const copy = new State('A')
  for (const e of log.slice(0, now.rev)) copy.accept(structuredClone(e.op))
  assert.equal(now.text, copy.canonical(), 'the saved copy does not match the log')

  // Edit and sync as fast as possible, then pull the plug at a random moment.
  page
    .evaluate(() => {
      const s = window.store
      let n = 0
      const spin = async () => {
        for (;;) {
          const op = s.replica.edit('w:1', n++ === 0 ? 'alive' : 'title', n === 1 ? true : `edit ${n}`)
          await s.add(op)
          void window.reportSaved(op)
          if (n % 7 === 0) await s.receive(await window.sync(s.replica.pending))
        }
      }
      void spin()
    })
    .catch(() => {})
  await new Promise((r) => setTimeout(r, 150 + Math.random() * 1200))
  const before = promised.size
  assert.ok(killBrowser() > 0, 'nothing was killed')
  await ctx.close().catch(() => {})
  if (promised.size > savedTotal) midWrite++
  savedTotal = promised.size
  if (round === 1) assert.ok(before > 0, 'the page saved nothing before the kill')
}

// Final open: finish syncing, and nothing may be missing or doubled.
const { ctx, page } = await open()
await page.evaluate(async () => void (await window.store.receive(await window.sync(window.store.replica.pending))))
const end = await inside(page)
assert.equal(end.pending.length, 0)
assert.equal(end.text, server.canonical())
for (const id of promised.keys()) assert.ok(server.ops.has(id), 'a saved edit never reached the server')
assert.equal(new Set(log.map((e) => e.op.id)).size, log.length, 'an edit was logged twice')
await ctx.close()
await vite.close()
fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
assert.ok(midWrite >= ROUNDS * 0.8, 'too few kills landed while the page was saving')
console.log(`ok   ${ROUNDS} browser kills (${midWrite} while saving), ${promised.size} saved edits, 0 lost, 0 doubled`)
