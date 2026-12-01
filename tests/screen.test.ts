/**
 * 網頁版才有的畫面輸出（沒有 Python 對照）：
 * - render() 的 Grid.mat：每一格畫的是什麼東西（上色、光暈用）；字元、灰階不受影響（render.test.ts 照樣跟 Python 比對）
 * - platform/calibrate.ts：字型的墨水量校正、光暈的模糊、量畫面卡不卡
 */
import { describe, expect, it } from 'vitest'
import { CHARS, Frame, INK, LITERAL, MAT, put, putBanner, render } from '../src/core/render'
import { FrameWatch, INK_TOL, boxBlur, drawEvery, fitRamp } from '../src/platform/calibrate'
import data from './fixtures/render.json'
import { toView, type JsonView } from './helpers'

const view = (name: string, tone = true) => {
  const item = data.find((d) => d.name === name && d.tone === tone)!
  return { item, grid: render(new Frame(item.W, item.H, 0), toView(item.view as JsonView), tone) }
}

const count = (mat: Uint8Array, m: number): number => mat.reduce((n, v) => n + ((v & 0x7f) === m ? 1 : 0), 0)

describe('Grid.mat：每一格畫的是什麼', () => {
  it('瞄準時：看得到球、球瓶、球道、溝槽、遮板的燈、瞄準線', () => {
    const { grid } = view('aim-0-20')
    for (const m of [MAT.BALL, MAT.PIN, MAT.LANE, MAT.GUTTER, MAT.LIGHT, MAT.MASK, MAT.GUIDE]) {
      expect(count(grid.mat, m), `種類 ${m}`).toBeGreaterThan(0)
    }
  })

  it('滾球中：油痕跟在球後面；靠近球瓶時看得到瓶頸的紅線、兩側的擋板', () => {
    expect(count(view('roll-0-0.3').grid.mat, MAT.OIL)).toBeGreaterThan(0)
    const { grid } = view('roll-0-0.55')
    for (const m of [MAT.STRIPE, MAT.DECK, MAT.KICK, MAT.DARK]) expect(count(grid.mat, m), `種類 ${m}`).toBeGreaterThan(0)
  })

  it('描邊字元照字面畫（字型校正不能換掉），亮度字元不是', () => {
    for (const tone of [true, false]) {
      const { grid } = view('aim-0-20', tone)
      grid.mat.forEach((m, idx) => {
        const c = String.fromCharCode(grid.chars[idx])
        if ('()/\\_'.includes(c)) expect(m & LITERAL, `描邊字元 ${c}`).toBeTruthy()
        else if (c !== '-') expect(m & LITERAL, `亮度字元 ${c}`).toBeFalsy()
      })
    }
  })

  it('疊上去的文字照字面畫；大字依字決定顏色', () => {
    const { grid } = view('aim-0-20')
    put(grid, 0, 0, 'HI')
    expect(grid.mat[0]).toBe(MAT.TEXT | LITERAL)
    putBanner(grid, 'STRIKE!', 5)
    const row = 5 + 3
    const ms = new Set(Array.from(grid.mat.subarray(row * grid.W, (row + 1) * grid.W), (m) => m))
    expect(ms.has(MAT.STRIKE | LITERAL)).toBe(true)
  })

  it('連續全倒的大字：DOUBLE 跟 STRIKE! 同色，TURKEY! 自己一種顏色；每個字母都有字形', () => {
    for (const [word, m] of [['DOUBLE', MAT.STRIKE], ['TURKEY!', MAT.TURKEY]] as const) {
      const { grid } = view('aim-0-20')
      putBanner(grid, word, 5)
      const row = Array.from(grid.mat.subarray(8 * grid.W, 9 * grid.W))
      expect(row.includes(m | LITERAL), word).toBe(true)
      const lines = grid.lines().slice(6, 11).join('')
      expect(lines.includes('#'), word).toBe(true)
    }
  })
})

