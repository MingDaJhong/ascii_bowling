/**
 * 一格畫面的描述（core/picture.ts，網頁版才有）：
 * - paintGrid()：原本的畫質，跟以前遊戲自己組的（render → putArrows → 望遠小窗 → putBanner）一模一樣
 * - buildOverlay()：ASCII 70 階疊上去的字，跟 paintGrid() 疊上去的每一格一樣（字、東西、灰階）
 * - banner() 的 scale：1 跟 Python 版一樣，2 是每一格放大成 2 × 2
 */
import { describe, expect, it } from 'vitest'
import { BOARD_RANGE, Game } from '../src/core/game'
import { pinInset, type LensArea, type LensPlace } from '../src/core/lens'
import { OVER, buildOverlay, overlayKey, paintGrid, type Picture } from '../src/core/picture'
import { PyRandom } from '../src/core/py'
import {
  Frame, LITERAL, MAT, aimMarkCells, arrowCells, banner, isObjectMat, putAimMark, putArrows, putBanner, putInset, render,
} from '../src/core/render'

/** 瞄準時的一格（站第 board 片、往 aim 度），有望遠小窗、大字；aimScale 是小窗裡的瞄準箭頭放大幾倍 */
function aimPicture(
  W: number, H: number, fit: number, area: LensArea, place: LensPlace, word: string | null, scale = 1, aimScale = 1, board = 14, aimDeg = 1.5,
): Picture {
  const g = new Game(new PyRandom(1), null, () => 0)
  g.board = board
  g.aim = aimDeg
  const view = g.view(0)
  const fr = new Frame(W, H, fit)
  return {
    fr, view, arrows: true,
    inset: pinInset(fr, view.cam, area, place, BOARD_RANGE),
    aimScale,
    banner: word ? { word, row: 4, scale } : null,
  }
}

const CASES: [number, number, number, LensArea, LensPlace][] = [
  [168, 39, 2.6, { left: 0, right: 153, top: 5, bottom: 31 }, 'side'], // 手機橫拿
  [320, 100, 2.6, { left: 0, right: 300, top: 6, bottom: 85 }, 'side'], // 桌機
  [78, 84, 1.7, { left: 0, right: 78, top: 6, bottom: 84 }, 'top'], // 手機直拿
]

describe('paintGrid：原本的畫質', () => {
  it('跟以前遊戲自己組的一樣（render → ^ → 望遠小窗 → 大字）', () => {
    for (const [W, H, fit, area, place] of CASES) for (const tone of [true, false]) {
      const p = aimPicture(W, H, fit, area, place, 'STRIKE!')
      expect(p.inset, `${W} × ${H}`).not.toBeNull()
      const old = render(p.fr, p.view, tone)
      putArrows(old, p.fr, p.view.cam)
      const sub = render(p.inset!.frame, p.view, tone)
      putAimMark(sub, p.inset!.frame, p.view.cam, p.view.guide)
      putInset(old, sub, p.inset!.i0, p.inset!.j0)
      putBanner(old, 'STRIKE!', 4)
      const grid = paintGrid(p, tone)
      expect(grid.chars).toEqual(old.chars)
      expect(grid.mat).toEqual(old.mat)
      expect(grid.tone).toEqual(old.tone)
    }
  })
})

