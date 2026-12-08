/**
 * 望遠小窗（網頁版才有）：瞄準時把球瓶區放大畫在一個小窗裡。
 *
 * 瞄準時鏡頭離 1 號瓶 19 公尺多，手機上一支瓶只有兩列高、一個多字寬，看不出剩哪幾支、瞄的線偏左偏右。
 * 小窗是從同一個鏡頭、用比較長的焦距看出去（render.ts 的 lensFrame()），透視完全一樣，像拿望遠鏡看。
 * 畫好後用 putInset() 加框蓋進主畫面。只給畫面用，不影響遊戲。
 *
 * 放在哪裡看畫面的形狀（ui 傳進來哪一塊沒有被 HTML 的字擋住）：
 *   side  橫拿：球瓶在畫面最上面，箭頭就在球瓶下面幾列，球瓶下面放不下；放在球道右邊（隔壁球道、溝槽那一塊），
 *         像電視轉播角落的球瓶特寫。可以蓋到溝槽，不能蓋到球道和球瓶
 *   top   直拿：球道佔滿整個寬，旁邊放不下；放在右上角、球瓶的上面（球瓶後面的牆、遮板那一塊），
 *         不蓋到球瓶，真的球瓶就在小窗正下方，可以對照。一開始是直接蓋在球瓶上（像拿放大鏡），可是會擋住畫面正中間
 * 框的位置、大小用整個站位範圍裡最不利的鏡頭位置算好就固定，換站位時框不會跳來跳去；框裡的球瓶跟著鏡頭，一直在正中間。
 *
 * 直拿的時候球瓶上面要空出小窗的高度，畫面矮的話（手機瀏覽器上下有工具列，比模擬器矮一截）不夠；
 * 這時整個主畫面往下移幾列（portraitFit()），讓出位置給小窗。平板直拿（例如 iPad 是 3:4）比手機寬很多，
 * 鏡頭照高度決定，球瓶離上緣很近、球已經碰到下面的字，往下移不了；這時主畫面的鏡頭拉遠一點，上下都空出來。
 */
import { BOARD_RANGE } from './game'
import { Frame, lensFrame } from './render'
import { CAM_FOLLOW, aimCamera } from './replay'
import { BALL_Z0, LANE_HW, LANE_LEN, PIN_GAP, PIN_H, PIN_RMAX, ROW_GAP, boardX, type Vec3 } from './world'

export const LENS_ZOOM = 3.5 // 最多放大幾倍
export const LENS_MIN_ZOOM = 1.6 // 放不到這麼大就不畫（畫面太小，小窗擠不下）
const ZOOM_STEP = 0.05
// 小窗裡除了瓶，四周要多看到多少（球瓶區在畫面上的寬、高的幾成）：上面一點點就好（瞄準時瓶不會飛起來），
// 下面多留一點，看得到球瓶前面的球道（綠色的瞄準箭頭畫在那裡，render.ts 的 putAimMark()）
const PAD_X = 0.12
const PAD_TOP = 0.1
const PAD_BOTTOM = 0.35
const LIFT_MAX = 12 // 直拿時主畫面最多往下移幾列
// 直拿時往下移也放不下小窗（平板），主畫面的鏡頭最多拉遠到幾倍（焦距 × 這個數）、一次試多少。
// 0.6 大約就是橫拿的鏡頭（FIT_ASPECT 2.6 跟直式 1.7 差的那麼多），再遠球道就太小了
const SCALE_MIN = 0.6
const SCALE_STEP = 0.05

export type LensPlace = 'side' | 'top'

/** 小窗可以放的範圍（格）：欄 [left, right)、列 [top, bottom) */
export interface LensArea {
  left: number
  right: number
  top: number
  bottom: number
}

export interface Inset {
  frame: Frame // 小窗裡面（不含框）用的 Frame
  i0: number // 框的左上角在主畫面的第幾欄、第幾列；整塊是 (frame.W + 2) × (frame.H + 2)
  j0: number
  zoom: number
}

