/**
 * 網頁版才有的畫面輸出（沒有 Python 對照）：
 * - render() 的 Grid.mat：每一格畫的是什麼東西（上色、光暈用）；字元、灰階不受影響（render.test.ts 照樣跟 Python 比對）
 * - putArrows()：瞄準時疊在箭頭上的 ^
 * - 望遠小窗：lensFrame()、putInset()、小窗裡的瞄準箭頭 putAimMark()、core/lens.ts 的 pinInset()；直拿時主畫面往下移、平板拉遠（liftFrame()、portraitFit()）
 * - 觸控拖曳的加速（platform/input.ts 的 dragGain()）
 * - 球瓶區的慢動作重播（core/slowmo.ts）：鏡頭擺在哪裡、播哪一段
 * - 球瓶照真的旋轉體畫（render.ts 的 pinHitterExact()，View.exactPins）
 * - platform/calibrate.ts：字型的墨水量校正、光暈的模糊、量畫面卡不卡
 */
import { describe, expect, it } from 'vitest'
import { searchShot } from '../src/core/demo'
import { SPARE_LIMITS } from '../src/core/spares'
import { BOARD_RANGE, Game } from '../src/core/game'
import { LENS_ZOOM, liftFrame, pinInset, portraitFit, type LensArea, type LensPlace } from '../src/core/lens'
import { finish } from '../src/core/physics'
import { PyRandom } from '../src/core/py'
import { Replay, aimCamera } from '../src/core/replay'
import { SLOW, SlowMo, canSlowMo } from '../src/core/slowmo'
import { BALL_Z0, LANE_LEN, PIN_H, PIN_PROFILE, PIN_RMAX, PIT_Z, PY_PIT_Z, SPOTS, type Vec3 } from '../src/core/world'
import {
  CHARS, Frame, Grid, INK, LITERAL, MAT, arrowSpot, lensFrame, pinHitterExact, put, putAimMark, putArrows, putBanner, putInset, render,
} from '../src/core/render'
import { FrameWatch, INK_TOL, boxBlur, drawEvery, fitRamp } from '../src/platform/calibrate'
import { dragGain } from '../src/platform/input'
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

describe('箭頭上的 ^（putArrows）', () => {
  /** 瞄準時的一格（站第 board 片、往 aim 度），疊上 ^ 之前、之後 */
  function aim(W: number, H: number, board: number, aimDeg: number, guide: boolean) {
    const g = new Game(new PyRandom(1), null, () => 0)
    g.board = board
    g.aim = aimDeg
    const v = g.view(0)
    if (!guide) v.guide = null
    const fr = new Frame(W, H)
    const grid = render(fr, v, true)
    const before = { chars: grid.chars.slice(), tone: grid.tone!.slice(), mat: grid.mat.slice() }
    putArrows(grid, fr, v.cam)
    const changed = [...grid.chars.keys()].filter((i) => grid.chars[i] !== before.chars[i] || grid.mat[i] !== before.mat[i])
    return { grid, before, changed }
  }

  it('7 支箭頭各疊一個 ^，只改那幾格；中間那支最遠', () => {
    for (const [W, H] of [[168, 39], [78, 60], [320, 100]]) {
      const { grid, before, changed } = aim(W, H, 20, 0, false)
      expect(changed.length, `${W} × ${H}`).toBe(7)
      for (const i of changed) {
        expect(String.fromCharCode(grid.chars[i])).toBe('^')
        expect(grid.mat[i]).toBe(MAT.ARROW | LITERAL)
        expect(before.mat[i] & 0x7f).toBe(MAT.LANE)
      }
      // 從右到左是第 1～7 支（在畫面上從右到左），中間第 4 支最遠（列號最小）
      const cells = changed.map((i) => [i % W, Math.floor(i / W)]).sort((a, b) => b[0] - a[0])
      expect(cells[3][1]).toBe(Math.min(...cells.map((c) => c[1])))
      expect(arrowSpot(1)[0]).toBeGreaterThan(0)
    }
  })

  it('被瞄準線蓋住的那一支不疊（瞄準線比較重要）', () => {
    const { grid, changed } = aim(168, 39, 20, 0, true)
    expect(changed.length).toBe(6)
    expect(changed.every((i) => grid.mat[i] === (MAT.ARROW | LITERAL))).toBe(true)
  })
})

