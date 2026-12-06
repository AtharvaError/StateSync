// A table from a CSV file on this machine. The file is untrusted: everything is checked and cut to the sizes the workspace allows.
import { COLUMNS } from '../engine/op'
import { MAX_ROWS } from './model'
import { parseNumber } from './TextField'

export type Table = { columns: string[]; rows: [string, ...(number | '')[]][]; notes: string[] }
export const MAX_FILE = 1_000_000

/** RFC 4180, plus the semicolons and tabs that spreadsheets in many countries write instead of commas. */
export function cells(text: string): string[][] {
  text = text.replace(/^﻿/, '') // the mark Excel puts at the start of a UTF-8 file
  const first = text.split(/\r?\n/, 1)[0] ?? ''
  const sep = [',', ';', '\t'].reduce((best, s) => (first.split(s).length > first.split(best).length ? s : best), ',')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') cell += c, i++
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"' && cell === '') quoted = true
    else if (c === sep) row.push(cell), (cell = '')
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell), rows.push(row), (row = []), (cell = '')
    } else cell += c
  }
  if (cell !== '' || row.length) row.push(cell), rows.push(row)
  return rows.filter((r) => r.some((x) => x.trim() !== ''))
}

/** A number as people write them in a spreadsheet: "1,200", "$1,200", "12%", " 7 ". Anything else is not a number. */
function num(text: string): number | '' | null {
  const p = parseNumber(text.replace(/^\s*[$€£₹¥]\s*/, '').replace(/\s*%\s*$/, ''))
  return p.ok ? (p.value as number | '') : null
}

/** First column: labels. Next columns: numbers, as many as the workspace allows (COLUMNS). A first row that is not all numbers is the header. */
export function parseTable(text: string): Table {
  const all = cells(text)
  if (!all.length) throw new Error('That file is empty.')
  const width = Math.max(...all.map((r) => r.length))
  if (width < 2) throw new Error('The file needs a first column of labels and at least one column of numbers.')
  const header = all[0]!.slice(1).some((x) => x.trim() !== '' && num(x) === null)
  const body = header ? all.slice(1) : all
  if (!body.length) throw new Error('That file has a header but no rows.')
  const used = Math.min(width - 1, COLUMNS.length)
  const notes: string[] = []
  let cut = false
  const clip = (s: string, max: number) => {
    const t = s.trim()
    if (t.length > max) cut = true
    return t.slice(0, max)
  }
  const columns = Array.from({ length: used }, (_, i) => clip((header ? all[0]![i + 1] : '') ?? '', 30) || `Column ${i + 1}`)
  let bad = 0
  const rows = body.slice(0, MAX_ROWS).map((r): Table['rows'][number] => [
    clip(r[0] ?? '', 60),
    ...Array.from({ length: used }, (_, i) => {
      const v = num(r[i + 1] ?? '')
      if (v === null) bad++
      return v ?? ''
    }),
  ])
  if (width - 1 > COLUMNS.length) notes.push(`Only the first ${COLUMNS.length} columns of numbers were used.`)
  if (body.length > MAX_ROWS) notes.push(`Only the first ${MAX_ROWS} rows were used.`)
  if (bad) notes.push(`${bad} ${bad === 1 ? 'cell was' : 'cells were'} not a number and left empty.`)
  if (cut) notes.push('Some names were too long and were shortened.')
  return { columns, rows, notes }
}
