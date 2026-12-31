// Runs image decoding and encoding in image-worker.ts, falling back to the main thread when the
// browser can't (no OffscreenCanvas) or the format won't decode there (e.g. SVG).

import type { ImageTask, PixelsResult } from './image-worker'
import { applyToneLut } from './tone'

const TASK_TIMEOUT_MS = 20_000

let worker: Worker | null = null
let nextId = 0
const pending = new Map<number, { resolve: (value: unknown) => void, reject: (err: Error) => void }>()

function stopWorker(reason: string) {
  worker?.terminate()
  worker = null
  for (const { reject } of pending.values()) reject(new Error(reason))
  pending.clear()
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('~/utils/image-worker', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<{ id: number, result?: unknown, error?: string }>) => {
      const { id, result, error } = e.data
      const request = pending.get(id)
      pending.delete(id)
      if (error) request?.reject(new Error(error))
      else request?.resolve(result)
    }
    worker.onerror = () => stopWorker('Image worker failed')
  }
  return worker
}

function runTask<T extends PixelsResult | Blob>(task: ImageTask): Promise<T> {
  if (typeof OffscreenCanvas === 'undefined') return Promise.reject(new Error('OffscreenCanvas not supported'))
  return new Promise<T>((resolve, reject) => {
    const id = nextId++
    const timeout = setTimeout(() => stopWorker('Image worker timeout'), TASK_TIMEOUT_MS)
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timeout)
        resolve(value as T)
      },
      reject: (err) => {
        clearTimeout(timeout)
        reject(err)
      }
    })
    getWorker().postMessage({ id, task })
  })
}

function drawToCanvas(img: HTMLImageElement, width: number, height: number, background?: string) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  if (background) {
    ctx.fillStyle = background
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  ctx.drawImage(img, 0, 0, width, height)
  return { canvas, ctx }
}

/** Reads an image's pixels at the given size, with the optional tone table applied. */
export async function readPixels(
  img: HTMLImageElement,
  width: number,
  height: number,
  toneLut: Uint8ClampedArray | null = null
): Promise<ImageData> {
  try {
    const result = await runTask<PixelsResult>({ type: 'pixels', source: img.src, width, height, toneLut })
    return new ImageData(new Uint8ClampedArray(result.pixels), result.width, result.height)
  } catch {
    const { canvas, ctx } = drawToCanvas(img, width, height)
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
    if (toneLut) applyToneLut(imageData.data, toneLut)
    return imageData
  }
}

/** Re-encodes an image, optionally at a new size. */
export async function encodeImage(
  source: string | Blob,
  mimeType: string,
  options: { quality?: number, width?: number, height?: number } = {}
): Promise<Blob> {
  try {
    return await runTask<Blob>({ type: 'encode', source, mimeType, ...options })
  } catch {
    const url = typeof source === 'string' ? source : URL.createObjectURL(source)
    try {
      const img = new Image()
      await new Promise((resolve, reject) => {
        img.onload = resolve
        img.onerror = () => reject(new Error('Failed to load image'))
        img.src = url
      })
      const { canvas } = drawToCanvas(
        img,
        options.width ?? img.naturalWidth,
        options.height ?? img.naturalHeight,
        mimeType === 'image/jpeg' ? '#ffffff' : undefined
      )
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(b => b ? resolve(b) : reject(new Error('Failed to encode image')), mimeType, options.quality)
      })
    } finally {
      if (typeof source !== 'string') URL.revokeObjectURL(url)
    }
  }
}