describe('望遠小窗', () => {
  it('lensFrame：就是焦距長 3 倍的大畫面裁下來的一塊（視線一模一樣）', () => {
    const fr = new Frame(80, 30, 0)
    const big = new Frame(240, 90, 0) // 垂直視角固定，格子多 3 倍 = 焦距長 3 倍
    const lens = lensFrame(fr, 40, 12, 3, 30, 10) // 小窗的中心對著主畫面的 (30, 10)：大畫面的 (90, 30)
    const [di, dj] = [90 - 20, 30 - 6]
    for (let j = 0; j < lens.H; j++) {
      for (let i = 0; i < lens.W; i++) {
        for (let c = 0; c < 3; c++) {
          expect(lens.rays[3 * (j * lens.W + i) + c]).toBeCloseTo(big.rays[3 * ((j + dj) * big.W + i + di) + c], 12)
        }
      }
    }
    const p: [number, number, number] = [0.2, 0.1, 18.5]
    const cam: [number, number, number] = [0.1, 0.5, -1.1]
    const [u, v] = fr.spot(cam, p)!
    const [U, V] = lens.spot(cam, p)!
    expect(U).toBeCloseTo(20 + 3 * (u - 30), 9)
    expect(V).toBeCloseTo(6 + 3 * (v - 10), 9)
  })

  it('putInset：加一圈框，裡面照抄小窗，超出畫面的不畫', () => {
    const grid = new Grid(10, 6, true)
    const inset = new Grid(3, 2, true)
    inset.chars.fill(64) // @
    inset.mat.fill(MAT.PIN)
    inset.tone!.fill(250)
    putInset(grid, inset, 6, 3) // 整塊 5 × 4，右邊、下面各超出一格
    expect(grid.lines()).toEqual([
      '          ',
      '          ',
      '          ',
      '      +---',
      '      |@@@',
      '      |@@@',
    ])
    expect(grid.mat[4 * 10 + 7]).toBe(MAT.PIN)
    expect(grid.tone![4 * 10 + 7]).toBe(250)
    expect(grid.mat[3 * 10 + 6]).toBe(MAT.LENS | LITERAL)
  })

  /** 瞄準時的主畫面和小窗（站第 board 片） */
  function aimShot(
    W: number, H: number, fit: number, board: number, area: LensArea, place: LensPlace, aim = 0,
    boards: readonly [number, number] = BOARD_RANGE,
  ) {
    const g = new Game(new PyRandom(1), null, () => 0)
    g.board = board
    g.aim = aim
    const v = g.view(0)
    const fr = new Frame(W, H, fit)
    const grid = render(fr, v, true)
    putArrows(grid, fr, v.cam)
    return { fr, v, grid, ins: pinInset(fr, v.cam, area, place, boards) }
  }

  const CASES: [number, number, number, LensArea, LensPlace][] = [
    [168, 39, 2.6, { left: 0, right: 153, top: 5, bottom: 31 }, 'side'], // 手機橫拿
    [320, 100, 2.6, { left: 0, right: 300, top: 6, bottom: 85 }, 'side'], // 桌機
    [78, 84, 1.7, { left: 0, right: 78, top: 6, bottom: 84 }, 'top'], // 手機直拿（記分表下面）
  ]

  // 一般的站位範圍、技術球比較寬的範圍（站到最邊邊時鏡頭跟著移得比較遠）
  const RANGES: (readonly [number, number])[] = [BOARD_RANGE, SPARE_LIMITS.boards]
  const edges = (r: readonly [number, number]): number[] => [r[0], 20, r[1]]

  it('放得下：在範圍裡、放大 1.6 倍以上；換站位時框不動', () => {
    for (const [W, H, fit, area, place] of CASES) for (const range of RANGES) {
      const spots = new Set<string>()
      for (let b = range[0]; b <= range[1]; b += 2) {
        const { ins } = aimShot(W, H, fit, b, area, place, 0, range)
        expect(ins, `${W} × ${H} 站位 ${range.join('～')}`).not.toBeNull()
        const { i0, j0, frame, zoom } = ins!
        expect(zoom).toBeGreaterThanOrEqual(1.6)
        expect(i0).toBeGreaterThanOrEqual(area.left)
        expect(i0 + frame.W + 2).toBeLessThanOrEqual(area.right)
        expect(j0).toBeGreaterThanOrEqual(area.top)
        expect(j0 + frame.H + 2).toBeLessThanOrEqual(area.bottom)
        spots.add(`${i0} ${j0} ${frame.W} ${frame.H}`)
      }
      expect(spots.size, `${W} × ${H}`).toBe(1)
    }
  })

  it('不會蓋到球道、球瓶、箭頭上的 ^（直拿在球瓶上面）', () => {
    const IMPORTANT: number[] = [MAT.LANE, MAT.ARROW, MAT.GUIDE, MAT.PIN, MAT.STRIPE, MAT.BALL, MAT.DECK]
    for (const [W, H, fit, area, place] of CASES) for (const range of RANGES) {
      for (const b of edges(range)) {
        const { grid, ins } = aimShot(W, H, fit, b, area, place, 0, range)
        const { i0, j0, frame } = ins!
        const under: number[] = []
        for (let j = j0; j < j0 + frame.H + 2; j++) for (let i = i0; i < i0 + frame.W + 2; i++) under.push(grid.mat[j * W + i] & 0x7f)
        const label = `${W} × ${H} 第 ${b} 片`
        expect(under.filter((m) => IMPORTANT.includes(m)), label).toEqual([])
      }
    }
  })

  it('小窗裡的球瓶在正中間，比主畫面大好幾倍', () => {
    for (const [W, H, fit, area, place] of CASES) for (const range of RANGES) {
      for (const b of edges(range)) {
        const { fr, v, grid, ins } = aimShot(W, H, fit, b, area, place, 0, range)
        const small = render(ins!.frame, v, true)
        const pinsAt = (g: Grid): number[] => [...g.mat.keys()].filter((k) => (g.mat[k] & 0x7f) === MAT.PIN)
        const cols = pinsAt(small).map((k) => k % small.W)
        const mid = (Math.min(...cols) + Math.max(...cols) + 1) / 2
        expect(Math.abs(mid - small.W / 2), `${W} × ${H} 第 ${b} 片`).toBeLessThan(small.W * 0.08)
        expect(pinsAt(small).length / pinsAt(grid).length).toBeGreaterThan(ins!.zoom * ins!.zoom * 0.6)
        expect(fr.W).toBe(W)
      }
    }
  })

  it('範圍超出畫面的部分不算（密度高、畫面比畫面區小，「選單」在畫面外面）', () => {
    // 桌機 2.5×：格數到上限 800 × 250，畫面四周留黑邊，量到的上緣、下緣都在畫面外面
    for (const [W, H, area] of [
      [800, 250, { left: 0, right: 800, top: -26, bottom: 270 }],
      [320, 100, { left: -5, right: 330, top: -10, bottom: 110 }],
    ] as const) {
      const { ins } = aimShot(W, H, 2.6, 4, area, 'side', 0, SPARE_LIMITS.boards)
      expect(ins, `${W} × ${H}`).not.toBeNull()
      const { i0, j0, frame } = ins!
      expect(i0).toBeGreaterThanOrEqual(0)
      expect(j0, `${W} × ${H}`).toBeGreaterThanOrEqual(0)
      expect(i0 + frame.W + 2).toBeLessThanOrEqual(W)
      expect(j0 + frame.H + 2).toBeLessThanOrEqual(H)
      const inside = { left: Math.max(0, area.left), right: Math.min(W, area.right), top: Math.max(0, area.top), bottom: Math.min(H, area.bottom) }
      expect(aimShot(W, H, 2.6, 4, inside, 'side', 0, SPARE_LIMITS.boards).ins).toEqual(ins)
    }
    // 直拿：記分表在畫面上面
    const { ins } = aimShot(78, 84, 1.7, 20, { left: 0, right: 78, top: -8, bottom: 84 }, 'top')
    expect(ins!.j0).toBeGreaterThanOrEqual(0)
  })

  it('範圍太小就不畫', () => {
    expect(aimShot(168, 39, 2.6, 20, { left: 0, right: 130, top: 5, bottom: 31 }, 'side').ins).toBeNull()
    expect(aimShot(78, 84, 1.7, 20, { left: 0, right: 78, top: 20, bottom: 84 }, 'top').ins).toBeNull()
    expect(aimShot(78, 84, 1.7, 20, { left: 60, right: 78, top: 6, bottom: 84 }, 'top').ins).toBeNull()
  })

  it('瞄準箭頭：綠線延伸到 1 號瓶那一排的地方，畫在瓶前面、不蓋到瓶；方向偏了箭頭跟著偏', () => {
    const area: LensArea = { left: 0, right: 78, top: 6, bottom: 84 }
    const markAt = (board: number, aim: number): [number, number] => {
      const { v, ins } = aimShot(78, 84, 1.7, board, area, 'top', aim)
      const sub = render(ins!.frame, v, true)
      const before = sub.mat.slice()
      putAimMark(sub, ins!.frame, v.cam, v.guide)
      const marks = [...sub.mat.keys()].filter((k) => sub.mat[k] === (MAT.GUIDE | LITERAL))
      expect(marks.length).toBeGreaterThan(0)
      for (const k of marks) expect(before[k] & 0x7f).not.toBe(MAT.PIN)
      const top = Math.min(...marks)
      expect(String.fromCharCode(sub.chars[top])).toBe('^')
      // 箭頭正上方就是那條線在 1 號瓶那一排的位置
      const [gx, gz, slope] = v.guide!
      const s = ins!.frame.spot(v.cam, [gx + slope * (18.29 - gz), 0, 18.29])!
      expect(top % sub.W).toBe(Math.floor(s[0]))
      return [top % sub.W, Math.floor(top / sub.W)]
    }
    const [straight] = markAt(20, 0)
    const [right] = markAt(20, 1)
    const [left] = markAt(20, -1)
    expect(right).toBeGreaterThan(straight)
    expect(left).toBeLessThan(straight)
    expect(markAt(20, 0)[1]).toBeLessThan(aimShot(78, 84, 1.7, 20, area, 'top').ins!.frame.H) // 在小窗裡
  })

  it('沒有綠線（出手後）就不畫', () => {
    const grid = new Grid(10, 5, true)
    const fr = new Frame(10, 5, 1.7)
    putAimMark(grid, fr, aimCamera(0), null)
    expect(grid.mat.every((m) => m === 0)).toBe(true)
  })

  it('liftFrame：整個畫面往下移幾列，左右、大小不變', () => {
    const fr = new Frame(78, 66, 1.7)
    expect(liftFrame(78, 66, 1.7, 0)).toEqual(fr)
    const up = liftFrame(78, 66, 1.7, 5)
    const cam = aimCamera(0)
    for (const p of [[0, 0, 18.3], [0.5, 0.38, 19], [-0.3, 0, 5], [0, 0.1, BALL_Z0]] as Vec3[]) {
      const [u, v] = fr.spot(cam, p)!
      const [u2, v2] = up.spot(cam, p)!
      expect(u2).toBeCloseTo(u, 9)
      expect(v2).toBeCloseTo(v + 5, 9)
    }
  })

  it('liftFrame 的 scale：鏡頭拉遠，東西都往畫面中心縮，再往下移', () => {
    const fr = new Frame(162, 94, 1.7)
    expect(liftFrame(162, 94, 1.7, 0, 1)).toEqual(fr)
    const far = liftFrame(162, 94, 1.7, 3, 0.7)
    const cam = aimCamera(0)
    for (const p of [[0, 0, 18.3], [0.5, 0.38, 19], [-0.3, 0, 5], [0, 0.1, BALL_Z0]] as Vec3[]) {
      const [u, v] = fr.spot(cam, p)!
      const [u2, v2] = far.spot(cam, p)!
      expect(u2 - fr.cx).toBeCloseTo((u - fr.cx) * 0.7, 9)
      expect(v2 - fr.cy).toBeCloseTo((v - fr.cy) * 0.7 + 3, 9)
    }
  })

  describe('直拿時主畫面往下移、平板拉遠，讓出位置給小窗（portraitFit）', () => {
    const area = (W: number, H: number, left = 0): LensArea => ({ left, right: W, top: 6, bottom: H }) // 記分表下面
    const zoomAt = (W: number, H: number, lift: number, left = 0, scale = 1): number =>
      pinInset(liftFrame(W, H, 1.7, lift, scale), aimCamera(0), area(W, H, left), 'top')?.zoom ?? 0
    const ballBottom = (W: number, H: number, lift: number, scale = 1): number =>
      liftFrame(W, H, 1.7, lift, scale).spot(aimCamera(0), [0, 0, BALL_Z0])![1]
    const portraitLift = (W: number, H: number, ar: LensArea, low: number): number => {
      const fit = portraitFit(W, H, 1.7, ar, low)
      expect(fit.scale, '手機放得下就不拉遠').toBe(1)
      return fit.lift
    }

    it('畫面夠高（模擬器的 390 × 844）就不移，跟原本一樣', () => {
      expect(portraitFit(78, 84, 1.7, area(78, 84), 80)).toEqual({ lift: 0, scale: 1 })
    })

    it('手機瀏覽器（390 × 664，上下有工具列）：移幾列，球瓶上面就放得下最大倍率的小窗', () => {
      expect(zoomAt(78, 66, 0)).toBeLessThan(2.5)
      const lift = portraitLift(78, 66, area(78, 66), 61)
      expect(lift).toBeGreaterThan(0)
      expect(zoomAt(78, 66, lift)).toBeCloseTo(LENS_ZOOM, 9)
      expect(zoomAt(78, 66, lift - 1)).toBeLessThan(LENS_ZOOM) // 只移需要的
      expect(ballBottom(78, 66, lift)).toBeLessThanOrEqual(61)
    })

    it('下面不夠的話移到球底碰到下面的字為止', () => {
      const lift = portraitLift(78, 66, area(78, 66), 58)
      expect(ballBottom(78, 66, lift)).toBeLessThanOrEqual(58)
      expect(ballBottom(78, 66, lift + 1)).toBeGreaterThan(58)
      expect(zoomAt(78, 66, lift)).toBeGreaterThan(zoomAt(78, 66, 0))
      expect(zoomAt(78, 66, lift)).toBeLessThan(LENS_ZOOM)
    })

    it('左邊有字、小窗被寬度卡住的話，移到小窗不會再變大就停', () => {
      const lift = portraitLift(78, 66, area(78, 66, 40), 61)
      const best = zoomAt(78, 66, lift, 40)
      expect(best).toBeLessThan(LENS_ZOOM)
      if (lift > 0) expect(zoomAt(78, 66, lift - 1, 40)).toBeLessThan(best)
      for (let k = lift + 1; ballBottom(78, 66, k) <= 61; k++) expect(zoomAt(78, 66, k, 40)).toBeLessThanOrEqual(best + 1e-9)
    })

    // iPad 9 代直拿、Chrome（810 × 948 CSS 像素，一格 5 × 10）：162 × 94 格，記分表蓋到第 7 列，站位、瞄準的字從第 82 列開始
    it('平板直拿：球瓶太靠上、球已經碰到下面的字，往下移不了，就把鏡頭拉遠，放得下小窗', () => {
      const W = 162
      const H = 94
      const low = 83
      expect(zoomAt(W, H, 0), '原本放不下').toBe(0)
      expect(ballBottom(W, H, 1), '原本往下移一列就碰到下面的字').toBeGreaterThan(low)
      const fit = portraitFit(W, H, 1.7, area(W, H, 5), low)
      expect(fit.scale).toBeLessThan(1)
      expect(fit.scale).toBeGreaterThanOrEqual(0.6)
      const zoom = zoomAt(W, H, fit.lift, 5, fit.scale)
      expect(zoom).toBeGreaterThan(2.5)
      if (fit.lift > 0) expect(ballBottom(W, H, fit.lift, fit.scale)).toBeLessThanOrEqual(low)
      // 小窗裡的瓶（主畫面的瓶 × 倍率）比少拉遠一點的時候大：拉得剛好放得下的話倍率太小，跟沒有差不多
      const tighter = fit.scale + 0.05
      let bestLess = 0
      for (let k = 0; k <= 12; k++) {
        if (k > 0 && ballBottom(W, H, k, tighter) > low) break
        bestLess = Math.max(bestLess, zoomAt(W, H, k, 5, tighter))
      }
      expect(zoom * fit.scale).toBeGreaterThan(bestLess * tighter)
    })
  })
})

