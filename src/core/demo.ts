/**
 * 自動示範：一直丟出隨機的全倒球（不用操作）。（移植自 bowling/demo.py）
 *
 * 每一球的球種、球速、轉速、出手位置、油的長度都是隨機的，程式會算好出手角度讓球勾進口袋，
 * 再用物理模擬到全倒為止；沒全倒、或有瓶拖拖拉拉太慢倒的，就換一組重算。
 */
import { ballType, type BallType } from './balls'
import { INF, SIM_DT, approach, playSteps, type GiveUp, type Recording, type Throw } from './physics'
import { copysign, fmtFixed, type Rng } from './py'
import { Frame, Grid, putBanner, render } from './render'
import { Replay } from './replay'
import { BALL_R, LANE_HW, LANE_LEN } from './world'

export const SEED: number | null = null // 填整數的話每次執行都是同一串球（除錯用）
export const TONE = true // 灰階模式（C 切換；false = 原本的單色）
export const HUD = true // 左下角顯示這一球的球種、球速、轉速
export const AFTER_STRIKE = 2.2 // 最後一支瓶倒下後再播幾秒，就換下一球
export const KNOCKDOWN_MAX = 0.8 // 十支瓶都要在撞到後這麼多秒內倒下；有瓶拖拖拉拉慢慢倒的那一球就重算

/** 示範裡會出現哪些球：(球種, 機率, 出手位置 x 的範圍, 力道範圍) */
export const DEMO_BALLS: readonly [string, number, readonly [number, number], readonly [number, number]][] = [
  ['HOOK', 0.65, [0.12, 0.28], [0.5, 0.9]],
  ['UFO', 0.35, [0.06, 0.16], [0.55, 0.85]],
]
export const OIL_RANGE: readonly [number, number] = [10.5, 12.8] // 球道前段上油的長度
export const POCKET_RANGE: readonly [number, number] = [0.05, 0.075] // 打進 1、3 號瓶之間「口袋」的哪裡
export const Z_AIM = LANE_LEN - 0.16 // 瞄準時看球在這裡的 x（差不多是碰到 1 號瓶的地方）

/** 找出要往哪個角度丟，球才會勾進口袋；找不到、或中途會掉溝，回傳 null。 */
export function solveLaunch(throw_: Throw, x0: number, oil: number, pocket: number): number | null {
  const aim = (angle: number): [number, number] => {
    const ball = throw_.ball(x0, angle)
    let far = 0.0
    while (ball.z < Z_AIM) {
      ball.step(SIM_DT, oil, false)
      far = Math.max(far, Math.abs(ball.x))
      if (ball.gutter) return [copysign(INF, ball.x), INF]
      if (ball.vz < 1) return [INF, far]
    }
    return [ball.x, far]
  }

  let lo = -0.1
  let hi = 0.1
  if (!(aim(lo)[0] < pocket && pocket < aim(hi)[0])) return null
  for (let i = 0; i < 22; i++) {
    // 二分法：角度越往右，球到口袋時越偏右
    const mid = (lo + hi) / 2
    if (aim(mid)[0] < pocket) lo = mid
    else hi = mid
  }
  const angle = (lo + hi) / 2
  if (aim(angle)[1] > LANE_HW - BALL_R - 0.03) return null
  return angle
}

/**
 * 找一球隨機的全倒。每算一小段就停一下（yield），畫面可以在播上一球的時候，用每一格剩下的時間慢慢算下一球；
 * 一口氣算完用 finish(searchShot(rng))。
 */
export function* searchShot(rng: Rng): Generator<void, DemoShot> {
  const keys = DEMO_BALLS.map((b) => b[0])
  const weights = DEMO_BALLS.map((b) => b[1])
  const slow: GiveUp = (t, tHit, pins) => tHit !== null && t > tHit + KNOCKDOWN_MAX && pins.some((p) => p.downAt === null)

  for (let attempt = 0; attempt < 300; attempt++) {
    const key = rng.choice(keys, weights)
    const [, , xRange, powerRange] = DEMO_BALLS[keys.indexOf(key)]
    const bt = ballType(key)
    const throw_ = bt.throw(rng.uniform(powerRange[0], powerRange[1]), rng)
    const x0 = rng.uniform(xRange[0], xRange[1])
    const oil = rng.uniform(OIL_RANGE[0], OIL_RANGE[1])
    const pocket = rng.uniform(POCKET_RANGE[0], POCKET_RANGE[1])
    const angle = solveLaunch(throw_, x0, oil, pocket)
    yield
    if (angle === null) continue
    const start = approach(throw_.ball(x0, angle), oil)
    for (let k = 0; k < 10; k++) {
      // 同樣的出手，球瓶的反應帶點隨機；沒全倒就重算
      const rec = yield* playSteps(start, oil, rng, undefined, slow)
      if (rec && rec.down.every(Boolean)) return new DemoShot(bt, throw_, rec)
    }
  }
  throw new Error('找不到能全倒的一球，請放寬隨機範圍')
}

/** 一球隨機的全倒（用 searchShot() 找）。 */
export class DemoShot {
  ballType: BallType
  throw: Throw
  replay: Replay
  tStrike: number
  length: number

  constructor(bt: BallType, throw_: Throw, rec: Recording) {
    this.ballType = bt
    this.throw = throw_
    this.replay = new Replay(rec, bt)
    this.tStrike = rec.tDown! + 0.35
    this.length = this.tStrike + AFTER_STRIKE
  }

  /** 畫一格（含 STRIKE! 大字）。 */
  frame(fr: Frame, T: number, tone = true): Grid {
    const grid = render(fr, this.replay.view(T), tone)
    if (this.strikeShown(T)) putBanner(grid, 'STRIKE!', strikeRow(fr.H))
    return grid
  }

  /** 這一格有沒有 STRIKE! 大字：最後一支瓶倒下後，閃幾下再停住（網頁版拆出來的，ASCII 70 階的畫面也要用） */
  strikeShown(T: number): boolean {
    const since = T - this.tStrike
    return since > 0 && (since > 0.9 || Math.trunc(since / 0.15) % 2 === 0)
  }

  /** 左下角的資訊（這一球的球種、球速、轉速）；全倒之後就不顯示 */
  hudText(T: number): string | null {
    if (!HUD || T >= this.tStrike) return null
    const th = this.throw
    return `${this.ballType.name}  ${fmtFixed(th.speed * 3.6, 1, 4)} km/h  ${fmtFixed((th.rev * 60) / (2 * Math.PI), 0, 3)} rpm`
  }
}

/** STRIKE! 大字從第幾列開始 */
export function strikeRow(H: number): number {
  return Math.max(0, Math.trunc(H * 0.12))
}
