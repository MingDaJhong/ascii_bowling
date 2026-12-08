/**
 * 把場景畫成 ASCII 字元。（移植自 bowling/render.py）
 *
 * 每個字元格都從鏡頭射出一條視線，算出它最先碰到什麼（球道、溝槽、擋板、球、球瓶），
 * 再依光照決定亮度、換成 CHARS 裡的字元。要畫什麼由 View 決定：
 *     const grid = render(new Frame(W, H), view)   // 得到 H 列、每列 W 格的字元
 *     put(grid, j, i, 'TEXT')                     // 疊上文字
 *
 * 灰階模式（tone = true）：字一樣是 ASCII 字元，但每個字再用終端機 256 色裡的灰階調整亮暗。
 * 字元只有 16 種濃淡，灰階補足中間的層次：漸層更平滑、暗的地方退到後面、亮的地方跳出來。
 * 木紋、球面花紋這些細節只改亮暗、不換字，所以不會變成一堆跳來跳去的雜訊。
 *
 * 跟 Python 版不同的地方（字元、灰階的輸出還是一樣）：
 * - Frame 多了 fitAspect。畫面比這個比例窄（例如手機直拿）時，改成以寬度決定視角，球道才不會被左右裁掉（Python 版固定垂直視角）
 * - Grid 多了 mat：每一格畫的是什麼東西（球道、球、瓶頸的紅線、大字…），網頁版用來上色、決定光暈
 * - putArrows()：瞄準時在球道的箭頭上疊一個 ^（手機的格子粗，箭頭常常看不到）；跟 putBanner() 一樣是畫好之後疊上去的
 * - Frame 多了 lens（望遠小窗用，lensFrame()）：焦距可以另外指定、畫面的中心可以偏移；不傳就跟 Python 版一樣。
 *   小窗畫好後用 putInset() 加框蓋進主畫面
 * - View 多了 exactPins：球瓶照真的旋轉體畫（pinHitterExact()）。Python 版（pinHitter()）只看視線離中心軸最近的
 *   那一點的粗細，倒下的瓶朝著鏡頭時輪廓會少一大塊；不給就跟 Python 版一樣
 */
import type { Hole } from './balls'
import type { Mat3, Pose } from './physics'
import { degrees, pySum, radians } from './py'
import {
  BALL_R, BOARD_W, DECK_Z, GUTTER_W, KICK_H, KICK_Z, L_BALL, L_PIN, LANE_HW, LANE_LEN,
  MASK_Y, MASK_Z, PIN_H, PIN_N, PIN_PROFILE, PIN_RAD, PIN_RMAX, PIN_SLOPE, PIN_STRIPE, PIN_VSLOPE, PIT_LEN, PIT_Y, PY_PIT_Z,
  SPOTS, WALL_X, hash01, normalize, type Vec3,
} from './world'

// 由暗到亮的字元。照等寬字型（Menlo）實際的墨水量排序，INK 是量到的墨水量（@ = 1）。
export const CHARS = ' .-:;+=cx*oXaO#@'
export const INK = [0.0, 0.17, 0.22, 0.28, 0.36, 0.41, 0.45, 0.49, 0.53, 0.54, 0.67, 0.73, 0.74, 0.88, 0.9, 1.0]
export const ASPECT = 2.0 // 字元的高寬比：一列的高度約等於兩個字元寬
export const VFOV = radians(22) // 鏡頭的垂直視角（窄一點，停下來時球瓶才不會太小）
export const CAM_PITCH = radians(-9) // 鏡頭稍微往下看
export const FIT_ASPECT = 2.6 // 畫面的寬/高（字元數）比這個小時，改成以寬度決定視角（直式手機）
export const EDGES = true // 球和球瓶的輪廓改用 ( ) / \ _ - 這些字元描邊，看起來比較細緻
export const REFLECT = 0.3 // 打蠟球道上，球和球瓶倒影的強度（0 = 不畫倒影）
export const SHEEN = 0.1 // 球道上球瓶區燈光的倒影有多亮（0 = 不畫）
export const OIL_LINE = 0.06 // 球滑過留下的油痕有多亮（0 = 不畫）
export const GUIDE_LINE = 0.6 // 瞄準線有多亮
export const GRAIN = 0.45 // 木紋的深淺（灰階模式下只改亮暗、不換字）
export const SEAMS = 0.35 // 近處木板之間的縫有多暗
export const GLOSS = 0.35 // 球的光澤：表面映出球瓶區的燈和球道
export const SWIRL = 0.22 // 球面花紋的深淺（灰階模式才看得到）；會跟著球轉
export const CONTACT = 0.45 // 球瓶跟地板接觸的地方有多暗（接觸陰影）
export const TRACK_DZ = 0.05 // 油痕的路線每隔多遠記一個點

const INF = Infinity
export const IDENTITY: Mat3 = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]

// 鏡頭只會移動、不會轉，所以方向固定
const FWD: Vec3 = [0.0, Math.sin(CAM_PITCH), Math.cos(CAM_PITCH)]
const UP: Vec3 = [0.0, Math.cos(CAM_PITCH), -Math.sin(CAM_PITCH)]
const STRIP_H = 0.05 // 遮板下緣那條燈有多高

const sq = (x: number): number => x * x // Python 的 x ** 2（macOS 的 pow 平方剛好等於 x * x）

/**
 * 每一格畫的是什麼東西（Grid.mat）：網頁版用來上色、決定光暈（platform/screen.ts），Python 版沒有。
 * 低 7 位元是種類；LITERAL 那一位表示這格的字是「照字面」的（描邊字元、疊上去的文字），
 * 不是亮度字元，字型校正重排亮度字元時不能換掉它。
 */
export const MAT = {
  NONE: 0, // 沒有特別指定（波紋、什麼都沒打到）
  DARK: 1, // 球坑、後面的布幕
  APPROACH: 2, // 犯規線前面的助走區
  LANE: 3, // 球道
  DECK: 4, // 球瓶區的地板
  GUTTER: 5, // 溝槽
  SIDE: 6, // 隔壁的球道
  MASK: 7, // 球瓶區上方的遮板
  LIGHT: 8, // 遮板下緣那條燈
  KICK: 9, // 球瓶區兩側的擋板
  BALL: 10,
  PIN: 11,
  STRIPE: 12, // 瓶頸的紅線
  OIL: 13, // 球滑過留下的油痕
  GUIDE: 14, // 瞄準線
  TEXT: 15, // 疊上去的文字
  STRIKE: 16, // 大字
  SPARE: 17,
  GUTTER_WORD: 18,
  TURKEY: 19, // TURKEY! 大字（連續三次全倒）
  ARROW: 20, // 瞄準時疊在箭頭上的 ^（putArrows()）
  LENS: 21, // 望遠小窗的框（putInset()）
} as const
export const MAT_COUNT = 22
export const LITERAL = 0x80

/** 一格畫面：W × H 個字元，攤平成一維。 */
export class Grid {
  /** 每一格的字元（UTF-16 碼）；0 = 寬字元的右半格 */
  chars: Uint16Array
  /** 每一格的灰階色碼（終端機 256 色：232~255 是灰階、231 是全白）；-1 = 預設顏色。單色模式是 null */
  tone: Int16Array | null
  /** 每一格畫的是什麼東西（MAT，網頁版才有） */
  mat: Uint8Array

  constructor(
    public W: number,
    public H: number,
    tone: boolean,
  ) {
    this.chars = new Uint16Array(W * H).fill(32)
    this.tone = tone ? new Int16Array(W * H).fill(-1) : null
    this.mat = new Uint8Array(W * H)
  }

  /** 每一列的文字（測試、除錯用） */
  lines(): string[] {
    const out: string[] = []
    for (let j = 0; j < this.H; j++) {
      let s = ''
      for (let i = 0; i < this.W; i++) {
        const c = this.chars[j * this.W + i]
        if (c) s += String.fromCharCode(c)
      }
      out.push(s)
    }
    return out
  }
}

/**
 * 一格畫面要畫的東西。
 *   cam   鏡頭位置 (x, y, z)
 *   ball  球心 (x, y, z)
 *   rots  這一格曝光期間球的幾個方向（旋轉矩陣）；轉很快時給好幾個，指孔會糊成殘影
 *   poses 每支瓶的 (瓶底, 瓶身方向)，不在場上的是 null
 *   holes 球上的指孔
 *   oil   (油痕畫到哪個 z, 路線：每 TRACK_DZ 公尺一個 x)，null 就不畫
 *   guide (起點 x, 起點 z, 斜率 dx/dz, 長度)：地上的瞄準線，null 就不畫
 *   pit   球瓶區後緣的 z（再往後是球坑，PIT_LEN 之後是緩衝墊）。網頁版才有：不給就是 Python 版的尺寸 PY_PIT_Z，
 *         遊戲的畫面都給真的尺寸 PIT_Z（Game、Replay、SlowMo 的 view()）；跟 Python 版比對的測試不給
 *   exactPins  球瓶照真的旋轉體畫（pinHitterExact()）。網頁版才有：不給就是 Python 版的近似（pinHitter()），
 *         遊戲的畫面都給 true（跟 pit 一樣在 view() 裡）；跟 Python 版比對的測試不給
 */
export interface View {
  cam: Vec3
  ball: Vec3
  rots: readonly Mat3[]
  poses: readonly Pose[]
  holes: readonly Hole[]
  oil?: readonly [number, readonly number[]] | null
  guide?: readonly [number, number, number, number] | null
  pit?: number
  exactPins?: boolean
}

export function smooth01(x: number): number {
  if (x <= 0) return 0.0
  if (x >= 1) return 1.0
  return x * x * (3 - 2 * x)
}

// ── 地上的影子 ───────────────────────────────────────────────────
const SHADOW_K = [-L_PIN[0] / L_PIN[1], -L_PIN[2] / L_PIN[1]] // 高 1 公尺的點，影子往旁邊/往後偏多少

/** 地上的一塊暗影：(x0, z0, x1, z1, 範圍 [x0, x1, z0, z1], 最暗剩多少, 半徑的加寬, 邊緣柔和的寬度) */
type Shade = [number, number, number, number, [number, number, number, number], number, number, number]

