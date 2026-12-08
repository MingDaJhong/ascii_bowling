/**
 * 保齡球小遊戲的流程和規則。（移植自 bowling/game.py）
 *
 * 操作分三步，確定（空白鍵、Enter）進到下一步；返回（Esc、Backspace）回上一步：
 *     1. 站位：左右移動站的位置（一次一片木板）
 *     2. 方向：左右調整丟出去的方向（地上那條線就是瞄準的方向）
 *     3. 力道：力道表會一直上下跑，兩端慢、中間快；看準時機按下去，就用那時的力道出手
 *        （0～100% 共 101 級；越用力球越快、瓶飛得越猛，但出手也越不穩）
 * 換球（Tab）換球種，灰階（C）切換灰階／單色畫面。
 *
 * 這裡只有遊戲本身（不碰網頁）：按鍵一律是名稱（"left" "right" "space" "enter" "esc" "backspace" "tab" "c" "q"），
 * 鍵盤和觸控按鈕都先轉成這些名稱再交給 Game.handle()。
 *
 * 結構（方便之後加功能）：
 *     BALL_TYPES（balls.ts）  有哪些球種可以選，加新球種就加在那裡
 *     FreePlay              玩法規則：每一球擺哪些瓶、畫面上要顯示什麼（例如之後的分數）
 *     ShotResult            一球的結果：打倒哪些瓶、剩哪些、是不是全倒或洗溝
 *     Game                  遊戲流程：處理按鍵、決定現在在哪一步、要畫什麼
 */
import { BALL_TYPES, REV_SPEED, type BallType, type Hand } from './balls'
import { ALL_PINS, approach, laneOil, playSteps, rackPins, rackPoses, type Approach, type PinBody, type Recording, type Throw } from './physics'
import { fmtFixed, pyRound, radians, round2, type Rng } from './py'
import { BANNER_ROWS, Grid, IDENTITY, putBanner, render, type Frame, type View } from './render'
import { Replay, aimCamera } from './replay'
import { BALL_R, BALL_Z0, PIT_Z, boardX } from './world'

export const SEED: number | null = null // 填整數的話每次執行，同樣的操作會得到同樣的結果（除錯用；跟 Python 版同一個種子結果也一樣）
export const TONE = true // 灰階模式：每個字再用灰階調亮暗（C 切換；false = 原本的單色）
export const START_BOARD = 20 // 一開始站在第幾片木板（從右邊數，第 20 片是正中間）
export const BOARD_RANGE: readonly [number, number] = [5, 35] // 站位能移動的範圍
export const AIM_STEP = 0.1 // 方向每按一下轉幾度
export const AIM_LIMIT = 3.0 // 方向最多往左、往右轉幾度

/**
 * 站位、方向能調的範圍。（網頁版才有：Python 版只有上面兩個常數；技術球放寬，見 spares.ts 的 SPARE_LIMITS）
 * 玩法（Rules）沒有另外寫 limits 就用 AIM_LIMITS，跟 Python 版一樣。
 */
export interface AimLimits {
  boards: readonly [number, number] // 站位能移動的範圍（木板，從右邊數）
  aim: number // 方向最多往左、往右轉幾度
}
export const AIM_LIMITS: AimLimits = { boards: BOARD_RANGE, aim: AIM_LIMIT }
export const POWER_PERIOD = 2.4 // 力道表從 0 到滿、再回到 0 要幾秒（越長越好抓時機）
export const POWER_LEVELS = 100 // 力道分成幾級：出手時取最接近的一級（0～100%），畫面上看到幾 % 就是幾 %
export const METER_ROWS = 40 // 力道表最多幾列高
export const METER_SUB = '_-=#' // 每一列再分成 4 小格：從下往上填
export const GUIDE_LEN = 7.0 // 地上的瞄準線有多長（公尺）
export const RESULT_DELAY = 0.5 // 球瓶都停下來後，再等多久顯示結果
export const POWER_DEBOUNCE = 0.15 // 力道表剛開始跑的這段時間內按確定不算（避免連按兩下就用 0 力道出手）
export const SKIP_AFTER = 0.8 // 出手後至少播這麼久才能跳過（避免出手時多按一下就把動畫跳掉）

