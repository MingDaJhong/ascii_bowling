/**
 * 球和球瓶的物理模擬。
 *
 * 球在球道上的部分（油、勾球、掉溝）移植自 Python 版 bowling/physics.py，只多了「外側的油比較短」（muAt）。
 * 球瓶和碰撞是網頁版重寫的：每支瓶是一個 3D 剛體，照真實的外形（PIN_PROFILE）算碰撞、照真實的重量分布翻滾；
 * 球瓶區的參數（DECK）用 `pnpm carry` 對著 USBC 的實測校準。所以同一個種子打出來的球已經跟 Python 版不一樣了。
 *
 * 用法：
 *     const ball = new Throw(...).ball(x0, angle)   // 出手
 *     const start = approach(ball, oil)             // 球滾到快碰到球瓶之前（這段跟球瓶無關，可以重複利用）
 *     const rec = play(start, oil, rng)             // 接著模擬到所有東西都停下來，得到整段記錄
 */
import { copysign, type Rng } from './py'
import {
  BACK_Z, BALL_R, BALL_Z0, DECK_Z, GUTTER_X, GUTTER_Y, KICK_Z, LANE_HW, LANE_LEN,
  PIN_H, PIN_PROFILE, PIN_RMAX, PIT_Y, PIT_Z, SPOTS, WALL_X, type Vec3,
} from './world'

export const G = 9.81
export const SIM_DT = 1 / 480 // 模擬的時間步長
export const REC_EVERY = 2 // 每幾步記錄一次給畫面用
export const REC_DT = SIM_DT * REC_EVERY
export const BALL_M = 7.0 // 球的質量（公斤）
export const BALL_K = 0.4 // 球的轉動慣量 = BALL_K * 質量 * 半徑²
export const OIL_LEN = 11.5 // 球道中間上油的長度：油上會打滑，過了油才咬住球道
export const OIL_TAPER = 3.0 // 外側的油比中間短多少（公尺）：一般球館的油是中間多、兩側少
export const OIL_IN = 0.27 // 離中線這麼近以內（大約第 10～30 片板）是整條油
export const OIL_OUT = 0.43 // 離中線超過這裡（第 1～4、36～39 片板）油短了 OIL_TAPER；中間照比例
export const MU_OIL = 0.04 // 球和球道的摩擦係數：有油
export const MU_DRY = 0.2 // 沒油
export const ROLL_DECEL = 0.08 // 純滾動時的阻力（m/s²）

// ── 球瓶 ─────────────────────────────────────────────────────────
export const PIN_M = 1.58 // 球瓶的質量（公斤，正式規格 1.53～1.64）
export const PIN_CM = 0.147 // 重心離瓶底多高（規格 14.3～15.1 cm）
export const PIN_IT = 0.0307 - PIN_CM * PIN_CM // 繞重心翻滾的轉動慣量 / 質量（照外形、均勻密度算的）
export const PIN_IA = 0.0012 // 繞瓶身的軸打轉的轉動慣量 / 質量
export const PIN_BASE_R = PIN_PROFILE[0][1] // 瓶底半徑
export const PIN_REACH = PIN_H - PIN_CM // 從重心到瓶身最遠的地方（瓶頭頂端）

/** 球瓶區的物理參數。`pnpm carry pins E_PIN=0.5` 這樣可以不改程式直接試別的值。 */
export const DECK = {
  E_BALL: 0.65, // 碰撞的彈性：球撞瓶
  E_PIN: 0.65, // 瓶撞瓶
  E_FLOOR: 0.3, // 瓶摔到地板
  E_WALL: 0.6, // 瓶撞到兩側的擋板
  E_BACK: 0.35, // 瓶撞到球坑後面的緩衝墊（吊著的軟墊，會吸收一大半的力道；照 USBC 的反彈測試調到 1～2%，上限是 4%，見 carry.ts 的 pit()）
  MU_BALL: 0.1, // 摩擦係數：球和瓶
  MU_PIN: 0.2, // 瓶和瓶
  MU_FLOOR: 0.25, // 瓶在地板上滑
  MU_WALL: 0.2, // 瓶擦過擋板
  MU_BACK: 0.3, // 瓶擦過緩衝墊
  ROLL_DAMP: 3.0, // 瓶子貼著地板滾、打轉，每秒慢下來的比例（地板不是完美的平面）
  // 每一球的小小變數：真實的球道上，置瓶機每次擺的位置差個幾毫米、每支瓶重量差一點、瓶身也不是完美的旋轉體，
  // 所以同樣一球打進口袋，有時全倒、有時留下一支。（出手的誤差在 balls.ts。）
  PIN_SPOT: 0.004, // 置瓶機擺瓶的位置誤差（公尺，標準差）
  PIN_MASS_VAR: 0.03, // 每支瓶的重量差異（比例，標準差）
  BALL_JITTER: 1.0, // 球撞瓶時接觸方向的誤差（度，標準差）：1° 大約等於擊中位置差 0.12 吋；太大會把 USBC 曲線上陡的地方抹平（見 carry.ts 的 pins()）
  PIN_JITTER: 6.0, // 瓶撞瓶時接觸方向的誤差（度，標準差）
  E_JITTER: 0.12, // 每次碰撞的彈性在 ±這個比例內變化
}
export const OIL_JITTER = 0.3 // 每一球的油長度差多少（公尺，標準差）：油越短，球越早開始勾

// 碰撞計算的細節（跟真實無關，是讓數值穩定的設定）
const ITER = 8 // 每一步把所有接觸點來回解幾次
const MARGIN = 0.002 // 還差這麼一點（公尺）就先當成接觸；照接近的速度這一步就會碰到的也算（見 near()），快的東西才不會一步就陷進去好幾毫米
const SLOP = 0.0005 // 陷進去這麼一點以內不推開，免得站著的瓶一直抖
const PUSH = 0.4 // 陷進去的部分每一步推開幾成
const REST_V = 0.3 // 撞上來的速度低於這個（m/s）就不彈，當成貼著
const SLEEP_V = 0.03 // 速度（m/s）、
const SLEEP_W = 0.4 // 角速度（rad/s）都低於這些、
const SLEEP_T = 0.2 // 持續這麼久（秒），就當成停下來了，不再計算
const DOWN_TILT = 0.35 // 最後歪超過這個角度（弧度，20°）就算倒：瓶底撐不住，一定是靠在別的東西上
const FALL_TILT = 1.0 // 歪超過這個角度（弧度）就記下「倒下的時間」
const PIT_OUT = 0.02 // 掉進球坑的瓶，最高的地方比球瓶區的地板低這麼多（公尺），而且爬不上來，就拿掉（見 outOfPlay()）

export const INF = Infinity

export type Quat = [number, number, number, number]
/** (瓶底中心, 瓶身方向)；不在場上是 null */
export type Pose = [Vec3, Vec3] | null
/** 記錄裡的一格球：(x, y, z, 四元數) */
export type BallRec = [number, number, number, Quat]
/** 旋轉矩陣攤平成 9 個數 */
export type Mat3 = readonly number[]

/** 平均 0、標準差 sigma 的小誤差（超過 2.5 倍標準差的極端值截掉，免得偶爾出現離譜的結果）。 */
export function jitter(rng: Rng, sigma: number): number {
  return sigma > 0 ? Math.max(-2.5 * sigma, Math.min(2.5 * sigma, rng.gauss(0.0, sigma))) : 0.0
}

/** 這一球的油長度：平均是 OIL_LEN，每一球略有不同。 */
export function laneOil(rng: Rng, oil: number | null = null): number {
  return (oil === null ? OIL_LEN : oil) + jitter(rng, OIL_JITTER)
}

/** 四元數 → 旋轉矩陣（球本身的座標 → 世界座標），攤平成 9 個數。 */
export function quatToMat(q: Quat): Mat3 {
  const [w, x, y, z] = q
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ]
}

// ── 球 ───────────────────────────────────────────────────────────
// 球跟球道接觸的那一點如果在打滑，摩擦力會讓球減速、同時讓它轉得更「順」。
// 出手時球帶著側旋（轉軸往前歪），打滑的方向偏向一邊，摩擦力就把球往另一邊推 —— 這就是勾球。
// 前段有油、摩擦很小，球幾乎直直滑；過了油摩擦變大，球才咬住球道轉彎；
// 等到不再打滑（純滾動）之後，球就照當時的方向直直滾。
// 一般球館的油是中間多、兩側少：從外側勾回來的球比較早咬住球道，所以有一點容錯（球路偏外一點也勾得回來）。
// taper 傳 0 就是 Python 版的整條一樣長（測試用 0 跟 Python 版比球路）。
export function muAt(x: number, z: number, oil: number, taper = OIL_TAPER): number {
  const edge = Math.min(1.0, Math.max(0.0, (Math.abs(x) - OIL_IN) / (OIL_OUT - OIL_IN)))
  const len = oil - taper * edge
  if (z < len) return MU_OIL
  return MU_OIL + (MU_DRY - MU_OIL) * Math.min(1.0, (z - len) / 1.5)
}

export class Ball {
  x: number
  y: number
  z: number
  vx: number
  vy = 0.0
  vz: number
  wx: number // 轉動的角速度（世界座標）
  wy: number
  wz: number
  q: Quat = [1.0, 0.0, 0.0, 0.0] // 球的方向（四元數）
  gutter = 0 // 掉進哪一邊的溝槽（-1 左、1 右）
  gutterZ: number | null = null // 在哪裡掉進溝槽

  constructor(x: number, y: number, z: number, vx: number, vz: number, wx: number, wy: number, wz: number) {
    this.x = x
    this.y = y
    this.z = z
    this.vx = vx
    this.vz = vz
    this.wx = wx
    this.wy = wy
    this.wz = wz
  }

  clone(): Ball {
    const b = new Ball(this.x, this.y, this.z, this.vx, this.vz, this.wx, this.wy, this.wz)
    b.vy = this.vy
    b.q = this.q
    b.gutter = this.gutter
    b.gutterZ = this.gutterZ
    return b
  }

