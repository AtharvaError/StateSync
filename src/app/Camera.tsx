// The camera, reading Light Beam codes. Used by the product and by the camera check.
import { useEffect, useRef, useState } from 'react'
import { Receiver, type Bytes } from '../sync/beam'
import type { ScanReply } from './scan.worker'

const PICTURE = 720 // px per side sent to the decoder: about 8 px per module for the densest code

type Props = {
  on: boolean
  /** Called once for each complete, undamaged transfer. What it returns is said on screen. */
  onPayload: (p: { id: string; payload: Bytes; seconds: number }) => Promise<string> | string
  onStop: () => void
  onSpeed?: (ms: number) => void
}

export function Camera({ on, onPayload, onStop, onSpeed }: Props) {
  const video = useRef<HTMLVideoElement>(null)
  const [status, setStatus] = useState('Camera is off.')
  const [progress, setProgress] = useState<{ have: number; total: number } | null>(null)
  const props = useRef({ onPayload, onStop, onSpeed })
  props.current = { onPayload, onStop, onSpeed }

  useEffect(() => {
    if (!on) return
    let live = true
    let stream: MediaStream | undefined
    const rx = new Receiver()
    const seen = new Set<string>()
    const scanner = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' })
    const decode = (picture: ImageBitmap) =>
      new Promise<ScanReply>((ok, no) => {
        scanner.onmessage = (e: MessageEvent<ScanReply>) => ok(e.data)
        scanner.onerror = () => no(new Error('the scanner could not start'))
        scanner.postMessage(picture, [picture])
      })
    let startedAt = 0

    async function loop() {
      const v = video.current
      if (!live || !v) return
      if (v.videoWidth) {
        // The square middle of the picture, which is exactly what the preview shows. One picture in flight at a time.
        const side = Math.min(v.videoWidth, v.videoHeight)
        const out = Math.min(side, PICTURE)
        const picture = await createImageBitmap(v, (v.videoWidth - side) / 2, (v.videoHeight - side) / 2, side, side, {
          resizeWidth: out,
          resizeHeight: out,
        })
        if (!live) return picture.close()
        const { bytes, ms, error } = await decode(picture)
        if (!live) return
        if (error) throw new Error(error)
        props.current.onSpeed?.(Math.round(ms))
        if (bytes) {
          const p = await rx.add(bytes)
          if (!live) return
          if (p.kind !== 'ignored' && !startedAt) startedAt = performance.now()
          if (p.kind === 'partial') {
            setProgress(p)
            setStatus(`Receiving ${p.have} of ${p.total}. Hold steady.`)
          } else if (p.kind === 'corrupt') {
            startedAt = 0
            setProgress(null)
            setStatus('That copy was damaged, so it was discarded. Keep scanning.')
          } else if (p.kind === 'done') {
            const seconds = (performance.now() - startedAt) / 1000
            startedAt = 0
            setProgress(null)
            if (!seen.has(p.id)) {
              seen.add(p.id)
              const said = await props.current.onPayload({ id: p.id, payload: p.payload, seconds })
              if (!live) return
              setStatus(said)
            }
          }
        }
      }
      setTimeout(() => loop().catch(fail), 30)
    }

    function fail(e: unknown) {
      if (!live) return
      const name = e instanceof Error ? e.name : ''
      setStatus(
        name === 'NotAllowedError'
          ? 'Camera permission was refused. Allow it in the browser settings, then try again.'
          : name === 'NotFoundError'
            ? 'No camera found on this device.'
            : `Scanner stopped: ${e instanceof Error ? e.message : 'unknown error'}`,
      )
      props.current.onStop()
    }

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('this browser gives no camera access. Use https.')
      setStatus('Starting the camera.')
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
      })
      if (!live || !video.current) return stream.getTracks().forEach((t) => t.stop())
      video.current.srcObject = stream
      await video.current.play()
      setStatus('Point at the code on the other device.')
      await loop()
    }
    start().catch(fail)
    return () => {
      live = false
      stream?.getTracks().forEach((t) => t.stop())
      scanner.terminate()
      setProgress(null)
      setStatus((s) => (/refused|No camera|stopped/.test(s) ? s : 'Camera is off.'))
    }
  }, [on])

  return (
    <>
      <div className="aspect-square overflow-hidden border border-line bg-ink">
        <video ref={video} muted playsInline className="h-full w-full object-cover" />
      </div>
      <progress className="mt-3 h-2 w-full accent-signal" aria-label="Codes received" value={progress?.have ?? 0} max={progress?.total ?? 1} />
      <p className="mt-1 min-h-12" role="status">{status}</p>
    </>
  )
}
