import { useRef } from 'react'
import { COLUMNS, type Value } from '../engine/op'
import { MAX_FILE, parseTable } from './csv'
import { addColumn, addRow, addSample, importTable, MAX_ROWS, remove, SAMPLES, useModel, useSession, type SampleName } from './model'
import { parseNumber, TextField } from './TextField'
import { toast } from './Toast'
import { useUi } from './ui'

const number = (v: Value | undefined) => (typeof v === 'number' ? String(v) : '')

/** A glance at the shape of a sample's first column. Decoration: the text next to it says what it is. */
function Spark({ values }: { values: number[] }) {
  const [lo, hi] = [Math.min(...values), Math.max(...values)]
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${28 - ((v - lo) / (hi - lo || 1)) * 24}`).join(' ')
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="h-8 w-full" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="var(--color-violet)" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/** A CSV file from this machine in place of the table. A label around a hidden file input: the system opens its own file picker. */
function Upload() {
  const session = useSession()
  async function take(f: File) {
    if (/\.(xlsx?|ods|numbers)$/i.test(f.name)) return toast('Save the sheet as CSV first: in Excel, File, Save As, CSV. In Google Sheets, File, Download, CSV.')
    if (f.size > MAX_FILE) return toast('That file is too large. A table holds up to ' + MAX_ROWS + ' rows.')
    try {
      importTable(session, parseTable(await f.text()), f.name)
    } catch (e) {
      toast('Nothing was loaded. ' + (e instanceof Error ? e.message : 'That file could not be read.'))
    }
  }
  return (
    <label className="btn cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-violet">
      Upload a CSV file
      <input
        type="file"
        accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = '' // the same file again must load again
          if (f) void take(f)
        }}
      />
    </label>
  )
}

export function DataStage() {
  const session = useSession()
  const m = useModel()
  const { drafts } = useUi()
  const table = useRef<HTMLTableElement>(null)

  if (!m.columns.length && !m.rows.length)
    return (
      <section className="glow-card max-w-3xl p-6 sm:p-8">
        <p className="text-sm font-semibold tracking-widest text-teal uppercase">Step 1 of 4</p>
        <h2 className="mt-2 text-3xl font-semibold">Start with data</h2>
        <p className="mt-2 text-dim">A dashboard is drawn from a small table. Use the sample year of sales, upload a CSV file of your own, pick another sample, or begin with an empty table.</p>
        <div className="mt-5 flex flex-wrap gap-3">
          <button className="btn btn-solid" onClick={() => addSample(session)}>Use sample data</button>
          <Upload />
          <button
            className="btn"
            onClick={() => {
              addColumn(session, m)
              addRow(session)
            }}
          >
            Start empty
          </button>
        </div>
        <h3 className="mt-8 text-lg font-semibold">More samples</h3>
        <ul className="mt-3 grid gap-3 sm:grid-cols-3">
          {(Object.keys(SAMPLES) as SampleName[]).filter((k) => k !== 'sales').map((k) => (
            <li key={k}>
              <button className="choice group h-full" onClick={() => addSample(session, k)}>
                <Spark values={SAMPLES[k].rows.map((r) => r[1])} />
                <span className="mt-2 block font-semibold group-hover:text-violet">{SAMPLES[k].name}</span>
                <span className="block text-sm text-dim">{SAMPLES[k].about}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    )

  /** Enter moves down a column, like a spreadsheet. */
  const down = (row: number, col: string) => {
    const next = m.rows[row + 1]
    if (next) table.current?.querySelector<HTMLInputElement>(`[data-field="${next.id}/${col}"]`)?.focus()
  }

  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-2xl font-semibold">Data</h2>
        <div className="flex flex-wrap gap-3">
          <Upload />
          <button className="btn" disabled={m.columns.length >= COLUMNS.length} onClick={() => addColumn(session, m)}>Add column</button>
          <button
            className="btn"
            disabled={m.rows.length >= MAX_ROWS}
            onClick={() => {
              const r = addRow(session)
              requestAnimationFrame(() => requestAnimationFrame(() => table.current?.querySelector<HTMLInputElement>(`[data-field="${r}/label"]`)?.focus()))
            }}
          >
            Add row
          </button>
        </div>
      </div>
      <div className="relative mt-4 overflow-x-auto rounded-2xl border border-line bg-white shadow-sm" role="region" aria-label="Data table" tabIndex={0}>
        <table ref={table} className="w-full border-collapse">
          <thead>
            <tr>
              <th scope="col" className="sticky left-0 z-10 min-w-24 border-r border-line bg-paper px-3 text-left text-sm">Label</th>
              {m.columns.map((c, i) => (
                <th key={c.key} scope="col" className="min-w-24 sm:min-w-32 border-r border-line bg-paper p-0">
                  <TextField entity="app" field={`col-${c.key}`} label={`Name of column ${i + 1}`} hideLabel max={30} bare className="font-semibold" />
                </th>
              ))}
              <th scope="col" className="w-12 bg-paper"><span className="sr-only">Delete</span></th>
            </tr>
          </thead>
          <tbody>
            {m.rows.map((r, i) => (
              <tr key={r.id} data-anchor={r.id} className="border-t border-line">
                <th scope="row" className="sticky left-0 z-10 border-r border-line bg-white p-0 font-normal">
                  <TextField entity={r.id} field="label" label={`Label of row ${i + 1}`} hideLabel max={60} bare onEnter={() => down(i, 'label')} />
                </th>
                {m.columns.map((c) => (
                  <td key={c.key} className="border-r border-line p-0">
                    <TextField entity={r.id} field={c.key} label={`${c.name}, ${r.label || `row ${i + 1}`}`} hideLabel max={20} inputMode="decimal" parse={parseNumber} show={number} bare className="text-right" onEnter={() => down(i, c.key)} />
                  </td>
                ))}
                <td className="p-0 text-center">
                  <button className="min-h-11 min-w-11 text-dim" aria-label={`Delete row ${r.label || i + 1}`} onClick={() => remove(session, r.id, `Row ${r.label || i + 1}`)}>×</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {m.rows.length >= MAX_ROWS && <p className="mt-2 text-sm text-dim">A table holds up to {MAX_ROWS} rows.</p>}
      {Object.keys(drafts).length > 0 && <p className="mt-2 text-sm text-dim">Press Enter or leave a cell to save it. Escape restores the old value.</p>}
    </section>
  )
}