  /** 球現在底下的地板高度（掉進溝槽、球坑時比較低）。 */
  floor(): number {
    return this.z > PIT_Z ? PIT_Y : this.gutter ? GUTTER_Y : 0.0
  }

  step(dt: number, oil: number, spin = true, taper = OIL_TAPER): void {
    const inPit = this.z > PIT_Z
    if (!this.gutter && !inPit && Math.abs(this.x) > LANE_HW) {
      // 球心超過球道邊緣：掉溝
      this.gutter = this.x > 0 ? 1 : -1
      this.gutterZ = this.z
      this.vx = 0.0
    }
    const floor = this.floor() + BALL_R
    if (this.y > floor + 1e-6 || this.vy > 0) {
      // 離地（剛出手、掉進溝槽、掉進球坑、撞到躺著的瓶彈起來）
      this.vy -= G * dt
      this.y += this.vy * dt
      if (this.y < floor) {
        this.y = floor
        this.vy = this.vy < -0.4 ? -this.vy * 0.3 : 0.0 // 落地彈一下
        if (inPit) {
          this.vx *= 0.5
          this.vz *= 0.5
        }
      }
    } else if (inPit) {
      const f = Math.max(0.0, 1 - 2 * dt)
      this.vx *= f
      this.vz *= f
    } else if (this.gutter) {
      // 溝槽裡：被夾著直直滾到底
      this.vx = 0.0
      this.vz = Math.max(0.0, this.vz - ROLL_DECEL * dt)
      this.wx = this.vz / BALL_R
      this.wz = 0.0
    } else {
      const sx = this.vx + BALL_R * this.wz // 接觸點打滑的速度
      const sz = this.vz - BALL_R * this.wx
      const slip = Math.hypot(sx, sz)
      if (slip > 0.02) {
        const mu = muAt(this.x, this.z, oil, taper)
        const ax = (-mu * G * sx) / slip
        const az = (-mu * G * sz) / slip
        this.vx += ax * dt
        this.vz += az * dt
        this.wx -= (az / (BALL_K * BALL_R)) * dt
        this.wz += (ax / (BALL_K * BALL_R)) * dt
      } else {
        // 純滾動：轉速跟著球速
        const sp = Math.hypot(this.vx, this.vz)
        if (sp > 0) {
          const f = Math.max(0.0, sp - ROLL_DECEL * dt) / sp
          this.vx *= f
          this.vz *= f
        }
        this.wx = this.vz / BALL_R
        this.wz = -this.vx / BALL_R
      }
    }
    if (this.gutter && !inPit) {
      this.x += (this.gutter * GUTTER_X - this.x) * Math.min(1.0, 12 * dt) // 滑到溝槽中間
    }
    this.wy *= 1 - 0.3 * dt
    this.x += this.vx * dt
    this.z += this.vz * dt
    const lim = WALL_X - BALL_R
    if (this.z > KICK_Z && Math.abs(this.x) > lim) {
      // 撞到兩側擋板
      this.x = copysign(lim, this.x)
      this.vx *= -0.4
    }
    if (this.z > BACK_Z - BALL_R) {
      // 撞到後面的布幕
      this.z = BACK_Z - BALL_R
      this.vz = -0.1 * this.vz
    }
    if (spin) {
      // 照角速度轉動球的方向
      const [w, x, y, z] = this.q
      const ox = (this.wx * dt) / 2
      const oy = (this.wy * dt) / 2
      const oz = (this.wz * dt) / 2
      const w2 = w - ox * x - oy * y - oz * z
      const x2 = x + ox * w + oy * z - oz * y
      const y2 = y - ox * z + oy * w + oz * x
      const z2 = z + ox * y - oy * x + oz * w
      const n = Math.sqrt(w2 * w2 + x2 * x2 + y2 * y2 + z2 * z2)
      this.q = [w2 / n, x2 / n, y2 / n, z2 / n]
    }
  }
}

/** 一次出手：球速、轉速、轉軸。同一個 Throw 從不同的位置、角度丟出去，就是不同的 Ball。 */
export class Throw {
  constructor(
    public speed: number, // 球速（m/s）
    public rev: number, // 轉速（rad/s）
    public axis: number, // 側旋角度（弧度）：轉軸往前歪多少，正的往左勾、負的往右勾
    public tilt: number, // 轉軸傾斜（弧度）：越接近 90° 越像陀螺（飛碟球）
    public loft: number, // 出手時離地多高（公尺）
    public dx = 0.0, // 出手位置的誤差（公尺）：瞄的是 x0，實際從 x0 + dx 出手
    public dangle = 0.0, // 出手方向的誤差（弧度）
  ) {}

  /** 從 x0 往 angle（弧度，正的往右）丟出去（再加上這一次出手的誤差）。 */
  ball(x0: number, angle: number): Ball {
    x0 += this.dx
    angle += this.dangle
    const ca = Math.cos(angle)
    const sa = Math.sin(angle)
    const rh = this.rev * Math.cos(this.tilt)
    const roll = rh * Math.cos(this.axis)
    const side = rh * Math.sin(this.axis)
    // 往前滾的那一圈，轉軸指向右手邊 (cos, 0, -sin)；側旋的轉軸指向前進的方向 (sin, 0, cos)
    return new Ball(x0, BALL_R + this.loft, BALL_Z0, this.speed * sa, this.speed * ca,
      roll * ca + side * sa, this.rev * Math.sin(this.tilt), -roll * sa + side * ca)
  }
}

// ── 剛體 ─────────────────────────────────────────────────────────
/**
 * 碰撞計算用的共同介面（球和球瓶都是）：質量、轉動慣量的倒數，重心的位置、速度、角速度。
 * 轉動慣量對瓶身的軸對稱：繞軸 (ax, ay, az) 是 1/iIa，其他方向是 1/iIt（球兩個一樣）。
 */
interface Dyn {
  im: number
  iIt: number
  iIa: number
  ax: number
  ay: number
  az: number
  cx: number
  cy: number
  cz: number
  vx: number
  vy: number
  vz: number
  wx: number
  wy: number
  wz: number
  sx: number // 這一步要推開的位移（解完所有接觸點才真的移過去）
  sy: number
  sz: number
}

/** 球在碰撞計算裡的替身：每一步從 Ball 抄過來，算完再把速度、轉速、推開的位移抄回去。 */
class BallDyn implements Dyn {
  im = 1 / BALL_M
  iIt = 1 / (BALL_K * BALL_M * BALL_R * BALL_R)
  iIa = this.iIt
  ax = 0.0
  ay = 1.0
  az = 0.0
  cx = 0.0
  cy = 0.0
  cz = 0.0
  vx = 0.0
  vy = 0.0
  vz = 0.0
  wx = 0.0
  wy = 0.0
  wz = 0.0
  sx = 0.0
  sy = 0.0
  sz = 0.0

  load(b: Ball): void {
    this.cx = b.x
    this.cy = b.y
    this.cz = b.z
    this.vx = b.vx
    this.vy = b.vy
    this.vz = b.vz
    this.wx = b.wx
    this.wy = b.wy
    this.wz = b.wz
    this.sx = this.sy = this.sz = 0.0
  }

  save(b: Ball): void {
    b.x += this.sx
    b.y += this.sy
    b.z += this.sz
    b.vx = this.vx
    b.vy = this.vy
    b.vz = this.vz
    b.wx = this.wx
    b.wy = this.wy
    b.wz = this.wz
  }
}

// ── 球瓶的外形 ───────────────────────────────────────────────────
// 球瓶是旋轉體：某一點離瓶子表面多遠，只要在「包含瓶身軸的平面」（剖面）上算點到外形折線的距離就是準的。
// 剖面從瓶底中心沿著瓶底走到邊緣，再沿著 PIN_PROFILE 走到瓶頭頂端。(沿著瓶身的高度, 離軸多遠)
const MER: readonly [number, number][] = [[0.0, 0.0], ...PIN_PROFILE]
const MER_Z = MER.map(([z]) => z)
const MER_R = MER.map(([, r]) => r)
const MER_DZ = MER.slice(1).map(([z], k) => z - MER_Z[k])
const MER_DR = MER.slice(1).map(([, r], k) => r - MER_R[k])
const MER_IL2 = MER_DZ.map((dz, k) => 1 / (dz * dz + MER_DR[k] * MER_DR[k]))
const NRM = [0.0, 0.0] // surfDist() 算出來的表面法線：沿著軸、往外

/** 瓶身在高度 h 的半徑（照 PIN_PROFILE 線性內插）。 */
export function pinRadius(h: number): number {
  if (h <= 0 || h >= PIN_H) return 0.0
  for (let k = 1; k < PIN_PROFILE.length; k++) {
    const [h1, r1] = PIN_PROFILE[k]
    if (h <= h1) {
      const [h0, r0] = PIN_PROFILE[k - 1]
      return r0 + ((r1 - r0) * (h - h0)) / (h1 - h0)
    }
  }
  return 0.0
}

// surfDist() 不用每一段都算：從 z 所在的那一段往上、往下找，那一段的高度範圍離 z 已經比目前最近的還遠就停
// （MER_Z 只會越來越大，再過去的只會更遠）。SEG_OF 查表找「z 所在的那一段」的大概位置。
const SEG_CELLS = 64
const SEG_OF: number[] = []
for (let c = 0; c < SEG_CELLS; c++) {
  let k = 0
  while (k + 1 < MER_DZ.length && MER_Z[k + 1] <= (c * PIN_H) / SEG_CELLS) k++
  SEG_OF.push(k)
}
const SKIP_EPS = 1e-9 // 判斷「一定比較遠、可以跳過」時多留的一點，免得捨入誤差把該算的跳過
let sdBest = 0.0 // nearSeg() 找到最近的：距離平方、那一點、第幾段
let sdZ = 0.0
let sdR = 0.0
let sdK = 0