/** 球瓶在地上造成的暗影：照燈光方向投下的影子，以及貼著地板的地方的接觸陰影。 */
export function floorShades(poses: readonly Pose[]): Shade[] {
  const out: Shade[] = []
  for (const pose of poses) {
    if (pose === null || pose[0][1] < -0.1) continue // 掉進球坑就沒有影子了
    const [[bx, by, bz], [ux, uy, uz]] = pose
    const tx = bx + ux * PIN_H
    const ty = by + uy * PIN_H
    const tz = bz + uz * PIN_H
    const x0 = bx + by * SHADOW_K[0]
    const z0 = bz + by * SHADOW_K[1]
    const x1 = tx + ty * SHADOW_K[0]
    const z1 = tz + ty * SHADOW_K[1]
    out.push([x0, z0, x1, z1,
      [Math.min(x0, x1) - 0.09, Math.max(x0, x1) + 0.09, Math.min(z0, z1) - 0.09, Math.max(z0, z1) + 0.09],
      0.4, 0.0, 0.012])
    if (CONTACT > 0 && by < 0.08) {
      // 貼著地板的那一段：周圍暗一圈
      const k = Math.max(0.0, 1 - Math.abs(uy)) * (1 - by / 0.08)
      const ex = bx + ux * PIN_H * k
      const ez = bz + uz * PIN_H * k
      out.push([bx, bz, ex, ez,
        [Math.min(bx, ex) - 0.12, Math.max(bx, ex) + 0.12, Math.min(bz, ez) - 0.12, Math.max(bz, ez) + 0.12],
        1 - CONTACT, 0.035, 0.05])
    }
  }
  return out
}

// 球道上的 7 個箭頭（瞄準用），排成往前指的 V 字：中間（第 4 支）最遠，往兩邊每支近 ARROW_STAGGER；
// 第 k 支在第 5k 片木板（從右邊數），尖端在前面，往後 ARROW_LEN 公尺越來越寬
export const ARROW_TIP = 4.88 // 中間那支的尖端（離犯規線，公尺）
export const ARROW_STAGGER = 0.15
export const ARROW_LEN = 0.25

/** 第 k 支箭頭（1～7）的中心 (x, z) */
export function arrowSpot(k: number): [number, number] {
  return [LANE_HW - (5 * k - 0.5) * BOARD_W, ARROW_TIP - ARROW_STAGGER * Math.abs(k - 4) - ARROW_LEN / 2]
}

// 木紋查表（每條木板、每一段的深淺）
const BOARD_OFF: number[] = []
const BOARD_TEX: number[][] = []
for (let b = 0; b < 40; b++) {
  BOARD_OFF.push(hash01(b) * 7 + 100)
  const row: number[] = []
  for (let seg = 0; seg < 140; seg++) row.push(hash01(b * 7919 + seg) - 0.5)
  BOARD_TEX.push(row)
}

/** 格子 [c0, c1] 有多少比例落在 [lo, hi] 裡（0~1）。用來做抗鋸齒：細線只蓋住半格，就只暗一半。 */
function cover(lo: number, hi: number, c0: number, c1: number): number {
  const w = Math.min(hi, c1) - Math.max(lo, c0)
  return w <= 0 ? 0.0 : w / (c1 - c0)
}

/** 每一格的背景資料 */
interface Buffers {
  vals: Float64Array
  depth: Float64Array
  shiny: Uint8Array
  tex: Float64Array
  mat: Uint8Array
}

// ── 背景：一列一列算 ─────────────────────────────────────────────
// 鏡頭不會轉，同一列的視線方向只差在 x 分量，所以同一列打到地板的 z 都一樣，
// x 則是一格一格等距往右。很多東西（燈光、記號、倒影）整列算一次就好，細線也能算出精確的覆蓋比例。
function drawBackground(fr: Frame, view: View, shades: Shade[], buf: Buffers): void {
  const { W, H, sx, dsx, dlen } = fr
  const { vals, depth, shiny, tex, mat } = buf
  const [ox, oy, oz] = view.cam
  const pitZ = view.pit ?? PY_PIT_Z
  const backZ = pitZ + PIT_LEN
  const halfW = fr.cx - 0.5
  const col = (x: number, t: number): number => (x - ox) / (t * dsx) + halfW // 視線參數 t 那一列上，x 位置對應到第幾欄

  for (let j = 0; j < H; j++) {
    const [a, b] = fr.rows[j]
    const r0 = j * W
    let best = INF
    let kind: 'floor' | 'dark' | 'mask' | null = null
    let maskLit = 0
    if (a < -1e-9) {
      let t = -oy / a
      if (oz + t * b < pitZ) {
        best = t
        kind = 'floor'
      } else {
        t = (PIT_Y - oy) / a
        if (oz + t * b < backZ) {
          best = t
          kind = 'dark' // 球坑底
        }
      }
    }
    if (b > 1e-9) {
      let t = (MASK_Z - oz) / b
      if (t < best) {
        const y = oy + t * a
        const [a0, b0] = fr.edges[j]
        const [a1, b1] = fr.edges[j + 1]
        const yHi = b0 > 1e-9 ? oy + ((t * b) / b0) * a0 : INF // 這一列在遮板上涵蓋的高度
        const yLo = b1 > 1e-9 ? oy + ((t * b) / b1) * a1 : -INF
        let lit: number
        if (yHi - yLo > STRIP_H * 0.4) {
          // 燈條不到兩三列高：只點亮燈條中線落在的那一列（才不會被拆開變糊）
          lit = yLo <= MASK_Y + STRIP_H / 2 && MASK_Y + STRIP_H / 2 < yHi ? 1.0 : 0.0
        } else {
          // 近看燈條有好幾列高：照覆蓋比例
          lit = cover(MASK_Y, MASK_Y + STRIP_H, yLo, yHi)
        }
        if ((y >= MASK_Y || lit > 0.05) && yLo <= MASK_Y + 1.4) {
          best = t
          kind = 'mask'
          maskLit = Math.min(1.0, lit)
        }
      }
      t = (backZ - oz) / b // 球坑後面的布幕
      if (t < best && PIT_Y <= oy + t * a && oy + t * a <= MASK_Y + 1.4) {
        best = t
        kind = 'dark'
      }
    }

    if (kind === 'floor') {
      drawFloor(fr, j, best, view, shades, buf)
    } else if (kind !== null) {
      const m = kind === 'mask' ? MAT.MASK : MAT.DARK
      for (let i = 0; i < W; i++) {
        vals[r0 + i] = 0.0
        depth[r0 + i] = best * dlen[r0 + i]
        mat[r0 + i] = m
      }
      if (kind === 'mask' && maskLit > 0) {
        const v = 0.95 * maskLit
        const i0 = Math.max(0, Math.ceil(col(-WALL_X, best)))
        const i1 = Math.min(W, Math.ceil(col(WALL_X, best)))
        for (let i = i0; i < i1; i++) {
          vals[r0 + i] = v
          mat[r0 + i] = MAT.LIGHT
        }
      }
    }

    // 球瓶區兩側的擋板：只有視線先穿過溝槽外緣的格子才可能看到
    const footK = fr.footK
    const wall = (i: number): void => {
      const s = sx[i]
      if (Math.abs(s) < 1e-9) return
      const idx = r0 + i
      const t = ((s > 0 ? WALL_X : -WALL_X) - ox) / s
      if (t <= 0 || t >= best) return
      const y = oy + t * a
      const z = oz + t * b
      if (y >= 0 && y <= KICK_H && z >= KICK_Z && z <= backZ) {
        let v = 0.03 + 0.04 * Math.exp(-sq((z - LANE_LEN - 0.4) / 1.6))
        if ((z - KICK_Z) % 0.5 < t * dlen[idx] * footK * 2) v *= 0.4 // 擋板的接縫
        vals[idx] = v
        depth[idx] = t * dlen[idx]
        shiny[idx] = 0
        tex[idx] = 1.0
        mat[idx] = MAT.KICK
      }
    }
    if (best < INF) {
      const ir = Math.ceil(col(WALL_X, best))
      const il = Math.floor(col(-WALL_X, best))
      for (let i = Math.max(0, ir); i < W; i++) wall(i)
      for (let i = 0; i < Math.min(W, il + 1); i++) wall(i)
    } else {
      for (let i = 0; i < W; i++) wall(i)
    }
  }
}

/** drawFloor() 一列的暫存（不夠寬才重新配置） */
const ROW = { V: new Float64Array(0), T: new Float64Array(0), S: new Uint8Array(0), M: new Uint8Array(0) }