export type Phase = 'position' | 'direction' | 'power' | 'rolling' | 'result'
export const STEPS: readonly [Phase, string][] = [['position', '站位'], ['direction', '方向'], ['power', '力道']]

/** 鍵盤版的操作說明（觸控版的說明在 ui 裡，跟著按鈕寫） */
export const HELP: Record<Phase, string> = {
  position: '←→ 移動站位　空白鍵 確定　Tab 換球　Esc 選單',
  direction: '←→ 調整方向　空白鍵 確定　Backspace 回上一步',
  power: '看準時機按空白鍵出手！（越用力越快，也越難瞄準）　Backspace 回上一步',
  rolling: '空白鍵 跳過',
  result: '空白鍵 再丟一球　Esc 選單',
}

/**
 * 力道表：0 → 1 → 0 一直來回。用 cos 讓它在兩端放慢、中間加快（ease in / ease out）。
 * 回傳最接近的一級（0、1/POWER_LEVELS、……、1）。
 */
export function powerMeter(t: number): number {
  const p = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / POWER_PERIOD)
  return pyRound(p * POWER_LEVELS) / POWER_LEVELS
}

/** 玩法規則。之後要做計分、補中，就另外寫一個有同樣方法的類別，傳給 new Game(rng, rules)。 */
export interface Rules {
  name: string
  /** 這一球要擺哪幾支瓶（0 是 1 號瓶）；補中就回傳上一球剩下的瓶 history[history.length - 1].left */
  rack(history: readonly ShotResult[]): readonly number[]
  /** 畫面右上角要顯示的文字（例如分數） */
  status(history: readonly ShotResult[]): string
  /** 站位、方向能調的範圍（網頁版才有；不寫就是 AIM_LIMITS，跟 Python 版一樣） */
  limits?: AimLimits
}

/** 目前的玩法：每一球都重新擺滿十支瓶，不計分。 */
export class FreePlay implements Rules {
  name = '自由練習'

  rack(): readonly number[] {
    return ALL_PINS
  }

  status(history: readonly ShotResult[]): string {
    return `第 ${history.length + 1} 球`
  }
}

/** 一球的結果。 */
export class ShotResult {
  rack: number[] // 這一球前擺著的瓶
  knocked: number[] // 這一球打倒的瓶
  left: number[] // 還站著的瓶
  gutter: boolean // 還沒到球瓶就掉溝了
  strike: boolean
  throw: Throw // 這一球實際的球速、轉速（含出手的誤差）

  constructor(
    public ballType: BallType,
    throwInfo: Throw,
    public board: number,
    public aim: number,
    public power: number,
    rack: readonly number[],
    rec: Recording,
  ) {
    this.throw = throwInfo
    this.rack = [...rack]
    this.knocked = this.rack.filter((i) => rec.down[i])
    this.left = this.rack.filter((i) => !rec.down[i])
    this.gutter = rec.gutter
    this.strike = this.rack.length === 10 && this.left.length === 0
  }
}

/** 力道表要畫的東西（ASCII 的表身，加上下面的數字） */
export interface MeterText {
  lines: string[] // 表身：最上面是 100、最下面是 0
  percent: string // 例如 " 45%"
  speed: string // 例如 "23.5 km/h"
  last: string | null // 例如 "上次 45%"
}

/**
 * 力道表：越高越用力。每列再分 4 小格，左邊有刻度；
 * last 是上一球的力道，在表的右邊用 < 標出來，方便抓同樣的力道。
 */
