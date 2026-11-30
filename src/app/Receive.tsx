import { useState } from 'react'
import { Camera } from './Camera'

type Result = { id: string; text: string; bytes: number; seconds: number }

export function Receive() {
  const [on, setOn] = useState(false)
  const [results, setResults] = useState<Result[]>([])
  const [failed, setFailed] = useState(0)
  const [speed, setSpeed] = useState(0)

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8 md:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
      <section>
        <Camera
          on={on}
          onStop={() => setOn(false)}
          onSpeed={setSpeed}
          onPayload={({ id, payload, seconds }) => {
            navigator.vibrate?.(80)
            setResults((r) => (r.some((x) => x.id === id) ? r : [{ id, text: new TextDecoder().decode(payload), bytes: payload.length, seconds }, ...r]))
            return 'Received and verified. Ready for the next one.'
          }}
        />
        <button
          className="btn btn-solid w-full"
          onClick={() => {
            if (on) setSpeed(0)
            setOn(!on)
          }}
        >
          {on ? 'Stop camera' : 'Start camera'}
        </button>
      </section>
      <section>
        <h1 className="text-2xl font-semibold">Receive by Light Beam</h1>
        <h2 className="mt-6 font-semibold">Scan test</h2>
        <p className="mt-1 text-3xl font-semibold" data-testid="passed">
          {results.length} passed{failed > 0 && `, ${failed} failed`}
        </p>
        <p className="text-sm text-dim">The gate is 10 passed and 0 failed. A scan over 20 seconds counts as failed.</p>
        <p className="text-sm text-dim" data-testid="speed">
          {speed > 0 ? `Reading one picture takes ${speed} ms on this device.` : 'Reading speed appears here while scanning.'}
        </p>
        <div className="mt-3 flex flex-wrap gap-3">
          <button className="btn" onClick={() => setFailed((n) => n + 1)}>
            Mark a failed scan
          </button>
          <button
            className="btn"
            onClick={() => {
              setResults([])
              setFailed(0)
            }}
          >
            Start over
          </button>
        </div>
        <ol className="mt-6 border-t border-line">
          {results.map((r, i) => (
            <li key={r.id} className="border-b border-line py-3">
              <span className="font-semibold">
                Scan {results.length - i}: {r.bytes} bytes in {r.seconds.toFixed(1)} s
              </span>
              <span className="block truncate text-sm text-dim" data-testid="text">
                {r.text}
              </span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}