/** 地板的一列：這一列打到地板的 z 都一樣，x 從左到右等距。 */
function drawFloor(fr: Frame, j: number, t: number, view: View, shades: Shade[], buf: Buffers): void {
  const { W, dsx, dlen } = fr
  const [ox, oy, oz] = view.cam
  const [a, b] = fr.rows[j]
  const r0 = j * W
  const z = oz + t * b
  const wx = t * dsx // 一格在地上有多寬（公尺）
  const xFirst = ox + t * fr.sx[0]
  const halfW = fr.cx - 0.5
  // 這一列在地上涵蓋的 z 範圍（算橫線的覆蓋比例用）
  const [a0, b0] = fr.edges[j]
  const [a1, b1] = fr.edges[j + 1]
  const zFar = a0 < -1e-9 ? oz - (oy * b0) / a0 : z + 50
  const zNear = oz - (oy * b1) / a1

  const zc = (lo: number, hi: number): number => cover(lo, hi, zNear, zFar)
  /** x 在 [lo, hi] 之間（再各往外半格）的欄：[i0, i1) */
  const colsLo = (lo: number): number => Math.max(0, Math.floor((lo - ox) / wx + halfW - 0.5))
  const colsHi = (hi: number): number => Math.min(W, Math.ceil((hi - ox) / wx + halfW + 1.5))

  // ── 整列都一樣的部分 ──
  let lane = 0.15 + 0.03 * zc(0, INF) // 犯規線前面是助走區（暗一點）
  lane += 0.04 * zc(DECK_Z, INF) // 球瓶區的地板顏色比較淺
  lane += 0.1 * Math.exp(-sq((z - LANE_LEN - 0.4) / 1.6)) // 球瓶區上方的燈光
  if (SHEEN > 0 && z < DECK_Z) {
    // 球道打過蠟，像鏡子一樣映出遮板下緣那條燈：從這一點往前反射的視線，在遮板那裡有多高
    const yRef = (-a * (MASK_Z - z)) / b
    const spread = 0.02 + 0.035 * (MASK_Z - z) // 離燈越遠，倒影越糊
    const g = Math.exp(-sq((yRef - MASK_Y - STRIP_H / 2) / spread))
    const cosI = -a / Math.sqrt(a * a + b * b)
    lane += SHEEN * g * (0.1 + 0.9 * (1 - cosI) ** 5) // 越斜看，倒影越亮（菲涅耳）
  }
  const c = zc(-0.05, 0) // 犯規線
  if (c > 0) lane = lane * (1 - c) + 0.03 * c

  // 木紋：每條木板由好幾段拼成，深淺略不同；遠到一格比一條木板還寬就看不出來了
  const fade = 1 - wx / BOARD_W
  let grain: number[] | null = null
  if (fade > 0 && GRAIN > 0) {
    const amp = GRAIN * fade
    grain = []
    for (let bd = 0; bd < 40; bd++) {
      const seg = Math.trunc(z / 1.7 + BOARD_OFF[bd])
      grain.push(seg >= 0 && seg < 140 ? 1 + amp * BOARD_TEX[bd][seg] : 1.0)
    }
  }
  const seamK = SEAMS * Math.max(0.0, 1 - wx / (BOARD_W * 0.5)) // 木板縫：近處才畫

  // ── 一格一格 ──（這一列的暫存每一列共用，下面的迴圈每一格都會寫 rowV）
  if (ROW.V.length < W) {
    ROW.V = new Float64Array(W)
    ROW.T = new Float64Array(W)
    ROW.S = new Uint8Array(W)
    ROW.M = new Uint8Array(W)
  }
  const rowV = ROW.V
  const rowT = ROW.T.fill(1.0, 0, W)
  const rowS = ROW.S.fill(0, 0, W)
  const rowM = ROW.M.fill(0, 0, W)
  const laneMat = z < 0 ? MAT.APPROACH : z < DECK_Z ? MAT.LANE : MAT.DECK
  let x = xFirst
  for (let i = 0; i < W; i++) {
    const ax = x >= 0 ? x : -x
    if (ax <= LANE_HW) {
      rowV[i] = lane
      rowS[i] = 1
      rowM[i] = laneMat
      if (grain !== null) {
        const p = (x + LANE_HW) / BOARD_W
        const bd = Math.trunc(p)
        let g = bd < 39 ? grain[bd] : 1.0
        if (seamK > 0) {
          const f = p - bd
          const d = (f < 0.5 ? f : 1 - f) * BOARD_W // 離最近的木板縫多遠
          if (d < wx) g *= 1 - seamK * Math.max(0.0, 1 - d / wx) * Math.min(1.0, 0.004 / wx)
        }
        rowT[i] = g
      }
      if (LANE_HW - ax < wx) rowV[i] += 0.12 * Math.max(0.0, 1 - (LANE_HW - ax) / wx) // 球道邊緣：反光的一條細邊
    } else if (ax <= WALL_X) {
      // 溝槽：半圓形的管子，外側的斜面迎著光比較亮
      const u = (ax - LANE_HW) / GUTTER_W
      rowV[i] = 0.015 + 0.1 * u * u
      rowM[i] = MAT.GUTTER
    } else {
      // 隔壁的球道：暗一點
      const xn = ax - WALL_X
      rowV[i] = xn < 0.1 ? 0.12 : xn < 0.1 + GUTTER_W ? 0.0 : 0.06
      rowM[i] = MAT.SIDE
    }
    x += wx
  }

  /** 把 x 在 [lo, hi] 的地方畫成深色記號（cz = 這一列有多少落在記號的 z 範圍裡）。m：蓋住大半格的話換成這種東西 */
  const mark = (lo: number, hi: number, cz: number, value = 0.03, m = 0): void => {
    for (let i = colsLo(lo), i1 = colsHi(hi); i < i1; i++) {
      const xi = xFirst + i * wx
      const cc = cz * cover(lo, hi, xi - wx / 2, xi + wx / 2)
      if (cc > 0) rowV[i] += (value - rowV[i]) * cc
      if (m && cc > 0.3) rowM[i] = m
    }
  }

  // ── 球道上的記號 ──
  if (z > 4.2 && z < 5.0) {
    // 7 個箭頭（瞄準用），排成往前指的 V 字
    for (let k = 1; k < 8; k++) {
      const back = ARROW_TIP - ARROW_STAGGER * Math.abs(k - 4) - z
      if (back >= 0 && back <= ARROW_LEN) {
        const xa = LANE_HW - (5 * k - 0.5) * BOARD_W
        const hw = (0.05 * back) / ARROW_LEN + 0.004
        mark(xa - hw, xa + hw, 1.0)
      }
    }
  }
  let cz = zc(2.1, 2.16) // 犯規線後 7 呎的定位點
  if (cz > 0) {
    for (const n of [3, 5, 8, 11, 14]) {
      for (const side of [1, -1]) {
        const xc = side * (LANE_HW - (n - 0.5) * BOARD_W)
        mark(xc - 0.45 * BOARD_W, xc + 0.45 * BOARD_W, cz)
      }
    }
  }
  cz = zc(10.4, 12.2) // 34~40 呎的定位線
  if (cz > 0) {
    for (const n of [9.5, 14.5]) {
      for (const side of [1, -1]) {
        const xc = side * (LANE_HW - n * BOARD_W)
        mark(xc - 0.5 * BOARD_W, xc + 0.5 * BOARD_W, cz)
      }
    }
  }

  // ── 油痕、瞄準線 ──
  if (view.oil && OIL_LINE > 0) {
    const [oilZ, track] = view.oil
    if (z > 0 && z < oilZ) {
      const tx = track[Math.min(track.length - 1, Math.trunc(z / TRACK_DZ))]
      for (let i = colsLo(tx - 0.03), i1 = colsHi(tx + 0.03); i < i1; i++) {
        const xi = xFirst + i * wx
        const cc = cover(tx - 0.03, tx + 0.03, xi - wx / 2, xi + wx / 2)
        rowV[i] += OIL_LINE * cc
        if (cc > 0.3 && rowM[i] === laneMat) rowM[i] = MAT.OIL
      }
    }
  }
  const guide = view.guide
  if (guide) {
    const [gx0, gz, slope, length] = guide
    const d = z - gz
    if (d > 0.3 && d < length) {
      const gx = gx0 + slope * d
      const hw = Math.max(0.008, 0.45 * wx) // 遠處至少有大半格寬，才不會斷斷續續
      mark(gx - hw, gx + hw, 1.0, GUIDE_LINE * (1 - (0.45 * d) / length), MAT.GUIDE)
    }
  }

  // ── 影子 ──
  const [bx, by, bz] = view.ball // 球的影子（燈在球的左後上方，影子稍微偏右前）
  if (by > 0) {
    const cx = bx + by * 0.35
    const czb = bz + by * 0.45
    if (Math.abs(z - czb) < 0.13) {
      for (let i = colsLo(cx - 0.13), i1 = colsHi(cx + 0.13); i < i1; i++) {
        const xi = xFirst + i * wx
        const d = Math.hypot(xi - cx, z - czb) / BALL_R
        if (d < 1.15) rowV[i] *= 0.15 + 0.85 * Math.max(0.0, (d - 0.65) / 0.5)
      }
    }
  }
  if (z > DECK_Z - 0.7) {
    for (const [sxp, sz] of SPOTS) {
      // 瓶位的記號
      const cs = zc(sz - 0.03, sz + 0.03)
      if (cs > 0) {
        for (let i = colsLo(sxp - 0.03), i1 = colsHi(sxp + 0.03); i < i1; i++) {
          const xi = xFirst + i * wx
          rowV[i] *= 1 - 0.5 * cs * cover(sxp - 0.03, sxp + 0.03, xi - wx / 2, xi + wx / 2)
        }
      }
    }
    for (const [x0, z0, x1, z1, [bx0, bx1, bz0, bz1], floorV, grow, soft] of shades) {
      if (!(bz0 < z && z < bz1)) continue
      const ex = x1 - x0
      const ez = z1 - z0
      const ll = ex * ex + ez * ez
      const pen = soft + 0.5 * wx // 影子邊緣：本來就有點糊，再加上半格的抗鋸齒
      for (let i = colsLo(bx0), i1 = colsHi(bx1); i < i1; i++) {
        const xi = xFirst + i * wx
        const u = ll < 1e-9 ? 0.0 : Math.max(0.0, Math.min(1.0, ((xi - x0) * ex + (z - z0) * ez) / ll))
        const d = Math.hypot(xi - x0 - u * ex, z - z0 - u * ez)
        const r = PIN_RAD[Math.trunc(u * (PIN_N - 1))] + grow
        const f = smooth01((d - r + pen) / (2 * pen))
        if (f < 1) rowV[i] *= floorV + (1 - floorV) * f
      }
    }
  }

  const { vals, depth, shiny, tex, mat } = buf
  vals.set(rowV.subarray(0, W), r0)
  tex.set(rowT.subarray(0, W), r0)
  shiny.set(rowS.subarray(0, W), r0)
  mat.set(rowM.subarray(0, W), r0)
  for (let i = 0; i < W; i++) depth[r0 + i] = t * dlen[r0 + i]
}

// ── 畫球和球瓶 ───────────────────────────────────────────────────
// 每個東西都做成一個 hit(視線方向) 函式：打到的話回傳距離（> 0），沒打到回傳 -1；
// 打到時亮度和花紋放在 HIT 裡（不每次配置新的陣列，比較快）。
// 花紋是只改亮暗、不換字的細節（灰階模式才看得到），1 = 沒有花紋。m 是打到的是什麼（MAT，上色用）。
const HIT = { v: 0, s: 1, m: 0 }
type HitFn = (dx: number, dy: number, dz: number) => number
interface Hitter {
  p0: Vec3
  p1: Vec3
  rad: number
  hit: HitFn
}