export function meterText(p: number, rows: number, ballType: BallType, last: number | null = null): MeterText {
  const n = Math.max(4, Math.min(METER_ROWS, rows))
  const sub = METER_SUB.length
  const tick = n >= 20 ? 10 : n >= 8 ? 25 : 50 // 刻度每幾 % 標一次
  const rowOf = (v: number): number => Math.min(n - 1, Math.max(0, n - 1 - Math.trunc(v * n + 1e-9))) // 力道 v（0~1）落在第幾列（0 = 最上面）
  const labels = new Map<number, number>()
  for (let v = tick; v < 100; v += tick) labels.set(rowOf(v / 100), v)
  const lastRow = last === null ? -1 : rowOf(Math.min(last, 0.999))
  const lines = ['100+-----+']
  const fill = p * n
  for (let r = 0; r < n; r++) {
    const k = Math.min(sub, Math.max(0, pyRound((fill - (n - 1 - r)) * sub))) // 這一列填了幾小格（從下往上數）
    const ch = k ? METER_SUB[k - 1] : ' '
    const label = labels.has(r) ? `${String(labels.get(r)).padStart(2)}-` : '   '
    lines.push(`${label}|${ch.repeat(5)}|${r === lastRow ? '<' : ' '}`)
  }
  lines.push('  0+-----+')
  return {
    lines,
    percent: `${String(pyRound(p * 100)).padStart(3)}%`,
    speed: `${fmtFixed(ballType.speedAt(p) * 3.6, 1, 4)} km/h`,
    last: last === null ? null : `上次 ${String(pyRound(last * 100)).padStart(3)}%`,
  }
}

/** 結果框：打倒幾支，以及哪幾支還站著（從投球的地方看過去，1 號瓶在最前面）。 */
export function resultText(r: ShotResult): { title: string; pins: string[] } {
  let title: string
  if (r.strike) title = '全倒！'
  else if (r.gutter) title = '洗溝…'
  else if (r.knocked.length === 0) title = '一支都沒倒'
  else title = `打倒 ${r.knocked.length} 支，剩 ${r.left.length} 支`
  const mark = (i: number): string => (!r.rack.includes(i) ? ' ' : r.knocked.includes(i) ? '.' : 'O')
  const pins = [[6, 7, 8, 9], [3, 4, 5], [1, 2], [0]].map((row) => row.map(mark).join(' '))
  return { title, pins }
}

/** 球瓶區還沒算完時先播的記錄：只有球在球道上的部分，球瓶都還站在置瓶機擺好的地方。跟整球的記錄開頭一模一樣。 */
function laneOnly(start: Approach, pins: readonly PinBody[]): Recording {
  const poses = pins.map((pin) => pin.pose())
  return {
    balls: start.balls, poses: start.balls.map(() => poses), track: start.track,
    tHit: null, down: [], tDown: null, tEnd: start.t, gutter: false, knocks: [],
  }
}

export class Game {
  rules: Rules
  history: ShotResult[] = [] // 每一球的 ShotResult
  typeI = 0
  board = START_BOARD
  aim = 0.0 // 方向（度），正的往右
  phase: Phase = 'position'
  meterT0 = 0.0
  power: number | null = null
  throw: Throw | null = null
  replay: Replay | null = null
  result: ShotResult | null = null
  t0 = 0.0
  done = false
  tone = TONE
  hand: Hand = 'right' // 慣用手（網頁版才有，由畫面照玩家的設定改）：左手出手時側旋左右相反，見 BallType.throw()
  rack: readonly number[]
  private pending: Generator<void, Recording | null> | null = null // 出手後球瓶區還沒算完的部分（見 think()）

  constructor(
    public rng: Rng,
    rules: Rules | null = null,
    public clock: () => number = () => performance.now() / 1000,
  ) {
    this.rules = rules ?? new FreePlay()
    this.rack = this.rules.rack(this.history)
  }

  get ballType(): BallType {
    return BALL_TYPES[this.typeI]
  }

  /** 站位、方向能調的範圍（看玩法；一般的玩法跟 Python 版一樣） */
  get limits(): AimLimits {
    return this.rules.limits ?? AIM_LIMITS
  }