describe('buildOverlay：ASCII 70 階疊上去的字', () => {
  it('跟 paintGrid() 疊上去的每一格一樣；箭頭的 ^ 只標「看得到球道才畫」、瞄準箭頭的黑框只標「沒有球瓶才畫」', () => {
    for (const [W, H, fit, area, place] of CASES) for (const [word, aimScale] of [[null, 1], ['STRIKE!', 2], ['SPARE', 3]] as const) {
      const p = aimPicture(W, H, fit, area, place, word, 1, aimScale)
      const grid = paintGrid(p, true)
      const base = render(p.fr, p.view, true)
      const out = new Uint8Array(W * H * 4)
      buildOverlay(p, out)
      const ins = p.inset!
      const inInset = (i: number, j: number): boolean =>
        i > ins.i0 && i < ins.i0 + ins.frame.W + 1 && j > ins.j0 && j < ins.j0 + ins.frame.H + 1
      for (let idx = 0; idx < W * H; idx++) {
        const [code, m, tone, flags] = out.subarray(4 * idx, 4 * idx + 4)
        const i = idx % W
        const j = Math.trunc(idx / W)
        const at = `${W} × ${H} ${word} (${i}, ${j})`
        if (flags & OVER.LANE) {
          // ^：只有底下是球道才會畫（GPU 判斷），畫的話跟 paintGrid() 一樣
          expect(flags & OVER.ON, at).toBeTruthy()
          if ((base.mat[idx] & 0x7f) === MAT.LANE) {
            expect(grid.chars[idx], at).toBe(code)
            expect(grid.mat[idx], at).toBe(m | LITERAL)
          }
        } else if (flags & OVER.CLEAR) {
          // 瞄準箭頭的黑框：底下是球、球瓶就不畫（GPU 判斷），畫的話跟 paintGrid() 一樣
          expect(flags & OVER.ON, at).toBeTruthy()
          if (!isObjectMat(grid.mat[idx])) {
            expect(grid.chars[idx], at).toBe(code)
            expect(grid.mat[idx], at).toBe(m | LITERAL)
          }
        } else if (flags & OVER.ON) {
          expect(String.fromCharCode(grid.chars[idx]), at).toBe(String.fromCharCode(code))
          expect(grid.mat[idx], at).toBe(m | LITERAL)
          const t = grid.tone![idx]
          expect(t < 0 ? 229 : t, at).toBe(tone) // -1 是預設的灰（screen.ts 的 DEFAULT_GRAY）
        } else if (!inInset(i, j)) {
          // 沒有疊字的地方（小窗裡面以外）：paintGrid() 也沒動過
          expect(grid.chars[idx], at).toBe(base.chars[idx])
          expect(grid.mat[idx], at).toBe(base.mat[idx])
        }
      }
    }
  })

  it('疊上去的字沒變的話 overlayKey() 一樣，換站位、換字就不一樣', () => {
    const [W, H, fit, area, place] = CASES[0]
    const a = aimPicture(W, H, fit, area, place, 'STRIKE!')
    const b = aimPicture(W, H, fit, area, place, 'STRIKE!')
    expect(overlayKey(a)).toBe(overlayKey(b))
    expect(overlayKey(aimPicture(W, H, fit, area, place, 'SPARE'))).not.toBe(overlayKey(a))
    const g = new Game(new PyRandom(1), null, () => 0)
    g.board = 30
    const moved = { ...a, view: g.view(0) }
    moved.inset = pinInset(a.fr, moved.view.cam, area, place, BOARD_RANGE)
    expect(overlayKey(moved)).not.toBe(overlayKey(a))
  })

  it('arrowCells()、aimMarkCells() 就是 putArrows()、putAimMark() 改的那幾格', () => {
    const p = aimPicture(168, 39, 2.6, CASES[0][3], 'side', null, 1, 1, 20, 0)
    const grid = render(p.fr, p.view, true)
    const before = grid.chars.slice()
    putArrows(grid, p.fr, p.view.cam)
    const changed = [...grid.chars.keys()].filter((i) => grid.chars[i] !== before[i])
    expect(arrowCells(p.fr, p.view.cam).filter((i) => (render(p.fr, p.view, true).mat[i] & 0x7f) === MAT.LANE).sort()).toEqual(changed.sort())
    const f = p.inset!.frame
    const sub = render(f, p.view, true)
    const sb = sub.chars.slice()
    const sm = sub.mat.slice()
    putAimMark(sub, f, p.view.cam, p.view.guide)
    const { marks, halo } = aimMarkCells(f, p.view.cam, p.view.guide)
    expect(marks.length).toBeGreaterThan(0) // 小窗下面不到兩列的話只畫得下 ^
    expect(marks[0][1]).toBe(94)
    for (const [k, code] of marks) expect(sub.chars[k]).toBe(code)
    // 改了的格子 = 箭頭 + 黑框裡不是球瓶、本來也不是空白的
    const want = [...marks.map(([k]) => k), ...halo.filter((k) => !isObjectMat(sm[k]) && sb[k] !== 32)]
    expect([...sub.chars.keys()].filter((k) => sub.chars[k] !== sb[k]).sort()).toEqual(want.sort())
  })
})

