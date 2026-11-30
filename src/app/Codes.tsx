import { useEffect, useState } from 'react'
import { Qr } from './Qr'

const FRAME_MS = 334 // at most 3 changes a second (WCAG 2.3.1)

/** Shows frames as one still code, or as several in a loop that can be paused. */
export function Codes({ frames, error }: { frames: Uint8Array[]; error: string }) {
  const [index, setIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    setIndex(0)
    setPaused(false)
  }, [frames])
  useEffect(() => {
    if (paused || frames.length < 2) return
    const t = setInterval(() => setIndex((i) => (i + 1) % frames.length), FRAME_MS)
    return () => clearInterval(t)
  }, [paused, frames])
  const frame = frames[index]
  return (
    <>
      <div className="border border-line bg-white">
        {frame ? (
          <Qr data={frame} label={`Light Beam code ${index + 1} of ${frames.length}`} />
        ) : (
          <p className="grid aspect-square place-items-center p-6 text-center">{error || 'Preparing'}</p>
        )}
      </div>
      <div className="mt-3 flex min-h-11 items-center justify-between gap-4">
        <p data-testid="frames" data-count={frames.length}>
          {frames.length === 1 && 'One still code'}
          {frames.length > 1 && `Code ${index + 1} of ${frames.length}, ${((frames.length * FRAME_MS) / 1000).toFixed(1)} s a loop`}
        </p>
        {frames.length > 1 && <button className="btn" onClick={() => setPaused((p) => !p)}>{paused ? 'Play' : 'Pause'}</button>}
      </div>
    </>
  )
}
