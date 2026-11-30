/**
 * 球和球瓶的物理模擬。（移植自 bowling/physics.py，演算法、數值、亂數的使用順序都一樣）
 *
 * 用法：
 *     const ball = new Throw(...).ball(x0, angle)   // 出手
 *     const start = approach(ball, oil)             // 球滾到快碰到球瓶之前（這段跟球瓶無關，可以重複利用）
 *     const rec = play(start, oil, rng)             // 接著模擬到所有東西都停下來，得到整段記錄
 */
import { copysign, type Rng } from './py'
import {
  BACK_Z, BALL_R, BALL_Z0, DECK_Z, GUTTER_X, GUTTER_Y, KICK_Z, LANE_HW, LANE_LEN,
  PIN_H, PIT_Y, PIT_Z, SPOTS, WALL_X, floorY, type Vec3,
} from './world'

export const G = 9.81
export const SIM_DT = 1 / 480 // 模擬的時間步長
export const REC_EVERY = 2 // 每幾步記錄一次給畫面用
export const REC_DT = SIM_DT * REC_EVERY
export const BALL_M = 7.0 // 球的質量（公斤）
export const PIN_M = 1.5 // 球瓶的質量（公斤）
export const BALL_K = 0.4 // 球的轉動慣量 = BALL_K * 質量 * 半徑²
export const OIL_LEN = 11.5 // 球道前段上油的長度：油上會打滑，過了油才咬住球道
export const MU_OIL = 0.04 // 球和球道的摩擦係數：有油
export const MU_DRY = 0.2 // 沒油
export const ROLL_DECEL = 0.08 // 純滾動時的阻力（m/s²）
export const MU_PIN = 0.3 // 球瓶在地板上滑的摩擦係數
export const PIN_CM = 0.147 // 球瓶重心離底部多高
export const PIN_IP = 0.0307 // 以瓶底為支點傾倒的轉動慣量 / 質量
export const PIN_ICM = PIN_IP - PIN_CM ** 2 // 繞重心翻滾、打轉的轉動慣量 / 質量
export const PIN_BASE_R = 0.026 // 瓶底半徑（倒超過 atan(半徑/重心高) ≈ 10° 才會倒下去）
export const LIE_Y = 0.055 // 躺著時重心離地多高
export const E_BALL = 0.65 // 碰撞的彈性：球撞瓶
export const E_PIN = 0.55 // 瓶撞瓶
export const STRONG_VN = 1.5 // 站著的瓶被撞的速度超過這個（m/s），就整支被打飛，不再以瓶底為支點
export const BALL_PUSH = 1.0 // 撞瓶時球被頂回來的程度（1 = 完全照動量守恆；調小的話，球比較能帶著速度衝過瓶陣、比較容易全倒）
export const PIN_HOP: readonly [number, number] = [0.5, 1.8] // 被打飛的瓶往上彈的速度範圍（m/s）
export const LIE_SETTLE = 30.0 // 斜斜落地的瓶多快躺平（越大越快）

// ── 每一球的小小變數 ─────────────────────────────────────────────
// 真實的球道上，置瓶機每次擺的位置差個幾毫米、每支瓶重量差一點、瓶身也不是完美的圓柱，
// 所以同樣一球打進口袋，有時全倒、有時留下一支。（出手的誤差在 balls.ts。）
export const OIL_JITTER = 0.3 // 每一球的油長度差多少（公尺，標準差）：油越短，球越早開始勾
export const PIN_SPOT = 0.004 // 置瓶機擺瓶的位置誤差（公尺，標準差）
export const PIN_MASS_VAR = 0.03 // 每支瓶的重量差異（比例，標準差）
export const CONTACT_JITTER = 6.0 // 瓶撞瓶時接觸方向的誤差（度，標準差）
export const BALL_JITTER = 2.5 // 球撞瓶時接觸方向的誤差（度，標準差）
export const E_JITTER = 0.12 // 每次碰撞的彈性在 ±這個比例內變化

export const INF = Infinity

export type Quat = [number, number, number, number]
/** (瓶底中心, 瓶身方向)；不在場上是 null */
export type Pose = [Vec3, Vec3] | null
/** 記錄裡的一格球：(x, y, z, 四元數) */
export type BallRec = [number, number, number, Quat]
/** 從上往下看的形狀：(線段起點 x, z, 終點 x, z, 粗細, 最低, 最高) */
export type Shape = [number, number, number, number, number, number, number]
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

