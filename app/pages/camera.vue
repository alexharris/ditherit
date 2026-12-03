<script setup lang="ts">
// Experimental live camera preview. Ordered modes (Bayer, blue noise) run in a WebGL shader;
// pattern and error diffusion run the regular JS code on a downscaled frame. The FPS readout
// is there to judge whether the CPU modes keep up on a phone.
import { BAYER_SIZES, DIFFUSION_KERNELS, kernelDiffusePixels, knollPatternPixels, type BayerSize } from '~/utils/dithering'
import { createGpuDitherer, type GpuDitherer } from '~/utils/webgl-dither'
import { DIFFUSION_ALGORITHMS } from '~/composables/useDithering'
import { PRESET_PALETTES } from '~/composables/usePalette'

useSeoMeta({ title: 'Camera (experimental) — Dither it!', robots: 'noindex' })

type CameraMode = 'bayer' | 'blue-noise' | 'pattern' | 'diffusion'

const CAMERA_MODES: Array<{ label: string, value: CameraMode }> = [
  { label: 'Bayer (GPU)', value: 'bayer' },
  { label: 'Blue Noise (GPU)', value: 'blue-noise' },
  { label: 'Knoll (CPU)', value: 'pattern' },
  { label: 'Error Diffusion (CPU)', value: 'diffusion' }
]

// Simple 2D and Dizzy are not kernels, so they aren't offered here
const KERNELS = DIFFUSION_ALGORITHMS
  .filter(a => a.value in DIFFUSION_KERNELS)
  .map(a => ({ label: a.label, value: a.value as string }))
const MATRIX_SIZES = BAYER_SIZES.map(s => ({ label: s.label, value: s.value as BayerSize }))
const PALETTES = PRESET_PALETTES.map(p => ({ label: p.name, value: p.value }))

const mode = ref<CameraMode>('bayer')
const paletteValue = ref('gameboy')
const pixelScale = ref(3)
const bayerSize = ref<BayerSize>(4)
const kernel = ref('FloydSteinberg')
const facing = ref<'environment' | 'user'>('environment')
const controlsOpen = ref(true)

const fps = ref(0)
const ditherMs = ref(0)
const frameSize = ref('')
const error = ref('')
const capturing = ref(false)

const isGpuMode = computed(() => mode.value === 'bayer' || mode.value === 'blue-noise')

const palette = computed<number[][]>(() => {
  const preset = PRESET_PALETTES.find(p => p.value === paletteValue.value) ?? PRESET_PALETTES[0]!
  return preset.colors.map(({ hex }) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)))
})

const video = ref<HTMLVideoElement>()
const glCanvas = ref<HTMLCanvasElement>()
const cpuCanvas = ref<HTMLCanvasElement>()

let ditherer: GpuDitherer | null = null
let stream: MediaStream | null = null
let raf = 0
const workCanvas = import.meta.client ? document.createElement('canvas') : null
const workCtx = workCanvas?.getContext('2d', { willReadFrequently: true }) ?? null

// /camera?demo feeds an animated test pattern instead of the camera, for desktops without one
const demo = useRoute().query.demo !== undefined

function demoStream(): MediaStream {
  const c = document.createElement('canvas')
  c.width = 1280
  c.height = 720
  const ctx = c.getContext('2d')!
  const draw = (t: number) => {
    if (!stream) return
    const g = ctx.createLinearGradient(0, 0, c.width, c.height)
    g.addColorStop(0, `hsl(${(t / 30) % 360}, 80%, 55%)`)
    g.addColorStop(1, '#111')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.fillStyle = '#fff'
    ctx.beginPath()
    ctx.arc(640 + 350 * Math.sin(t / 700), 330, 160, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#f80'
    ctx.font = 'bold 160px sans-serif'
    ctx.fillText('Dither it!', 120, 640)
    requestAnimationFrame(draw)
  }
  const s = c.captureStream(30)
  requestAnimationFrame(draw)
  return s
}

async function startCamera() {
  stopCamera()
  error.value = ''
  if (demo) {
    stream = demoStream()
    video.value!.srcObject = stream
    await video.value!.play()
    return
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    error.value = 'Camera access needs a secure (https) connection.'
    return
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: facing.value, width: { ideal: 1280 }, height: { ideal: 720 } }
    })
    video.value!.srcObject = stream
    await video.value!.play()
  } catch (e) {
    error.value = e instanceof Error && e.name === 'NotAllowedError'
      ? 'Camera permission was denied.'
      : `Couldn't start the camera${e instanceof Error ? `: ${e.message}` : ''}`
  }
}

