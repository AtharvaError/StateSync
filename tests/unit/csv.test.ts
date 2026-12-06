// Files from people's machines: spreadsheets write CSV in many dialects, and some files are not tables at all.
import { describe, expect, it } from 'vitest'
import { parseTable } from '../../src/app/csv.ts'

describe('parseTable', () => {
  it('reads Excel-style CSV: byte order mark, CRLF, quotes, commas in numbers, currency and percent', () => {
    const t = parseTable('﻿Month,"Revenue, $",Cost\r\nJan,"1,200",$300\r\n\r\n"Feb ""best""",12%,abc\r\n')
    expect(t.columns).toEqual(['Revenue, $', 'Cost'])
    expect(t.rows).toEqual([['Jan', 1200, 300], ['Feb "best"', 12, '']])
    expect(t.notes).toEqual(['1 cell was not a number and left empty.'])
  })
  it('reads semicolons and tabs, and a file without a header', () => {
    expect(parseTable('Tag;Wert\nMo;5\n').rows).toEqual([['Mo', 5]])
    expect(parseTable('a\tb\tc\nx\t1\t2').columns).toEqual(['b', 'c'])
    const t = parseTable('1,2\n3,4')
    expect(t.columns).toEqual(['Column 1'])
    expect(t.rows).toEqual([['1', 2], ['3', 4]])
  })
  it('keeps to the size of a workspace table and says what it left out', () => {
    const wide = parseTable('L,a,b,c,d,e,f,g,h,i,j,k,l\nx,1,2,3,4,5,6,7,8,9,10,11,12')
    expect(wide.columns).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'])
    expect(wide.rows).toEqual([['x', 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]])
    expect(wide.notes).toEqual(['Only the first 10 columns of numbers were used.'])
    const long = parseTable(['L,v', ...Array.from({ length: 70 }, (_, i) => `r${i},${i}`)].join('\n'))
    expect(long.rows.length).toBe(50)
    expect(long.notes).toEqual(['Only the first 50 rows were used.'])
    const named = parseTable(`L,${'n'.repeat(40)}\n${'x'.repeat(80)},1`)
    expect([named.columns[0]!.length, named.rows[0]![0].length]).toEqual([30, 60])
    expect(named.notes).toContain('Some names were too long and were shortened.')
    expect(parseTable('L,v\nx,1e13').rows).toEqual([['x', '']]) // too large for a cell
  })
  it('refuses what is not a table', () => {
    expect(() => parseTable('')).toThrow('empty')
    expect(() => parseTable('just,one\n')).toThrow('no rows')
    expect(() => parseTable('only labels\nmore')).toThrow('at least one column of numbers')
  })
})