/** 剖面上的一點到第 k 段的距離；比目前最近的還近就記下來（一樣近的取前面那段，跟從第 0 段依序找的結果一樣）。 */
function nearSeg(z: number, rho: number, k: number): void {
  const z0 = MER_Z[k]
  const r0 = MER_R[k]
  const dz = MER_DZ[k]
  const dr = MER_DR[k]
  let t = ((z - z0) * dz + (rho - r0) * dr) * MER_IL2[k]
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const qz = z0 + t * dz
  const qr = r0 + t * dr
  const d2 = (z - qz) * (z - qz) + (rho - qr) * (rho - qr)
  if (d2 < sdBest || (d2 === sdBest && k < sdK)) {
    sdBest = d2
    sdZ = qz
    sdR = qr
    sdK = k
  }
}

/**
 * 剖面上的一點 (沿著軸 z, 離軸 rho) 到瓶子表面的距離，在瓶子裡面是負的。
 * 表面往外的方向寫進 NRM：[沿著軸, 往外]。
 */
function surfDist(z: number, rho: number): number {
  const last = MER_DZ.length - 1
  let k0 = SEG_OF[Math.max(0, Math.min(SEG_CELLS - 1, Math.trunc((z * SEG_CELLS) / PIN_H)))]
  while (k0 < last && MER_Z[k0 + 1] <= z) k0++
  sdBest = Infinity
  sdK = 0
  nearSeg(z, rho, k0)
  for (let k = k0 + 1; k <= last; k++) {
    const gap = MER_Z[k] - z - SKIP_EPS
    if (gap > 0 && gap * gap > sdBest) break
    nearSeg(z, rho, k)
  }
  for (let k = k0 - 1; k >= 0; k--) {
    const gap = z - MER_Z[k + 1] - SKIP_EPS
    if (gap > 0 && gap * gap > sdBest) break
    nearSeg(z, rho, k)
  }
  const best = sdBest
  const bz = sdZ
  const br = sdR
  const bk = sdK
  const d = Math.sqrt(best)
  if (d < 1e-9) {
    // 剛好在表面上：用那一段折線往外的方向
    const il = Math.sqrt(MER_IL2[bk])
    NRM[0] = -MER_DR[bk] * il
    NRM[1] = MER_DZ[bk] * il
    return 0.0
  }
  // 在不在瓶子裡面：跟 pinRadius(z) 一樣的算式，只是那一段已經找到了（剛好在兩段交界時，pinRadius() 取下面那段）
  const kr = z === MER_Z[k0] && k0 > 1 ? k0 - 1 : k0
  if (z > 0 && z < PIN_H && rho < MER_R[kr] + (MER_DR[kr] * (z - MER_Z[kr])) / MER_DZ[kr]) {
    NRM[0] = (bz - z) / d
    NRM[1] = (br - rho) / d
    return -d
  }
  NRM[0] = (z - bz) / d
  NRM[1] = (rho - br) / d
  return d
}

// 瓶撞瓶時，把一支瓶看成沿著瓶身排成一串的球（每 1.5 cm 一顆，半徑照外形），去碰另一支瓶真正的表面；兩邊各算一次取比較深的。
const SAMP_H: number[] = []
const SAMP_R: number[] = []
for (let h = 0.045; h < 0.37; h += 0.015) {
  SAMP_H.push(h)
  SAMP_R.push(pinRadius(h))
}
const SAMP_STEP = Math.max(...SAMP_H.slice(1).map((h, j) => h - SAMP_H[j])) // 相鄰兩顆的球心最多差多遠
const SAMP_RMAX = Math.max(...SAMP_R)
// 瓶底那一圈固定的支撐點（跟著瓶子轉）；站直時靠這幾點撐住，歪了以後由「最低的那一點」接手
const RIM_N = 4
const RIM_COS = Array.from({ length: RIM_N }, (_, k) => Math.cos(((k + 0.5) * 2 * Math.PI) / RIM_N))
const RIM_SIN = Array.from({ length: RIM_N }, (_, k) => Math.sin(((k + 0.5) * 2 * Math.PI) / RIM_N))

// ── 球瓶 ─────────────────────────────────────────────────────────
// 每支瓶是一個 3D 剛體：重心的位置和速度、瓶身的方向（四元數）、角速度（世界座標）。
// 站著、晃、倒、飛、躺著打轉都是同一套運動方程式，不再分狀態：
//   - 地板頂住瓶底那一圈、瓶身每一圈最低的那一點，有摩擦、有一點彈性；溝槽、球坑的邊緣是台階（見 floorDepth()、pinEdge()）
//   - 被推著滑的時候，摩擦力在瓶底、重心在上面，瓶子會往前絆倒；所以飛起來的瓶用瓶底落地時，還在滑就站不住
//   - 瓶撞瓶、球撞瓶都照真實外形算接觸點和方向（瓶頸只有 4.6 cm 粗，飛過去不一定碰得到）
// 停下來一陣子就「睡著」不再計算，被碰到再叫醒；一開始擺好的瓶都是睡著的。
export class PinBody implements Dyn {
  mass: number
  im: number
  iIt: number
  iIa: number
  cx: number // 重心
  cy: number
  cz: number
  vx = 0.0
  vy = 0.0
  vz = 0.0
  wx = 0.0 // 角速度（世界座標）
  wy = 0.0
  wz = 0.0
  qw = 1.0 // 瓶子的方向（四元數；瓶子本身的 y 軸是瓶身，從瓶底往瓶頭）
  qx = 0.0
  qy = 0.0
  qz = 0.0
  ax = 0.0 // 瓶身方向（從瓶底往瓶頭）
  ay = 1.0
  az = 0.0
  ex = 1.0 // 瓶底平面上的兩個方向（跟著瓶子轉）
  ey = 0.0
  ez = 0.0
  fx = 0.0
  fy = 0.0
  fz = 1.0
  sx = 0.0
  sy = 0.0
  sz = 0.0
  moving = false // 醒著（還在動）
  gone = false // 不在場上（掉進球坑、本來就沒擺）
  downAt: number | null = null // 什麼時候倒下
  still = 0.0 // 已經慢到幾乎不動多久了
  touching = false // 這一步有沒有貼著地板

  constructor(x: number, z: number, rng: Rng, standing = true) {
    this.mass = PIN_M * (1 + jitter(rng, DECK.PIN_MASS_VAR)) // 每支瓶的重量差一點
    this.im = 1 / this.mass
    this.iIt = 1 / (this.mass * PIN_IT)
    this.iIa = 1 / (this.mass * PIN_IA)
    if (standing) {
      // 置瓶機擺的位置差個幾毫米
      x += jitter(rng, DECK.PIN_SPOT)
      z += jitter(rng, DECK.PIN_SPOT)
    } else {
      this.gone = true
    }
    this.cx = x
    this.cy = PIN_CM
    this.cz = z
  }

  /** 照四元數重新算瓶身方向和瓶底的兩個方向。 */
  private orient(): void {
    const { qw: w, qx: x, qy: y, qz: z } = this
    this.ax = 2 * (x * y - w * z)
    this.ay = 1 - 2 * (x * x + z * z)
    this.az = 2 * (y * z + w * x)
    this.ex = 1 - 2 * (y * y + z * z)
    this.ey = 2 * (x * y + w * z)
    this.ez = 2 * (x * z - w * y)
    this.fx = 2 * (x * z + w * y)
    this.fy = 2 * (y * z - w * x)
    this.fz = 1 - 2 * (x * x + y * y)
  }

  /** 把瓶身轉到 (ax, ay, az) 這個方向（單位向量；重心不動）。 */
  setAxis(ax: number, ay: number, az: number): void {
    // 從正立 (0, 1, 0) 轉到 a 的最短旋轉；倒立時繞 x 軸轉半圈
    const w = 1 + ay
    const n = Math.sqrt(w * w + az * az + ax * ax)
    if (n < 1e-9) {
      this.qw = this.qy = this.qz = 0.0
      this.qx = 1.0
    } else {
      this.qw = w / n
      this.qx = az / n
      this.qy = 0.0
      this.qz = -ax / n
    }
    this.orient()
  }

  /** (瓶底中心, 瓶身方向)；不在場上回傳 null。 */
  pose(): Pose {
    if (this.gone) return null
    const { ax, ay, az } = this
    return [[this.cx - ax * PIN_CM, this.cy - ay * PIN_CM, this.cz - az * PIN_CM], [ax, ay, az]]
  }

  private fall(t: number): void {
    if (this.downAt === null) this.downAt = t
  }

  /** 叫醒（被碰到了）。已經醒著的不用重新計時，不然靠在一起的瓶會互相吵醒、永遠停不下來。 */
  wake(): void {
    if (!this.gone && !this.moving) {
      this.moving = true
      this.still = 0.0
    }
  }

  /** 還動得夠快（不是快要停下來的樣子）。 */
  fast(): boolean {
    return this.vx * this.vx + this.vy * this.vy + this.vz * this.vz > SLEEP_V * SLEEP_V
      || this.wx * this.wx + this.wy * this.wy + this.wz * this.wz > SLEEP_W * SLEEP_W
  }