  // ── 按鍵 ──
  /** 處理一個按鍵；when 是按下的時間（秒；力道照這個時間算，不受畫面更新的節奏影響）。 */
  handle(key: string, when: number): void {
    const phase = this.phase
    if (key === 'q' || key === 'Q') {
      this.done = true
    } else if (key === 'c' || key === 'C') {
      this.tone = !this.tone
    } else if (key === 'tab' && (phase === 'position' || phase === 'direction')) {
      this.typeI = (this.typeI + 1) % BALL_TYPES.length
    } else if (phase === 'position') {
      const [lo, hi] = this.limits.boards
      if (key === 'left') this.board = Math.min(hi, this.board + 1) // 木板從右邊數，往左走號碼變大
      else if (key === 'right') this.board = Math.max(lo, this.board - 1)
      else if (key === 'space' || key === 'enter') this.phase = 'direction'
    } else if (phase === 'direction') {
      const lim = this.limits.aim
      if (key === 'left') this.aim = Math.max(-lim, round2(this.aim - AIM_STEP))
      else if (key === 'right') this.aim = Math.min(lim, round2(this.aim + AIM_STEP))
      else if (key === 'space' || key === 'enter') {
        this.phase = 'power'
        this.meterT0 = when
      } else if (key === 'esc' || key === 'backspace') this.phase = 'position'
    } else if (phase === 'power') {
      if ((key === 'space' || key === 'enter') && when - this.meterT0 >= POWER_DEBOUNCE) {
        this.release(powerMeter(when - this.meterT0))
      } else if (key === 'esc' || key === 'backspace') this.phase = 'direction'
    } else if (phase === 'rolling') {
      if ((key === 'space' || key === 'enter') && when - this.t0 >= SKIP_AFTER) {
        this.think()
        this.t0 = this.clock() - this.replay!.length - RESULT_DELAY // 跳過：直接看結果
      }
    } else if (phase === 'result') {
      if (key === 'space' || key === 'enter') this.nextThrow()
    }
  }

  /**
   * 出手：用物理模擬算出整球，之後照時間播放。
   * 球在球道上的部分很快（零點幾毫秒），算完馬上開始播；球瓶區的碰撞比較花時間（幾毫秒到幾十毫秒，手機上更久），
   * 一口氣算完畫面會頓一下，所以留給 think() 分到接下來的好幾格去算。球滾到球瓶前至少要將近兩秒，來得及算完；
   * 算完之前 result 是 null。
   */
  release(power: number): void {
    const bt = this.ballType
    const throw_ = bt.throw(power, this.rng, REV_SPEED, this.hand) // 含出手的小誤差
    const oil = laneOil(this.rng) // 這一球的油長度也略有不同
    const start = approach(throw_.ball(boardX(this.board), radians(this.aim)), oil)
    this.power = power
    this.throw = throw_
    // 置瓶機先擺好瓶（用到亂數，順序跟 playSteps() 自己擺一樣），先播的球道部分才畫得出擺好的位置
    const pins = rackPins(this.rng, this.rack)
    this.replay = new Replay(laneOnly(start, pins), bt) // 先播球在球道上的部分，球瓶區算完再換成整球
    this.result = null
    this.pending = playSteps(start, oil, this.rng, this.rack, null, undefined, pins)
    this.phase = 'rolling'
    this.t0 = this.clock() // 從這一刻開始播
  }

  /**
   * 接著算出手後還沒算完的球瓶區，算到 performance.now() 超過 until（毫秒）就先停，下一格再接著算；
   * 不傳 until 就一口氣算完。這段時間別的地方都不會用到 rng，所以分幾次算、結果都跟一口氣算完一樣。
   */
  think(until = Infinity): void {
    const steps = this.pending
    if (steps === null) return
    for (;;) {
      const r = steps.next()
      if (r.done) {
        const rec = r.value!
        this.pending = null
        this.replay = new Replay(rec, this.ballType)
        this.result = new ShotResult(this.ballType, this.throw!, this.board, this.aim, this.power!, this.rack, rec)
        return
      }
      if (until !== Infinity && performance.now() >= until) return
    }
  }

