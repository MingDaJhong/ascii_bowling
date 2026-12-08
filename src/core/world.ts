/**
 * 球道、球瓶的尺寸和燈光，還有大家都會用到的小工具。（移植自 bowling/world.py）
 *
 * 座標（單位：公尺，大致照正式規格）：x 往右、y 往上、z 從犯規線往球瓶的方向。
 * 只有球瓶區後緣（PIT_Z）跟 Python 版不一樣：Python 版比真的長 18 公分，網頁版照正式規格（Python 版的留在 PY_PIT_Z，畫面比對用）。
 */
import { pyRound } from './py'

export type Vec3 = [number, number, number]

// ── 球道 ─────────────────────────────────────────────────────────
export const LANE_LEN = 18.29 // 犯規線到 1 號瓶
export const LANE_HW = 0.527 // 球道寬的一半
export const BOARD_W = (LANE_HW * 2) / 39 // 球道由 39 條木板拼成
export const GUTTER_W = 0.235 // 溝槽寬
export const GUTTER_X = LANE_HW + GUTTER_W / 2 // 溝槽的中線
export const GUTTER_Y = -0.05 // 溝槽底的高度
export const WALL_X = LANE_HW + GUTTER_W // 溝槽外緣，球瓶區兩側的擋板（kickback）也在這裡
export const KICK_Z = LANE_LEN - 1.2 // 擋板從哪裡開始
export const KICK_H = 0.75 // 擋板多高
export const DECK_Z = LANE_LEN - 0.3 // 球瓶區（pin deck）從這裡開始
export const PIT_Z = LANE_LEN + (34 + 3 / 16) * 0.0254 // 球瓶區後緣，再往後是球坑：1 號瓶的中心到球坑 34 3/16 吋，7～10 號瓶離坑邊 3 吋（正式規格）
export const PY_PIT_Z = LANE_LEN + 1.05 // Python 版的球瓶區後緣（7～10 號瓶離坑邊 26 公分）：render() 的 View 沒給 pit 時用這個，畫面才跟 Python 版一樣
export const PIT_Y = -0.3 // 球坑底的高度（USBC 規定至少比球瓶區低 4¾ 吋）
export const PIT_LEN = 0.9 // 球坑多長：後面的緩衝墊離球瓶區後緣多遠（USBC 規定至少 35 吋）
export const BACK_Z = PIT_Z + PIT_LEN // 球坑後面的緩衝墊（畫面上是一片黑的布幕）
export const MASK_Z = LANE_LEN + 0.8 // 遮板（擋住置瓶機）的位置
export const MASK_Y = 0.58 // 遮板下緣高度

// ── 球和球瓶 ─────────────────────────────────────────────────────
export const BALL_R = 0.109 // 球的半徑
export const BALL_Z0 = 0.3 // 出手位置（剛過犯規線）
export const PIN_H = 0.381 // 球瓶高
export const PIN_GAP = 0.3048 // 相鄰球瓶的距離（12 吋）
export const ROW_GAP = (PIN_GAP * Math.sqrt(3)) / 2

/** 球瓶的外形：(離底部的高度, 半徑)，中間用線性內插 */
export const PIN_PROFILE: readonly [number, number][] = [
  [0.0, 0.026], [0.019, 0.036], [0.057, 0.05], [0.095, 0.057], [0.114, 0.0606],
  [0.149, 0.057], [0.184, 0.049], [0.219, 0.038], [0.254, 0.023], [0.276, 0.023],
  [0.298, 0.027], [0.318, 0.03], [0.343, 0.032], [0.362, 0.029], [0.375, 0.02],
  [0.381, 0.0],
]
export const PIN_STRIPE: readonly [number, number] = [0.236, 0.29] // 瓶頸上兩條紅線的範圍（字元太粗，畫成一圈暗帶）

// 球瓶外形預先切成很多段，查表比較快
export const PIN_N = 96
export const PIN_RAD: number[] = []
export const PIN_SLOPE: number[] = []
for (let i = 0; i < PIN_N; i++) {
  const h = (i / (PIN_N - 1)) * PIN_H
  for (let k = 0; k + 1 < PIN_PROFILE.length; k++) {
    const [h0, r0] = PIN_PROFILE[k]
    const [h1, r1] = PIN_PROFILE[k + 1]
    if (h <= h1) {
      PIN_RAD.push(r0 + ((r1 - r0) * (h - h0)) / (h1 - h0))
      PIN_SLOPE.push((r1 - r0) / (h1 - h0))
      break
    }
  }
}
export const PIN_RMAX = Math.max(...PIN_PROFILE.map(([, r]) => r))

/**
 * 網頁版照真的旋轉體畫球瓶用（render.ts 的 pinHitterExact()）：每個剖面點上瓶身的斜率（半徑對高度）。
 * 剖面是 16 個點連成的折線，每一段的斜率不一樣，直接拿來算法向量的話瓶身會一段一段地明暗不同；
 * 改成在兩個點之間內插斜率，瓶身就是平滑的。點上取前後兩段的平均，頭尾就用那一段的
 */
export const PIN_VSLOPE: readonly number[] = PIN_PROFILE.map((_, k) => {
  const seg = (i: number): number => (PIN_PROFILE[i + 1][1] - PIN_PROFILE[i][1]) / (PIN_PROFILE[i + 1][0] - PIN_PROFILE[i][0])
  if (k === 0) return seg(0)
  if (k === PIN_PROFILE.length - 1) return seg(k - 1)
  return (seg(k - 1) + seg(k)) / 2
})

/** 十支球瓶的位置 (x, z)（從投球者看：x 往右、z 往前），第 i 個就是 i+1 號瓶 */
export const SPOTS: readonly [number, number][] = (
  [[0, 0], [-0.5, 1], [0.5, 1], [-1, 2], [0, 2], [1, 2], [-1.5, 3], [-0.5, 3], [0.5, 3], [1.5, 3]] as const
).map(([col, row]): [number, number] => [col * PIN_GAP, LANE_LEN + row * ROW_GAP])

export function normalize(v: Vec3): Vec3 {
  const [x, y, z] = v
  const n = Math.sqrt(x * x + y * y + z * z)
  return [x / n, y / n, z / n]
}

export const L_BALL = normalize([-0.35, 1.0, -0.45]) // 照在球上的光（從上方、偏鏡頭這邊）
export const L_PIN = normalize([-0.5, 0.8, -0.8]) // 球瓶區的燈（從左前上方，影子往右後方拖）

/** 整數 → 0~1 之間固定的亂數，用來做木紋。（Math.imul 取乘積的低 32 位元，跟 Python 的 & 0xFFFFFFFF 一樣） */
export function hash01(n: number): number {
  let h = Math.imul(n, 0x9e3779b1) >>> 0
  h = (h ^ (h >>> 15)) >>> 0
  h = Math.imul(h, 0x85ebca77) >>> 0
  h = (h ^ (h >>> 13)) >>> 0
  return h / 4294967296
}

/** 地板高度：球瓶區後面是球坑，兩側是溝槽。 */
export function floorY(x: number, z: number): number {
  if (z > PIT_Z) return PIT_Y
  return Math.abs(x) > LANE_HW ? GUTTER_Y : 0.0
}

/** x → 第幾片木板（照右手球員的習慣，從右邊數過來，中間是第 20 片）。 */
export function boardOf(x: number): number {
  return pyRound((LANE_HW - x) / BOARD_W + 0.5)
}

/** 第幾片木板 → 那片木板中線的 x。 */
export function boardX(board: number): number {
  return LANE_HW - (board - 0.5) * BOARD_W
}