function stopCamera() {
  stream?.getTracks().forEach(t => t.stop())
  stream = null
}

function flipCamera() {
  facing.value = facing.value === 'environment' ? 'user' : 'environment'
  startCamera()
}

function resize(canvas: HTMLCanvasElement, w: number, h: number) {
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
}

function ditherCpu(source: HTMLVideoElement, w: number, h: number, mirror: boolean) {
  if (!workCanvas || !workCtx || !cpuCanvas.value) return
  resize(workCanvas, w, h)
  resize(cpuCanvas.value, w, h)
  workCtx.setTransform(mirror ? -1 : 1, 0, 0, 1, mirror ? w : 0, 0)
  workCtx.drawImage(source, 0, 0, w, h)
  const imageData = workCtx.getImageData(0, 0, w, h)
  if (mode.value === 'diffusion') {
    kernelDiffusePixels(imageData.data, w, h, palette.value, kernel.value, true, 'rgb')
  } else {
    knollPatternPixels(imageData.data, w, h, palette.value, bayerSize.value)
  }
  cpuCanvas.value.getContext('2d')!.putImageData(imageData, 0, 0)
}

let frames = 0
let fpsWindowStart = 0

function frame(now: number) {
  raf = requestAnimationFrame(frame)
  const v = video.value
  if (!v || v.readyState < 2 || !v.videoWidth) return

  const w = Math.max(1, Math.round(v.videoWidth / pixelScale.value))
  const h = Math.max(1, Math.round(v.videoHeight / pixelScale.value))
  const mirror = facing.value === 'user'
  frameSize.value = `${w}×${h}`

  const t0 = performance.now()
  if (isGpuMode.value) {
    if (!ditherer || !glCanvas.value) return
    resize(glCanvas.value, w, h)
    ditherer.render(v, mirror)
  } else {
    ditherCpu(v, w, h, mirror)
  }
  // Smoothed so the readout is legible
  ditherMs.value = ditherMs.value * 0.9 + (performance.now() - t0) * 0.1

  frames++
  if (now - fpsWindowStart >= 500) {
    fps.value = Math.round(frames * 1000 / (now - fpsWindowStart))
    frames = 0
    fpsWindowStart = now
  }
}

// Saves the current preview upscaled by the pixel scale (nearest-neighbor), so the photo has
// the camera's resolution and the same chunky pixels as the main app's pixel scale.
async function capture() {
  const source = isGpuMode.value ? glCanvas.value : cpuCanvas.value
  if (!source || !source.width) return
  capturing.value = true
  try {
    const out = document.createElement('canvas')
    out.width = source.width * pixelScale.value
    out.height = source.height * pixelScale.value
    const ctx = out.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(source, 0, 0, out.width, out.height)
    const blob = await new Promise<Blob | null>(resolve => out.toBlob(resolve, 'image/png'))
    if (!blob) return

    const name = `ditherit-camera-${Date.now()}.png`
    const file = new File([blob], name, { type: 'image/png' })
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] })
        return
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') return
      }
    }
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } finally {
    capturing.value = false
  }
}

watch(palette, p => ditherer?.setPalette(p))
watch([mode, bayerSize], () => {
  ditherer?.setThreshold(mode.value === 'blue-noise' ? 'blue-noise' : bayerSize.value)
})

onMounted(() => {
  try {
    ditherer = createGpuDitherer(glCanvas.value!)
  } catch (e) {
    console.error(e)
  }
  if (ditherer) {
    ditherer.setPalette(palette.value)
    ditherer.setThreshold(bayerSize.value)
  } else {
    mode.value = 'pattern'
  }
  startCamera()
  raf = requestAnimationFrame(frame)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  stopCamera()
  ditherer?.dispose()
})
</script>