/** rots：這一格曝光期間球的幾個方向（轉太快時指孔會糊成殘影）。 */
function ballHitter(cam: Vec3, center: Vec3, rots: readonly Mat3[], holesBody: readonly Hole[], mirror: boolean): Hitter {
  const [cx] = center
  let cy = center[1]
  const cz = center[2]
  if (mirror) cy = -cy // 倒影 = 鏡射到地板下面的球
  const ox = cam[0] - cx
  const oy = cam[1] - cy
  const oz = cam[2] - cz
  const cc = ox * ox + oy * oy + oz * oz - BALL_R * BALL_R
  const [lx, ly, lz] = L_BALL
  const nrot = rots.length
  // 指孔換到世界座標（每個瞬間各一組）；背對鏡頭、看不到的就不用檢查
  const holes: [number, number, number, number, number][] = []
  const ol = Math.sqrt(cc + BALL_R * BALL_R)
  for (const m of rots) {
    for (const [[hx, hy, hz], cosR] of holesBody) {
      const wx = m[0] * hx + m[1] * hy + m[2] * hz
      const wy = m[3] * hx + m[4] * hy + m[5] * hz
      const wz = m[6] * hx + m[7] * hy + m[8] * hz
      if (mirror || (wx * ox + wy * oy + wz * oz) / ol > -0.3) holes.push([wx, wy, wz, cosR, 1 / (1 - cosR)])
    }
  }
  // 拋光的球面會映出前方遮板下緣的燈：那條燈從球這裡看過去的仰角、左右範圍
  const distMask = Math.max(0.5, MASK_Z - center[2])
  const stripE = (MASK_Y + STRIP_H / 2 - center[1]) / distMask
  const stripX = WALL_X / distMask
  const swirl = SWIRL > 0 && !mirror

  /** 反射方向看出去的亮度：前方的燈條最亮，球瓶區次之，地上是球道，上面是暗的天花板。 */
  const env = (rx: number, ry: number, rz: number): number => {
    if (rz > 0.05) {
      const e = ry / rz
      const h = Math.abs(rx / rz)
      if (h < stripX) {
        const d = (e - stripE) / 0.025
        if (d > -3 && d < 3) return 1.4 * Math.exp(-d * d)
        if (e > -0.06 && e < stripE) return 0.35 // 燈光照亮的球瓶區
      }
    }
    if (ry < 0) return 0.18 // 球道
    return 0.03 + 0.25 * Math.max(0.0, ry - 0.75) * 4 // 天花板，正上方有一點燈光
  }

  const hit: HitFn = (dx, dy, dz) => {
    const b = dx * ox + dy * oy + dz * oz
    const disc = b * b - cc
    if (disc < 0) return -1
    const t = -b - Math.sqrt(disc)
    if (t <= 0) return -1
    const nx = (ox + t * dx) / BALL_R
    let ny = (oy + t * dy) / BALL_R
    const nz = (oz + t * dz) / BALL_R
    if (mirror) {
      // 倒影看到的是球的下半部
      ny = -ny
      dy = -dy
    }
    let v = 0.05 + 0.65 * Math.max(0.0, nx * lx + ny * ly + nz * lz)
    const dn = dx * nx + dy * ny + dz * nz // 視線跟表面的夾角（負的）
    if (GLOSS > 0) {
      // 環境反射：越斜看（球的邊緣）越像鏡子
      const fres = 0.08 + 0.92 * (1 + dn) ** 5
      v += GLOSS * fres * env(dx - 2 * dn * nx, dy - 2 * dn * ny, dz - 2 * dn * nz)
    }
    if (!mirror) {
      // 高光只畫在球上，倒影太亮會搶戲
      const hx = lx - dx
      const hy = ly - dy
      const hz = lz - dz
      const s = Math.max(0.0, (nx * hx + ny * hy + nz * hz) / Math.sqrt(hx * hx + hy * hy + hz * hz))
      v += 0.9 * s ** 30
    }
    if (ny < -0.3) v *= 0.55 + 0.45 * Math.max(0.0, (ny + 0.9) / 0.6) // 球的下緣貼近地板，比較暗
    // 這一點在曝光期間有幾個瞬間落在指孔裡（孔裡是暗的，孔邊稍微亮一點）
    let total = 0.0
    let inside = 0
    for (const [wx, wy, wz, cosR, inv] of holes) {
      const dot = nx * wx + ny * wy + nz * wz
      if (dot > cosR) {
        inside += 1
        if ((dot - cosR) * inv <= 0.35) total += 0.08
      }
    }
    v = (v * (nrot - inside) + total) / nrot
    let pattern = 1.0
    if (swirl) {
      // 樹脂球面上的大理石花紋（換回球本身的座標，跟著球轉）
      let p = 0.0
      for (const m of rots) {
        const px = m[0] * nx + m[3] * ny + m[6] * nz
        const py = m[1] * nx + m[4] * ny + m[7] * nz
        const pz = m[2] * nx + m[5] * ny + m[8] * nz
        p += Math.sin(4.0 * px + 2.2 * Math.sin(3.0 * py + 1.7 * pz) + 1.3 * pz)
      }
      pattern = 1 - SWIRL * (0.5 + (0.5 * p) / nrot)
    }
    HIT.v = v
    HIT.s = pattern
    HIT.m = MAT.BALL
    return t
  }

  const c: Vec3 = [cx, cy, cz]
  return { p0: c, p1: c, rad: BALL_R, hit }
}

/**
 * 球瓶表面一點的亮度（放進 HIT）：d 是視線、n 是法向量（倒影的話是翻過去之前的）、hh 是那一點在瓶身的高度。
 * pinHitter()、pinHitterExact() 共用。
 */
function pinShade(dx: number, dy: number, dz: number, nx: number, ny: number, nz: number, hh: number, mirror: boolean, grounded: boolean): void {
  const [lx, ly, lz] = L_PIN
  if (mirror) {
    ny = -ny
    dy = -dy
  }
  const lam = Math.max(0.0, nx * lx + ny * ly + nz * lz)
  const h0 = lx - dx
  const h1 = ly - dy
  const h2 = lz - dz
  const hl = Math.sqrt(h0 * h0 + h1 * h1 + h2 * h2)
  const hx = h0 / hl
  const hy = h1 / hl
  const hz = h2 / hl
  let v = 0.08 + 0.8 * lam + 0.45 * Math.max(0.0, nx * hx + ny * hy + nz * hz) ** 25
  const rim = 1 + dx * nx + dy * ny + dz * nz // 白色亮面塑膠：輪廓附近映出周圍的燈光
  v += 0.18 * rim ** 4
  const stripe = PIN_STRIPE[0] < hh && hh < PIN_STRIPE[1]
  if (stripe) v *= 0.45
  if (grounded && hh < 0.05) v *= 0.55 + (0.45 * hh) / 0.05
  HIT.v = v
  HIT.s = 1.0
  HIT.m = stripe ? MAT.STRIPE : MAT.PIN
}

/** 把瓶身當成繞著中心軸的旋轉體：找出視線跟中心軸最接近的地方，看那個高度的瓶身夠不夠粗。（Python 版的近似） */
function pinHitter(cam: Vec3, foot: Vec3, axis: Vec3, mirror: boolean): Hitter {
  const [bx, , bz] = foot
  let by = foot[1]
  const [ux, , uz] = axis
  let uy = axis[1]
  const grounded = CONTACT > 0 && by < 0.02 && uy > 0.9 && !mirror // 站在地上：瓶底附近比較暗
  if (mirror) {
    by = -by
    uy = -uy
  }
  const wx = cam[0] - bx
  const wy = cam[1] - by
  const wz = cam[2] - bz
  const e = ux * wx + uy * wy + uz * wz

  const hit: HitFn = (dx, dy, dz) => {
    const b = dx * ux + dy * uy + dz * uz
    const dd = dx * wx + dy * wy + dz * wz
    const den = 1 - b * b
    if (den < 1e-4) return -1
    let h = (e - b * dd) / den // 最接近的地方在瓶身的哪個高度
    if (h < 0) h = 0.0
    else if (h > PIN_H) h = PIN_H
    const s = h * b - dd // 視線上對應的那一點
    const qx = wx + s * dx - h * ux
    const qy = wy + s * dy - h * uy
    const qz = wz + s * dz - h * uz
    const dist2 = qx * qx + qy * qy + qz * qz
    const k = Math.trunc((h / PIN_H) * (PIN_N - 1))
    const r = PIN_RAD[k]
    if (dist2 >= r * r) return -1
    const t = s - Math.sqrt(r * r - dist2) / Math.sqrt(den) // 視線碰到瓶身表面的距離
    if (t <= 0) return -1
    // 表面法向量：從中心軸往外，再依瓶身粗細的變化往上或往下偏
    const px = wx + t * dx
    const py = wy + t * dy
    const pz = wz + t * dz
    const hh = px * ux + py * uy + pz * uz
    const rx = px - hh * ux
    const ry = py - hh * uy
    const rz = pz - hh * uz
    const rl = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1.0
    const sl = PIN_SLOPE[k]
    // 下面兩次正規化跟 normalize() 一模一樣，只是不用每格配置陣列（這裡每一格都會跑）
    const n0 = rx / rl - ux * sl
    const n1 = ry / rl - uy * sl
    const n2 = rz / rl - uz * sl
    const nl = Math.sqrt(n0 * n0 + n1 * n1 + n2 * n2)
    pinShade(dx, dy, dz, n0 / nl, n1 / nl, n2 / nl, hh, mirror, grounded)
    return t
  }

  const top: Vec3 = [bx + ux * PIN_H, by + uy * PIN_H, bz + uz * PIN_H]
  return { p0: [bx, by, bz], p1: top, rad: PIN_RMAX + 0.01, hit }
}

const PIN_BASE_R = PIN_PROFILE[0][1]
// 剖面拆成一般的數字陣列（每一條視線、每一截都要讀，不要每次拆 [高度, 半徑]）
const PROF_H = Float64Array.from(PIN_PROFILE, ([h]) => h)
const PROF_R = Float64Array.from(PIN_PROFILE, ([, r]) => r)

/**
 * 照真的旋轉體畫球瓶（網頁版才有，View.exactPins）。瓶身是 PIN_PROFILE 的 15 段，每一段是一截圓錐，
 * 視線碰到哪一段、在哪裡都直接解出來（一元二次方程式），加上平的瓶底；法向量的斜率在剖面點之間內插（PIN_VSLOPE），
 * 瓶身是平滑的。
 *
 * pinHitter() 只看視線離中心軸最近的那一點的粗細：從側面看（站著的瓶）很準，可是倒下的瓶朝著鏡頭時，
 * 最近的那一點常常落在瓶頸，整條視線就照瓶頸的粗細算，輪廓少一大塊（中心軸跟視線夾 21° 少 23%、15° 少 34%）、
 * 還多出一圈一圈的假花紋；從瓶底那頭看，瓶底會多一顆圓球。
 *
 * 從視線上離中心軸最近的地方（o）開始量（τ = t - to）：鏡頭離瓶十幾公尺，直接用 t 的話方程式的係數是
 * 幾百減幾百剩千分之幾，GPU 的 32 位元浮點數算不準（gpu-glsl.ts 的 pinHit() 是照搬這裡）。
 * 視線幾乎跟中心軸平行時沒有「最近的地方」，改從瓶身正中間的高度開始量。
 */
