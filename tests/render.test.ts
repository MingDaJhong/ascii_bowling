/**
 * 畫面跟 Python 版比對：同一個場景（鏡頭、球、球瓶的位置都一樣），每一格的字元和灰階都要一樣。
 * 少數格子可能因為 JS 和 Python 的數學函式差在最後一位、剛好落在兩個字元的分界上而不同，最多容許 0.1%。
 */
import { describe, expect, it } from 'vitest'
import { Frame, render } from '../src/core/render'
import data from './fixtures/render.json'
import { toView, type JsonView } from './helpers'

const TONE_BASE = 231
const toneText = (tone: Int16Array, W: number, H: number): string[] => {
  const out: string[] = []
  for (let j = 0; j < H; j++) {
    let s = ''
    for (let i = 0; i < W; i++) {
      const c = tone[j * W + i]
      s += c < 0 ? '.' : String.fromCharCode(c - TONE_BASE + 65)
    }
    out.push(s)
  }
  return out
}

function diff(a: string[], b: string[]): number {
  let n = 0
  a.forEach((row, j) => {
    for (let i = 0; i < Math.max(row.length, b[j].length); i++) if (row[i] !== b[j][i]) n++
  })
  return n
}

describe('畫面跟 Python 版一樣', () => {
  for (const item of data) {
    it(`${item.name}（${item.W}×${item.H}，${item.tone ? '灰階' : '單色'}）`, () => {
      const grid = render(new Frame(item.W, item.H, 0), toView(item.view as JsonView), item.tone)
      const cells = item.W * item.H
      const charDiff = diff(grid.lines(), item.lines)
      expect(charDiff, `字元不同的格數\n${grid.lines().join('\n')}`).toBeLessThanOrEqual(cells * 0.001)
      if (item.tone) {
        const toneDiff = diff(toneText(grid.tone!, item.W, item.H), item.tones!)
        expect(toneDiff, '灰階不同的格數').toBeLessThanOrEqual(cells * 0.001)
      }
    })
  }
})
