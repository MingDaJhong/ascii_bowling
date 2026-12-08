/**
 * ASCII 70 階（core/hifi.ts）的字元圖集：可以印的 95 個字畫成白色，一列 ATLAS_COLS 個排成一張圖（WebGL 照字的編號取一格）。
 * 照搬 ../ascii_ping 的 platform/hifi-atlas.ts（只留字型的字）。
 *
 * - 字照 AsciiScreen 的放法畫（字寬 = 格寬、一行字上下置中），筆畫才跟原本的畫面一樣
 * - 形狀（每個字 2 × 4 個區域各被墨水蓋住幾成）在一張比較大的圖上量一次（REF 格寬），跟畫面的格子大小無關：
 *   格子一變就重量的話，同一個形狀挑到的字會跟著跳
 */
import { GLYPH_N, PRINTABLE, SN, SX, SY, type Covers } from '../core/hifi'
import { FONT_FAMILY } from './screen'

/** 圖集一列幾個字 */
export const ATLAS_COLS = 32
/** 量形狀用的格寬（像素） */
const REF = 24

/** 字型：字寬剛好等於格寬、一行字上下置中的字型大小和基線（跟 AsciiScreen.buildAtlas 一樣） */
function fontFor(ctx: CanvasRenderingContext2D, cw: number, ch: number): { css: string; baseline: number } {
  ctx.font = `100px ${FONT_FAMILY}`
  const m = ctx.measureText('M')
  const size = (100 * cw) / (m.width || 60)
  const css = `${size}px ${FONT_FAMILY}`
  ctx.font = css
  const mm = ctx.measureText('M')
  const asc = mm.fontBoundingBoxAscent ?? size * 0.8
  const desc = mm.fontBoundingBoxDescent ?? size * 0.2
  return { css, baseline: (ch - (asc + desc)) / 2 + asc }
}

/** 把所有的字畫到 canvas 上（cw × ch 一格，一列 ATLAS_COLS 個） */
function paintAll(canvas: HTMLCanvasElement, cw: number, ch: number): void {
  canvas.width = ATLAS_COLS * cw
  canvas.height = Math.ceil(GLYPH_N / ATLAS_COLS) * ch
  const a = canvas.getContext('2d', { willReadFrequently: true })!
  a.clearRect(0, 0, canvas.width, canvas.height)
  const { css, baseline } = fontFor(a, cw, ch)
  a.font = css
  a.textAlign = 'center'
  a.textBaseline = 'alphabetic'
  a.fillStyle = '#fff'
  for (let k = 1; k < GLYPH_N; k++) {
    const x = (k % ATLAS_COLS) * cw
    const y = Math.floor(k / ATLAS_COLS) * ch
    a.save()
    a.beginPath()
    a.rect(x, y, cw, ch) // 超出格子的部分（字型沒有、換成別的字型畫的）切掉
    a.clip()
    a.fillText(PRINTABLE[k], x + cw / 2, y + baseline)
    a.restore()
  }
}

/** 量每個字的形狀：2 × 4 個區域各被墨水蓋住幾成 */
function measure(): Covers {
  const cw = REF
  const ch = REF * 2
  const c = document.createElement('canvas')
  paintAll(c, cw, ch)
  const data = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data
  const out = new Float32Array(GLYPH_N * SN)
  const rw = cw / SX
  const rh = ch / SY
  for (let k = 1; k < GLYPH_N; k++) {
    const x0 = (k % ATLAS_COLS) * cw
    const y0 = Math.floor(k / ATLAS_COLS) * ch
    for (let s = 0; s < SN; s++) {
      const rx = x0 + (s % SX) * rw
      const ry = y0 + Math.floor(s / SX) * rh
      let sum = 0
      for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) sum += data[4 * (y * c.width + x) + 3]
      out[k * SN + s] = sum / 255 / (rw * rh)
    }
  }
  return out
}

let measured: Covers | null = null

/** 每個字的形狀（第一次用到才量，之後共用） */
export function glyphCovers(): Covers {
  measured ??= measure()
  return measured
}

/** 畫面用的圖集：格子大小變了才重畫 */
export class HiAtlas {
  readonly canvas = document.createElement('canvas')
  cw = 0
  ch = 0
  /** 重畫一次加 1（WebGL 看到變了才重新上傳） */
  version = 0

  ensure(cw: number, ch: number): void {
    if (cw === this.cw && ch === this.ch) return
    this.cw = cw
    this.ch = ch
    paintAll(this.canvas, cw, ch)
    this.version++
  }
}
