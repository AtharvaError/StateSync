import { useEffect, useState } from 'react'
import { encode } from '../sync/beam'
import { Codes } from './Codes'

const SIZES = [10, 50, 200] // edits per test payload

// Looks like a real offline session, and is different every time.
function sample(edits: number) {
  const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)]!
  const ops = Array.from({ length: edits }, (_, seq) => ({
    id: crypto.randomUUID().slice(0, 13),
    seq,
    entity: `w${Math.floor(Math.random() * 12)}`,
    field: pick(['title', 'x', 'y', 'color', 'formula']),
    value: Math.random() < 0.5 ? pick(['Revenue by region', 'Churn cohort', 'Q4 target']) : Math.floor(Math.random() * 1400),
  }))
  return JSON.stringify(ops)
}

export function Send() {
  const [text, setText] = useState('Typed offline on this laptop.')
  const [run, setRun] = useState(0)
  const [frames, setFrames] = useState<Uint8Array[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    encode(new TextEncoder().encode(text)).then(
      (f) => {
        if (!live) return
        setFrames(f)
        setError('')
      },
      (e: Error) => {
        if (!live) return
        setFrames([])
        setError(e.message)
      },
    )
    return () => {
      live = false
    }
  }, [text])

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8 md:grid-cols-[minmax(0,32rem)_minmax(0,1fr)]">
      <section>
        <Codes frames={frames} error={error} />
      </section>
      <section>
        <h1 className="text-2xl font-semibold">Send by Light Beam</h1>
        <p className="mt-2 max-w-prose text-dim">
          Nothing leaves this device except light. Turn off the internet here if you like; it still works. This early
          version is not encrypted, so don't send anything private.
        </p>
        <h2 className="mt-6 font-semibold">Scan test</h2>
        <p className="text-sm text-dim">Press before each of the 10 scans. Sizes rotate through 10, 50 and 200 edits.</p>
        <button
          className="btn btn-solid mt-2"
          onClick={() => {
            setText(sample(SIZES[run % SIZES.length]!))
            setRun(run + 1)
          }}
        >
          {run === 0 ? 'Start test 1' : `Next: test ${run + 1}`}
        </button>
        <label className="mt-6 block font-semibold" htmlFor="text">
          Or send your own text
        </label>
        <textarea
          id="text"
          rows={5}
          className="mt-2 w-full border border-line bg-white p-3"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </section>
    </div>
  )
}