export function wrapAngle(a: number): number {
  const b = 2 * Math.PI
  let m = (a + Math.PI) % b
  if (m !== 0 && m < 0) m += b // Python 的 %：結果跟除數同號
  return m - Math.PI
}

/** 碰撞用的共同介面（球和球瓶都有） */
interface Body {
  readonly isBall: boolean
  mass: number
  moving: boolean
  shape(): Shape
  heightAt(u: number): number | null
  velAt(u: number, h: number): [number, number]
  invMass(u: number, h: number, nx: number, nz: number, speed: number): number
  impulse(jx: number, jz: number, u: number, h: number, speed: number): void
  shift(dx: number, dz: number): void
}

// ── 球 ───────────────────────────────────────────────────────────
// 球跟球道接觸的那一點如果在打滑，摩擦力會讓球減速、同時讓它轉得更「順」。
// 出手時球帶著側旋（轉軸往前歪），打滑的方向偏向一邊，摩擦力就把球往另一邊推 —— 這就是勾球。
// 前段有油、摩擦很小，球幾乎直直滑；過了油摩擦變大，球才咬住球道轉彎；
// 等到不再打滑（純滾動）之後，球就照當時的方向直直滾。
export function muAt(z: number, oil: number): number {
  if (z < oil) return MU_OIL
  return MU_OIL + (MU_DRY - MU_OIL) * Math.min(1.0, (z - oil) / 1.5)
}

export class Ball implements Body {
  readonly isBall = true
  mass = BALL_M
  moving = true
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