  /** 照這一步解出來的速度往前走一步。 */
  step(dt: number, t: number): void {
    if (this.gone || !this.moving) return
    this.cx += this.sx + this.vx * dt
    this.cy += this.sy + this.vy * dt
    this.cz += this.sz + this.vz * dt
    this.sx = this.sy = this.sz = 0.0
    // 轉動：角動量不變（瓶子繞自己的軸和橫向的轉動慣量差很多，翻滾時瓶身方向一變，角速度也跟著變）
    const aw = this.ax * this.wx + this.ay * this.wy + this.az * this.wz
    const k = (PIN_IA - PIN_IT) * aw
    const Lx = PIN_IT * this.wx + k * this.ax
    const Ly = PIN_IT * this.wy + k * this.ay
    const Lz = PIN_IT * this.wz + k * this.az
    const { qw: w, qx: x, qy: y, qz: z } = this
    const ox = (this.wx * dt) / 2
    const oy = (this.wy * dt) / 2
    const oz = (this.wz * dt) / 2
    const w2 = w - ox * x - oy * y - oz * z
    const x2 = x + ox * w + oy * z - oz * y
    const y2 = y - ox * z + oy * w + oz * x
    const z2 = z + ox * y - oy * x + oz * w
    const n = Math.sqrt(w2 * w2 + x2 * x2 + y2 * y2 + z2 * z2)
    this.qw = w2 / n
    this.qx = x2 / n
    this.qy = y2 / n
    this.qz = z2 / n
    this.orient()
    const k2 = (1 / PIN_IA - 1 / PIN_IT) * (this.ax * Lx + this.ay * Ly + this.az * Lz)
    this.wx = Lx / PIN_IT + k2 * this.ax
    this.wy = Ly / PIN_IT + k2 * this.ay
    this.wz = Lz / PIN_IT + k2 * this.az
    if (this.touching) {
      const f = Math.max(0.0, 1 - DECK.ROLL_DAMP * dt)
      this.wx *= f
      this.wy *= f
      this.wz *= f
    }
    if (this.cz > PIT_Z && this.outOfPlay()) {
      // 掉進球坑，回不來了（真的球坑底下是輸送帶，會把瓶往後送進置瓶機）
      this.gone = true
      this.moving = false
      this.fall(t)
      return
    }
    if (this.ay < Math.cos(FALL_TILT)) this.fall(t)
    // 夠慢一陣子就睡著
    const v2 = this.vx * this.vx + this.vy * this.vy + this.vz * this.vz
    const w2s = this.wx * this.wx + this.wy * this.wy + this.wz * this.wz
    this.still = this.touching && v2 < SLEEP_V * SLEEP_V && w2s < SLEEP_W * SLEEP_W ? this.still + dt : 0.0
    if (this.still > SLEEP_T) {
      this.moving = false
      this.vx = this.vy = this.vz = this.wx = this.wy = this.wz = 0.0
      if (this.cz > PIT_Z) {
        // 停在球坑裡（站著、靠著台階）：一樣送走
        this.gone = true
        this.fall(t)
      }
    }
  }

  /**
   * 在球坑裡、整支都比球瓶區的地板低，往上的速度也不夠爬上來：不可能再碰到球瓶區上的東西了。
   * 還在坑的上方飛、撞到緩衝墊彈回來的，都還要繼續算（真的球坑偶爾會把瓶彈回球瓶區，見 carry.ts 的 pit()）。
   */
  private outOfPlay(): boolean {
    const ay = this.ay
    const by = this.cy - ay * PIN_CM
    const s = Math.sqrt(Math.max(0.0, 1 - ay * ay)) // 瓶身每一圈最高的那一點，比圈的中心高 r * s
    let top = -INF
    for (let i = 0; i < MER.length; i++) top = Math.max(top, by + ay * MER_Z[i] + MER_R[i] * s)
    const below = -PIT_OUT - top
    if (below < 0) return false
    return this.vy <= 0 || this.vy * this.vy < 2 * G * below
  }

  /** 瓶身最靠近球道的那一點的 z（量測用：瓶有沒有從球坑回到球瓶區上面，見 carry.ts 的 pit()）；只讀，不影響物理 */
  nearZ(): number {
    const az = this.az
    const bz = this.cz - az * PIN_CM
    const s = Math.sqrt(Math.max(0.0, 1 - az * az)) // 瓶身每一圈最靠近球道的那一點，比圈的中心近 r * s
    let near = INF
    for (let i = 0; i < MER.length; i++) near = Math.min(near, bz + az * MER_Z[i] - MER_R[i] * s)
    return near
  }

  /** 最後算不算倒了：掉進球坑、歪著靠在別的東西上、被推出球瓶區（站在溝槽裡也算倒）。 */
  isDown(): boolean {
    if (this.gone) return true
    const bx = this.cx - this.ax * PIN_CM
    return this.ay < Math.cos(DOWN_TILT) || Math.abs(bx) > LANE_HW
  }
}

// ── 接觸點 ───────────────────────────────────────────────────────
// 每一步重新找出所有接觸點（球撞瓶、瓶撞瓶、瓶和地板、擋板），再一起解出衝量（sequential impulses）：
// 每個接觸點不能互相穿過去，撞上來夠快的照彈性彈開，切線方向有摩擦（不超過正向力的 mu 倍）。
class Contact {
  a!: Dyn // 被往 +n 推的那個
  b: Dyn | null = null // 另一個（null 是地板、擋板這些不會動的東西）
  px = 0.0 // 接觸點
  py = 0.0
  pz = 0.0
  nx = 0.0 // 方向：從 b 指向 a
  ny = 0.0
  nz = 0.0
  depth = 0.0 // 陷進去多深（負的是還差多少才碰到）
  ox = 0.0 // a 的重心在這個接觸點要當成移了多少（球撞瓶提早算進去時，球心往前推到真的碰到的地方，見 ballPin()）
  oy = 0.0
  oz = 0.0
  e = 0.0
  mu = 0.0
  jit = 0.0 // 撞擊時接觸方向的誤差（弧度，標準差）
  rax = 0.0
  ray = 0.0
  raz = 0.0
  rbx = 0.0
  rby = 0.0
  rbz = 0.0
  t1x = 0.0
  t1y = 0.0
  t1z = 0.0
  t2x = 0.0
  t2y = 0.0
  t2z = 0.0
  kn = 0.0 // 各方向「感覺起來」的質量
  kt1 = 0.0
  kt2 = 0.0
  target = 0.0 // 解完之後兩邊分開的速度至少要多少
  jn = 0.0 // 累積的衝量
  jt1 = 0.0
  jt2 = 0.0
  impact = false // 這一步是撞上來的（不是本來就貼著）：聲音用
}

class Contacts {
  list: Contact[] = []
  n = 0

  add(a: Dyn, b: Dyn | null, px: number, py: number, pz: number, nx: number, ny: number, nz: number,
    depth: number, e: number, mu: number, jit: number, ox = 0.0, oy = 0.0, oz = 0.0): void {
    if (this.n === this.list.length) this.list.push(new Contact())
    const c = this.list[this.n++]
    c.a = a
    c.b = b
    c.px = px
    c.py = py
    c.pz = pz
    c.ox = ox
    c.oy = oy
    c.oz = oz
    c.nx = nx
    c.ny = ny
    c.nz = nz
    c.depth = depth
    c.e = e
    c.mu = mu
    c.jit = jit
  }
}

/** 在 (rx, ry, rz) 這一點沿著 n 推，物體「感覺起來」的質量倒數。 */
function kAlong(b: Dyn, rx: number, ry: number, rz: number, nx: number, ny: number, nz: number): number {
  const ux = ry * nz - rz * ny
  const uy = rz * nx - rx * nz
  const uz = rx * ny - ry * nx
  const ua = b.ax * ux + b.ay * uy + b.az * uz
  return b.im + b.iIt * (ux * ux + uy * uy + uz * uz) + (b.iIa - b.iIt) * ua * ua
}

/** 在 (rx, ry, rz) 這一點加上衝量 s * (jx, jy, jz)。 */
function kick(b: Dyn, rx: number, ry: number, rz: number, jx: number, jy: number, jz: number, s: number): void {
  b.vx += s * jx * b.im
  b.vy += s * jy * b.im
  b.vz += s * jz * b.im
  const ux = ry * jz - rz * jy
  const uy = rz * jx - rx * jz
  const uz = rx * jy - ry * jx
  const d = (b.iIa - b.iIt) * (b.ax * ux + b.ay * uy + b.az * uz)
  b.wx += s * (b.iIt * ux + d * b.ax)
  b.wy += s * (b.iIt * uy + d * b.ay)
  b.wz += s * (b.iIt * uz + d * b.az)
}

const RV = [0.0, 0.0, 0.0]

/** 接觸點上 a 相對於 b 的速度，寫進 RV。 */
function relVel(c: Contact): void {
  const a = c.a
  RV[0] = a.vx + a.wy * c.raz - a.wz * c.ray
  RV[1] = a.vy + a.wz * c.rax - a.wx * c.raz
  RV[2] = a.vz + a.wx * c.ray - a.wy * c.rax
  const b = c.b
  if (b !== null) {
    RV[0] -= b.vx + b.wy * c.rbz - b.wz * c.rby
    RV[1] -= b.vy + b.wz * c.rbx - b.wx * c.rbz
    RV[2] -= b.vz + b.wx * c.rby - b.wy * c.rbx
  }
}