<template>
  <div class="fixed inset-0 overflow-hidden bg-black text-white">
    <!-- iOS only decodes frames for a video that is in the DOM, so it's kept here, invisible -->
    <video
      ref="video"
      class="pointer-events-none absolute size-px opacity-0"
      autoplay
      muted
      playsinline
    />

    <canvas
      v-show="isGpuMode"
      ref="glCanvas"
      class="preview absolute inset-0 size-full object-cover"
    />
    <canvas
      v-show="!isGpuMode"
      ref="cpuCanvas"
      class="preview absolute inset-0 size-full object-cover"
    />

    <!-- Top bar -->
    <div class="absolute inset-x-0 top-0 flex items-start justify-between p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <UButton
        to="/"
        icon="i-lucide-x"
        color="neutral"
        variant="soft"
        size="sm"
        aria-label="Back to app"
      />
      <div class="rounded-md bg-black/60 px-2 py-1 font-mono text-xs leading-tight tabular-nums">
        <div>{{ fps }} fps</div>
        <div class="text-gray-400">
          {{ ditherMs.toFixed(1) }} ms · {{ frameSize }}
        </div>
      </div>
    </div>

    <div
      v-if="error"
      class="absolute inset-x-6 top-1/3 rounded-lg bg-black/80 p-4 text-center text-sm"
    >
      {{ error }}
      <div class="mt-3">
        <UButton
          size="sm"
          label="Try again"
          @click="startCamera"
        />
      </div>
    </div>

    <!-- Controls -->
    <div class="absolute inset-x-0 bottom-0 bg-black/60 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] backdrop-blur">
      <div
        v-show="controlsOpen"
        class="mx-auto mb-4 grid max-w-md grid-cols-2 gap-3"
      >
        <div class="space-y-1">
          <span class="text-xs font-medium uppercase tracking-wide text-gray-400">Mode</span>
          <USelect
            v-model="mode"
            :items="CAMERA_MODES"
            class="w-full"
          />
        </div>
        <div class="space-y-1">
          <span class="text-xs font-medium uppercase tracking-wide text-gray-400">Palette</span>
          <USelect
            v-model="paletteValue"
            :items="PALETTES"
            class="w-full"
          />
        </div>
        <div
          v-if="mode === 'bayer' || mode === 'pattern'"
          class="space-y-1"
        >
          <span class="text-xs font-medium uppercase tracking-wide text-gray-400">Matrix Size</span>
          <USelect
            v-model="bayerSize"
            :items="MATRIX_SIZES"
            class="w-full"
          />
        </div>
        <div
          v-else-if="mode === 'diffusion'"
          class="space-y-1"
        >
          <span class="text-xs font-medium uppercase tracking-wide text-gray-400">Algorithm</span>
          <USelect
            v-model="kernel"
            :items="KERNELS"
            class="w-full"
          />
        </div>
        <div v-else />
        <div class="space-y-1">
          <span class="text-xs font-medium uppercase tracking-wide text-gray-400">Pixel Scale · {{ pixelScale }}x</span>
          <USlider
            v-model="pixelScale"
            :min="1"
            :max="12"
            :step="1"
            class="pt-2"
          />
        </div>
      </div>

      <div class="mx-auto flex max-w-md items-center justify-between">
        <UButton
          :icon="controlsOpen ? 'i-lucide-chevron-down' : 'i-lucide-sliders-horizontal'"
          color="neutral"
          variant="soft"
          :aria-label="controlsOpen ? 'Hide settings' : 'Show settings'"
          @click="controlsOpen = !controlsOpen"
        />
        <UButton
          class="size-16 justify-center rounded-full border-4 border-white bg-ditherit hover:bg-ditherit/80"
          :loading="capturing"
          aria-label="Take photo"
          @click="capture"
        />
        <UButton
          icon="i-lucide-switch-camera"
          color="neutral"
          variant="soft"
          aria-label="Switch camera"
          @click="flipCamera"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.preview {
  image-rendering: pixelated;
}
</style>