export function pinHitterExact(cam: Vec3, foot: Vec3, axis: Vec3, mirror: boolean): Hitter {
  const [bx, , bz] = foot
  let by = foot[1]
  const [ux, , uz] = axis
  let uy = axis[1]
  const grounded = CONTACT > 0 && by < 0.02 && uy > 0.9 && !mirror // 站在地上：瓶底附近比較暗
  if (mirror) {
    by = -by
    uy = -uy
  }
  const wx = cam[0] - bx
  const wy = cam[1] - by
  const wz = cam[2] - bz
  const e = ux * wx + uy * wy + uz * wz
  const segs = PIN_PROFILE.length - 1
  const r2max = PIN_RMAX * PIN_RMAX

  const hit: HitFn = (dx, dy, dz) => {
    const b = dx * ux + dy * uy + dz * uz
    const dd = dx * wx + dy * wy + dz * wz
    const a2 = 1 - b * b // 沿著視線每走 1，離中心軸的距離變化（平方）的係數
    // 從哪裡開始量：離中心軸最近的地方；幾乎平行的話用瓶身正中間的高度
    const to = a2 > 1e-4 ? (e * b - dd) / a2 : Math.abs(b) > 1e-9 ? (PIN_H / 2 - e) / b : -dd
    const px = wx + to * dx
    const py = wy + to * dy
    const pz = wz + to * dz
    const ho = px * ux + py * uy + pz * uz // o 在瓶身的高度
    const qx = px - ho * ux // o 離中心軸的向量
    const qy = py - ho * uy
    const qz = pz - ho * uz
    const vx = dx - b * ux // 沿著視線，離中心軸的向量每走 1 變多少
    const vy = dy - b * uy
    const vz = dz - b * uz
    const a0 = qx * qx + qy * qy + qz * qz // 離中心軸的距離平方 = a2 τ² + 2 a1 τ + a0
    const a1 = qx * vx + qy * vy + qz * vz
    // 只有離中心軸 PIN_RMAX 以內才可能打到：先算這一段的高度範圍，只試那幾截
    let hLo = -Infinity
    let hHi = Infinity
    if (a2 > 1e-9) {
      const disc = a1 * a1 - a2 * (a0 - r2max)
      if (disc < 0) return -1
      const sq = Math.sqrt(disc)
      const h0 = ho + b * ((-a1 - sq) / a2)
      const h1 = ho + b * ((-a1 + sq) / a2)
      hLo = Math.min(h0, h1)
      hHi = Math.max(h0, h1)
    } else if (a0 >= r2max) return -1
    let best = Infinity
    let bestSeg = -1
    for (let k = 0; k < segs; k++) {
      const g0 = PROF_H[k]
      const g1 = PROF_H[k + 1]
      if (g1 < hLo || g0 > hHi) continue
      const r0 = PROF_R[k]
      const sl = (PROF_R[k + 1] - r0) / (g1 - g0)
      const c0 = r0 + sl * (ho - g0) // 這一截的半徑 = c0 + c1 τ
      const c1 = sl * b
      const qa = a2 - c1 * c1
      const qb = a1 - c0 * c1
      const qc = a0 - c0 * c0
      let t1: number
      let t2: number
      if (Math.abs(qa) < 1e-12) {
        if (Math.abs(qb) < 1e-12) continue
        t1 = t2 = -qc / (2 * qb)
      } else {
        const disc = qb * qb - qa * qc
        if (disc < 0) continue
        const sq = Math.sqrt(disc)
        t1 = (-qb - sq) / qa
        t2 = (-qb + sq) / qa
        if (t1 > t2) {
          const tmp = t1
          t1 = t2
          t2 = tmp
        }
      }
      // 近的那個解先試；碰到的高度要在這一截裡面（這一截的半徑在 r0、r1 之間，不會是圓錐另一邊半徑是負的那一半）
      for (let r = 0; r < 2; r++) {
        const tau = r === 0 ? t1 : t2
        const t = to + tau
        if (t <= 0 || t >= best) continue
        const h = ho + b * tau
        if (h < g0 || h > g1) continue
        best = t
        bestSeg = k
        break
      }
    }
    // 平的瓶底
    if (Math.abs(b) > 1e-9) {
      const tau = -ho / b
      const t = to + tau
      if (t > 0 && t < best && a2 * tau * tau + 2 * a1 * tau + a0 <= PIN_BASE_R * PIN_BASE_R) {
        best = t
        bestSeg = -1
      }
    }
    if (best === Infinity) return -1
    const tau = best - to
    const hh = ho + b * tau
    let n0: number
    let n1: number
    let n2: number
    if (bestSeg < 0) {
      n0 = -ux
      n1 = -uy
      n2 = -uz
    } else {
      const rx = qx + tau * vx
      const ry = qy + tau * vy
      const rz = qz + tau * vz
      const rl = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1.0
      const g0 = PROF_H[bestSeg]
      const g1 = PROF_H[bestSeg + 1]
      const f = Math.min(1, Math.max(0, (hh - g0) / (g1 - g0)))
      const sl = PIN_VSLOPE[bestSeg] + (PIN_VSLOPE[bestSeg + 1] - PIN_VSLOPE[bestSeg]) * f
      const m0 = rx / rl - ux * sl
      const m1 = ry / rl - uy * sl
      const m2 = rz / rl - uz * sl
      const ml = Math.sqrt(m0 * m0 + m1 * m1 + m2 * m2)
      n0 = m0 / ml
      n1 = m1 / ml
      n2 = m2 / ml
    }
    pinShade(dx, dy, dz, n0, n1, n2, hh, mirror, grounded)
    return best
  }

  const top: Vec3 = [bx + ux * PIN_H, by + uy * PIN_H, bz + uz * PIN_H]
  return { p0: [bx, by, bz], p1: top, rad: PIN_RMAX + 0.01, hit }
}

// 輪廓格子裡的取樣點：每格 2 欄 × 4 列（字元是瘦長的，這樣每個取樣點剛好是正方形）
const SUB: [number, number][] = []
for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 2; sx++) SUB.push([(sx + 0.5) / 2, (sy + 0.5) / 4])
const SUB_POS = SUB.map(([fx, fy]): [number, number] => [fx - 0.5, (fy - 0.5) * ASPECT]) // 相對格子中心的位置（以字元寬為單位）

/** 依照物體蓋住格子的哪一邊，挑一個描邊的字元。coverPos 是被蓋住的取樣點位置。 */
function edgeGlyph(coverPos: [number, number][], n: number): string | null {
  const cx = pySum(coverPos.map((p) => p[0])) / n
  const cy = pySum(coverPos.map((p) => p[1])) / n
  if (cx * cx + cy * cy < 0.004) return null
  const ang = degrees(Math.atan2(-cy, cx)) // 0° = 物體在右邊，90° = 物體在上面
  const cov = n / SUB.length
  if (ang >= -22.5 && ang < 22.5) return '('
  if ((ang >= 22.5 && ang < 67.5) || (ang >= -157.5 && ang < -112.5)) return '\\'
  if ((ang >= 112.5 && ang < 157.5) || (ang >= -67.5 && ang < -22.5)) return '/'
  if (ang >= 67.5 && ang < 112.5) return cov > 0.55 ? '_' : '-' // 物體在上面：這格是它的下緣
  if (ang >= -112.5 && ang < -67.5) return cov < 0.45 ? '_' : cov < 0.7 ? '-' : null // 物體在下面：這格是它的上緣
  return ')'
}

/** 一種畫面大小：預先算好每一格的視線方向。 */
/** 望遠小窗用：焦距（1 公尺遠的東西，1 公尺高佔幾列），和視線正前方落在畫面上的哪裡（欄、列） */
export interface Lens {
  focal: number
  cx: number
  cy: number
}

export class Frame {
  W: number
  H: number
  focal: number // 1 公尺遠的東西，1 公尺高佔幾列
  cx: number // 正前方的視線落在第幾欄（一般是畫面正中間 W / 2，望遠小窗會偏）
  cy: number // 正前方的視線落在第幾列（一般是 H / 2）
  footK: number // 1 公尺遠的地方，一個字元寬幾公尺
  dsx: number // 相鄰兩欄的視線，x 分量差多少
  sx: Float64Array
  rows: [number, number][] // 每一列視線的 (y, z) 分量（沒正規化）
  edges: [number, number][] // 每一列的上下邊緣
  private rayCache: Float64Array | null = null
  private lenCache: Float64Array | null = null

  /**
   * fitAspect：寬/高（字元數）比這個小時改成以寬度決定視角；0 = 跟 Python 版一樣固定垂直視角。
   * lens：另外指定焦距和中心（望遠小窗，見 lensFrame()）；有的話 fitAspect 沒有作用。
   */
  constructor(W: number, H: number, fitAspect = FIT_ASPECT, lens: Lens | null = null) {
    this.W = W
    this.H = H
    this.focal = lens ? lens.focal : Math.min(H, fitAspect > 0 ? W / fitAspect : H) / 2 / Math.tan(VFOV / 2)
    this.cx = lens ? lens.cx : W / 2
    this.cy = lens ? lens.cy : H / 2
    this.footK = 1 / (this.focal * ASPECT)
    this.dsx = this.footK
    this.sx = new Float64Array(W)
    for (let i = 0; i < W; i++) this.sx[i] = (i + 0.5 - this.cx) * this.dsx
    this.rows = []
    for (let j = 0; j < H; j++) this.rows.push(this.rowDir(j + 0.5))
    this.edges = []
    for (let j = 0; j <= H; j++) this.edges.push(this.rowDir(j))
  }

  /**
   * 每一格正規化的視線 (x, y, z)。第一次用到（畫這個畫面）才算：W × H 格，平板的畫面要一兩毫秒；
   * 只拿來投影、量位置的 Frame（例如 lens.ts 的 portraitFit() 每試一組建一個）用不到，不用算。
   */
  get rays(): Float64Array {
    if (this.rayCache === null) this.castRays()
    return this.rayCache!
  }

  /** 每一格的視線正規化前的長度（跟 rays 一起算） */
  get dlen(): Float64Array {
    if (this.lenCache === null) this.castRays()
    return this.lenCache!
  }