/** 解出所有接觸點的衝量，再把陷進去的推開一點。有給 rng 的話，撞擊的方向和彈性會有一點點變化。 */
function solve(cs: Contacts, rng: Rng | null): void {
  const rad = Math.PI / 180
  const list = cs.list
  const n = cs.n
  for (let i = 0; i < n; i++) {
    const c = list[i]
    const a = c.a
    const b = c.b
    c.rax = c.px - a.cx - c.ox
    c.ray = c.py - a.cy - c.oy
    c.raz = c.pz - a.cz - c.oz
    if (b !== null) {
      c.rbx = c.px - b.cx
      c.rby = c.py - b.cy
      c.rbz = c.pz - b.cz
    }
    relVel(c)
    let vn = RV[0] * c.nx + RV[1] * c.ny + RV[2] * c.nz
    let e = c.e
    const impact = vn < -REST_V && c.depth > vn * SIM_DT // 撞上來夠快、這一步就會碰到
    c.impact = impact
    if (impact && rng !== null && c.jit > 0) {
      e *= 1 + rng.uniform(-DECK.E_JITTER, DECK.E_JITTER)
      const ang = jitter(rng, c.jit * rad) // 繞垂直軸轉一點點
      const ca = Math.cos(ang)
      const sa = Math.sin(ang)
      const nx = c.nx * ca - c.nz * sa
      const nz = c.nx * sa + c.nz * ca
      c.nx = nx
      c.nz = nz
      vn = RV[0] * c.nx + RV[1] * c.ny + RV[2] * c.nz
    }
    // 切線方向：滑動的方向，沒在滑就隨便取一個跟 n 垂直的
    let tx = RV[0] - vn * c.nx
    let ty = RV[1] - vn * c.ny
    let tz = RV[2] - vn * c.nz
    let tl = Math.sqrt(tx * tx + ty * ty + tz * tz)
    if (tl < 1e-6) {
      if (Math.abs(c.nx) < 0.9) {
        tx = 0.0
        ty = c.nz
        tz = -c.ny
      } else {
        tx = -c.nz
        ty = 0.0
        tz = c.nx
      }
      tl = Math.sqrt(tx * tx + ty * ty + tz * tz)
    }
    c.t1x = tx / tl
    c.t1y = ty / tl
    c.t1z = tz / tl
    c.t2x = c.ny * c.t1z - c.nz * c.t1y
    c.t2y = c.nz * c.t1x - c.nx * c.t1z
    c.t2z = c.nx * c.t1y - c.ny * c.t1x
    let kn = kAlong(a, c.rax, c.ray, c.raz, c.nx, c.ny, c.nz)
    let k1 = kAlong(a, c.rax, c.ray, c.raz, c.t1x, c.t1y, c.t1z)
    let k2 = kAlong(a, c.rax, c.ray, c.raz, c.t2x, c.t2y, c.t2z)
    if (b !== null) {
      kn += kAlong(b, c.rbx, c.rby, c.rbz, c.nx, c.ny, c.nz)
      k1 += kAlong(b, c.rbx, c.rby, c.rbz, c.t1x, c.t1y, c.t1z)
      k2 += kAlong(b, c.rbx, c.rby, c.rbz, c.t2x, c.t2y, c.t2z)
    }
    c.kn = 1 / kn
    c.kt1 = 1 / k1
    c.kt2 = 1 / k2
    c.target = impact ? -e * vn : c.depth < 0 ? c.depth / SIM_DT : 0.0
    c.jn = c.jt1 = c.jt2 = 0.0
  }
  for (let it = 0; it < ITER; it++) {
    for (let i = 0; i < n; i++) {
      const c = list[i]
      const a = c.a
      const b = c.b
      relVel(c)
      const vn = RV[0] * c.nx + RV[1] * c.ny + RV[2] * c.nz
      const jn = Math.max(0.0, c.jn + (c.target - vn) * c.kn)
      const dj = jn - c.jn
      c.jn = jn
      if (dj !== 0) {
        kick(a, c.rax, c.ray, c.raz, c.nx * dj, c.ny * dj, c.nz * dj, 1)
        if (b !== null) kick(b, c.rbx, c.rby, c.rbz, c.nx * dj, c.ny * dj, c.nz * dj, -1)
      }
      if (c.mu > 0) {
        relVel(c)
        let j1 = c.jt1 - (RV[0] * c.t1x + RV[1] * c.t1y + RV[2] * c.t1z) * c.kt1
        let j2 = c.jt2 - (RV[0] * c.t2x + RV[1] * c.t2y + RV[2] * c.t2z) * c.kt2
        const lim = c.mu * c.jn
        const m = Math.sqrt(j1 * j1 + j2 * j2)
        if (m > lim) {
          j1 *= lim / m
          j2 *= lim / m
        }
        const d1 = j1 - c.jt1
        const d2 = j2 - c.jt2
        c.jt1 = j1
        c.jt2 = j2
        const jx = c.t1x * d1 + c.t2x * d2
        const jy = c.t1y * d1 + c.t2y * d2
        const jz = c.t1z * d1 + c.t2z * d2
        kick(a, c.rax, c.ray, c.raz, jx, jy, jz, 1)
        if (b !== null) kick(b, c.rbx, c.rby, c.rbz, jx, jy, jz, -1)
      }
    }
  }
  // 陷進去的推開一點（只移位置、不加速度，才不會越推越有力）；一個物體有好幾個接觸點時，前面推過的要扣掉
  for (let i = 0; i < n; i++) {
    const c = list[i]
    const a = c.a
    const b = c.b
    let depth = c.depth - (a.sx * c.nx + a.sy * c.ny + a.sz * c.nz)
    if (b !== null) depth += b.sx * c.nx + b.sy * c.ny + b.sz * c.nz
    if (depth <= SLOP) continue
    const wa = a.im
    const wb = b === null ? 0.0 : b.im
    const p = ((depth - SLOP) * PUSH) / (wa + wb)
    a.sx += c.nx * p * wa
    a.sy += c.ny * p * wa
    a.sz += c.nz * p * wa
    if (b !== null) {
      b.sx -= c.nx * p * wb
      b.sy -= c.ny * p * wb
      b.sz -= c.nz * p * wb
    }
  }
}

// ── 找接觸點 ─────────────────────────────────────────────────────
/** b 上 (px, py, pz) 這一點的速度，沿著 (nx, ny, nz) 的分量。 */
function velAlong(b: Dyn, px: number, py: number, pz: number, nx: number, ny: number, nz: number): number {
  const rx = px - b.cx
  const ry = py - b.cy
  const rz = pz - b.cz
  return (b.vx + b.wy * rz - b.wz * ry) * nx + (b.vy + b.wz * rx - b.wx * rz) * ny + (b.vz + b.wx * ry - b.wy * rx) * nz
}

/**
 * 要不要當成接觸：還差（depth 是負的）一點點，或照接近的速度 vn（負的是在接近）這一步就會碰到。
 * 提早算進去的接觸點，慢慢靠過來的只是不准它這一步穿過去（見 solve() 的 target）；撞上來的這一步就彈開（最多早一步）。
 */
function near(depth: number, vn: number): boolean {
  return depth > -MARGIN + Math.min(0.0, vn) * SIM_DT
}

/** 這一步瓶身上的點最多走多遠（重心移動加上轉動）：找接觸點前先粗略排除用。 */
function travel(p: PinBody): number {
  const v = Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz)
  const w = Math.sqrt(p.wx * p.wx + p.wy * p.wy + p.wz * p.wz)
  return (v + w * PIN_REACH) * SIM_DT
}

// 球心到瓶子表面（ballGeom() 算的）：距離（陷進去是負的）、方向（從瓶子指向球）、接觸點
const BG = { gap: 0.0, nx: 0.0, ny: 0.0, nz: 0.0, px: 0.0, py: 0.0, pz: 0.0 }

/** 球心在 (bx, by, bz) 時，球到瓶子表面的距離、方向、接觸點（剖面上算），寫進 BG。 */
function ballGeom(bx: number, by: number, bz: number, pin: PinBody): void {
  const { ax, ay, az } = pin
  const rx = bx - pin.cx + ax * PIN_CM // 球心相對於瓶底
  const ry = by - pin.cy + ay * PIN_CM
  const rz = bz - pin.cz + az * PIN_CM
  const h = rx * ax + ry * ay + rz * az
  let ux = rx - h * ax
  let uy = ry - h * ay
  let uz = rz - h * az
  const rho = Math.sqrt(ux * ux + uy * uy + uz * uz)
  if (rho > 1e-9) {
    ux /= rho
    uy /= rho
    uz /= rho
  } else {
    ux = pin.ex
    uy = pin.ey
    uz = pin.ez
  }
  const d = surfDist(h, rho)
  BG.gap = d - BALL_R
  const nx = NRM[0] * ax + NRM[1] * ux
  const ny = NRM[0] * ay + NRM[1] * uy
  const nz = NRM[0] * az + NRM[1] * uz
  const back = (d + BALL_R) / 2
  BG.nx = nx
  BG.ny = ny
  BG.nz = nz
  BG.px = bx - nx * back
  BG.py = by - ny * back
  BG.pz = bz - nz * back
}

/**
 * 球撞瓶：球心到瓶子表面的距離（剖面上算）。碰到了回傳 true。
 *
 * 球一步走 1～2 公分，照接近的速度「這一步就會碰到」的接觸點會提早一步算進去（見 near()）。
 * 撞上來的方向要用真的碰到的那一刻：照現在的速度把球往前推到碰到為止（最多推到這一步結束），在那裡算方向和接觸點。
 * 不推的話，用的是還差一兩公分時的方向，一律偏向球前進的方向；擦得越薄偏越多（瓶子幾乎橫著飛出去時差到 10°），
 * 被擦到的瓶總是往前飛得太多；同一排的 split 要讓瓶幾乎橫著飛，修這個之前一次都解不掉。
 */
function ballPin(bd: BallDyn, pin: PinBody, cs: Contacts): boolean {
  const dx = bd.cx - pin.cx
  const dy = bd.cy - pin.cy
  const dz = bd.cz - pin.cz
  const move = Math.sqrt(bd.vx * bd.vx + bd.vy * bd.vy + bd.vz * bd.vz) * SIM_DT + travel(pin)
  const reach = BALL_R + PIN_REACH + MARGIN + move
  if (dx * dx + dy * dy + dz * dz > reach * reach) return false
  ballGeom(bd.cx, bd.cy, bd.cz, pin)
  let gap = BG.gap
  if (gap > MARGIN + move) return false
  let vn = velAlong(bd, BG.px, BG.py, BG.pz, BG.nx, BG.ny, BG.nz) - velAlong(pin, BG.px, BG.py, BG.pz, BG.nx, BG.ny, BG.nz)
  if (!near(-gap, vn)) return false
  let depth = -gap
  let tau = 0.0
  if (gap > 0 && vn < -REST_V) {
    // 撞上來的：往前推到碰到為止（距離對時間是凸的，照現在的接近速度推不會推過頭）
    const ux = bd.vx - pin.vx
    const uy = bd.vy - pin.vy
    const uz = bd.vz - pin.vz
    for (let k = 0; k < 4 && gap > 1e-5 && vn < 0 && tau < SIM_DT; k++) {
      tau = Math.min(SIM_DT, tau + gap / -vn)
      ballGeom(bd.cx + ux * tau, bd.cy + uy * tau, bd.cz + uz * tau, pin)
      gap = BG.gap
      vn = ux * BG.nx + uy * BG.ny + uz * BG.nz // 球是圓的，轉動不影響法向的速度
    }
    // 換算成現在的「還差多少」：照這個方向的接近速度，這一步結束前碰得到才算撞上來；擦身而過（已經在分開）就是剩下的距離
    depth = Math.min(0.0, vn) * tau - gap
  }
  pin.wake()
  cs.add(bd, pin, BG.px, BG.py, BG.pz, BG.nx, BG.ny, BG.nz, depth,
    DECK.E_BALL, DECK.MU_BALL, DECK.BALL_JITTER, (bd.vx - pin.vx) * tau, (bd.vy - pin.vy) * tau, (bd.vz - pin.vz) * tau)
  return true
}

