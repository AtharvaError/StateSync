// Decodes camera pictures off the main thread, so the screen never waits for the scanner.
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader'
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url'

// Serve the scanner from our own origin. The library's default is a CDN, which fails offline.
prepareZXingModule({ overrides: { locateFile: () => wasmUrl } })

const canvas = new OffscreenCanvas(1, 1)
const g = canvas.getContext('2d', { willReadFrequently: true })!

export type ScanReply = { bytes?: Uint8Array; ms: number; error?: string }

addEventListener('message', async ({ data: picture }: MessageEvent<ImageBitmap>) => {
  const t = performance.now()
  let reply: ScanReply
  try {
    const { width, height } = picture
    canvas.width = width
    canvas.height = height
    g.drawImage(picture, 0, 0)
    // Rotate and invert passes cost time and found nothing extra. Keep tryDownscale on (the default):
    // without it, 5 of 60 blurred, noisy test pictures became unreadable.
    const [code] = await readBarcodes(g.getImageData(0, 0, width, height), {
      formats: ['QRCode'],
      maxNumberOfSymbols: 1,
      tryRotate: false,
      tryInvert: false,
    })
    reply = { bytes: code?.isValid ? code.bytes : undefined, ms: performance.now() - t }
  } catch (e) {
    reply = { ms: performance.now() - t, error: e instanceof Error ? e.message : 'unknown error' }
  } finally {
    picture.close()
  }
  postMessage(reply)
})