  private castRays(): void {
    const { W, H } = this
    const rays = new Float64Array(W * H * 3)
    const dlen = new Float64Array(W * H)
    let k = 0
    for (const [a, b] of this.rows) {
      for (let i = 0; i < W; i++) {
        const s = this.sx[i]
        const n = Math.sqrt(s * s + a * a + b * b)
        rays[3 * k] = s / n
        rays[3 * k + 1] = a / n
        rays[3 * k + 2] = b / n
        dlen[k] = n
        k++
      }
    }
    this.rayCache = rays
    this.lenCache = dlen
  }

  rowDir(y: number): [number, number] {
    const sy = (this.cy - y) / this.focal
    return [FWD[1] + sy * UP[1], FWD[2] + sy * UP[2]]
  }

  /** 畫面上 (x 欄, y 列) 這一點的視線方向。 */
  ray(x: number, y: number): Vec3 {
    const [a, b] = this.rowDir(y)
    return normalize([(x - this.cx) * this.dsx, a, b])
  }

  /** 一點 p 投影到畫面上的位置（欄、列，連續的：格子 (i, j) 的範圍是 [i, i + 1) × [j, j + 1)）；在鏡頭後面是 null */
  spot(cam: Vec3, p: Vec3): [number, number] | null {
    const vx = p[0] - cam[0]
    const vy = p[1] - cam[1]
    const vz = p[2] - cam[2]
    const zc = vy * FWD[1] + vz * FWD[2]
    if (zc <= 1e-9) return null
    const yc = vy * UP[1] + vz * UP[2]
    return [this.cx + (vx / zc) * this.focal * ASPECT, this.cy - (yc / zc) * this.focal]
  }

  /** 一段兩端是 p0、p1、粗細 radius 的東西投影到畫面上，會蓋住哪些格子：[i0, i1, j0, j1]。 */
  box(cam: Vec3, p0: Vec3, p1: Vec3, radius: number): [number, number, number, number] | null {
    const cols: number[] = []
    const rows: number[] = []
    for (const c of [p0, p1]) {
      const vx = c[0] - cam[0]
      const vy = c[1] - cam[1]
      const vz = c[2] - cam[2]
      const zc = vy * FWD[1] + vz * FWD[2]
      if (zc < 0.05) return null
      const yc = vy * UP[1] + vz * UP[2]
      const rr = (radius / zc) * this.focal * 1.15 + 1
      const col = this.cx + (vx / zc) * this.focal * ASPECT
      const row = this.cy - (yc / zc) * this.focal
      cols.push(col - rr * ASPECT, col + rr * ASPECT)
      rows.push(row - rr, row + rr)
    }
    const i0 = Math.max(0, Math.trunc(Math.min(...cols)))
    const i1 = Math.min(this.W, Math.trunc(Math.max(...cols)) + 1)
    const j0 = Math.max(0, Math.trunc(Math.min(...rows)))
    const j1 = Math.min(this.H, Math.trunc(Math.max(...rows)) + 1)
    if (i0 >= i1 || j0 >= j1) return null
    return [i0, i1, j0, j1]
  }
}

// ── 亮度 → 字元、灰階 ────────────────────────────────────────────
// 終端機 256 色裡的灰階：232~255 是 8, 18, ..., 238；231 是全白
export const GRAY_CODES: [number, number][] = []
for (let k = 0; k < 24; k++) GRAY_CODES.push([8 + 10 * k, 232 + k])
GRAY_CODES.push([255, 231])
const GRAY_OF = new Int16Array(256) // 0~255 → 最接近的灰階色碼
for (let g = 0; g < 256; g++) {
  let best = GRAY_CODES[0]
  for (const c of GRAY_CODES) if (Math.abs(c[0] - g) < Math.abs(best[0] - g)) best = c
  GRAY_OF[g] = best[1]
}
const TONE_RES = 1024
const TONE_MAX = 1.25

/**
 * 灰階模式下，亮度 v 該用哪個字、字要多亮。
 * 字照原本的方式挑（v 平均分到 16 個字），亮暗則讓「字的墨水量 × 灰階」隨 v 連續變化：
 * 在兩個字的中間也能分出深淺；再加一點對比，暗的退後、亮的跳出來。
 */
function toneCurve(v: number): [number, number] {
  const top = CHARS.length - 1
  const k = Math.min(top, Math.trunc(v * top + 0.5))
  const f = Math.min(top, Math.max(0.0, v * top))
  const i = Math.trunc(f)
  const ink = i >= top ? INK[i] : INK[i] + (INK[i + 1] - INK[i]) * (f - i)
  let want = ink * (0.42 + 0.58 * Math.min(1.0, v) ** 0.55)
  if (v > 1) want *= 1 + 0.6 * (v - 1) // 高光可以比 @ 本身更亮（灰階到全白）
  const t = INK[k] > 0 ? want / INK[k] : 0.0
  return [k, Math.max(0.18, Math.min(1.0, t))]
}

const TONE_K = new Int8Array(TONE_RES + 1)
const TONE_B = new Float64Array(TONE_RES + 1)
for (let n = 0; n <= TONE_RES; n++) {
  const [k, b] = toneCurve((n / TONE_RES) * TONE_MAX)
  TONE_K[n] = k
  TONE_B[n] = b
}

const CHAR_CODES = Array.from(CHARS, (c) => c.charCodeAt(0))

/** render() 中間用的暫存：每一格要好幾 MB，每格重新配置的話記憶體回收會一直跑（偶爾卡一下），所以同一個 Frame 共用一份 */
interface Scratch {
  vals: Float64Array
  depth: Float64Array
  shiny: Uint8Array
  tex: Float64Array
  base: Float64Array // 背景的亮度、深度、東西（倒影、描邊會用到）
  bgDepth: Float64Array
  bgMat: Uint8Array
  rdepth: Float64Array // 倒影的深度
  pre: Float64Array // 畫球和球瓶之前的亮度、花紋（描邊用）
  preTex: Float64Array
  oid: Int16Array
  solid: Uint8Array
  isEdge: Uint8Array
  glyph: Uint16Array // 描邊字元（0 = 不是描邊）
}
const SCRATCH = new WeakMap<Frame, Scratch>()

function scratch(fr: Frame): Scratch {
  let s = SCRATCH.get(fr)
  if (s === undefined) {
    const n = fr.W * fr.H
    s = {
      vals: new Float64Array(n), depth: new Float64Array(n), shiny: new Uint8Array(n), tex: new Float64Array(n),
      base: new Float64Array(n), bgDepth: new Float64Array(n), bgMat: new Uint8Array(n), rdepth: new Float64Array(n),
      pre: new Float64Array(n), preTex: new Float64Array(n), oid: new Int16Array(n), solid: new Uint8Array(n),
      isEdge: new Uint8Array(n), glyph: new Uint16Array(n),
    }
    SCRATCH.set(fr, s)
  }
  return s
}

/**
 * 除錯用（網頁版才有）：fr 最近一次 render() 每一格的亮度、花紋，和哪些格子是輪廓（輪廓的格子是 8 條視線平均的）。
 * 拿來跟 GPU 版（platform/gpu-scene.ts）逐格比；render() 的輸出不受影響
 */
export function lastShade(fr: Frame): { vals: Float64Array; tex: Float64Array; edge: Uint8Array } | null {
  const s = SCRATCH.get(fr)
  return s ? { vals: s.vals, tex: s.tex, edge: s.isEdge } : null
}