// 瓶撞瓶最深的接觸點（pinSamples 一邊找一邊更新）
const HIT = { gap: 0.0, a: null as PinBody | null, b: null as PinBody | null, px: 0.0, py: 0.0, pz: 0.0, nx: 0.0, ny: 0.0, nz: 0.0 }

/** 把 S 看成一串球，找它碰到 T 的表面最深的地方；比 HIT 裡的更深就換掉（a = S，b = T，n 從 T 指向 S）。 */
function pinSamples(S: PinBody, T: PinBody): void {
  const tbx = T.cx - T.ax * PIN_CM
  const tby = T.cy - T.ay * PIN_CM
  const tbz = T.cz - T.az * PIN_CM
  const sbx = S.cx - S.ax * PIN_CM
  const sby = S.cy - S.ay * PIN_CM
  const sbz = S.cz - S.az * PIN_CM
  const { ax, ay, az } = T
  for (let j = 0; j < SAMP_H.length; j++) {
    const r = SAMP_R[j]
    const rx = sbx + S.ax * SAMP_H[j] - tbx // 這顆球的球心，相對於 T 的瓶底
    const ry = sby + S.ay * SAMP_H[j] - tby
    const rz = sbz + S.az * SAMP_H[j] - tbz
    const h = rx * ax + ry * ay + rz * az
    const hc = h < 0 ? 0 : h > PIN_H ? PIN_H : h
    const qx = rx - hc * ax
    const qy = ry - hc * ay
    const qz = rz - hc * az
    const dist = Math.sqrt(qx * qx + qy * qy + qz * qz) // 球心到 T 的軸（線段）
    if (dist - PIN_RMAX - r >= HIT.gap) {
      // 離 T 的軸太遠，不可能碰到。後面的球心每顆最多近 SAMP_STEP，還差得遠的話，那幾顆也一定碰不到，直接跳過
      const m = Math.floor((dist - PIN_RMAX - SAMP_RMAX - HIT.gap - SKIP_EPS) / SAMP_STEP)
      if (m > 0) j += m
      continue
    }
    let ux = rx - h * ax
    let uy = ry - h * ay
    let uz = rz - h * az
    const rho = Math.sqrt(ux * ux + uy * uy + uz * uz)
    if (rho > 1e-9) {
      ux /= rho
      uy /= rho
      uz /= rho
    } else {
      ux = T.ex
      uy = T.ey
      uz = T.ez
    }
    const d = surfDist(h, rho)
    const gap = d - r
    if (gap >= HIT.gap) continue
    const nx = NRM[0] * ax + NRM[1] * ux
    const ny = NRM[0] * ay + NRM[1] * uy
    const nz = NRM[0] * az + NRM[1] * uz
    const back = (d + r) / 2
    HIT.gap = gap
    HIT.a = S
    HIT.b = T
    HIT.px = tbx + rx - nx * back
    HIT.py = tby + ry - ny * back
    HIT.pz = tbz + rz - nz * back
    HIT.nx = nx
    HIT.ny = ny
    HIT.nz = nz
  }
}

/** 瓶撞瓶。 */
function pinPin(A: PinBody, B: PinBody, cs: Contacts): void {
  const dx = A.cx - B.cx
  const dy = A.cy - B.cy
  const dz = A.cz - B.cz
  const move = travel(A) + travel(B)
  const reach = 2 * PIN_REACH + MARGIN + move
  if (dx * dx + dy * dy + dz * dz > reach * reach) return
  HIT.gap = MARGIN + move
  HIT.a = null
  pinSamples(B, A)
  pinSamples(A, B)
  const a = HIT.a as PinBody | null // pinSamples() 改過 HIT，TypeScript 看不出來
  if (a === null) return
  const b = HIT.b!
  const vn = velAlong(a, HIT.px, HIT.py, HIT.pz, HIT.nx, HIT.ny, HIT.nz) - velAlong(b, HIT.px, HIT.py, HIT.pz, HIT.nx, HIT.ny, HIT.nz)
  if (!near(-HIT.gap, vn)) return
  if (!a.moving || !b.moving) {
    // 一支睡著：另一支還在動才叫醒它；另一支也快停了，就把睡著的那支當成不會動的東西靠著
    // （不然靠在一起的兩支瓶會輪流把對方吵醒，永遠停不下來）
    const awake = a.moving ? a : b
    if (!awake.fast()) {
      const s = awake === a ? 1 : -1
      cs.add(awake, null, HIT.px, HIT.py, HIT.pz, s * HIT.nx, s * HIT.ny, s * HIT.nz, -HIT.gap, DECK.E_PIN, DECK.MU_PIN, 0.0)
      return
    }
    a.wake()
    b.wake()
  }
  cs.add(a, b, HIT.px, HIT.py, HIT.pz, HIT.nx, HIT.ny, HIT.nz, -HIT.gap, DECK.E_PIN, DECK.MU_PIN, DECK.PIN_JITTER)
}

/** 瓶和地板、兩側擋板。 */
function pinWorld(pin: PinBody, cs: Contacts): void {
  const { ax, ay, az } = pin
  const bx = pin.cx - ax * PIN_CM
  const by = pin.cy - ay * PIN_CM
  const bz = pin.cz - az * PIN_CM
  pin.touching = false
  const move = travel(pin)
  if (pin.cy - PIN_REACH < MARGIN + move) {
    // 地板：瓶底固定的幾個點，加上每一圈最低的那一點（圈和圈之間是直的錐面，最低點一定在某一圈上）
    for (let k = 0; k < RIM_N; k++) {
      const c = RIM_COS[k] * PIN_BASE_R
      const s = RIM_SIN[k] * PIN_BASE_R
      floorPoint(pin, bx + c * pin.ex + s * pin.fx, by + c * pin.ey + s * pin.fy, bz + c * pin.ez + s * pin.fz, cs)
    }
    ringDir(pin, 0.0, -1.0, 0.0)
    ringPoints(pin, cs, false, move)
    // 溝槽、球坑邊緣的台階：歪了、或已經掉到球道下面的瓶才要看（還站在球道上的瓶，碰到邊緣的只有瓶底那一圈，上面那些點就夠了）
    if (ay < EDGE_TILT || by < -MARGIN) {
      // 台階是直的：每一圈最靠近台階的那一點也要看（最先碰到台階的不一定是最低的點）
      if (pin.cz > PIT_Z - PIN_REACH - MARGIN - move) {
        ringDir(pin, 0.0, 0.0, -1.0)
        ringPoints(pin, cs, true, move)
      }
      if (Math.abs(pin.cx) > LANE_HW - PIN_REACH - MARGIN - move) {
        ringDir(pin, pin.cx > 0 ? -1.0 : 1.0, 0.0, 0.0)
        ringPoints(pin, cs, true, move)
      }
      for (const e of EDGES) pinEdge(pin, e, cs, move)
    }
  }
  // 球坑後面的緩衝墊：每一圈最靠後的那一點
  if (pin.cz + PIN_REACH > BACK_Z - MARGIN - move) {
    ringDir(pin, 0.0, 0.0, 1.0)
    for (let i = 1; i < MER.length; i++) {
      const h = MER_Z[i]
      const r = MER_R[i]
      const px = bx + ax * h + r * RD[0]
      const py = by + ay * h + r * RD[1]
      const pz = bz + az * h + r * RD[2]
      const depth = pz - BACK_Z
      if (near(depth, velAlong(pin, px, py, pz, 0.0, 0.0, -1.0))) cs.add(pin, null, px, py, pz, 0.0, 0.0, -1.0, depth, DECK.E_BACK, DECK.MU_BACK, 0.0)
    }
  }
  // 兩側擋板：每一圈最靠外的那一點
  for (let side = -1; side <= 1; side += 2) {
    if (side * pin.cx + PIN_REACH < WALL_X - MARGIN - move) continue
    ringDir(pin, side, 0.0, 0.0)
    for (let i = 1; i < MER.length; i++) {
      const h = MER_Z[i]
      const r = MER_R[i]
      const px = bx + ax * h + r * RD[0]
      const py = by + ay * h + r * RD[1]
      const pz = bz + az * h + r * RD[2]
      const depth = side * px - WALL_X
      if (near(depth, velAlong(pin, px, py, pz, -side, 0.0, 0.0))) cs.add(pin, null, px, py, pz, -side, 0.0, 0.0, depth, DECK.E_WALL, DECK.MU_WALL, 0.0)
    }
  }
}

const RD = [0.0, 0.0, 0.0] // ringDir() 算出來的方向

/** 瓶身每一圈上最往 (tx, ty, tz) 那邊的點，是從那一圈的中心往哪個方向（單位向量，寫進 RD）。 */
function ringDir(pin: PinBody, tx: number, ty: number, tz: number): void {
  const ta = tx * pin.ax + ty * pin.ay + tz * pin.az
  const s = Math.sqrt(Math.max(0.0, 1 - ta * ta))
  if (s > 1e-6) {
    RD[0] = (tx - ta * pin.ax) / s
    RD[1] = (ty - ta * pin.ay) / s
    RD[2] = (tz - ta * pin.az) / s
  } else {
    // 瓶身跟 t 平行：每一圈上的點一樣，隨便取一個
    RD[0] = pin.ex
    RD[1] = pin.ey
    RD[2] = pin.ez
  }
}

/**
 * 每一圈往 RD 方向的那一點跟地板的接觸。onlyLow：只看比球道低的點（台階用，球道上面的交給最低點）。
 * 地板最高就是球道那一面（y = 0），離它比 MARGIN + move 還高的點這一步碰不到，不用算（見 near()）。
 */
