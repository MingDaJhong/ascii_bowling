/** ASCII 波紋動畫。（移植自 wave_animation.py） */
import { Grid } from './render'

export const W = 60 // 畫面寬、高（字元數）
export const H = 20
export const CHARS = ' .:-=+*#%@' // 由暗到亮的字元
export const SPEED = 3.0 // Python 版每格 t 加 0.1、每秒 30 格，等於每秒 3

const CODES = Array.from(CHARS, (c) => c.charCodeAt(0))

export function render(t: number, w = W, h = H): Grid {
  const grid = new Grid(w, h, false)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = Math.sin(x * 0.2 + t) + Math.sin(y * 0.3 + t * 0.7) // 範圍 -2 ~ 2
      grid.chars[y * w + x] = CODES[Math.trunc(((v + 2) / 4) * (CHARS.length - 1))]
    }
  }
  return grid
}