/** 畫一格：回傳 Grid（之後還可以用 put 疊上文字）。 */
export function render(fr: Frame, view: View, tone = true): Grid {
  const { W, H, rays } = fr
  const { cam, ball, rots, poses } = view
  const pinHit = view.exactPins ? pinHitterExact : pinHitter
  const n = W * H
  const S = scratch(fr)
  const out = new Grid(W, H, tone)

  // 1. 背景
  const buf: Buffers = {
    vals: S.vals.fill(0.0),
    depth: S.depth.fill(INF),
    shiny: S.shiny.fill(0),
    tex: S.tex.fill(1.0),
    mat: out.mat, // 直接寫進要回傳的 Grid
  }
  drawBackground(fr, view, floorShades(poses), buf)
  const { vals, depth, shiny, tex, mat } = buf
  const base = S.base
  base.set(vals)
  const bgDepth = S.bgDepth
  bgDepth.set(depth)
  const bgMat = S.bgMat
  bgMat.set(mat)

  // 2. 倒影：只畫在球道表面上，用另一份深度
  if (REFLECT > 0) {
    const rdepth = S.rdepth.fill(INF)
    const mirrored: Hitter[] = []
    if (ball[1] > 0 && Math.abs(ball[0]) <= LANE_HW) mirrored.push(ballHitter(cam, ball, rots.slice(0, 1), view.holes, true)) // 掉進溝槽的球就不畫倒影
    for (const pz of poses) if (pz && pz[0][1] > -0.05) mirrored.push(pinHit(cam, pz[0], pz[1], true))
    for (const { p0, p1, rad, hit } of mirrored) {
      const bb = fr.box(cam, p0, p1, rad)
      if (bb === null) continue
      const [i0, i1, j0, j1] = bb
      for (let j = j0; j < j1; j++) {
        for (let idx = j * W + i0; idx < j * W + i1; idx++) {
          if (!shiny[idx]) continue
          const t = hit(rays[3 * idx], rays[3 * idx + 1], rays[3 * idx + 2])
          if (t > 0 && t < rdepth[idx]) {
            rdepth[idx] = t
            vals[idx] = base[idx] + (HIT.v - base[idx]) * REFLECT
          }
        }
      }
    }
  }
  const pre = S.pre
  pre.set(vals)
  const preTex = S.preTex
  preTex.set(tex)

  // 3. 球和球瓶：每格先打一條視線，記下打到的是誰（oid：0 = 背景、1 = 球、2~ = 球瓶）
  const objs: { bb: [number, number, number, number]; hit: HitFn; tag: number }[] = []
  const sharp = new Map<number, boolean>() // 畫面上夠大的東西才描邊，太小的描了反而像亂碼
  const hitters = [ballHitter(cam, ball, rots, view.holes, false)]
  for (const pz of poses) if (pz) hitters.push(pinHit(cam, pz[0], pz[1], false))
  hitters.forEach(({ p0, p1, rad, hit }, k) => {
    const tag = k + 1
    const bb = fr.box(cam, p0, p1, rad)
    if (bb !== null) {
      objs.push({ bb, hit, tag })
      const dist = Math.hypot(cam[0] - (p0[0] + p1[0]) / 2, cam[1] - (p0[1] + p1[1]) / 2, cam[2] - (p0[2] + p1[2]) / 2)
      sharp.set(tag, (rad / dist) * fr.focal * ASPECT >= 1.6) // 半徑至少 1.6 個字元寬
    }
  })
  const oid = S.oid.fill(0)
  for (const { bb: [i0, i1, j0, j1], hit, tag } of objs) {
    for (let j = j0; j < j1; j++) {
      for (let idx = j * W + i0; idx < j * W + i1; idx++) {
        const t = hit(rays[3 * idx], rays[3 * idx + 1], rays[3 * idx + 2])
        if (t > 0 && t < depth[idx]) {
          depth[idx] = t
          vals[idx] = HIT.v
          tex[idx] = HIT.s
          oid[idx] = tag
          mat[idx] = HIT.m
        }
      }
    }
  }
  const solid = S.solid
  for (let idx = 0; idx < n; idx++) solid[idx] = oid[idx] !== 0 && vals[idx] > 0 ? 1 : 0

  // 4. 輪廓：跟隔壁格子打到不同東西的格子，再細分成 8 條視線，
  //    亮度取平均（邊緣比較平滑），並依物體蓋住哪一邊換成描邊字元
  const glyph = S.glyph.fill(0) // 描邊字元的字碼（0 = 照亮度挑字）
  if (EDGES) {
    const isEdge = S.isEdge.fill(0)
    const edge: number[] = []
    for (const { bb: [i0, i1, j0, j1] } of objs) {
      for (let j = Math.max(0, j0 - 1); j < Math.min(H, j1 + 1); j++) {
        for (let i = Math.max(0, i0 - 1); i < Math.min(W, i1 + 1); i++) {
          const idx = j * W + i
          if (isEdge[idx]) continue
          const o = oid[idx]
          if ((i > 0 && oid[idx - 1] !== o) || (i < W - 1 && oid[idx + 1] !== o)
            || (j > 0 && oid[idx - W] !== o) || (j < H - 1 && oid[idx + W] !== o)) {
            isEdge[idx] = 1
            edge.push(idx)
          }
        }
      }
    }
    const sv = new Float64Array(SUB.length)
    const ss = new Float64Array(SUB.length)
    const sWho = new Int16Array(SUB.length)
    const sBest = new Float64Array(SUB.length)
    const sMat = new Uint8Array(SUB.length)
    const near: typeof objs = []
    // 這一列 4 排取樣點的視線 (y, z) 分量：跟 fr.ray() 一樣算，只是同一列的格子共用
    const subA = new Float64Array(4)
    const subB = new Float64Array(4)
    let subRow = -1
    for (const idx of edge) {
      const i = idx % W
      const j = Math.trunc(idx / W)
      near.length = 0
      for (const o of objs) {
        const [i0, i1, j0, j1] = o.bb
        if (i0 - 1 <= i && i <= i1 && j0 - 1 <= j && j <= j1) near.push(o)
      }
      if (near.length === 0) continue
      if (j !== subRow) {
        subRow = j
        for (let sy = 0; sy < 4; sy++) {
          const [a, b] = fr.rowDir(j + SUB[sy * 2][1])
          subA[sy] = a
          subB[sy] = b
        }
      }
      for (let k = 0; k < SUB.length; k++) {
        // 跟 fr.ray(i + fx, j + fy) 一模一樣（同樣的運算順序），只是不配置陣列
        const x = (i + SUB[k][0] - fr.cx) * fr.dsx
        const a = subA[k >> 1]
        const b = subB[k >> 1]
        const len = Math.sqrt(x * x + a * a + b * b)
        const dx = x / len
        const dy = a / len
        const dz = b / len
        let best = bgDepth[idx]
        let v = pre[idx]
        let s = preTex[idx]
        let who = 0
        let m = bgMat[idx]
        for (const { hit, tag } of near) {
          const t = hit(dx, dy, dz)
          if (t > 0 && t < best) {
            best = t
            v = HIT.v
            s = HIT.s
            who = tag
            m = HIT.m
          }
        }
        sWho[k] = who
        sMat[k] = m
        sBest[k] = best
        sv[k] = v
        ss[k] = s
      }
      vals[idx] = pySum(sv) / SUB.length
      tex[idx] = pySum(ss) / SUB.length
      let front = 0
      let frontBest = INF
      for (let k = 0; k < SUB.length; k++) {
        if (sWho[k] && sBest[k] < frontBest) {
          frontBest = sBest[k]
          front = sWho[k] // 最前面的那個東西
          mat[idx] = sMat[k]
        }
      }
      if (front === 0) {
        solid[idx] = 0
        mat[idx] = bgMat[idx]
        continue
      }
      const cov: [number, number][] = []
      for (let k = 0; k < SUB.length; k++) if (sWho[k] === front) cov.push(SUB_POS[k])
      solid[idx] = cov.length * 2 >= SUB.length && vals[idx] > 0 ? 1 : 0
      if (sharp.get(front) && cov.length >= 2 && cov.length <= SUB.length - 2) {
        const g = edgeGlyph(cov, cov.length)
        if (g) glyph[idx] = g.charCodeAt(0)
      }
    }
  }

  // 5. 亮度 → 字元（灰階模式再加上每個字的亮暗）
  const top = CHARS.length - 1
  const chars = out.chars
  if (out.tone) {
    const tones = out.tone
    const scale = TONE_RES / TONE_MAX
    for (let idx = 0; idx < n; idx++) {
      const v = vals[idx]
      let k = 0
      let tb = 0.0
      if (v > 0) {
        const m = Math.min(TONE_RES, Math.trunc(v * scale))
        k = TONE_K[m]
        tb = TONE_B[m]
      }
      const g = glyph[idx]
      if (g) {
        chars[idx] = g
        mat[idx] |= LITERAL
        tb = 0.35 + 0.65 * Math.min(1.0, v) ** 0.55 // 描邊字元照這格的平均亮度
      } else {
        if (solid[idx] && k < 1) {
          k = 1
          tb = 0.3
        }
        chars[idx] = CHAR_CODES[k]
      }
      const tv = tb * tex[idx] * 255
      tones[idx] = GRAY_OF[tv >= 255 ? 255 : tv > 0 ? Math.trunc(tv) : 0]
    }
  } else {
    for (let idx = 0; idx < n; idx++) {
      const g = glyph[idx]
      if (g) {
        chars[idx] = g
        mat[idx] |= LITERAL
        continue
      }
      let k = Math.trunc(vals[idx] * (0.5 + 0.5 * tex[idx]) * top + 0.5) // 單色模式：木紋只算一半，才不會到處跳字
      if (solid[idx] && k < 1) k = 1 // 球和球瓶再暗也至少是 '.'
      chars[idx] = CHAR_CODES[k < top ? k : top]
    }
  }
  return out
}

// ── 疊在畫面上的文字 ─────────────────────────────────────────────
/** 中文字（全形）佔兩格。網頁版的中文文字都放在畫面外的 HTML 裡，這裡只是保留 Python 版的寫法。 */
export function charWidth(ch: string): number {
  const c = ch.codePointAt(0) ?? 0
  return (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3)
    || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60)
    || (c >= 0xffe0 && c <= 0xffe6) ? 2 : 1
}

export function textWidth(text: string): number {
  let w = 0
  for (const ch of text) w += charWidth(ch)
  return w
}

/** 把 text 疊在第 j 列、第 i 格開始的地方。疊上去的字用預設的顏色（m：網頁版上色用，見 MAT）。 */
export function put(grid: Grid, j: number, i: number, text: string, m: number = MAT.TEXT): void {
  if (j < 0 || j >= grid.H) return
  const { W, chars, tone, mat } = grid
  m |= LITERAL
  const r0 = j * W
  for (const ch of text) {
    const w = charWidth(ch)
    if (i < 0) {
      i += w
      continue
    }
    if (i + w > W) break
    if (chars[r0 + i] === 0 && i > 0) chars[r0 + i - 1] = 32 // 蓋到別的中文字的右半邊：左半邊改成空白
    if (i + w < W && chars[r0 + i + w] === 0) chars[r0 + i + w] = 32 // 蓋到別的中文字的左半邊：右半邊改成空白
    chars[r0 + i] = ch.charCodeAt(0)
    mat[r0 + i] = m
    if (tone) tone[r0 + i] = -1
    if (w === 2) {
      chars[r0 + i + 1] = 0
      mat[r0 + i + 1] = m
      if (tone) tone[r0 + i + 1] = -1
    }
    i += w
  }
}

const ARROW_CHAR = 94 // '^'
const ARROW_TONE = 247 // 灰階：比球道（大約 236～240）亮一截，又不會亮到發光

/**
 * 瞄準時在球道的 7 個箭頭上各疊一個 ^（網頁版才有，Python 版沒有）。
 * 箭頭本身照 Python 版畫成球道上深色的三角形，但只有 25 公分長、又在 5 公尺外，手機上不到一列高，
 * 常常只剩一兩個淡淡的缺口、甚至整個不見；疊一個字才看得出「這裡有一排箭頭」，可以拿來瞄。
 * 只疊在看得到球道的格子（被球、瞄準線蓋住的就不疊）。render() 的輸出不變，跟 Python 版的比對不受影響。
 */
export function putArrows(grid: Grid, fr: Frame, cam: Vec3): void {
  const { chars, tone, mat } = grid
  for (const idx of arrowCells(fr, cam)) {
    if ((mat[idx] & 0x7f) !== MAT.LANE) continue
    chars[idx] = ARROW_CHAR
    if (tone) tone[idx] = ARROW_TONE
    mat[idx] = MAT.ARROW | LITERAL
  }
}

/**
 * 7 個箭頭的 ^ 落在哪幾格（不管那一格看不看得到球道；putArrows() 只疊在看得到球道的格子）。
 * ASCII 70 階（GPU 畫的）也用它：那邊在 GPU 上才知道那一格是不是球道（網頁版才有）
 */