function ringPoints(pin: PinBody, cs: Contacts, onlyLow: boolean, move: number): void {
  const { ax, ay, az } = pin
  const bx = pin.cx - ax * PIN_CM
  const by = pin.cy - ay * PIN_CM
  const bz = pin.cz - az * PIN_CM
  const high = MARGIN + move + SKIP_EPS
  for (let i = 1; i < MER.length; i++) {
    const h = MER_Z[i]
    const r = MER_R[i]
    const py = by + ay * h + r * RD[1]
    if (onlyLow ? py > -MARGIN : py > high) continue
    floorPoint(pin, bx + ax * h + r * RD[0], py, bz + az * h + r * RD[2], cs)
  }
}

// 地板不是一整片平面：球道和球瓶區比兩側的溝槽高 5 cm、比後面的球坑高 30 cm，邊緣是台階。
// 一點陷進地板時，從最近的那一面推出去：平常是往上；掉進溝槽、球坑的瓶卡在台階邊上時，是往旁邊、往後推
// （不然瓶頭剛好伸進台階底下，會被一口氣往上頂飛出來）。
// 台階的邊緣是圓角：推的方向從「往上」慢慢轉成「往旁邊」，擺在邊上的瓶才不會一下往上、一下往旁邊被推，抖個不停。
const FN = [0.0, 1.0, 0.0] // floorDepth() 算出來往外推的方向
const EDGE_R = 0.01 // 台階邊緣圓角的半徑（公尺）

/** (x, y, z) 陷進地板多深（沒碰到是負的，就是離地板多遠）；往外推的方向寫進 FN。 */
export function floorDepth(x: number, y: number, z: number): number {
  FN[0] = 0.0
  FN[1] = 1.0
  FN[2] = 0.0
  if (z > PIT_Z) return PIT_Y - y // 球坑
  if (Math.abs(x) > LANE_HW) return step(GUTTER_Y - y, PIT_Z - z, 0.0, 1.0) // 溝槽，後面接球坑
  // 球道、球瓶區：兩側往下到溝槽、後面往下到球坑，看哪個邊緣近
  const side = LANE_HW - Math.abs(x)
  const back = PIT_Z - z
  return side < back ? step(-y, side, x > 0 ? 1.0 : -1.0, 0.0) : step(-y, back, 0.0, 1.0)
}

/**
 * 台階：上面那一面陷進去 down 深；離邊緣（往下掉的那一面）還有 inside 遠，那一面往外是 (ex, 0, ez)。
 * 邊緣是半徑 EDGE_R 的圓角。
 */
function step(down: number, inside: number, ex: number, ez: number): number {
  if (inside >= EDGE_R) {
    if (down < EDGE_R || down <= inside) return down // 離邊緣夠遠，或往上推比較近：往上
    FN[0] = ex // 在上面那一面底下很深的地方（從旁邊、後面卡進來的）：往旁邊、往後推
    FN[1] = 0.0
    FN[2] = ez
    return inside
  }
  if (down >= EDGE_R) {
    if (down <= inside) return down
    FN[0] = ex
    FN[1] = 0.0
    FN[2] = ez
    return inside
  }
  // 圓角上：圓心在離兩面各 EDGE_R 的地方，往外推的方向是從圓心指向這一點
  const a = EDGE_R - inside // 往旁邊
  const b = EDGE_R - down // 往上
  const r = Math.sqrt(a * a + b * b)
  if (r > 1e-9) {
    FN[0] = (a * ex) / r
    FN[1] = b / r
    FN[2] = (a * ez) / r
  }
  return EDGE_R - r
}

// 台階的稜線（圓角的中心線）：(起點 x, y, z, 方向 x, y, z, 長度)。
// 斜躺在溝槽裡的瓶一頭頂著擋板、一頭靠在球道邊緣時，碰到的是邊緣的稜角：推的方向從稜線指向瓶身，有往上的分量，
// 瓶子才會被頂上去（只看瓶身每一圈的幾個點的話，兩邊都只往水平方向推，瓶子會卡死、越陷越深）。
const EDGES: readonly (readonly number[])[] = [
  [-(LANE_HW - EDGE_R), -EDGE_R, 0.0, 0.0, 0.0, 1.0, PIT_Z - EDGE_R], // 球道左邊
  [LANE_HW - EDGE_R, -EDGE_R, 0.0, 0.0, 0.0, 1.0, PIT_Z - EDGE_R], // 球道右邊
  [-(LANE_HW - EDGE_R), -EDGE_R, PIT_Z - EDGE_R, 1.0, 0.0, 0.0, 2 * (LANE_HW - EDGE_R)], // 球瓶區後緣
  [-WALL_X, GUTTER_Y - EDGE_R, PIT_Z - EDGE_R, 1.0, 0.0, 0.0, WALL_X - LANE_HW], // 左邊溝槽的後緣
  [LANE_HW, GUTTER_Y - EDGE_R, PIT_Z - EDGE_R, 1.0, 0.0, 0.0, WALL_X - LANE_HW], // 右邊溝槽的後緣
]
const EDGE_STEP = 0.015 // 沿著稜線每隔多遠取一點
const EDGE_TILT = Math.cos(0.45) // 瓶身歪超過這個角度（弧度，大約 26°），才看它跟台階的接觸

/** 瓶身和一條稜線：沿著稜線取點（每一點當成半徑 EDGE_R 的球），找離瓶子表面最近的。 */
function pinEdge(pin: PinBody, e: readonly number[], cs: Contacts, move: number): void {
  const [ox, oy, oz, dx, dy, dz, len] = e
  // 重心離這條線太遠就不用看
  const cx = pin.cx - ox
  const cy = pin.cy - oy
  const cz = pin.cz - oz
  const along = cx * dx + cy * dy + cz * dz
  const far = PIN_REACH + EDGE_R + MARGIN + move
  if (cx * cx + cy * cy + cz * cz - along * along > far * far) return
  const { ax, ay, az } = pin
  const bx = pin.cx - ax * PIN_CM
  const by = pin.cy - ay * PIN_CM
  const bz = pin.cz - az * PIN_CM
  // 只取瓶身投影到線上的那一段
  const tb = (bx - ox) * dx + (by - oy) * dy + (bz - oz) * dz
  const th = tb + PIN_H * (ax * dx + ay * dy + az * dz)
  const lo = Math.max(0.0, Math.min(tb, th) - PIN_RMAX - EDGE_R)
  const hi = Math.min(len, Math.max(tb, th) + PIN_RMAX + EDGE_R)
  if (lo > hi) return
  const n = Math.ceil((hi - lo) / EDGE_STEP) + 1
  const spacing = n > 1 ? (hi - lo) / (n - 1) : 1.0
  let best = MARGIN + move
  let qx = 0.0
  let qy = 0.0
  let qz = 0.0
  let nx = 0.0
  let ny = 0.0
  let nz = 0.0
  let back = 0.0
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? lo + ((hi - lo) * i) / (n - 1) : lo
    const rx = ox + dx * t - bx // 這一點相對於瓶底
    const ry = oy + dy * t - by
    const rz = oz + dz * t - bz
    const h = rx * ax + ry * ay + rz * az
    let ux = rx - h * ax
    let uy = ry - h * ay
    let uz = rz - h * az
    const rho = Math.sqrt(ux * ux + uy * uy + uz * uz)
    if (rho - PIN_RMAX - EDGE_R >= best) {
      // 離瓶身的軸太遠。後面的點每一點最多近 spacing，還差得遠的話，那幾點也一定碰不到，直接跳過
      const m = Math.floor((rho - PIN_RMAX - EDGE_R - best - SKIP_EPS) / spacing)
      if (m > 0) i += m
      continue
    }
    if (rho > 1e-9) {
      ux /= rho
      uy /= rho
      uz /= rho
    } else {
      ux = pin.ex
      uy = pin.ey
      uz = pin.ez
    }
    const d = surfDist(h, rho)
    const gap = d - EDGE_R
    if (gap >= best) continue
    best = gap
    qx = bx + rx
    qy = by + ry
    qz = bz + rz
    nx = NRM[0] * ax + NRM[1] * ux // 從瓶子表面指向稜線
    ny = NRM[0] * ay + NRM[1] * uy
    nz = NRM[0] * az + NRM[1] * uz
    back = (d + EDGE_R) / 2
  }
  if (best >= MARGIN + move) return
  const px = qx - nx * back
  const py = qy - ny * back
  const pz = qz - nz * back
  if (!near(-best, velAlong(pin, px, py, pz, -nx, -ny, -nz))) return
  cs.add(pin, null, px, py, pz, -nx, -ny, -nz, -best, DECK.E_FLOOR, DECK.MU_FLOOR, 0.0)
  if (best < MARGIN) pin.touching = true
}

function floorPoint(pin: PinBody, px: number, py: number, pz: number, cs: Contacts): void {
  const depth = floorDepth(px, py, pz)
  if (!near(depth, velAlong(pin, px, py, pz, FN[0], FN[1], FN[2]))) return
  cs.add(pin, null, px, py, pz, FN[0], FN[1], FN[2], depth, DECK.E_FLOOR, DECK.MU_FLOOR, 0.0)
  if (depth > -MARGIN) pin.touching = true // 掉下來還沒碰到的不算貼著地板
}

// ── 整球的模擬 ───────────────────────────────────────────────────
export const ALL_PINS: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]

/** 擺好的球瓶（沒擺的是 null）。 */
export function rackPoses(standing: readonly number[] = ALL_PINS): Pose[] {
  const up = new Set(standing)
  return SPOTS.map(([x, z], i): Pose => (up.has(i) ? [[x, 0.0, z], [0.0, 1.0, 0.0]] : null))
}

/** 出手 → 快碰到球瓶之前的記錄，以及那時候球的狀態。 */
export interface Approach {
  ball: Ball
  balls: BallRec[]
  track: [number, number][] // 球走過的路線 [(z, x)]
  t: number
  step: number
}

