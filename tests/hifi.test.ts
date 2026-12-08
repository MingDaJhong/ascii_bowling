/**
 * ASCII 70 階的挑字表（core/hifi.ts，網頁版才有）。
 * 字的形狀本來要在瀏覽器裡量（platform/hifi-atlas.ts），這裡自己編一套：亮度表的字照順序越來越濃（每個區域一樣），
 * 再加幾個形狀很明顯的字（_ 只有最下面、^ 只有最上面、| 只有中間兩欄的右邊…）
 */
import { describe, expect, it } from 'vitest'
import { GLYPH_N, HiStyle, PRINTABLE, RAMP70, RES, SN, SX, SY, VMAX, glyphOf, isEdge, type Covers } from '../src/core/hifi'

const fakeCovers = (): Covers => {
  const c = new Float32Array(GLYPH_N * SN)
  const set = (ch: string, f: (s: number) => number): void => {
    const g = glyphOf(ch.charCodeAt(0))
    for (let s = 0; s < SN; s++) c[g * SN + s] = f(s)
  }
  // 亮度表：第 k 個字整格一樣濃，濃度跟著 k 變（空白是 0）
  Array.from(RAMP70).forEach((ch, k) => set(ch, () => (0.6 * k) / (RAMP70.length - 1)))
  // 形狀很明顯的幾個字（蓋掉上面的）：s = 列 × SX + 欄
  const row = (s: number): number => Math.trunc(s / SX)
  set('_', (s) => (row(s) === SY - 1 ? 0.8 : 0))
  set('^', (s) => (row(s) === 0 ? 0.5 : 0))
  set('/', (s) => ((s % SX === 1) === row(s) < 2 ? 0.45 : 0))
  return c
}

describe('ASCII 70 階的挑字表', () => {
  const st = new HiStyle(fakeCovers())

  it('可以印的字：第 g 個是字碼 32 + g', () => {
    expect(GLYPH_N).toBe(95)
    for (let g = 0; g < GLYPH_N; g++) expect(glyphOf(PRINTABLE.charCodeAt(g))).toBe(g)
    expect(glyphOf(10)).toBe(-1)
    expect(glyphOf(127)).toBe(-1)
  })

  it('亮度表：最暗是空白、最亮是最濃的字；畫出來的亮度（墨水量 × 亮度）隨亮度變亮', () => {
    expect(st.rampGlyph(0)).toBe(0)
    expect(st.ramp[0]).toBe(' ')
    expect(st.ramp.length).toBe(RAMP70.length)
    expect(st.rampGlyph(1)).toBe(glyphOf('$'.charCodeAt(0))) // 編的形狀裡最濃的是表的最後一個
    let prev = 0
    for (let m = 0; m <= RES; m++) {
      const shown = st.inkOf[st.rampG[m]] * st.rampB[m]
      if ((m / RES) * VMAX <= 1) expect(shown, `第 ${m} 級`).toBeGreaterThanOrEqual(prev - 0.02)
      prev = Math.max(prev, shown)
    }
    expect(st.inkCurve[st.level(1)]).toBeCloseTo(1, 3)
  })

  it('有亮度的地方一定有字（最淡的那個字）', () => {
    expect(st.firstInk).not.toBe(0)
    expect(st.inkOf[st.firstInk]).toBeGreaterThan(0)
  })

  it('形狀比對：只有最下面亮的格子挑 _、只有上面亮的挑 ^、全暗是空白', () => {
    const pick = (sv: number[]): string => PRINTABLE[st.shapeG[st.nearest(sv)]]
    expect(pick([0, 0, 0, 0, 0, 0, 0.9, 0.9])).toBe('_')
    expect(pick([0.7, 0.7, 0, 0, 0, 0, 0, 0])).toBe('^')
    expect(pick([0, 0.8, 0, 0.8, 0.8, 0, 0.8, 0])).toBe('/')
    expect(pick([0, 0, 0, 0, 0, 0, 0, 0])).toBe(' ')
  })

  it('用形狀挑字的格子：差得夠多（絕對、相對都要），或格子裡有兩種東西', () => {
    expect(isEdge(0, 0.04, true)).toBe(false) // 太暗：不管
    expect(isEdge(0.5, 0.58, false)).toBe(false) // 亮的東西上的漸層
    expect(isEdge(0.1, 0.6, false)).toBe(true)
    expect(isEdge(0.0, 0.1, false)).toBe(false) // 差不到 EDGE_T
    expect(isEdge(0.5, 0.52, true)).toBe(true) // 兩種東西的交界
  })
})