  nextThrow(): void {
    this.think() // 還沒算完就先算完（之後的亂數才會跟同樣的操作一樣）
    this.rack = this.rules.rack(this.history)
    this.replay = this.result = this.power = null
    this.phase = 'position'
  }

  update(now: number): void {
    if (this.pending !== null) {
      // 很慢的機器：球都滾到球瓶前了還沒算完，只好一口氣算完。
      // 這一格先不換到結果（讓 ui 有機會在 result 進到 history 之前處理它，例如一般比賽的 TenPin.settle()）
      if (now - this.t0 >= this.replay!.length) this.think()
      return
    }
    if (this.phase === 'rolling' && now - this.t0 >= this.replay!.length + RESULT_DELAY) {
      this.phase = 'result'
      this.history.push(this.result!)
    }
  }

  // ── 畫面 ──
  view(now: number): View {
    if (this.replay !== null) return this.replay.view(now - this.t0)
    const x0 = boardX(this.board)
    const guide = [x0, BALL_Z0, Math.tan(radians(this.aim)), GUIDE_LEN] as const
    return {
      cam: aimCamera(x0), ball: [x0, BALL_R, BALL_Z0], rots: [IDENTITY], poses: rackPoses(this.rack),
      holes: this.ballType.holes, guide, pit: PIT_Z, exactPins: true,
    }
  }

  /** 畫一格畫面（含 STRIKE!、GUTTER 大字；其他文字由網頁的 HTML 疊上去）。 */
  frame(fr: Frame, now: number): Grid {
    const grid = render(fr, this.view(now), this.tone)
    const word = this.bannerWord(now)
    if (word) putBanner(grid, word, this.bannerRow(fr.H))
    return grid
  }

  /** 大字從第幾列開始 */
  bannerRow(H: number): number {
    return Math.max(0, Math.trunc(H * 0.12))
  }

  /** 這一刻要不要畫大字：全倒時最後一支瓶倒下後閃幾下再停住；洗溝在球滾到一半之後出現。 */
  bannerWord(now: number): 'STRIKE!' | 'GUTTER' | null {
    if (this.replay === null || this.result === null) return null
    const T = now - this.t0
    if (this.result.strike) {
      const since = T - this.replay.rec.tDown! - 0.35
      return since > 0 && (since > 0.9 || Math.trunc(since / 0.15) % 2 === 0) ? 'STRIKE!' : null
    }
    if (this.result.gutter && T > this.replay.length * 0.6) return 'GUTTER'
    return null
  }

  /** 大字佔到第幾列（結果框要放在這下面） */
  bannerBottom(H: number): number {
    return this.bannerRow(H) + BANNER_ROWS
  }

  /** 步驟列，例如 "[1 站位]   2 方向    3 力道 " */
  stepsText(): string {
    return STEPS.map(([key, name], i) => (key === this.phase ? `[${i + 1} ${name}]` : ` ${i + 1} ${name} `)).join('  ')
  }

  aimText(): string {
    if (Math.abs(this.aim) < 1e-9) return '正前方'
    return `${this.aim > 0 ? '右' : '左'} ${Math.abs(this.aim).toFixed(1)} 度`
  }

  /** 出手後左上角的資訊：球種、球速、轉速 */
  shotText(): string | null {
    if (this.throw === null || this.replay === null) return null
    const th = this.throw
    return `${this.ballType.name}  ${fmtFixed(th.speed * 3.6, 1, 4)} km/h  ${fmtFixed((th.rev * 60) / (2 * Math.PI), 0, 3)} rpm`
  }

  /** 力道表現在的值：瞄準時是會跑的表，出手後停在那一球的力道 */
  meterValue(now: number): { p: number; last: number | null } | null {
    if (this.phase === 'power') {
      const last = this.history.length ? this.history[this.history.length - 1].power : null
      return { p: powerMeter(now - this.meterT0), last }
    }
    if ((this.phase === 'rolling' || this.phase === 'result') && this.power !== null) return { p: this.power, last: null }
    return null
  }
}
