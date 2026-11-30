import { useEffect, useRef } from 'react'
import QRCode from 'qrcode'

/** Draws raw bytes (or text) as a QR code, always black on white so cameras can read it. */
export function Qr({ data, label }: { data: Uint8Array | string; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const qr = QRCode.create(typeof data === 'string' ? data : [{ data, mode: 'byte' }], { errorCorrectionLevel: 'L' })
    const n = qr.modules.size
    const quiet = 4
    const px = Math.max(4, Math.ceil(1200 / (n + quiet * 2)))
    canvas.width = canvas.height = (n + quiet * 2) * px
    const g = canvas.getContext('2d')!
    g.fillStyle = '#fff'
    g.fillRect(0, 0, canvas.width, canvas.height)
    g.fillStyle = '#000'
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) if (qr.modules.get(y, x)) g.fillRect((x + quiet) * px, (y + quiet) * px, px, px)
  }, [data])
  return <canvas ref={ref} role="img" aria-label={label} className="aspect-square w-full bg-white" />
}