export function arrowCells(fr: Frame, cam: Vec3): number[] {
  const { W, H } = fr
  const [ox, oy, oz] = cam
  const out: number[] = []
  for (let k = 1; k <= 7; k++) {
    const [x, z] = arrowSpot(k)
    // 鏡頭只會移動、不會轉：投影到畫面上就是除以往前的距離
    const dy = -oy
    const dz = z - oz
    const f = dy * FWD[1] + dz * FWD[2]
    if (f <= 0) continue
    const u = dy * UP[1] + dz * UP[2]
    const i = Math.floor((x - ox) / f / fr.dsx + fr.cx)
    const j = Math.floor(fr.cy - (u / f) * fr.focal)
    if (i < 0 || i >= W || j < 0 || j >= H) continue
    out.push(j * W + i)
  }
  return out
}

/** putArrows() 疊的字和灰階（ASCII 70 階也用） */
export const ARROW_GLYPH = { char: ARROW_CHAR, tone: ARROW_TONE } as const

const AIM_MARK_TONE = 255

/** 小窗裡的瞄準箭頭：疊哪幾格（[第幾格, 字碼]），和周圍要塗黑的一圈（halo） */
export interface AimMark {
  marks: [number, number][]
  halo: number[]
}

/**
 * 望遠小窗裡的瞄準點（網頁版才有）：地上的綠線（view.guide）照同一個方向一直延伸到 1 號瓶那一排，
 * 在那一點前面一格（不蓋到瓶）疊一個綠色往上指的箭頭，看得出這條線會打到哪裡。是直線的延伸，不管球會不會勾。
 *
 * - 箭頭：scale 1 是 ^ 下面一格 |；密度高（格子小）的時候放大成 scale 倍：箭頭的頭 scale 列（往下每列多開一格 / | \），
 *   桿 scale 列。不放大的話，格子變小箭頭跟著變小，ASCII 70 階的字又比較密，就看不出來了
 * - 箭頭周圍一圈塗黑（空白），從四周的字裡跳出來；箭頭尖端上面那一列不塗（那裡就是要打的地方），
 *   球、球瓶的格子也不塗（ASCII 70 階由 GPU 判斷，見 core/picture.ts 的 OVER.CLEAR）
 *
 * 跟 putArrows() 一樣是 render() 之後才疊上去的。
 */
export function putAimMark(grid: Grid, fr: Frame, cam: Vec3, guide: View['guide'], scale = 1): void {
  const { marks, halo } = aimMarkCells(fr, cam, guide, scale)
  for (const k of halo) {
    if (isObjectMat(grid.mat[k])) continue
    grid.chars[k] = 32
    if (grid.tone) grid.tone[k] = 0
    grid.mat[k] = MAT.LENS | LITERAL
  }
  for (const [k, code] of marks) {
    grid.chars[k] = code
    if (grid.tone) grid.tone[k] = AIM_MARK_TONE
    grid.mat[k] = MAT.GUIDE | LITERAL
  }
}

/** 這一格畫的是球或球瓶（瞄準箭頭的黑框不蓋） */
export function isObjectMat(m: number): boolean {
  const k = m & 0x7f
  return k === MAT.BALL || k === MAT.PIN || k === MAT.STRIPE
}

/** putAimMark() 疊在哪幾格、塗黑哪幾格（ASCII 70 階也用，網頁版才有） */
export function aimMarkCells(fr: Frame, cam: Vec3, guide: View['guide'], scale = 1): AimMark {
  const out: AimMark = { marks: [], halo: [] }
  if (!guide) return out
  const [gx, gz, slope] = guide
  const p = fr.spot(cam, [gx + slope * (LANE_LEN - gz), 0, LANE_LEN])
  if (p === null) return out
  const i = Math.floor(p[0])
  const j = Math.min(fr.H - 1, Math.floor(p[1]) + 1) // 小窗放大得少的話，球瓶前面可能不到一列，就畫在最下面那列
  if (i < 0 || i >= fr.W || j < 0) return out
  const n = Math.max(1, Math.trunc(scale))
  const on = new Set<number>()
  const put = (x: number, y: number, code: number): void => {
    if (x < 0 || x >= fr.W || y >= fr.H) return
    const k = y * fr.W + x
    out.marks.push([k, code])
    on.add(k)
  }
  put(i, j, 94) // ^
  for (let r = 1; r < n; r++) {
    put(i - r, j + r, 47) // /
    put(i, j + r, 124) // |
    put(i + r, j + r, 92) // \
  }
  for (let r = n; r < 2 * n; r++) put(i, j + r, 124)
  for (const [k] of out.marks) {
    const x = k % fr.W
    const y = Math.trunc(k / fr.W)
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx
        const ny = y + dy
        if (ny < j || ny >= fr.H || nx < 0 || nx >= fr.W) continue
        const q = ny * fr.W + nx
        if (on.has(q)) continue
        on.add(q)
        out.halo.push(q)
      }
    }
  }
  return out
}

/** putAimMark() 的灰階 */
export const AIM_GLYPH = { tone: AIM_MARK_TONE } as const

/**
 * 望遠小窗的 Frame（網頁版才有）：跟 fr 同一個鏡頭、焦距長 zoom 倍，畫成 W × H 格，
 * 中心對著 fr 畫面上 (ci, cj) 那一點（欄、列，可以有小數）。
 * 從同一個位置看出去，所以就是主畫面那一小塊放大 zoom 倍（透視完全一樣），像拿望遠鏡看；格子還是一樣大，細節多 zoom 倍。
 */
export function lensFrame(fr: Frame, W: number, H: number, zoom: number, ci: number, cj: number): Frame {
  return new Frame(W, H, 0, { focal: fr.focal * zoom, cx: W / 2 - zoom * (ci - fr.cx), cy: H / 2 + zoom * (fr.cy - cj) })
}

export const LENS_TONE = 244 // 小窗框的灰階（單色模式沒有）

/**
 * 把望遠小窗 inset 加一圈框蓋進 grid：框的左上角在 (i0, j0)，整塊佔 (inset.W + 2) × (inset.H + 2) 格；超出畫面的部分不畫。
 * 小窗裡的字、灰階、mat 照抄（上色、光暈跟主畫面一樣）；框是 +、-、|。
 */
export function putInset(grid: Grid, inset: Grid, i0: number, j0: number): void {
  const { W, H, chars, tone, mat } = grid
  const w = inset.W + 2
  const h = inset.H + 2
  for (let dj = 0; dj < h; dj++) {
    const j = j0 + dj
    if (j < 0 || j >= H) continue
    for (let di = 0; di < w; di++) {
      const i = i0 + di
      if (i < 0 || i >= W) continue
      const idx = j * W + i
      const edgeX = di === 0 || di === w - 1
      const edgeY = dj === 0 || dj === h - 1
      if (edgeX || edgeY) {
        chars[idx] = edgeX && edgeY ? 43 : edgeY ? 45 : 124 // + - |
        if (tone) tone[idx] = LENS_TONE
        mat[idx] = MAT.LENS | LITERAL
      } else {
        const k = (dj - 1) * inset.W + di - 1
        chars[idx] = inset.chars[k]
        if (tone) tone[idx] = inset.tone ? inset.tone[k] : -1
        mat[idx] = inset.mat[k]
      }
    }
  }
}

export function putCenter(grid: Grid, j: number, text: string): void {
  put(grid, j, Math.max(0, Math.trunc((grid.W - textWidth(text)) / 2)), text)
}

// 大字（每個 # 會畫成兩個字元寬，比例才不會太瘦）
const FONT: Record<string, string[]> = {
  S: [' ####', '#    ', ' ### ', '    #', '#### '],
  T: ['#####', '  #  ', '  #  ', '  #  ', '  #  '],
  R: ['#### ', '#   #', '#### ', '#  # ', '#   #'],
  I: ['###', ' # ', ' # ', ' # ', '###'],
  K: ['#   #', '#  # ', '###  ', '#  # ', '#   #'],
  E: ['#####', '#    ', '#### ', '#    ', '#####'],
  G: [' ####', '#    ', '#  ##', '#   #', ' ### '],
  U: ['#   #', '#   #', '#   #', '#   #', ' ### '],
  '!': ['#', '#', '#', ' ', '#'],
  // 網頁版多的：一般比賽補中時的 SPARE（Python 版沒有計分，用不到）
  P: ['#### ', '#   #', '#### ', '#    ', '#    '],
  A: [' ### ', '#   #', '#####', '#   #', '#   #'],
  // 連續全倒：DOUBLE（兩次）、TURKEY!（三次以上，火雞）
  D: ['#### ', '#   #', '#   #', '#   #', '#### '],
  O: [' ### ', '#   #', '#   #', '#   #', ' ### '],
  B: ['#### ', '#   #', '#### ', '#   #', '#### '],
  L: ['#    ', '#    ', '#    ', '#    ', '#####'],
  Y: ['#   #', ' # # ', '  #  ', '  #  ', '  #  '],
}

/**
 * 大字的每一列（含上下左右的留白）。畫面夠寬就畫成兩倍寬。
 * scale（網頁版才有）：每一格再放大成 scale × scale 格，密度高的時候大字才不會變得很小；1 = 跟 Python 版一樣
 */
export function banner(text: string, W: number, scale = 1): string[] {
  let lines: string[] = []
  for (let r = 0; r < 5; r++) lines.push(Array.from(text, (c) => FONT[c][r]).join(' '))
  if ((lines[0].length * 2 + 4) * scale <= W) lines = lines.map((line) => Array.from(line, (ch) => ch + ch).join(''))
  const width = lines[0].length + 4
  const pad = ' '.repeat(width)
  const out = [pad, ...lines.map((line) => '  ' + line + '  '), pad]
  if (scale <= 1) return out
  return out.flatMap((line) => Array<string>(scale).fill(Array.from(line, (ch) => ch.repeat(scale)).join('')))
}

/** 大字一共幾列高（含上下留白） */
export const BANNER_ROWS = 7

const BANNER_MAT: Record<string, number> = {
  'STRIKE!': MAT.STRIKE, DOUBLE: MAT.STRIKE, 'TURKEY!': MAT.TURKEY, SPARE: MAT.SPARE, GUTTER: MAT.GUTTER_WORD,
}

/** 大字是什麼顏色（MAT） */
export function bannerMat(text: string): number {
  return BANNER_MAT[text] ?? MAT.TEXT
}

export function putBanner(grid: Grid, text: string, j0: number, scale = 1): void {
  const lines = banner(text, grid.W, scale)
  const i0 = Math.max(0, Math.trunc((grid.W - lines[0].length) / 2))
  const m = bannerMat(text)
  lines.forEach((line, dj) => put(grid, j0 + dj, i0, line, m))
}
