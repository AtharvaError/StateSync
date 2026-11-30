import { useRef } from 'react'
import { COLUMNS, type Value } from '../engine/op'
import { addColumn, addRow, addSample, MAX_ROWS, remove, useModel, useSession } from './model'
import { parseNumber, TextField } from './TextField'
import { useUi } from './ui'

const number = (v: Value | undefined) => (typeof v === 'number' ? String(v) : '')

export function DataStage() {
  const session = useSession()
  const m = useModel()
  const { drafts } = useUi()
  const table = useRef<HTMLTableElement>(null)

  if (!m.columns.length && !m.rows.length)
    return (
      <section className="max-w-prose">
        <h2 className="text-2xl font-semibold">Start with data</h2>
        <p className="mt-2 text-dim">A dashboard is drawn from a small table. Use the sample year of sales, or begin with an empty table.</p>
        <div className="mt-5 flex flex-wrap gap-3">
          <button className="btn btn-solid" onClick={() => addSample(session)}>Use sample data</button>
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
      <div className="relative mt-4 overflow-x-auto border border-line bg-white" role="region" aria-label="Data table" tabIndex={0}>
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