describe('球瓶區的慢動作重播', () => {
  const shot = finish(searchShot(new PyRandom(3))) // 一次全倒
  const rec = shot.replay.rec

  it('播第一次碰到瓶之前一點，到最後一支瓶倒下之後；放慢 SLOW 倍', () => {
    const mo = new SlowMo(shot.replay, new Frame(168, 39))
    expect(mo.from).toBeLessThan(rec.tHit!)
    expect(mo.to).toBeGreaterThan(rec.tDown!)
    expect(mo.length).toBeCloseTo((mo.to - mo.from) / SLOW, 9)
    expect(mo.recTime(0)).toBe(mo.from)
    expect(mo.recTime(mo.length + 5)).toBe(mo.to)
  })

  it('十支瓶都在畫面裡（直拿的畫面窄，鏡頭往後退）；看得到球撞進去', () => {
    for (const [W, H, fit] of [[168, 39, 2.6], [78, 60, 1.7], [320, 100, 2.6]]) {
      const fr = new Frame(W, H, fit)
      const mo = new SlowMo(shot.replay, fr)
      for (const [x, z] of SPOTS) {
        for (const y of [0, PIN_H]) {
          const [u, v] = fr.spot(mo.cam, [x, y, z])!
          expect(u, `${W} × ${H}`).toBeGreaterThan(0)
          expect(u, `${W} × ${H}`).toBeLessThan(W)
          expect(v, `${W} × ${H}`).toBeGreaterThan(0)
          expect(v, `${W} × ${H}`).toBeLessThan(H)
        }
      }
      const hit = (rec.tHit! - mo.from) / SLOW
      const ball = render(fr, mo.view(hit), true).mat.filter((m) => (m & 0x7f) === MAT.BALL).length
      expect(ball, `${W} × ${H}`).toBeGreaterThan(20)
    }
  })

  it('球瓶區照真的尺寸畫（View.pit）：比 Python 版短的那一截變成球坑，其他不變', () => {
    expect(PY_PIT_Z - PIT_Z, '短了多少（公尺）').toBeCloseTo(0.18, 2)
    const fr = new Frame(168, 39)
    const mo = new SlowMo(shot.replay, fr)
    const g = new Game(new PyRandom(1))
    for (const v of [mo.view(0), shot.replay.view(0), g.view(0)]) expect(v.pit).toBe(PIT_Z) // 遊戲的畫面都給真的尺寸
    const real = render(fr, mo.view(0), true)
    const py = render(fr, { ...mo.view(0), pit: undefined }, true) // 不給就是 Python 版（render.test.ts 照樣比對）
    let deck = 0
    for (let i = 0; i < real.mat.length; i++) {
      const a = py.mat[i] & 0x7f
      const b = real.mat[i] & 0x7f
      if (a === b) continue
      expect([MAT.DECK, MAT.GUTTER, MAT.KICK]).toContain(a)
      expect(b).toBe(MAT.DARK)
      if (a === MAT.DECK) deck++
    }
    expect(deck, '球瓶區最後那一截').toBeGreaterThan(0)
  })

  it('球沒碰到瓶就沒有重播', () => {
    expect(canSlowMo(shot.replay)).toBe(true)
    expect(canSlowMo(null)).toBe(false)
    expect(canSlowMo(new Replay({ ...rec, tHit: null }, shot.ballType))).toBe(false)
  })
})

