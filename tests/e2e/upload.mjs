// A CSV file from this machine becomes the table, replaces it later, and one Undo brings the old one back.
// Usage: node tests/e2e/upload.mjs [baseUrl]
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const browser = await chromium.launch({ channel: 'chrome' })
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
const p = await ctx.newPage()
p.setDefaultTimeout(20_000)
const saved = () => p.getByTestId('saved').filter({ hasText: 'All changes synced.' }).waitFor({ timeout: 30_000 })
const file = (name, text) => p.getByLabel('Upload a CSV file').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(text) })
const labels = () => p.locator('[data-field$="/label"]').evaluateAll((e) => e.map((x) => x.value))
const heads = () => p.getByRole('region', { name: 'Data table' }).locator('thead input').evaluateAll((e) => e.map((x) => x.value))
/** Edits are saved one after another, so the table fills in over a moment, longer over a real network. */
const until = async (read, want) => {
  let got
  for (let i = 0; i < 40; i++) {
    got = await read()
    if (JSON.stringify(got) === JSON.stringify(want)) return
    await p.waitForTimeout(250)
  }
  assert.deepEqual(got, want)
}
let failed = 0
try {
  await p.goto(BASE)
  await p.getByRole('button', { name: 'Create a workspace' }).click()
  await file('shop.csv', '﻿Product,Sold,"Price, $"\r\nMugs,"1,250",$12\r\nCaps,830,15\r\nBags,410,oops\r\n')
  await p.getByRole('region', { name: 'Data table' }).waitFor()
  await saved()
  await until(labels, ['Mugs', 'Caps', 'Bags'])
  await until(heads, ['Sold', 'Price, $'])
  await until(() => p.locator('[data-field="app/name"]').inputValue(), 'shop')
  assert.equal(await p.getByText('1 cell was not a number and left empty.').count(), 1, 'the bad cell was not mentioned')
  await until(() => p.locator(`[data-field$="/a"]`).first().inputValue(), '1250')

  // Over the existing table, then back.
  await file('week.csv', 'Day;Visits\nMon;5\nTue;7\n')
  await saved()
  await until(labels, ['Mon', 'Tue'])
  await until(heads, ['Visits'])
  await p.getByRole('button', { name: 'Undo' }).last().click()
  await saved()
  await until(labels, ['Mugs', 'Caps', 'Bags'])
  await until(heads, ['Sold', 'Price, $'])

  // More than four columns: the table, the server and a reload all keep the sixth.
  await file('wide.csv', 'Day,A,B,C,D,E,F\nMon,1,2,3,4,5,6\n')
  await saved()
  await until(heads, ['A', 'B', 'C', 'D', 'E', 'F'])
  await p.reload()
  await until(() => p.locator('[data-field$="/f"]').first().inputValue().catch(() => ''), '6')
  // The Undo toast is gone after a reload, so the table is put back by another upload.
  await file('shop2.csv', 'Product,Sold,"Price, $"\nMugs,1250,12\nCaps,830,15\nBags,410,\n')
  await saved()
  await until(heads, ['Sold', 'Price, $'])

  // Not a table, and not CSV: nothing changes, and it says why.
  await file('notes.csv', 'just some words')
  await p.getByText(/Nothing was loaded/).waitFor()
  await p.getByLabel('Upload a CSV file').setInputFiles({ name: 'book.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('PK') })
  await p.getByText(/Save the sheet as CSV first/).waitFor()
  await until(labels, ['Mugs', 'Caps', 'Bags'])
  console.log('ok   a CSV file becomes the table, replaces it, is undone, and bad files change nothing')
} catch (e) {
  failed++
  console.log('FAIL', String(e.message ?? e).split('\n')[0].slice(0, 300))
}
await browser.close()
process.exit(failed ? 1 : 0)
