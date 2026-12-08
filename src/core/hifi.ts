/**
 * ASCII 70 階的挑字表（網頁版才有，沒有 Python 對照；測試在 tests/hifi.test.ts）。
 * 照搬 ../ascii_ping 的 core/hifi.ts（那邊又是照搬 ../ascii_baseball），只留「ASCII 70 階」這一種畫質。
 *
 * 原本的畫質（render.ts）每一格打一條光線，照亮度從 16 個字裡挑一個，球和球瓶的輪廓再從 ( ) / \ _ - 裡挑。
 * ASCII 70 階每一格打 2 × 4 條光線（取樣點，SX × SY；格子是 1 : 2，每個取樣點剛好是正方形），整個在 GPU 上算
 * （platform/gpu-scene.ts），這裡只準備挑字用的表：
 *
 * - 整格差不多一樣亮的地方照平均亮度挑：Paul Bourke 的 70 階 ASCII 亮度表（照字型量到的墨水量重排）。
 *   幾個墨水量差不多的字各分一小段亮度，同樣亮的地方會換著用，看起來是一片細細的紋理
 * - 取樣點差很多的格子（球、球瓶的輪廓，地上的細線）：2 × 4 個取樣點的亮度排成一個「形狀」，跟每個字的形狀
 *   （2 × 4 個區域各有多少墨水）比，挑最像的。做法照 Alex Harri 的〈ASCII characters are not pixels〉：字的形狀向量 + 對比加強
 * - 每一格的亮度（灰階）照亮度表連續變化，跟原本灰階模式一樣「字的墨水量 × 亮度」等於要的亮度
 *
 * 字的形狀要在瀏覽器裡量（platform/hifi-atlas.ts 畫在 canvas 上數墨水），這裡只管排表、比形狀。
 */

/** 每格幾欄、幾列取樣點 */
export const SX = 2
export const SY = 4
export const SN = SX * SY

/** 可以印的 ASCII（空白到 ~，95 個）：第 g 個字就是字碼 32 + g，第 0 個是空白 */
export const PRINTABLE = Array.from({ length: 95 }, (_, k) => String.fromCharCode(32 + k)).join('')
export const GLYPH_N = PRINTABLE.length

/** 字碼 → 第幾個字（不能印的字回傳 -1） */
export function glyphOf(code: number): number {
  return code >= 32 && code < 127 ? code - 32 : -1
}

/**
 * Paul Bourke 的 70 階 ASCII 亮度表（由暗到亮；原本是白底黑字由濃到淡，這裡倒過來）。
 * 照字型量到的墨水量再重排一次（HiStyle），所以順序不用跟字型完全對上
 */
export const RAMP70 = " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$"

// 亮度 → 第幾階：跟 render.ts 的灰階一樣查表
export const RES = 1024
export const VMAX = 1.25
/** 墨水量差不到這麼多（最濃 = 1）就維持原本的順序（跟 platform/calibrate.ts 的 INK_TOL 一樣） */
const INK_TOL = 0.03
/** 形狀比對的對比加強（Alex Harri 的 global contrast）：取樣點除以最亮的那個、取這個次方、再乘回去 */
export const CONTRAST = 1.8
/**
 * 取樣點差多少（最亮 - 最暗）以上，這一格就用形狀挑字：至少 EDGE_T，而且要超過最亮的 EDGE_REL 倍；
 * 格子裡有兩種東西（例如球瓶的邊緣、兩支瓶疊在一起）也是。只看絕對的差的話，球、球瓶本來就有明暗漸層的地方
 * 每一格都會用形狀挑，變成滿滿的 ' _ 而不是平順的亮度字
 */
export const EDGE_T = 0.11
export const EDGE_REL = 0.45

/** 用形狀挑的字的亮度：照這格的亮度，暗的也不會太暗（跟原本描邊的字一樣，render.ts 的 0.35 + 0.65 v^0.55） */
export function edgeTone(v: number): number {
  return 0.35 + 0.65 * Math.min(1, Math.max(0, v)) ** 0.55
}

/**
 * 每個字（PRINTABLE 的順序）在 2 × 4 個區域各被墨水蓋住幾成（0～1）：GLYPH_N × SN。
 * 在瀏覽器裡量（platform/hifi-atlas.ts），測試可以自己給
 */
export type Covers = Float32Array

/**
 * 排好的表（GPU 版上傳成貼圖，在 shader 裡照一樣的方法挑字）。換字型（第一次量）才重建
 */
export class HiStyle {
  /** 第 m 級亮度（m = v / VMAX * RES）畫哪個字 */
  readonly rampG: Uint16Array
  /** 第 m 級亮度的字要乘多少亮度（墨水量 × 亮度 = 要的亮度） */
  readonly rampB: Float32Array
  /** 亮度 → 整格一樣的話該有多少墨水（照亮度字的表；形狀比對用） */
  readonly inkCurve: Float32Array
  /** 最淡的那個字（球、球瓶再暗也畫這個，不會整個不見） */
  readonly firstInk: number
  /** 每個字的墨水量（最濃的亮度字 = 1） */
  readonly inkOf: Float32Array
  /** 形狀比對的字（第幾個字），和每個字 SN 個區域的墨水量（最濃的亮度字整格平均 = 1） */
  readonly shapeG: Uint16Array
  readonly shapeD: Float32Array
  /** 亮度表由暗到亮實際用的字（除錯用） */
  readonly ramp: string

