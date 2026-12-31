// Decodes, scales and encodes images off the main thread, so taps stay responsive while
// large photos are processed. Called through image-tasks.ts, which has the fallbacks.

import { applyToneLut } from './tone'

export type ImageTask = {
  source: string | Blob
  // Output size; defaults to the image's own
  width?: number
  height?: number
} & (
  | { type: 'pixels', toneLut: Uint8ClampedArray | null }
  | { type: 'encode', mimeType: string, quality?: number }
)

export interface PixelsResult {
  pixels: ArrayBuffer
  width: number
  height: number
}

// The last decoded image, kept briefly because each settings change reads the same one again
const CACHE_MS = 30_000
let cached: { source: string, bitmap: ImageBitmap } | null = null
let cacheTimeout: ReturnType<typeof setTimeout> | undefined

function clearCache() {
  cached?.bitmap.close()
  cached = null
}

async function decode(source: string | Blob): Promise<ImageBitmap> {
  if (typeof source !== 'string') return createImageBitmap(source)
  clearTimeout(cacheTimeout)
  cacheTimeout = setTimeout(clearCache, CACHE_MS)
  if (cached?.source === source) return cached.bitmap
  clearCache()
  const blob = await (await fetch(source)).blob()
  const bitmap = await createImageBitmap(blob)
  cached = { source, bitmap }
  return bitmap
}

async function run(task: ImageTask): Promise<PixelsResult | Blob> {
  const bitmap = await decode(task.source)
  const width = task.width ?? bitmap.width
  const height = task.height ?? bitmap.height
  const canvas = new OffscreenCanvas(Math.floor(width), Math.floor(height))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!

  // JPEG has no transparency
  if (task.type === 'encode' && task.mimeType === 'image/jpeg') {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  ctx.drawImage(bitmap, 0, 0, width, height)
  if (typeof task.source !== 'string') bitmap.close()

  if (task.type === 'encode') {
    return canvas.convertToBlob({ type: task.mimeType, quality: task.quality })
  }
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
  if (task.toneLut) applyToneLut(data, task.toneLut)
  return { pixels: data.buffer as ArrayBuffer, width: canvas.width, height: canvas.height }
}

// One task at a time, so several large images are never decoded at once
let queue: Promise<void> = Promise.resolve()

self.onmessage = (e: MessageEvent<{ id: number, task: ImageTask }>) => {
  const { id, task } = e.data
  queue = queue.then(async () => {
    try {
      const result = await run(task)
      const transfer = result instanceof Blob ? [] : [result.pixels]
      self.postMessage({ id, result }, { transfer })
    } catch (err) {
      self.postMessage({ id, error: String(err) })
    }
  })
}
