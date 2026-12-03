// GPU ordered dithering for the live camera preview (/camera).
// Mirrors bayerDither()/blueNoiseDither() in dithering.ts: nudge each channel by (128 - threshold),
// clamp, then take the nearest palette color by plain RGB distance. Every pixel is independent,
// so a fragment shader runs it at full frame rate. Error diffusion can't run here: each pixel
// depends on the ones before it.

import { BLUE_NOISE_TEXTURE } from './blue-noise-texture'
import { BAYER_MATRICES, type BayerSize } from './dithering'

export type GpuThreshold = BayerSize | 'blue-noise'

const MAX_PALETTE = 64

const VERTEX_SHADER = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`

// Colors are kept in 0–1 (not 0–255) so squared distances stay well inside float range
const FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D u_source;
uniform sampler2D u_threshold;
uniform sampler2D u_palette;
uniform float u_thresholdSize;
uniform vec2 u_resolution;
uniform float u_mirror;
uniform int u_count;

void main() {
  vec2 p = floor(gl_FragCoord.xy);
  p.y = u_resolution.y - 1.0 - p.y;

  vec2 uv = (p + 0.5) / u_resolution;
  if (u_mirror > 0.5) uv.x = 1.0 - uv.x;
  vec3 color = texture2D(u_source, uv).rgb;

  float t = texture2D(u_threshold, (mod(p, u_thresholdSize) + 0.5) / u_thresholdSize).r;
  color = clamp(color + (128.0 / 255.0) - t, 0.0, 1.0);

  vec3 best = vec3(0.0);
  float bestDist = 1e9;
  for (int i = 0; i < ${MAX_PALETTE}; i++) {
    if (i >= u_count) break;
    vec3 c = texture2D(u_palette, vec2((float(i) + 0.5) / ${MAX_PALETTE}.0, 0.5)).rgb;
    vec3 d = color - c;
    float dist = dot(d, d);
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  gl_FragColor = vec4(best, 1.0);
}
`

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader compile failed')
  }
  return shader
}

function createTexture(gl: WebGLRenderingContext): WebGLTexture {
  const tex = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  return tex
}

export interface GpuDitherer {
  setPalette(palette: number[][]): void
  setThreshold(threshold: GpuThreshold): void
  // Dithers `source` into the canvas at the canvas's current size
  render(source: TexImageSource, mirror: boolean): void
  dispose(): void
}

export function createGpuDitherer(canvas: HTMLCanvasElement): GpuDitherer | null {
  const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, antialias: false })
  if (!gl) return null

  const program = gl.createProgram()!
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER))
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER))
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) ?? 'Program link failed')
  }
  gl.useProgram(program)

  // Full-screen triangle pair
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW)
  const aPos = gl.getAttribLocation(program, 'a_pos')
  gl.enableVertexAttribArray(aPos)
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)

  const u = (name: string) => gl.getUniformLocation(program, name)
  const uThresholdSize = u('u_thresholdSize')
  const uResolution = u('u_resolution')
  const uMirror = u('u_mirror')
  const uCount = u('u_count')
  gl.uniform1i(u('u_source'), 0)
  gl.uniform1i(u('u_threshold'), 1)
  gl.uniform1i(u('u_palette'), 2)

  const sourceTex = createTexture(gl)
  // Linear sampling averages a little when the preview is downscaled, which reads calmer on video
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  const thresholdTex = createTexture(gl)
  const paletteTex = createTexture(gl)

  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)

  function setPalette(palette: number[][]) {
    const colors = palette.slice(0, MAX_PALETTE)
    const data = new Uint8Array(MAX_PALETTE * 3)
    colors.forEach(([r, g, b], i) => data.set([r ?? 0, g ?? 0, b ?? 0], i * 3))
    gl!.activeTexture(gl!.TEXTURE2)
    gl!.bindTexture(gl!.TEXTURE_2D, paletteTex)
    gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGB, MAX_PALETTE, 1, 0, gl!.RGB, gl!.UNSIGNED_BYTE, data)
    gl!.uniform1i(uCount, colors.length)
  }

  function setThreshold(threshold: GpuThreshold) {
    let size: number
    let data: Uint8Array
    if (threshold === 'blue-noise') {
      size = 64
      data = BLUE_NOISE_TEXTURE
    } else {
      size = threshold
      data = Uint8Array.from(BAYER_MATRICES[threshold].flat())
    }
    gl!.activeTexture(gl!.TEXTURE1)
    gl!.bindTexture(gl!.TEXTURE_2D, thresholdTex)
    gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.LUMINANCE, size, size, 0, gl!.LUMINANCE, gl!.UNSIGNED_BYTE, data)
    gl!.uniform1f(uThresholdSize, size)
  }

  function render(source: TexImageSource, mirror: boolean) {
    gl!.viewport(0, 0, canvas.width, canvas.height)
    gl!.activeTexture(gl!.TEXTURE0)
    gl!.bindTexture(gl!.TEXTURE_2D, sourceTex)
    gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGB, gl!.RGB, gl!.UNSIGNED_BYTE, source)
    gl!.uniform2f(uResolution, canvas.width, canvas.height)
    gl!.uniform1f(uMirror, mirror ? 1 : 0)
    gl!.drawArrays(gl!.TRIANGLES, 0, 6)
  }

  function dispose() {
    gl!.getExtension('WEBGL_lose_context')?.loseContext()
  }

  setThreshold(4)
  setPalette([[0, 0, 0], [255, 255, 255]])

  return { setPalette, setThreshold, render, dispose }
}
