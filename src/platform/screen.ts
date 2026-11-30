/**
 * 把字元畫面（Grid）畫到 <canvas> 上，取代終端機。
 *
 * - 每一格是 1 : 2 的長方形（跟終端機的字一樣瘦長，ASPECT = 2），格子大小對齊實體像素，字才不會糊。
 * - 字先畫進一張「字元圖集」（每個字 × 每種灰階各一格），之後每一格只要從圖集複製一塊（drawImage），
 *   比每格 fillText 快很多。
 * - 灰階用終端機 256 色裡的灰階（232~255），跟終端機版看起來一樣。
 */
import { ASPECT, GRAY_CODES, type Grid } from '../core/render'

export const BG = '#000000' // 背景色（終端機的黑底）
export const DEFAULT_FG = 'rgb(229, 229, 229)' // 「預設顏色」的字（單色模式、疊上去的大字）
export const FONT_FAMILY = 'Menlo, "SF Mono", Monaco, Consolas, "DejaVu Sans Mono", "Liberation Mono", "Roboto Mono", monospace'

/** 格子大小怎麼決定 */
export interface FitOptions {
  maxCols: number // 最多幾欄、幾列（越多越細緻，也越慢）
  maxRows: number
  minCell: number // 一格最窄幾個 CSS 像素（太小字會糊成一片）
  fixed?: { cols: number; rows: number } // 固定的格數（例如波紋固定 60 × 20），只縮放
}

// 色碼 → 圖集裡的第幾列：232~255 → 0~23、231（全白）→ 24、-1（預設顏色）→ 25
const TONE_ROW = new Int8Array(257).fill(25)
GRAY_CODES.forEach(([, code], k) => (TONE_ROW[code + 1] = k))
const COLORS = [...GRAY_CODES.map(([g]) => `rgb(${g}, ${g}, ${g})`), DEFAULT_FG]
const DEFAULT_ROW = 25

export class AsciiScreen {
  readonly canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private atlas: HTMLCanvasElement
  private glyphCol = new Int16Array(128).fill(-1) // ASCII 字元 → 圖集裡的第幾欄
  private glyphs: string
  private fontCss = ''
  private baseline = 0 // 字的基線在格子裡的高度（實體像素）
  cols = 0
  rows = 0
  cw = 0 // 一格的寬、高（實體像素）
  ch = 0
  dpr = 1
  cssCellW = 0 // 一格的寬、高（CSS 像素）
  cssCellH = 0

  /** glyphs：會用到的字（預先畫進圖集）；其他字會慢慢用 fillText 畫 */
  constructor(canvas: HTMLCanvasElement, glyphs: string) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d', { alpha: false })!
    this.atlas = document.createElement('canvas')
    this.glyphs = [...new Set(glyphs.replace(/ /g, ''))].join('')
  }

  /** 依可用的空間（CSS 像素）決定格數和格子大小。格數或大小有變就回傳 true（要重建 Frame）。 */
  fit(areaW: number, areaH: number, opt: FitOptions): boolean {
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
    let cell: number
    if (opt.fixed) {
      cell = Math.min(areaW / opt.fixed.cols, areaH / (ASPECT * opt.fixed.rows))
    } else {
      cell = Math.max(opt.minCell, areaW / opt.maxCols, areaH / (ASPECT * opt.maxRows))
      cell = Math.min(cell, areaW / 20, areaH / (ASPECT * 10)) // 至少 20 × 10 格（跟終端機版一樣）
    }
    const cw = Math.max(2, Math.floor(cell * dpr))
    const ch = Math.round(cw * ASPECT)
    const cols = opt.fixed ? opt.fixed.cols : Math.max(20, Math.min(opt.maxCols, Math.floor((areaW * dpr) / cw)))
    const rows = opt.fixed ? opt.fixed.rows : Math.max(10, Math.min(opt.maxRows, Math.floor((areaH * dpr) / ch)))
    const changed = cols !== this.cols || rows !== this.rows || cw !== this.cw || dpr !== this.dpr
    if (!changed) return false
    Object.assign(this, { cols, rows, cw, ch, dpr })
    this.cssCellW = cw / dpr
    this.cssCellH = ch / dpr
    this.canvas.width = cols * cw
    this.canvas.height = rows * ch
    this.canvas.style.width = `${(cols * cw) / dpr}px`
    this.canvas.style.height = `${(rows * ch) / dpr}px`
    this.buildAtlas()
    return true
  }

  /** 把每個字 × 每種顏色先畫好 */
  private buildAtlas(): void {
    const { cw, ch } = this
    const probe = this.ctx
    probe.font = `100px ${FONT_FAMILY}`
    const m = probe.measureText('M')
    const size = (100 * cw) / (m.width || 60) // 讓字寬剛好等於格子寬
    this.fontCss = `${size}px ${FONT_FAMILY}`
    probe.font = this.fontCss
    const mm = probe.measureText('M')
    const asc = mm.fontBoundingBoxAscent ?? size * 0.8
    const desc = mm.fontBoundingBoxDescent ?? size * 0.2
    const baseline = (ch - (asc + desc)) / 2 + asc // 一行字的上下置中（_ 在格子底部、- 在中間，跟終端機一樣）

    const atlas = this.atlas
    atlas.width = Math.max(1, this.glyphs.length) * cw
    atlas.height = COLORS.length * ch
    const a = atlas.getContext('2d')!
    a.clearRect(0, 0, atlas.width, atlas.height)
    a.font = this.fontCss
    a.textAlign = 'center'
    a.textBaseline = 'alphabetic'
    this.glyphCol.fill(-1)
    COLORS.forEach((color, row) => {
      a.fillStyle = color
      for (let k = 0; k < this.glyphs.length; k++) a.fillText(this.glyphs[k], k * cw + cw / 2, row * ch + baseline)
    })
    for (let k = 0; k < this.glyphs.length; k++) {
      const code = this.glyphs.charCodeAt(k)
      if (code < 128) this.glyphCol[code] = k
    }
    this.baseline = baseline
  }

  draw(grid: Grid): void {
    const { ctx, cw, ch, atlas } = this
    const { W, H, chars, tone } = grid
    ctx.fillStyle = BG
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height)
    let slow: [number, number, string, number][] | null = null
    for (let j = 0; j < H; j++) {
      const y = j * ch
      for (let i = 0, idx = j * W; i < W; i++, idx++) {
        const c = chars[idx]
        if (c === 32 || c === 0) continue
        const row = tone ? TONE_ROW[tone[idx] + 1] : DEFAULT_ROW
        const col = c < 128 ? this.glyphCol[c] : -1
        if (col >= 0) ctx.drawImage(atlas, col * cw, row * ch, cw, ch, i * cw, y, cw, ch)
        else (slow ??= []).push([i, j, String.fromCharCode(c), row])
      }
    }
    if (slow) {
      // 圖集裡沒有的字（很少見）：直接畫
      ctx.font = this.fontCss
      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
      for (const [i, j, s, row] of slow) {
        ctx.fillStyle = COLORS[row]
        ctx.fillText(s, i * cw, j * ch + this.baseline)
      }
    }
  }
}
