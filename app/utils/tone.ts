// Gamma and contrast applied to the source image before dithering and palette analysis.

export const DEFAULT_GAMMA = 1
export const DEFAULT_CONTRAST = 0
export const GAMMA_RANGE = { min: 0.2, max: 3, step: 0.05 }
export const CONTRAST_RANGE = { min: -100, max: 100, step: 1 }

/**
 * Builds a 256-entry lookup table, or null when both settings are neutral.
 * Gamma above 1 brightens midtones, below 1 darkens them; black and white stay put.
 * Contrast -100 flattens to mid gray, 100 is close to a hard threshold.
 */
export function buildToneLut(gamma: number, contrast: number): Uint8ClampedArray | null {
  if (gamma === DEFAULT_GAMMA && contrast === DEFAULT_CONTRAST) return null
  const c = contrast * 2.55
  const factor = (259 * (c + 255)) / (255 * (259 - c))
  const lut = new Uint8ClampedArray(256)
  for (let i = 0; i < 256; i++) {
    const corrected = 255 * Math.pow(i / 255, 1 / gamma)
    lut[i] = factor * (corrected - 128) + 128
  }
  return lut
}

/** Applies the table to RGBA pixels in place, leaving alpha alone. */
export function applyToneLut(data: Uint8ClampedArray, lut: Uint8ClampedArray) {
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[data[i]!]!
    data[i + 1] = lut[data[i + 1]!]!
    data[i + 2] = lut[data[i + 2]!]!
  }
}