/** 球瓶區在畫面上的範圍 [左, 右, 上, 下]（欄、列，連續的） */
export function deckBox(fr: Frame, cam: Vec3): [number, number, number, number] | null {
  const hw = 1.5 * PIN_GAP + PIN_RMAX
  const z0 = LANE_LEN - PIN_RMAX
  const z1 = LANE_LEN + 3 * ROW_GAP + PIN_RMAX
  let u0 = Infinity
  let u1 = -Infinity
  let v0 = Infinity
  let v1 = -Infinity
  for (const x of [-hw, hw]) {
    for (const y of [0, PIN_H]) {
      for (const z of [z0, z1]) {
        const s = fr.spot(cam, [x, y, z])
        if (s === null) return null
        u0 = Math.min(u0, s[0])
        u1 = Math.max(u1, s[0])
        v0 = Math.min(v0, s[1])
        v1 = Math.max(v1, s[1])
      }
    }
  }
  return [u0, u1, v0, v1]
}

/** 瞄準時鏡頭左右最多到哪裡（站位的範圍 × 鏡頭跟著球的比例） */
function camRange(boards: readonly [number, number]): [number, number] {
  const a = CAM_FOLLOW * boardX(boards[0])
  const b = CAM_FOLLOW * boardX(boards[1])
  return [Math.min(a, b), Math.max(a, b)]
}

/** 第 j 列的地板上，球道右緣在第幾欄（連續的）；這一列看不到地板就是 -Infinity */
function laneRight(fr: Frame, j: number, cam: Vec3): number {
  const a = fr.rows[Math.max(0, Math.min(fr.H - 1, j))][0]
  if (a >= -1e-9) return -Infinity
  const t = -cam[1] / a
  return (LANE_HW - cam[0]) / (t * fr.dsx) + fr.cx
}

/**
 * 小窗要畫多大、放大幾倍、放在哪裡；area 是沒被 HTML 擋住、可以放的範圍。從 LENS_ZOOM 開始往下試，
 * 找最大放得下的倍率；放不到 LENS_MIN_ZOOM 就回傳 null（不畫）。boards 是站位能移動的範圍（Game.limits；技術球比較寬）。
 * area 超出畫面的部分不算：密度高、格數到上限時，畫面比畫面區小、四周留黑邊，HTML 的字（例如「選單」）在畫面外面，
 * 照字量出來的範圍會超出畫面（上緣是負的），小窗放上去上面一截就被切掉了
 */
export function pinInset(
  fr: Frame, cam: Vec3, area: LensArea, place: LensPlace, boards: readonly [number, number] = BOARD_RANGE,
): Inset | null {
  area = {
    left: Math.max(0, area.left),
    right: Math.min(fr.W, area.right),
    top: Math.max(0, area.top),
    bottom: Math.min(fr.H, area.bottom),
  }
  const [xLo, xHi] = camRange(boards)
  const mid: Vec3 = [(xLo + xHi) / 2, cam[1], cam[2]]
  const ref = deckBox(fr, mid)
  const now = deckBox(fr, cam)
  if (ref === null || now === null) return null
  const bw = (ref[1] - ref[0]) * (1 + 2 * PAD_X)
  const bh = (ref[3] - ref[2]) * (1 + PAD_TOP + PAD_BOTTOM)
  for (let zoom = LENS_ZOOM; zoom >= LENS_MIN_ZOOM - 1e-9; zoom -= ZOOM_STEP) {
    const W = Math.round(bw * zoom)
    const H = Math.round(bh * zoom)
    const spot = place === 'side' ? sideSpot(fr, mid, area, W + 2, H + 2, xLo) : topSpot(area, ref, W + 2, H + 2)
    if (spot === null) continue
    // 小窗的中心對著現在的球瓶區（上面留得比較多，中心往上偏一點）
    const [u0, u1, v0, v1] = now
    const ci = (u0 + u1) / 2
    const cj = (v0 + v1) / 2 + ((PAD_BOTTOM - PAD_TOP) / 2) * (v1 - v0)
    return { frame: lensFrame(fr, W, H, zoom, ci, cj), i0: spot[0], j0: spot[1], zoom }
  }
  return null
}

/**
 * 跟 new Frame(W, H, fitAspect) 一樣，只是整個畫面往下移 lift 列（正前方的視線落在第 H / 2 + lift 列），
 * 焦距乘上 scale（小於 1 是鏡頭拉遠，東西都往畫面中心縮）；透視不變
 */
export function liftFrame(W: number, H: number, fitAspect: number, lift: number, scale = 1): Frame {
  const fr = new Frame(W, H, fitAspect)
  return lift === 0 && scale === 1 ? fr : new Frame(W, H, 0, { focal: fr.focal * scale, cx: fr.cx, cy: fr.cy + lift })
}

/** 直拿的主畫面：往下移幾列、鏡頭拉遠成幾倍（liftFrame() 的 lift、scale） */
export interface PortraitFit {
  lift: number
  scale: number
}

