// If drawing the screen fails, the work is still stored. Say so, and offer the two things that help.
import { Component, type ReactNode } from 'react'
import { saveCopy } from './model'

export class Broken extends Component<{ children: ReactNode }, { why: string }> {
  override state = { why: '' }
  static getDerivedStateFromError(e: unknown) {
    return { why: e instanceof Error ? e.message : 'unknown' }
  }
  override render() {
    if (!this.state.why) return this.props.children
    return (
      <main role="alert" className="mx-auto max-w-prose px-4 py-16">
        <h1 className="text-2xl font-semibold">This screen could not be drawn</h1>
        <p className="mt-2">Your work is stored and was not touched. Reloading usually helps.</p>
        <p className="mt-2 text-sm break-words text-dim">{this.state.why}</p>
        <div className="mt-5 flex flex-wrap gap-3">
          <button className="btn btn-solid" onClick={() => location.reload()}>Reload</button>
          <button className="btn" onClick={saveCopy}>Save a copy</button>
        </div>
      </main>
    )
  }
}