describe('字型校正（fitRamp）', () => {
  it('墨水量的順序跟原本一樣：字不換，亮度照 INK 補', () => {
    const fit = fitRamp(CHARS, (c) => INK[CHARS.indexOf(c)] * 0.4) // 同樣的比例，只是絕對值不同
    expect(fit.shown).toBe(CHARS)
    expect(fit.ink[fit.ink.length - 1]).toBe(1)
    fit.gain.forEach((g) => expect(g).toBe(1))
  })

  it('明顯比較濃的字排到後面去，差不多的維持原本的順序', () => {
    const ink: Record<string, number> = { '.': 0.1, '-': 0.3, ':': 0.2, x: 0.5, '*': 0.5 + INK_TOL / 2, '@': 1 }
    const fit = fitRamp(' .-:x*@', (c) => ink[c])
    expect(fit.shown).toBe(' .:-x*@')
  })

  it('補亮度：墨水量 × 亮度 = 原本假設的墨水量，最多 2 倍、最少一半', () => {
    const ref = [0, 0.2, 0.5, 1]
    const ink: Record<string, number> = { '.': 0.05, '+': 0.5, '@': 1 }
    const fit = fitRamp(' .+@', (c) => ink[c], ref)
    expect(fit.gain).toEqual([1, 2, 1, 1]) // '.' 要 4 倍，最多 2 倍
    const fit2 = fitRamp(' .+@', (c) => ({ '.': 0.3, '+': 0.25, '@': 1 })[c]!, ref)
    expect(fit2.shown).toBe(' +.@') // '.' 比 '+' 還濃
    fit2.gain.slice(1).forEach((g, k) => expect(fit2.ink[k + 1] * g).toBeCloseTo(Math.min(ref[k + 1], fit2.ink[k + 1] * 2), 9))
  })
})

/** 一格一格加起來的方框模糊（超出邊界當成 0），對照用 */
function slowBlur(a: number[], W: number, H: number, rx: number, ry: number): number[] {
  const h = a.map((_, idx) => {
    const i = idx % W
    const r0 = idx - i
    let s = 0
    for (let d = -rx; d <= rx; d++) if (i + d >= 0 && i + d < W) s += a[r0 + i + d]
    return s / (2 * rx + 1)
  })
  return h.map((_, idx) => {
    const j = Math.trunc(idx / W)
    let s = 0
    for (let d = -ry; d <= ry; d++) if (j + d >= 0 && j + d < H) s += h[idx + d * W]
    return s / (2 * ry + 1)
  })
}

describe('光暈的模糊（boxBlur）', () => {
  it('跟一格一格加起來的結果一樣', () => {
    const W = 7
    const H = 5
    const src = Array.from({ length: W * H }, (_, k) => ((k * 37) % 11) / 10)
    for (const [rx, ry, passes] of [[2, 1, 1], [2, 1, 2], [0, 2, 1], [3, 0, 2], [9, 9, 1]]) {
      const a = Float32Array.from(src)
      boxBlur(a, new Float32Array(W * H), W, H, rx, ry, passes)
      let want = src
      for (let p = 0; p < passes; p++) want = slowBlur(want, W, H, rx, ry)
      a.forEach((v, k) => expect(v, `rx=${rx} ry=${ry} passes=${passes} 第 ${k} 格`).toBeCloseTo(want[k], 5))
    }
  })
})

describe('螢幕每更新幾次畫一格（drawEvery）', () => {
  it('120 Hz 以上才隔幾次畫一格；75、90 Hz 每次都畫（不能掉到 45 fps）', () => {
    const fps = (hz: number): number => hz / drawEvery(1000 / hz, 60)
    expect(fps(60)).toBe(60)
    expect(fps(75)).toBe(75)
    expect(fps(90)).toBe(90)
    expect(fps(120)).toBe(60)
    expect(fps(144)).toBe(72)
    expect(fps(240)).toBe(60)
    expect(fps(30)).toBe(30) // iPhone 低耗電模式
    expect(drawEvery(0, 60)).toBe(1) // 還沒量到
    for (let hz = 30; hz <= 360; hz += 1) expect(fps(hz), `${hz} Hz`).toBeGreaterThanOrEqual(Math.min(hz, 55))
  })
})

describe('量畫面卡不卡（FrameWatch）', () => {
  it('記滿之前是 0；用中位數，偶爾卡一下不算', () => {
    const w = new FrameWatch(5)
    for (const ms of [16, 17, 16]) w.push(ms)
    expect(w.median()).toBe(0)
    w.push(90) // 出手那一格
    w.push(16)
    expect(w.median()).toBe(16)
    w.push(1000) // 分頁切到背景：不記
    expect(w.median()).toBe(16)
    for (let k = 0; k < 5; k++) w.push(50)
    expect(w.median()).toBe(50)
    w.clear()
    expect(w.median()).toBe(0)
  })
})
