/**
 * 一格畫面要畫什麼（網頁版才有，沒有 Python 對照；測試在 tests/picture.test.ts）。
 *
 * 遊戲、自動示範每一格先描述這一格（Picture：鏡頭看到的 View、瞄準時箭頭上的 ^、望遠小窗、大字），
 * 再由畫面照畫質決定怎麼畫：
 *   原本        paintGrid()：render() 畫成 Grid，再疊 putArrows()、putInset()、putAimMark()、putBanner()（跟以前一樣，跟 Python 版逐格比對的就是這條）
 *   ASCII 70 階 GPU 照同一個 View 打光線、挑字（platform/gpu-scene.ts）；疊上去的字由 buildOverlay() 先排好（每格 4 byte），
 *               那邊在 GPU 上才知道每一格是什麼東西，所以箭頭的 ^ 只標「只疊在球道上」，由 GPU 判斷
 */
import type { Inset } from './lens'
import {
  AIM_GLYPH, ARROW_GLYPH, LENS_TONE, LITERAL, MAT, aimMarkCells, arrowCells, banner, bannerMat, putAimMark, putArrows, putBanner, putInset, render,
  type Frame, type Grid, type View,
} from './render'

export interface Picture {
  fr: Frame
  view: View
  /** 瞄準時球道的箭頭上疊 ^（putArrows()） */
  arrows: boolean
  /** 望遠小窗（瞄準時；小窗裡的綠色箭頭 putAimMark() 跟著一起畫） */
  inset: Inset | null
  /** 小窗裡的瞄準箭頭放大幾倍（密度高的時候格子小，箭頭才不會變得很小；1 = 原本的 ^ 和 |） */
  aimScale: number
  /** 大字：哪個字、從第幾列開始、每一格放大幾倍（密度高的時候才不會變得很小；1 = 跟 Python 版一樣） */
  banner: { word: string; row: number; scale: number } | null
}

/** 原本的畫質：CPU 畫成 Grid（跟以前遊戲、自動示範自己組的一模一樣） */
export function paintGrid(p: Picture, tone: boolean): Grid {
  const { fr, view } = p
  const grid = render(fr, view, tone)
  if (p.arrows) putArrows(grid, fr, view.cam)
  if (p.inset) {
    const sub = render(p.inset.frame, view, tone)
    putAimMark(sub, p.inset.frame, view.cam, view.guide, p.aimScale)
    putInset(grid, sub, p.inset.i0, p.inset.j0)
  }
  if (p.banner) putBanner(grid, p.banner.word, p.banner.row, p.banner.scale)
  return grid
}

/** 疊上去的字每一格的旗標（buildOverlay() 的第 4 個 byte） */
export const OVER = {
  ON: 1, // 這一格照字面畫
  LANE: 2, // 只有這一格看得到球道才畫（箭頭的 ^）
  CLEAR: 4, // 這一格沒有球、球瓶才畫（瞄準箭頭周圍塗黑的那一圈，見 render.ts 的 putAimMark()）
} as const

/** 疊上去的字的灰階：put() 的「預設顏色」（screen.ts 的 DEFAULT_GRAY） */
const DEFAULT_TONE = 229

/**
 * 疊上去的字排成每格 4 個 byte（W × H × 4）：字碼、東西（MAT）、灰階（0～255）、旗標（OVER）。
 * 順序跟 paintGrid() 一樣：箭頭的 ^ → 望遠小窗（框、蓋掉底下的 ^、小窗裡的瞄準箭頭）→ 大字
 */
export function buildOverlay(p: Picture, out: Uint8Array): void {
  const { fr, view } = p
  const { W, H } = fr
  out.fill(0, 0, W * H * 4)
  const set = (idx: number, code: number, m: number, tone: number, flags: number): void => {
    const q = 4 * idx
    out[q] = code
    out[q + 1] = m
    out[q + 2] = tone
    out[q + 3] = flags
  }
  if (p.arrows) for (const idx of arrowCells(fr, view.cam)) set(idx, ARROW_GLYPH.char, MAT.ARROW, ARROW_GLYPH.tone, OVER.ON | OVER.LANE)
  const ins = p.inset
  if (ins) {
    const w = ins.frame.W + 2
    const h = ins.frame.H + 2
    for (let dj = 0; dj < h; dj++) {
      const j = ins.j0 + dj
      if (j < 0 || j >= H) continue
      for (let di = 0; di < w; di++) {
        const i = ins.i0 + di
        if (i < 0 || i >= W) continue
        const edgeX = di === 0 || di === w - 1
        const edgeY = dj === 0 || dj === h - 1
        if (edgeX || edgeY) set(j * W + i, edgeX && edgeY ? 43 : edgeY ? 45 : 124, MAT.LENS, LENS_TONE, OVER.ON) // + - |
        else set(j * W + i, 0, 0, 0, 0) // 小窗裡面：GPU 另外畫
      }
    }
    // 小窗裡的瞄準箭頭：先塗黑周圍一圈（球、球瓶的格子不塗，GPU 判斷），再畫箭頭
    const mark = aimMarkCells(ins.frame, view.cam, view.guide, p.aimScale)
    const at = (k: number): number => {
      const i = ins.i0 + 1 + (k % ins.frame.W)
      const j = ins.j0 + 1 + Math.trunc(k / ins.frame.W)
      return i >= 0 && i < W && j >= 0 && j < H ? j * W + i : -1
    }
    for (const k of mark.halo) {
      const idx = at(k)
      if (idx >= 0) set(idx, 32, MAT.LENS, 0, OVER.ON | OVER.CLEAR)
    }
    for (const [k, code] of mark.marks) {
      const idx = at(k)
      if (idx >= 0) set(idx, code, MAT.GUIDE, AIM_GLYPH.tone, OVER.ON)
    }
  }
  const b = p.banner
  if (b) {
    // 跟 putBanner() → put() 一樣：整塊（含留白）置中，空白也蓋上去（大字後面是一塊黑底）
    const lines = banner(b.word, W, b.scale)
    const i0 = Math.max(0, Math.trunc((W - lines[0].length) / 2))
    const m = bannerMat(b.word)
    lines.forEach((line, dj) => {
      const j = b.row + dj
      if (j < 0 || j >= H) return
      for (let k = 0; k < line.length && i0 + k < W; k++) set(j * W + i0 + k, line.charCodeAt(k), m, DEFAULT_TONE, OVER.ON)
    })
  }
}

/** 疊上去的字的內容（一樣的話不用重排、重傳）：只看決定它的東西，不用每格比 W × H 個 byte */
export function overlayKey(p: Picture): string {
  const { fr, view } = p
  let key = `${fr.W}x${fr.H}`
  if (p.arrows) key += `|a${arrowCells(fr, view.cam).join(',')}`
  const ins = p.inset
  if (ins) key += `|i${ins.i0},${ins.j0},${ins.frame.W},${ins.frame.H}:${p.aimScale}:${aimMarkCells(ins.frame, view.cam, view.guide, p.aimScale).marks.join(',')}`
  if (p.banner) key += `|b${p.banner.word},${p.banner.row},${p.banner.scale}`
  return key
}

/** 疊上去的字在 Grid 裡的樣子（測試用：跟 paintGrid() 疊上去的格子比） */
export function literalCells(grid: Grid): Map<number, number> {
  const out = new Map<number, number>()
  grid.mat.forEach((m, idx) => {
    if (m & LITERAL) out.set(idx, grid.chars[idx])
  })
  return out
}