describe('小窗裡的瞄準箭頭', () => {
  // 桌機密度 2× 的格數、正對著瓶：箭頭在小窗中間，下面也放得下（小窗矮的話箭頭的下半截會被切掉，頭先留著）
  const p = aimPicture(640, 200, 2.6, { left: 0, right: 600, top: 12, bottom: 170 }, 'side', null, 1, 1, 20, 0)
  const f = p.inset!.frame
  const shape = (scale: number): { rows: string[]; mark: ReturnType<typeof aimMarkCells> } => {
    const mark = aimMarkCells(f, p.view.cam, p.view.guide, scale)
    const ks = mark.marks.map(([k]) => k)
    const x0 = Math.min(...ks.map((k) => k % f.W))
    const x1 = Math.max(...ks.map((k) => k % f.W))
    const y0 = Math.min(...ks.map((k) => Math.trunc(k / f.W)))
    const y1 = Math.max(...ks.map((k) => Math.trunc(k / f.W)))
    const rows: string[] = []
    for (let y = y0; y <= y1; y++) {
      let line = ''
      for (let x = x0; x <= x1; x++) {
        const m = mark.marks.find(([k]) => k === y * f.W + x)
        line += m ? String.fromCharCode(m[1]) : ' '
      }
      rows.push(line)
    }
    return { rows, mark }
  }

  it('scale 1 是 ^ 和 |；放大的話頭 scale 列、桿 scale 列，尖端的位置不變；小窗下面放不下就切掉下半截', () => {
    expect(shape(1).rows).toEqual(['^', '|'])
    expect(shape(2).rows).toEqual([' ^ ', '/|\\', ' | ', ' | '])
    expect(shape(3).rows).toEqual(['  ^  ', ' /|\\ ', '/ | \\', '  |  ', '  |  ', '  |  '])
    const tip = (scale: number): number => shape(scale).mark.marks[0][0]
    expect(tip(2)).toBe(tip(1))
    expect(tip(3)).toBe(tip(1))
    const low = aimPicture(168, 39, 2.6, CASES[0][3], 'side', null, 1, 1, 20, 0) // 手機橫拿 1×：小窗很矮
    const m = aimMarkCells(low.inset!.frame, low.view.cam, low.view.guide, 3).marks
    expect(String.fromCharCode(m[0][1])).toBe('^')
    expect(m.every(([k]) => k < low.inset!.frame.W * low.inset!.frame.H)).toBe(true)
  })

  it('黑框：箭頭周圍一圈，不含箭頭本身、也不含尖端上面那一列', () => {
    for (const scale of [1, 2, 3]) {
      const { mark } = shape(scale)
      const on = new Set(mark.marks.map(([k]) => k))
      const tipRow = Math.trunc(mark.marks[0][0] / f.W)
      expect(mark.halo.length).toBeGreaterThan(0)
      for (const k of mark.halo) {
        expect(on.has(k)).toBe(false)
        expect(Math.trunc(k / f.W)).toBeGreaterThanOrEqual(tipRow)
      }
      expect(new Set(mark.halo).size).toBe(mark.halo.length)
    }
  })

  it('黑框不蓋到球瓶', () => {
    const sub = render(f, p.view, true)
    const before = sub.mat.slice()
    putAimMark(sub, f, p.view.cam, p.view.guide, 3)
    for (const k of aimMarkCells(f, p.view.cam, p.view.guide, 3).halo) {
      if (isObjectMat(before[k])) expect(sub.mat[k]).toBe(before[k])
    }
  })
})

describe('大字放大（banner 的 scale）', () => {
  it('scale 2：每一格放大成 2 × 2，夠寬的話一樣畫成兩倍寬', () => {
    for (const W of [60, 200]) {
      const one = banner('STRIKE!', W / 2)
      const two = banner('STRIKE!', W, 2)
      expect(two.length).toBe(one.length * 2)
      one.forEach((line, r) => {
        const big = Array.from(line, (c) => c + c).join('')
        expect(two[2 * r]).toBe(big)
        expect(two[2 * r + 1]).toBe(big)
      })
    }
  })
})