/**
 * 直拿時主畫面要往下移幾列、鏡頭要不要拉遠（給 liftFrame()）。直式的焦距看寬度決定，畫面矮的話球瓶離上緣很近，
 * 上面又疊著記分表、「選單」，球瓶上面放不下望遠小窗（area 是小窗可以放的範圍，下緣不用管，會在球瓶上面停住）。
 *   1. 球的下面通常只有說明的字，所以先整個畫面往下移，移到小窗放得下 LENS_ZOOM 倍為止，
 *      但瞄準時的球底不能低過第 low 列（下面說明的字）；放不到 LENS_ZOOM 倍就移到小窗最大的地方（再移也不會變大就不移）
 *   2. 怎麼移都放不下（平板直拿：畫面比較寬，焦距改成照高度決定，球瓶在最上面、球已經碰到下面的字）才把鏡頭拉遠，
 *      上下都空出來，再照 1. 往下移。拉越遠小窗放得越大，可是裡面的瓶是「主畫面的瓶 × 倍率」，主畫面縮小也跟著小；
 *      挑小窗裡的瓶最大的那個（一樣大就挑拉得比較少的），拉到小窗放得下 LENS_ZOOM 倍就不用再拉
 * 畫面夠高的話是 { lift: 0, scale: 1 }，跟原本一樣；放得下（就算倍率不大）也不拉遠，手機的畫面不變。
 */
export function portraitFit(
  W: number, H: number, fitAspect: number, area: LensArea, low: number, boards: readonly [number, number] = BOARD_RANGE,
): PortraitFit {
  let best: PortraitFit = { lift: 0, scale: 1 }
  let bestSize = 0
  for (let k = 0; 1 - k * SCALE_STEP >= SCALE_MIN - 1e-9; k++) {
    const scale = 1 - k * SCALE_STEP
    const [lift, zoom] = bestLift(W, H, fitAspect, scale, area, low, boards)
    if (k === 0 && zoom > 0) return { lift, scale }
    if (zoom * scale > bestSize + 1e-9) {
      best = { lift, scale }
      bestSize = zoom * scale
    }
    if (zoom >= LENS_ZOOM - 1e-9) break // 再拉遠，小窗也不會更大，裡面的瓶只會更小
  }
  return best
}

/** 鏡頭拉遠成 scale 倍時，往下移幾列小窗最大：[lift, 小窗的倍率（放不下是 0）] */
function bestLift(
  W: number, H: number, fitAspect: number, scale: number, area: LensArea, low: number, boards: readonly [number, number],
): [number, number] {
  const cam = aimCamera(0) // 上下的位置跟站哪一片板無關
  let best = 0
  let bestZoom = 0
  for (let lift = 0; lift <= LIFT_MAX; lift++) {
    const fr = liftFrame(W, H, fitAspect, lift, scale)
    const ball = fr.spot(cam, [0, 0, BALL_Z0])
    if (lift > 0 && (ball === null || ball[1] > low)) break
    const zoom = pinInset(fr, cam, area, 'top', boards)?.zoom ?? 0
    if (zoom > bestZoom + 1e-9) {
      best = lift
      bestZoom = zoom
    }
    if (zoom >= LENS_ZOOM - 1e-9) break
  }
  return [best, bestZoom]
}

/** side：貼著範圍的右上角；左緣要在球道右緣的右邊（鏡頭在最左邊時球道看起來最右，用那時候算） */
function sideSpot(fr: Frame, mid: Vec3, area: LensArea, w: number, h: number, xLo: number): [number, number] | null {
  const i0 = area.right - w
  const j0 = area.top
  if (i0 < area.left || j0 + h > area.bottom) return null
  const worst: Vec3 = [xLo, mid[1], mid[2]]
  if (i0 < laneRight(fr, j0 + h - 1, worst) + 1) return null
  const pins = deckBox(fr, worst)
  if (pins !== null && i0 < pins[1] + 1 && j0 < pins[3]) return null
  return [i0, j0]
}

/** top：貼著範圍的右上角；下緣在球瓶頭的上面（鏡頭只會左右移，球瓶在第幾列跟站位無關） */
function topSpot(area: LensArea, ref: [number, number, number, number], w: number, h: number): [number, number] | null {
  const i0 = area.right - w
  const j0 = area.top
  if (i0 < area.left || j0 + h > Math.min(area.bottom, Math.floor(ref[2]))) return null
  return [i0, j0]
}