/** 一球從出手到所有東西停下來的完整記錄（每 REC_DT 秒一筆）。 */
export interface Recording {
  balls: BallRec[] // [(x, y, z, 四元數)]
  poses: Pose[][] // [[每支瓶的 pose 或 null]]
  track: [number, number][] // 撞到球瓶前，球走過的路線 [(z, x)]
  tHit: number | null // 第一次撞到球瓶的時間（沒撞到是 null）
  down: boolean[] // 每支瓶最後是不是倒了（本來就沒擺的也算倒）
  tDown: number | null // 最後一支倒下的瓶是什麼時候倒的（沒有瓶倒是 null）
  tEnd: number // 所有東西都停下來的時間
  gutter: boolean // 是不是還沒到球瓶就掉溝了
  knocks: Knock[] // 球瓶區的碰撞（聲音用，網頁版才有），照時間排
}

/** 球從出手滾到快碰到球瓶之前（或掉溝滾到同樣的地方）。taper 見 muAt()。 */
export function approach(ball: Ball, oil = OIL_LEN, taper = OIL_TAPER): Approach {
  const balls: BallRec[] = []
  const track: [number, number][] = []
  let t = 0.0
  let step = 0
  while (ball.z <= LANE_LEN - 0.4 && t < 20) {
    ball.step(SIM_DT, oil, true, taper)
    t += SIM_DT
    step += 1
    if (step % REC_EVERY === 0) {
      balls.push([ball.x, ball.y, ball.z, ball.q])
      track.push([ball.z, ball.x])
    }
  }
  return { ball, balls, track, t, step }
}

export type GiveUp = (t: number, tHit: number | null, pins: PinBody[]) => boolean

/**
 * 碰撞的聲音（網頁版才有）：每一步、每一種碰撞撞得多用力（衝量的總和，N·s），畫面照這個放聲音。
 * 只是把解完的衝量抄出來，不影響模擬的結果、也不用亂數。
 */
export const KNOCK = { BALL: 0, PIN: 1, FLOOR: 2, WALL: 3 } as const // 球撞瓶、瓶撞瓶、瓶摔到地板、瓶撞到擋板（溝槽、球坑的邊）
export const KNOCK_MIN = 0.02 // 比這個小的（N·s）不記：輕輕擦過、晃一下
/** 一筆碰撞：(時間, 種類 KNOCK, 衝量 N·s, 最用力的那一下在哪裡 x) */
export type Knock = [number, number, number, number]

/**
 * 球瓶區：一顆球、十支瓶，一步一步往前算（play() 用它；測試也可以自己擺瓶子做實驗）。
 * ball 是 null 就只有瓶子；rng 是 null 的話，碰撞沒有隨機的小變化。
 */
export class PinDeck {
  private bd = new BallDyn()
  private cs = new Contacts()
  /** 這一步每一種碰撞（KNOCK）的衝量總和，和最用力的那一下的 x、衝量 */
  readonly knock = [0.0, 0.0, 0.0, 0.0]
  readonly knockX = [0.0, 0.0, 0.0, 0.0]
  private knockMax = [0.0, 0.0, 0.0, 0.0]
  /**
   * 量測用（scripts/carry.ts 的 backend()）：瓶撞上地板、擋板這些不會動的東西時呼叫（瓶、接觸點的 x、z、法線往上的分量、衝量 N·s）。
   * 跟 knock 一樣只是把解完的衝量抄出來，不能改任何東西；遊戲裡永遠是 null。
   */
  static probe: ((pin: PinBody, x: number, z: number, ny: number, jn: number) => void) | null = null

  constructor(
    public ball: Ball | null,
    public pins: PinBody[],
    public rng: Rng | null,
  ) {}

  /** 往前一步（SIM_DT 秒）；t 是現在的時間（記錄瓶子什麼時候倒下用）。 */
  step(t: number, oil: number): void {
    const { ball, pins, bd, cs } = this
    if (ball !== null) ball.step(SIM_DT, oil)
    for (const pin of pins) if (pin.moving) pin.vy -= G * SIM_DT
    cs.n = 0
    let hits = 0
    if (ball !== null) {
      bd.load(ball)
      if (ball.y > 0) for (const pin of pins) if (!pin.gone && ballPin(bd, pin, cs)) hits++
    }
    for (let i = 0; i < pins.length; i++) {
      const A = pins[i]
      if (A.gone) continue
      for (let j = i + 1; j < pins.length; j++) {
        const B = pins[j]
        if (!B.gone && (A.moving || B.moving)) pinPin(A, B, cs)
      }
    }
    for (const pin of pins) if (pin.moving) pinWorld(pin, cs)
    if (ball !== null && hits > 0 && ball.y <= ball.floor() + BALL_R + 1e-4) {
      // 球被瓶往下壓的時候，地板頂住（地板對球的摩擦在 Ball.step 裡算）
      cs.add(bd, null, ball.x, ball.y - BALL_R, ball.z, 0.0, 1.0, 0.0, ball.floor() + BALL_R - ball.y, 0.0, 0.0, 0.0)
    }
    this.knock.fill(0.0)
    if (cs.n > 0) {
      solve(cs, this.rng)
      if (ball !== null && hits > 0) bd.save(ball)
      this.listen()
    }
    for (const pin of pins) pin.step(SIM_DT, t)
  }

  /** 把這一步撞上來的接觸點的衝量依種類加起來（聲音用；不改任何東西） */
  private listen(): void {
    const { cs, knock, knockX, knockMax } = this
    knockMax.fill(0.0)
    for (let i = 0; i < cs.n; i++) {
      const c = cs.list[i]
      if (!c.impact || c.jn <= 0) continue
      let k: number
      if (c.b === null) {
        if (c.a === this.bd) continue // 球被壓在地板上
        k = c.ny > 0.7 ? KNOCK.FLOOR : KNOCK.WALL
        if (PinDeck.probe !== null) PinDeck.probe(c.a as PinBody, c.px, c.pz, c.ny, c.jn)
      } else k = c.a === this.bd || c.b === this.bd ? KNOCK.BALL : KNOCK.PIN
      knock[k] += c.jn
      if (c.jn > knockMax[k]) {
        knockMax[k] = c.jn
        knockX[k] = c.px
      }
    }
  }
}

/**
 * 從 start 接著模擬，直到球和球瓶都停下來。
 * standing：擺了哪幾支瓶（0 是 1 號瓶）。giveUp(t, tHit, pins) 回傳 true 就中途放棄、回傳 null。
 */
export function play(start: Approach, oil: number, rng: Rng, standing: readonly number[] = ALL_PINS,
  giveUp: GiveUp | null = null, maxTime = 12.0): Recording | null {
  return finish(playSteps(start, oil, rng, standing, giveUp, maxTime))
}

export const PLAY_SLICE = 24 // playSteps() 每算幾步停一下（大約零點幾毫秒）

/**
 * 置瓶機擺好的瓶（standing 以外的不擺）：每支的位置差幾毫米、重量差一點，會用到亂數（見 PinBody）。
 * playSteps() 沒拿到擺好的瓶（racked）就自己擺；先擺好再傳進去，結果一模一樣（亂數取用的順序不變）。
 */
export function rackPins(rng: Rng, standing: readonly number[] = ALL_PINS): PinBody[] {
  const up = new Set(standing)
  return SPOTS.map(([x, z], i) => new PinBody(x, z, rng, up.has(i)))
}

/**
 * 跟 play() 一樣，只是每算 PLAY_SLICE 步就停一下（yield），畫面可以把一球的計算分散到好幾格，不會卡住
 * （見 ui/demo-scene.ts、Game.think()）。停下來的地方不影響結果：跑完跟 play() 一模一樣。
 */
export function* playSteps(start: Approach, oil: number, rng: Rng, standing: readonly number[] = ALL_PINS,
  giveUp: GiveUp | null = null, maxTime = 12.0, racked: PinBody[] | null = null): Generator<void, Recording | null> {
  const ball = start.ball.clone()
  const pins = racked ?? rackPins(rng, standing)
  const deck = new PinDeck(ball, pins, rng)
  const balls = start.balls.slice()
  const track = start.track.slice()
  // 球還在球道上的那一段也畫置瓶機擺好的位置（不是 SPOTS 的正中間），不然球進到球瓶區的那一格，
  // 站著的瓶會一起跳 1 公分左右（球瓶區的慢動作重播看得出來）
  const rack = pins.map((pin) => pin.pose())
  const poses: Pose[][] = balls.map(() => rack)
  let t = start.t
  let step = start.step
  let tHit: number | null = null
  let quiet = 0.0
  const knocks: Knock[] = []
  for (;;) {
    deck.step(t, oil)
    t += SIM_DT
    step += 1
    for (let k = 0; k < 4; k++) if (deck.knock[k] >= KNOCK_MIN) knocks.push([t, k, deck.knock[k], deck.knockX[k]])
    if (tHit === null && pins.some((pin) => pin.moving)) tHit = t
    if (step % REC_EVERY === 0) {
      balls.push([ball.x, ball.y, ball.z, ball.q])
      poses.push(pins.map((pin) => pin.pose()))
      if (tHit === null && ball.z < PIT_Z) track.push([ball.z, ball.x])
    }
    if (giveUp !== null && giveUp(t, tHit, pins)) return null
    const busy = (ball.z < PIT_Z && ball.vz > 0.05) || pins.some((pin) => pin.moving)
    quiet = busy ? 0.0 : quiet + SIM_DT
    if (quiet > 0.25 || t > start.t + maxTime) break
    if (step % PLAY_SLICE === 0) yield
  }
  const downs = pins.map((pin) => pin.downAt).filter((d): d is number => d !== null)
  const gutter = ball.gutterZ !== null && ball.gutterZ < DECK_Z
  return {
    balls, poses, track, tHit,
    down: pins.map((pin) => pin.isDown()),
    tDown: downs.length ? Math.max(...downs) : null,
    tEnd: t, gutter, knocks,
  }
}

/** 把分段的計算（playSteps()、demo.ts 的 searchShot()）一口氣跑完。 */
export function finish<T>(steps: Generator<void, T>): T {
  for (;;) {
    const r = steps.next()
    if (r.done) return r.value
  }
}