describe('球瓶照真的旋轉體畫（pinHitterExact）', () => {
  const norm = (v: Vec3): Vec3 => {
    const l = Math.hypot(...v)
    return [v[0] / l, v[1] / l, v[2] / l]
  }
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const radius = (h: number): number => {
    if (h <= 0 || h >= PIN_H) return 0
    for (let k = 1; k < PIN_PROFILE.length; k++) {
      const [h1, r1] = PIN_PROFILE[k]
      if (h <= h1) {
        const [h0, r0] = PIN_PROFILE[k - 1]
        return r0 + ((r1 - r0) * (h - h0)) / (h1 - h0)
      }
    }
    return 0
  }
  /**
   * 對照組：沿著視線每 0.3 公釐走一步，進到瓶身裡面（PIN_PROFILE 內插的半徑以內）就是打到，再二分找表面。
   * 只走視線在外接圓柱（半徑 PIN_RMAX、高 PIN_H）裡面的那一段，不然太慢
   */
  const march = (cam: Vec3, foot: Vec3, u: Vec3, d: Vec3): number => {
    const w: Vec3 = [cam[0] - foot[0], cam[1] - foot[1], cam[2] - foot[2]]
    const inside = (t: number): boolean => {
      const v: Vec3 = [w[0] + t * d[0], w[1] + t * d[1], w[2] + t * d[2]]
      const h = v[0] * u[0] + v[1] * u[1] + v[2] * u[2]
      const r = radius(h)
      return h > 0 && h < PIN_H && v[0] * v[0] + v[1] * v[1] + v[2] * v[2] - h * h < r * r
    }
    const b = d[0] * u[0] + d[1] * u[1] + d[2] * u[2]
    const e = w[0] * u[0] + w[1] * u[1] + w[2] * u[2]
    const dd = d[0] * w[0] + d[1] * w[1] + d[2] * w[2]
    let lo0 = 0
    let hi0 = 1e9
    // 離中心軸 PIN_RMAX 以內：(1 - b²)t² + 2(dd - eb)t + (|w|² - e²) ≤ PIN_RMAX²
    const qa = 1 - b * b
    const qb = dd - e * b
    const qc = w[0] * w[0] + w[1] * w[1] + w[2] * w[2] - e * e - PIN_RMAX * PIN_RMAX
    if (qa > 1e-12) {
      const disc = qb * qb - qa * qc
      if (disc < 0) return -1
      lo0 = Math.max(lo0, (-qb - Math.sqrt(disc)) / qa)
      hi0 = Math.min(hi0, (-qb + Math.sqrt(disc)) / qa)
    } else if (qc > 0) return -1
    // 高度在 0～PIN_H 之間
    if (Math.abs(b) > 1e-12) {
      const t0 = -e / b
      const t1 = (PIN_H - e) / b
      lo0 = Math.max(lo0, Math.min(t0, t1))
      hi0 = Math.min(hi0, Math.max(t0, t1))
    }
    for (let t = lo0 - 0.0003; t < hi0 + 0.0003; t += 0.0003) {
      if (t <= 0 || !inside(t)) continue
      let lo = t - 0.0003
      let hi = t
      for (let k = 0; k < 20; k++) {
        const m = (lo + hi) / 2
        if (inside(m)) hi = m
        else lo = m
      }
      return hi
    }
    return -1
  }

  // 躺在地上的瓶：瓶肚貼地，yaw 0 是橫躺（從犯規線看是橫的），越大越朝著鏡頭
  const lying = (yaw: number, x = 0, z = LANE_LEN + 0.3): [Vec3, Vec3] => {
    const a = (yaw * Math.PI) / 180
    const u: Vec3 = [Math.cos(a), 0, -Math.sin(a)]
    return [[x - (u[0] * PIN_H) / 2, PIN_RMAX, z - (u[2] * PIN_H) / 2], u]
  }
  const poses: [string, Vec3, Vec3][] = [
    ['站著', [0, 0, LANE_LEN], [0, 1, 0]],
    ['往右後方斜 30°', [0.1, 0, LANE_LEN + 0.2], norm([0.4, 0.87, 0.3])],
    ...[0, 40, 75, 88, 92, 135, 180].map((yaw): [string, Vec3, Vec3] => [`倒下 ${yaw}°`, ...lying(yaw)]),
    ['倒下、瓶底朝著鏡頭（從瓶底那頭看）', ...lying(-88)],
  ]
  const cams: [string, Vec3][] = [['犯規線', [0.2, 1.2, BALL_Z0 - 0.7]], ['慢動作（瓶區前面）', [0.25, 0.55, LANE_LEN - 1.4]]]

  it('輪廓、碰到的地方跟逐步找的一樣（站著、斜的、倒下朝各個方向；犯規線、瓶區前面看；倒影）', () => {
    const S = 64
    for (const [cname, cam] of cams) {
      for (const [pname, foot, u] of poses) {
        for (const mirror of [false, true]) {
          const f: Vec3 = mirror ? [foot[0], -foot[1], foot[2]] : foot
          const a: Vec3 = mirror ? [u[0], -u[1], u[2]] : u
          const c: Vec3 = [f[0] + (a[0] * PIN_H) / 2, f[1] + (a[1] * PIN_H) / 2, f[2] + (a[2] * PIN_H) / 2]
          const fwd = norm([c[0] - cam[0], c[1] - cam[1], c[2] - cam[2]])
          const right = norm(cross([0, 1, 0], fwd))
          const up = cross(fwd, right)
          const half = ((PIN_H / 2 + PIN_RMAX) / Math.hypot(c[0] - cam[0], c[1] - cam[1], c[2] - cam[2])) * 1.1
          const hitter = pinHitterExact(cam, foot, u, mirror)
          let real = 0
          let wrong = 0
          let far = 0
          for (let j = 0; j < S; j++) {
            for (let i = 0; i < S; i++) {
              const x = ((i + 0.5) / S * 2 - 1) * half
              const y = (1 - (j + 0.5) / S * 2) * half
              const d = norm([fwd[0] + x * right[0] + y * up[0], fwd[1] + x * right[1] + y * up[1], fwd[2] + x * right[2] + y * up[2]])
              const want = march(cam, f, a, d)
              const got = hitter.hit(d[0], d[1], d[2])
              if (want > 0) real++
              if (want > 0 !== got > 0) wrong++
              else if (want > 0 && Math.abs(got - want) > 0.001) far++
            }
          }
          const tag = `${cname}、${pname}${mirror ? '（倒影）' : ''}`
          expect(real, tag).toBeGreaterThan(100)
          expect(wrong, `${tag}：輪廓不一樣的像素（共 ${real}）`).toBeLessThanOrEqual(2)
          expect(far, `${tag}：碰到的地方差超過 1 公釐`).toBe(0)
        }
      }
    }
  })

  it('遊戲的畫面（瞄準、重播、慢動作）都用真的形狀；不給就是 Python 版的近似', () => {
    const shot = finish(searchShot(new PyRandom(3)))
    const mo = new SlowMo(shot.replay, new Frame(168, 39))
    const g = new Game(new PyRandom(1))
    for (const v of [mo.view(0), shot.replay.view(0), g.view(0)]) expect(v.exactPins).toBe(true)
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

describe('觸控拖曳的加速（dragGain）', () => {
  it('慢慢拖不加速，拖得越快一步走越遠，有上限', () => {
    expect(dragGain(0)).toBe(1)
    expect(dragGain(0.3)).toBe(1) // 慢慢對準
    expect(dragGain(1)).toBeGreaterThan(dragGain(0.6))
    expect(dragGain(1.5)).toBeGreaterThan(2.5) // 快速一甩
    expect(dragGain(100)).toBe(4)
  })
})