  constructor(covers: Covers) {
    const inkRaw = new Float32Array(GLYPH_N)
    for (let g = 0; g < GLYPH_N; g++) {
      let s = 0
      for (let k = 0; k < SN; k++) s += covers[g * SN + k]
      inkRaw[g] = s / SN
    }
    // 亮度字：照量到的墨水量排（只換差很多的），最濃的 = 1
    const fill = Array.from(RAMP70, (c) => glyphOf(c.charCodeAt(0)))
    const top = Math.max(...fill.map((g) => inkRaw[g])) || 1
    const order = fill.map((_, k) => k)
    // 泡沫排序，只換「明顯比較濃卻排在前面」的相鄰兩個（第 0 個空白不動）
    for (let swapped = true; swapped;) {
      swapped = false
      for (let k = 1; k + 1 < order.length; k++) {
        if (inkRaw[fill[order[k]]] > inkRaw[fill[order[k + 1]]] + INK_TOL * top) {
          ;[order[k], order[k + 1]] = [order[k + 1], order[k]]
          swapped = true
        }
      }
    }
    const ramp = order.map((k) => fill[k])
    this.ramp = ramp.map((g) => PRINTABLE[g]).join('')
    const ink = ramp.map((g) => inkRaw[g] / top)
    this.inkOf = new Float32Array(GLYPH_N)
    for (let g = 0; g < GLYPH_N; g++) this.inkOf[g] = inkRaw[g] / top
    this.rampG = new Uint16Array(RES + 1)
    this.rampB = new Float32Array(RES + 1)
    this.inkCurve = new Float32Array(RES + 1)
    const last = ramp.length - 1
    this.firstInk = ramp[Math.min(1, last)]
    for (let m = 0; m <= RES; m++) {
      // 跟 render.ts 的 toneCurve() 一樣：字照亮度平均分，亮暗讓「墨水量 × 亮度」隨 v 連續變化，再加一點對比
      const v = (m / RES) * VMAX
      const k = Math.min(last, Math.trunc(v * last + 0.5))
      const f = Math.min(last, Math.max(0, v * last))
      const i = Math.trunc(f)
      const inkI = i >= last ? ink[last] : ink[i] + (ink[i + 1] - ink[i]) * (f - i)
      let want = inkI * (0.42 + 0.58 * Math.min(1, v) ** 0.55)
      if (v > 1) want *= 1 + 0.6 * (v - 1) // 高光可以比最濃的字本身更亮
      this.rampG[m] = ramp[k]
      this.rampB[m] = ink[k] > 0 ? Math.max(0.18, Math.min(1, want / ink[k])) : 0
      this.inkCurve[m] = inkI
    }
    // 形狀比對的字：全部可以印的字（量不到形狀的不要，空白要留著）
    const shape: number[] = []
    for (let g = 0; g < GLYPH_N; g++) if (g === 0 || inkRaw[g] > 0) shape.push(g)
    this.shapeG = Uint16Array.from(shape)
    this.shapeD = new Float32Array(shape.length * SN)
    shape.forEach((g, k) => {
      for (let s = 0; s < SN; s++) this.shapeD[k * SN + s] = covers[g * SN + s] / top
    })
  }

  /** 亮度 v → 第幾級（rampG、rampB、inkCurve 的索引） */
  level(v: number): number {
    return Math.min(RES, Math.max(0, Math.trunc((v * RES) / VMAX)))
  }

  /** 整格一樣亮 v 的格子畫哪個字 */
  rampGlyph(v: number): number {
    return this.rampG[this.level(v)]
  }

  /**
   * 2 × 4 個取樣點的亮度 sv（照 SN 的順序：一列兩個、由上到下）最像哪個字：shapeG 的第幾個。
   * 跟 GPU 版（platform/gpu-glsl.ts 的 CELL_FRAG）一樣：亮度換成墨水量、對比加強、找距離最近的字
   */
  nearest(sv: ArrayLike<number>): number {
    const t = new Float32Array(SN)
    let M = 0
    for (let s = 0; s < SN; s++) {
      t[s] = this.inkCurve[this.level(sv[s])]
      if (t[s] > M) M = t[s]
    }
    if (M <= 0) return 0
    for (let s = 0; s < SN; s++) t[s] = t[s] > 0 ? M * (t[s] / M) ** CONTRAST : 0
    const { shapeG, shapeD } = this
    let best = 0
    let bd = Infinity
    for (let k = 0; k < shapeG.length; k++) {
      let d = 0
      for (let s = 0; s < SN; s++) {
        const e = t[s] - shapeD[k * SN + s]
        d += e * e
      }
      if (d < bd) {
        bd = d
        best = k
      }
    }
    return best
  }
}

/** 一格要不要用形狀挑字（取樣點差很多，或格子裡有兩種東西） */
export function isEdge(lo: number, hi: number, mixed: boolean): boolean {
  return hi > 0.05 && (mixed || hi - lo > Math.max(EDGE_T, EDGE_REL * hi))
}