  step(dt: number, oil: number, spin = true): void {
    const inPit = this.z > PIT_Z
    if (!this.gutter && !inPit && Math.abs(this.x) > LANE_HW) {
      // 球心超過球道邊緣：掉溝
      this.gutter = this.x > 0 ? 1 : -1
      this.gutterZ = this.z
      this.vx = 0.0
    }
    const floor = inPit ? PIT_Y + BALL_R : this.gutter ? GUTTER_Y + BALL_R : BALL_R
    if (this.y > floor + 1e-6 || this.vy > 0) {
      // 離地（剛出手、掉進溝槽、掉進球坑）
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
        const mu = muAt(this.z, oil)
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

  // 給碰撞用的介面（跟 PinBody 一樣）
  shape(): Shape {
    return [this.x, this.z, this.x, this.z, BALL_R, this.y - BALL_R, this.y + BALL_R]
  }

  heightAt(): number {
    return this.y
  }

  velAt(): [number, number] {
    return [this.vx, this.vz]
  }

  invMass(): number {
    return 1 / BALL_M
  }

  impulse(jx: number, jz: number): void {
    this.vx += (jx / BALL_M) * BALL_PUSH // 轉速不變，撞完球又開始打滑，會繼續往前鑽
    this.vz += (jz / BALL_M) * BALL_PUSH
  }

  shift(dx: number, dz: number): void {
    this.x += dx
    this.z += dz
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

// ── 球瓶 ─────────────────────────────────────────────────────────
// 每支瓶有三種狀態：
//   stand：底部貼地，以瓶底邊緣為支點（倒立擺）；被輕輕碰到會晃，晃不過頭又站回去
//   air  ：被狠狠撞到，整支離地飛出去，繞著重心翻滾；瓶頭或瓶底敲到地板會再彈起來
//   lie  ：倒在地上，一邊滑一邊打轉
// 瓶身是一根有粗細的線段，倒下、翻滾中甩動的瓶頭也會去撞別的瓶，連鎖反應就是這樣來的。
export type PinState = 'stand' | 'air' | 'lie' | 'gone'

export class PinBody implements Body {
  readonly isBall = false
  mass: number
  state: PinState
  px: number // 瓶底（站著時用）
  pz: number
  cx = 0.0 // 重心（飛著、躺著時用）
  cy = 0.0
  cz = 0.0
  vx = 0.0
  vy = 0.0
  vz = 0.0
  phi = 0.0 // 傾斜角
  dphi = 0.0 // 傾斜（翻滾）的速度
  psi = 0.0 // 往哪個方向倒
  dpsi = 0.0 // 繞垂直軸打轉的速度
  moving = false
  downAt: number | null = null // 什麼時候倒下
  rng: Rng
  grip: number // 每支瓶的「個性」：被撞時多容易倒、多容易被打飛

  constructor(x: number, z: number, rng: Rng, standing = true) {
    this.state = standing ? 'stand' : 'gone'
    this.px = x
    this.pz = z
    this.rng = rng
    this.grip = rng.uniform(0.8, 1.2)
    this.mass = PIN_M * (1 + jitter(rng, PIN_MASS_VAR)) // 每支瓶的重量差一點
    if (standing) {
      // 置瓶機擺的位置差個幾毫米
      this.px += jitter(rng, PIN_SPOT)
      this.pz += jitter(rng, PIN_SPOT)
    }
  }

  axis(): Vec3 {
    const sp = Math.sin(this.phi)
    return [sp * Math.cos(this.psi), Math.cos(this.phi), sp * Math.sin(this.psi)]
  }

  /** 瓶身方向變化的速度。 */
  axisRate(): Vec3 {
    const sp = Math.sin(this.phi)
    const cp = Math.cos(this.phi)
    const cs = Math.cos(this.psi)
    const ss = Math.sin(this.psi)
    return [this.dphi * cp * cs - this.dpsi * sp * ss, -this.dphi * sp, this.dphi * cp * ss + this.dpsi * sp * cs]
  }

  /** (瓶底中心, 瓶身方向)；不在場上（掉進球坑、本來就沒擺）回傳 null。 */
  pose(): Pose {
    if (this.state === 'gone') return null
    const a = this.axis()
    if (this.state === 'stand') return [[this.px, floorY(this.px, this.pz), this.pz], a]
    return [[this.cx - a[0] * PIN_CM, this.cy - a[1] * PIN_CM, this.cz - a[2] * PIN_CM], a]
  }

  private fall(t: number): void {
    if (this.downAt === null) this.downAt = t
  }

  /** 把 phi 整理成 0~π，必要時把倒的方向轉 180°。 */
  private upright(): void {
    this.phi = wrapAngle(this.phi)
    if (this.phi < 0) {
      this.phi = -this.phi
      this.psi = this.psi + Math.PI
      this.dphi = -this.dphi
    }
  }

  /** 站著 → 飛起來：繞瓶底的轉動換算成重心的速度。 */
  private free(): void {
    if (this.state === 'stand') {
      const [ax, ay, az] = this.axis()
      const [rx, ry, rz] = this.axisRate()
      this.cx = this.px + ax * PIN_CM
      this.cz = this.pz + az * PIN_CM
      this.cy = floorY(this.px, this.pz) + ay * PIN_CM
      this.vx += rx * PIN_CM
      this.vz += rz * PIN_CM
      this.vy = ry * PIN_CM
    }
    this.state = 'air'
  }

  private toLie(t: number): void {
    if (this.state === 'stand') {
      const [ax, , az] = this.axis()
      const [rx, , rz] = this.axisRate()
      this.cx = this.px + ax * PIN_CM
      this.cz = this.pz + az * PIN_CM
      this.vx += rx * PIN_CM * 0.35 // 倒下去時順勢往前滑
      this.vz += rz * PIN_CM * 0.35
      this.dpsi = this.rng.uniform(-2.5, 2.5)
    } else {
      this.vx *= 0.7
      this.vz *= 0.7
      this.dpsi *= 0.6
    }
    this.upright()
    this.dphi = 0.0
    this.vy = 0.0
    this.state = 'lie'
    this.fall(t)
  }

  /** 瓶身最低的地方比重心低多少。 */
  private low(): number {
    const cp = Math.cos(this.phi)
    return Math.min(-PIN_CM * cp, (PIN_H - PIN_CM) * cp) - 0.04 * Math.abs(Math.sin(this.phi))
  }

  /** 撞到兩側擋板就彈回來（瓶身的兩端也不能穿進擋板）。 */
  private walls(): void {
    if (this.state === 'stand') {
      const lim = WALL_X - 0.06
      if (Math.abs(this.px) > lim) {
        this.px = copysign(lim, this.px)
        this.vx *= -0.5
      }
      return
    }
    const lim = WALL_X - 0.04 - Math.abs(Math.sin(this.phi) * Math.cos(this.psi)) * (PIN_H - PIN_CM)
    if (Math.abs(this.cx) > lim) {
      this.cx = copysign(lim, this.cx)
      if (this.vx * this.cx > 0) {
        this.vx *= -0.5
        this.dpsi += this.rng.uniform(-5, 5)
      }
    }
  }

  private slide(dt: number): number {
    const sp = Math.hypot(this.vx, this.vz)
    if (sp > 0) {
      const f = Math.max(0.0, sp - MU_PIN * G * dt) / sp
      this.vx *= f
      this.vz *= f
    }
    return sp
  }

  step(dt: number, t: number): void {
    if (this.state === 'gone' || !this.moving) return
    if (this.state === 'stand') {
      const sp = this.slide(dt)
      this.px += this.vx * dt
      this.pz += this.vz * dt
      this.walls()
      // 重心超過瓶底邊緣就會越倒越快，沒超過就被拉回來
      this.dphi += (G / PIN_IP) * (PIN_CM * Math.sin(this.phi) - PIN_BASE_R * Math.cos(this.phi)) * dt
      this.dphi *= 1 - 0.8 * dt
      this.phi += this.dphi * dt
      if (this.phi < 0) {
        // 晃回來，換往另一邊晃
        this.phi = -this.phi
        this.psi = this.psi + Math.PI
        this.dphi = -this.dphi * 0.4
      }
      if (this.phi < 0.01 && Math.abs(this.dphi) < 0.3 && sp < 0.02) {
        this.phi = this.dphi = this.vx = this.vz = 0.0 // 晃一晃又站穩了
        this.moving = false
      }
      if (this.phi > 1.0) this.fall(t)
      if (this.phi >= Math.PI / 2) this.toLie(t)
      else if (this.pz > PIT_Z) this.free()
    } else if (this.state === 'lie') {
      const sp = this.slide(dt)
      this.dpsi *= Math.max(0.0, 1 - 4 * dt)
      this.phi += (Math.PI / 2 - this.phi) * Math.min(1.0, LIE_SETTLE * dt) // 躺平
      this.cx += this.vx * dt
      this.cz += this.vz * dt
      this.psi += this.dpsi * dt
      this.walls()
      this.cy = floorY(this.cx, this.cz) + Math.max(LIE_Y, -this.low())
      if (this.cz > PIT_Z) {
        // 滑到球瓶區後緣，掉進球坑
        this.state = 'air'
        this.vy = 0.0
      } else if (sp < 0.01 && Math.abs(this.dpsi) < 0.05 && Math.abs(this.phi - Math.PI / 2) < 0.01) {
        this.moving = false
      }
    } else {
      // 在空中
      this.vy -= G * dt
      this.cx += this.vx * dt
      this.cy += this.vy * dt
      this.cz += this.vz * dt
      this.phi += this.dphi * dt
      this.psi += this.dpsi * dt
      this.walls()
      if (this.cz > BACK_Z - 0.08) {
        // 撞到後面的布幕，掉下去
        this.cz = BACK_Z - 0.08
        this.vz = -0.15 * Math.abs(this.vz)
      }
      const floor = floorY(this.cx, this.cz)
      const low = this.low()
      if (this.cy + low < floor) {
        // 瓶身碰到地板
        if (floor < -0.1) {
          this.state = 'gone' // 掉進球坑
          this.moving = false
          this.fall(t)
          return
        }
        this.cy = floor - low
        const rng = this.rng
        if (this.vy < -0.8) {
          // 摔下來，彈一下
          this.vy *= -0.35
          this.dphi = this.dphi * 0.5 + rng.uniform(-4, 4)
          this.dpsi += rng.uniform(-3, 3)
          this.vx *= 0.75
          this.vz *= 0.75
        } else if (Math.abs(this.dphi) > 6) {
          // 還在猛翻：瓶頭（或瓶底）敲到地板又跳起來
          this.vy = Math.abs(this.dphi) * 0.04 * rng.uniform(0.5, 1.2)
          this.dphi *= rng.uniform(0.3, 0.6)
          this.dpsi += rng.uniform(-4, 4)
        } else if (this.vy <= 0) {
          if (Math.cos(this.phi) > 0.99 && Math.abs(this.dphi) < 3) {
            // 幾乎直直地用瓶底落地：又站起來
            this.upright()
            const [ax, , az] = this.axis()
            this.px = this.cx - ax * PIN_CM
            this.pz = this.cz - az * PIN_CM
            this.vy = this.dpsi = 0.0
            this.state = 'stand'
          } else {
            // 斜著落地：直接摔倒
            this.toLie(t)
          }
        }
      }
    }
  }

  // ── 碰撞用 ──
  /** 從上往下看的形狀：(線段起點 x, z, 終點 x, z, 粗細, 最低, 最高)。 */
  shape(): Shape {
    if (this.state === 'stand') {
      if (this.phi < 0.3) return [this.px, this.pz, this.px, this.pz, 0.06, 0.0, PIN_H]
      const sp = Math.sin(this.phi)
      return [this.px, this.pz, this.px + Math.cos(this.psi) * PIN_H * sp,
        this.pz + Math.sin(this.psi) * PIN_H * sp, 0.05, 0.0, PIN_H * Math.cos(this.phi) + 0.05]
    }
    const [[bx, by, bz], [ax, ay, az]] = this.pose()!
    const ty = by + ay * PIN_H
    return [bx, bz, bx + ax * PIN_H, bz + az * PIN_H, 0.05, Math.min(by, ty) - 0.05, Math.max(by, ty) + 0.05]
  }

  heightAt(u: number): number | null {
    if (this.state === 'stand') return this.phi < 0.3 ? null : u * PIN_H * Math.cos(this.phi)
    const [[, by], [, ay]] = this.pose()!
    return by + u * PIN_H * ay
  }

  /** 碰撞點沿著瓶身離轉動中心多遠：站著時以瓶底為中心，其他時候以重心為中心。 */
  private lever(u: number, h: number): number {
    if (this.state === 'stand') return this.phi < 0.3 ? h : u * PIN_H
    return u * PIN_H - PIN_CM
  }

  private hard(speed: number): boolean {
    return this.state === 'stand' && speed > STRONG_VN * this.grip
  }

  /** 以瓶底為支點時：撞得越高，越多力氣變成「倒」、越少變成「被推著滑」。 */
  private split(h: number): number {
    return Math.min(0.9, Math.max(0.2, (h / 0.22) * this.grip))
  }

  /** 瓶身上某一點的水平速度（倒下、翻滾中的瓶頭甩得很快，這就是瓶撞瓶的力量來源）。 */
  velAt(u: number, h: number): [number, number] {
    const lever = this.lever(u, h)
    const [rx, , rz] = this.axisRate()
    return [this.vx + lever * rx, this.vz + lever * rz]
  }

  /** 接觸點「感覺起來」的質量倒數：撞在離轉動中心越遠的地方，瓶子感覺越輕、越容易撞動。 */
  invMass(u: number, h: number, nx: number, nz: number, speed: number): number {
    const m = this.mass
    if (this.state === 'stand' && !this.hard(speed)) {
      const a = this.split(h)
      return (1 - a + (a * h * h) / PIN_IP) / m
    }
    if (this.state === 'stand') {
      const lever = h - PIN_CM
      return (1 + (lever * lever) / PIN_ICM) / m
    }
    const lever = this.lever(u, h)
    if (this.state === 'lie') {
      const [ax, , az] = this.axis()
      const r = lever * (ax * nz - az * nx)
      return (1 + (r * r) / PIN_ICM) / m
    }
    return (1 + (0.6 * lever * lever) / PIN_ICM) / m
  }

  impulse(jx: number, jz: number, u: number, h: number, speed: number): void {
    const J = Math.hypot(jx, jz)
    if (J < 1e-9) return
    const rng = this.rng
    const m = this.mass
    this.moving = true
    if (this.state === 'stand' && !this.hard(speed)) {
      // 輕輕碰到：以瓶底為支點
      const a = this.split(h)
      this.vx += (jx * (1 - a)) / m
      this.vz += (jz * (1 - a)) / m
      const k = (a * h) / (m * PIN_IP)
      const ox = this.dphi * Math.cos(this.psi) + jx * k
      const oz = this.dphi * Math.sin(this.psi) + jz * k
      if (this.phi < 0.25) {
        this.psi = Math.atan2(oz, ox)
        this.dphi = Math.hypot(ox, oz)
      } else {
        this.dphi = ox * Math.cos(this.psi) + oz * Math.sin(this.psi)
      }
      return
    }
    let lever: number
    if (this.state === 'stand') {
      // 狠狠撞到：整支被打飛
      this.free()
      lever = h - PIN_CM // 撞在重心下面，瓶頭反而往後甩
      this.vy += rng.uniform(PIN_HOP[0], PIN_HOP[1]) * Math.min(1.0, speed / 6)
      this.dpsi = rng.uniform(-7, 7)
    } else {
      lever = this.lever(u, h)
    }
    this.vx += jx / m
    this.vz += jz / m
    const sp = Math.sin(this.phi)
    const cp = Math.cos(this.phi)
    const cs = Math.cos(this.psi)
    const ss = Math.sin(this.psi)
    if (this.state === 'lie') {
      this.dpsi += (lever * (cs * jz - ss * jx)) / (m * PIN_ICM)
      if (speed > 2 && rng.random() < 0.3) {
        // 躺著被撞到，有時候會彈起來翻一圈
        this.state = 'air'
        this.vy = rng.uniform(0.5, 1.4)
        this.dphi = rng.uniform(-9, 9)
      }
    } else {
      const k = (lever * cp) / (m * PIN_ICM)
      if (Math.abs(sp) < 0.25) {
        // 還差不多是直的：直接換成往衝量的方向翻
        const ox = this.dphi * cs + jx * k
        const oz = this.dphi * ss + jz * k
        this.psi = Math.atan2(oz, ox)
        this.dphi = Math.hypot(ox, oz)
      } else {
        this.dphi += (jx * cs + jz * ss) * k
        this.dpsi += (lever * (cs * jz - ss * jx)) / (m * PIN_ICM * sp)
      }
    }
    this.dphi = Math.max(-30.0, Math.min(30.0, this.dphi))
    this.dpsi = Math.max(-25.0, Math.min(25.0, this.dpsi))
  }

  shift(dx: number, dz: number): void {
    if (this.state === 'stand') {
      this.px += dx
      this.pz += dz
    } else {
      this.cx += dx
      this.cz += dz
    }
  }

  isDown(): boolean {
    return this.state !== 'stand' || this.phi > 0.6
  }
}

// ── 碰撞 ─────────────────────────────────────────────────────────
/** 兩條線段 AB、CD 上最接近的兩點：回傳 (AB 上的參數, CD 上的參數, 點1 x, z, 點2 x, z)。 */
export function closestPoints(ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number): [number, number, number, number, number, number] {
  const d1x = bx - ax
  const d1z = bz - az
  const d2x = dx - cx
  const d2z = dz - cz
  const rx = ax - cx
  const rz = az - cz
  const a = d1x * d1x + d1z * d1z
  const e = d2x * d2x + d2z * d2z
  const f = d2x * rx + d2z * rz
  let s: number
  let t: number
  if (a < 1e-12 && e < 1e-12) {
    s = t = 0.0
  } else if (a < 1e-12) {
    s = 0.0
    t = Math.min(1.0, Math.max(0.0, f / e))
  } else {
    const c = d1x * rx + d1z * rz
    if (e < 1e-12) {
      s = Math.min(1.0, Math.max(0.0, -c / a))
      t = 0.0
    } else {
      const b = d1x * d2x + d1z * d2z
      const den = a * e - b * b
      s = den > 1e-12 ? Math.min(1.0, Math.max(0.0, (b * f - c * e) / den)) : 0.0
      t = (b * s + f) / e
      if (t < 0) {
        s = Math.min(1.0, Math.max(0.0, -c / a))
        t = 0.0
      } else if (t > 1) {
        s = Math.min(1.0, Math.max(0.0, (b - c) / a))
        t = 1.0
      }
    }
  }
  return [s, t, ax + d1x * s, az + d1z * s, cx + d2x * t, cz + d2z * t]
}

/**
 * 兩兩檢查有沒有碰到；碰到就依接觸點的速度算出衝量，並把兩個推開。
 * 有給 rng 的話，每次碰撞的方向和彈性會有一點點變化（瓶身不是完美的圓柱、表面有磨損）。
 */
export function collide(bodies: Body[], rng: Rng | null = null): void {
  const rad = Math.PI / 180
  const shapes = bodies.map((b) => b.shape())
  for (let i = 0; i < bodies.length; i++) {
    const A = bodies[i]
    const sa = shapes[i]
    for (let j = i + 1; j < bodies.length; j++) {
      const B = bodies[j]
      const sb = shapes[j]
      if (!(A.moving || B.moving) || sa[6] < sb[5] || sb[6] < sa[5]) continue
      const rr = sa[4] + sb[4]
      if (Math.max(sa[0], sa[2]) + rr < Math.min(sb[0], sb[2]) || Math.max(sb[0], sb[2]) + rr < Math.min(sa[0], sa[2])
        || Math.max(sa[1], sa[3]) + rr < Math.min(sb[1], sb[3]) || Math.max(sb[1], sb[3]) + rr < Math.min(sa[1], sa[3])) {
        continue
      }
      const [ua, ub, x1, z1, x2, z2] = closestPoints(sa[0], sa[1], sa[2], sa[3], sb[0], sb[1], sb[2], sb[3])
      const ddx = x2 - x1
      const ddz = z2 - z1
      const d = Math.hypot(ddx, ddz)
      if (d >= rr) continue
      const nx = d > 1e-9 ? ddx / d : 1.0
      const nz = d > 1e-9 ? ddz / d : 0.0
      let ha = A.heightAt(ua)
      let hb = B.heightAt(ub)
      if (ha === null) ha = hb !== null ? hb : 0.11
      if (hb === null) hb = ha
      ha = Math.min(PIN_H, Math.max(0.02, ha))
      hb = Math.min(PIN_H, Math.max(0.02, hb))
      const [vax, vaz] = A.velAt(ua, ha)
      const [vbx, vbz] = B.velAt(ub, hb)
      const vn = (vbx - vax) * nx + (vbz - vaz) * nz
      if (vn < 0) {
        // 正在互相靠近才算撞
        const ball = A.isBall || B.isBall
        let e = ball ? E_BALL : E_PIN
        let jx = nx
        let jz = nz
        if (rng !== null) {
          e *= 1 + rng.uniform(-E_JITTER, E_JITTER)
          const a = jitter(rng, (ball ? BALL_JITTER : CONTACT_JITTER) * rad)
          const cosA = Math.cos(a)
          const sinA = Math.sin(a)
          jx = nx * cosA - nz * sinA
          jz = nx * sinA + nz * cosA
        }
        const sp = -vn
        const jn = ((1 + e) * sp) / (A.invMass(ua, ha, jx, jz, sp) + B.invMass(ub, hb, jx, jz, sp))
        A.impulse(-jn * jx, -jn * jz, ua, ha, sp)
        B.impulse(jn * jx, jn * jz, ub, hb, sp)
      }
      const push = rr - d
      const wa = B.mass / (A.mass + B.mass)
      A.shift(-nx * push * wa, -nz * push * wa)
      B.shift(nx * push * (1 - wa), nz * push * (1 - wa))
    }
  }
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
}

/** 球從出手滾到快碰到球瓶之前（或掉溝滾到同樣的地方）。 */
export function approach(ball: Ball, oil = OIL_LEN): Approach {
  const balls: BallRec[] = []
  const track: [number, number][] = []
  let t = 0.0
  let step = 0
  while (ball.z <= LANE_LEN - 0.4 && t < 20) {
    ball.step(SIM_DT, oil)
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
 * 從 start 接著模擬，直到球和球瓶都停下來。
 * standing：擺了哪幾支瓶（0 是 1 號瓶）。giveUp(t, tHit, pins) 回傳 true 就中途放棄、回傳 null。
 */
export function play(start: Approach, oil: number, rng: Rng, standing: readonly number[] = ALL_PINS,
  giveUp: GiveUp | null = null, maxTime = 12.0): Recording | null {
  const up = new Set(standing)
  const ball = start.ball.clone()
  const pins = SPOTS.map(([x, z], i) => new PinBody(x, z, rng, up.has(i)))
  const balls = start.balls.slice()
  const track = start.track.slice()
  const rack = rackPoses(standing)
  const poses: Pose[][] = balls.map(() => rack)
  let t = start.t
  let step = start.step
  let tHit: number | null = null
  let quiet = 0.0
  for (;;) {
    ball.step(SIM_DT, oil)
    for (const pin of pins) pin.step(SIM_DT, t)
    const bodies: Body[] = pins.filter((pin) => pin.state !== 'gone')
    if (ball.y > 0) bodies.unshift(ball)
    collide(bodies, rng)
    t += SIM_DT
    step += 1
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
  }
  const downs = pins.map((pin) => pin.downAt).filter((d): d is number => d !== null)
  const gutter = ball.gutterZ !== null && ball.gutterZ < DECK_Z
  return {
    balls, poses, track, tHit,
    down: pins.map((pin) => pin.isDown()),
    tDown: downs.length ? Math.max(...downs) : null,
    tEnd: t, gutter,
  }
}
