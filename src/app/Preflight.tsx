import { useEffect, useState } from 'react'
import { Qr } from './Qr'

type Check = { name: string; run: () => Promise<string>; ms?: number; slow?: string }

const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error('timed out')), ms))])

const checks: Check[] = [
  {
    name: 'Server',
    run: async () => {
      const t = performance.now()
      const r = await fetch('/api/health', { cache: 'no-store' })
      if (!r.ok || !((await r.json()) as { storage?: boolean }).storage) throw new Error(`status ${r.status}`)
      return `reached in ${Math.round(performance.now() - t)} ms`
    },
  },
  {
    name: 'Live connection',
    run: () =>
      new Promise((ok, no) => {
        const t = performance.now()
        const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/ws`)
        ws.onopen = () => ws.send('ping')
        ws.onmessage = () => {
          ok(`WebSocket answered in ${Math.round(performance.now() - t)} ms`)
          ws.close()
        }
        ws.onerror = () => no(new Error('WebSocket blocked'))
      }),
  },
  {
    name: 'Saving on this device',
    run: () =>
      new Promise((ok, no) => {
        const req = indexedDB.open('preflight')
        req.onerror = () => no(new Error('IndexedDB unavailable (private browsing?)'))
        req.onsuccess = () => {
          req.result.close()
          indexedDB.deleteDatabase('preflight')
          ok('IndexedDB works')
        }
      }),
  },
  {
    name: 'Opens without internet',
    run: async () => {
      if (!('serviceWorker' in navigator)) throw new Error('not supported here')
      await navigator.serviceWorker.ready
      return 'app stored for offline use'
    },
    // About 1.4 MB, once. On a slow network this takes its time, and that is not a failure.
    ms: 90_000,
    slow: 'still downloading, keep this page open',
  },
  {
    name: 'Camera',
    run: async () => {
      if (!window.isSecureContext) throw new Error('needs https')
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('not available in this browser')
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')
      if (!cams.length) throw new Error('no camera found')
      return 'camera found'
    },
  },
]

export function Preflight() {
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string }>>({})
  const [lap, setLap] = useState(0)

  useEffect(() => {
    let live = true
    setResults({})
    for (const c of checks)
      withTimeout(c.run(), c.ms ?? 15_000).then(
        (text) => live && setResults((r) => ({ ...r, [c.name]: { ok: true, text } })),
        (e: Error) => live && setResults((r) => ({ ...r, [c.name]: { ok: false, text: e.message } })),
      )
    return () => {
      live = false
    }
  }, [lap])

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-10 md:grid-cols-[minmax(0,1fr)_16rem]">
      <section>
        <h1 className="text-2xl font-semibold">Preflight</h1>
        <p className="mt-2 max-w-prose text-dim">
          Checks what StateSync needs on this device and network. Run it on every device, and again on the venue WiFi.
        </p>
        <ul className="mt-6 border-t border-line" aria-live="polite">
          {checks.map(({ name, slow }) => {
            const r = results[name]
            return (
              <li key={name} className="grid grid-cols-[4.5rem_1fr] border-b border-line py-3">
                <span className={r && !r.ok ? 'font-semibold text-signal' : 'font-semibold'}>
                  {r ? (r.ok ? 'Pass' : 'Fail') : 'Checking'}
                </span>
                <span>
                  {name}
                  {r ? <span className="block text-sm text-dim">{r.text}</span> : slow && <span className="block text-sm text-dim">{slow}</span>}
                </span>
              </li>
            )
          })}
        </ul>
        <button className="btn mt-6" onClick={() => setLap((n) => n + 1)}>
          Run checks again
        </button>
      </section>
      <aside>
        <h2 className="font-semibold">Open on your phone</h2>
        <div className="mt-3 max-w-64 border border-line">
          <Qr data={location.origin} label={`QR code linking to ${location.origin}`} />
        </div>
        <p className="mt-2 text-sm break-all text-dim">{location.origin}</p>
      </aside>
    </div>
  )
}
