/**
 * 一般比賽：十格制計分。（網頁版才有，Python 版沒有；所以這裡沒有 Python 對照，測試在 tests/match.test.ts）
 *
 * 規則跟正式比賽一樣：
 *   - 一局 10 格。第 1～9 格：第一球全倒（X）這一格就結束；沒全倒就再丟一球打剩下的瓶，打光就是補中（/）
 *   - 第 10 格：全倒或補中可以多丟，最多 3 球；每次打光就重新擺滿十支瓶
 *   - 分數：全倒 = 10 + 後面兩球打倒的支數，補中 = 10 + 後面一球，其他就是這一格打倒的支數
 *
 *
 * 技術球（網頁版自己加的，正式比賽沒有）：第一球打剩 core/spares.ts 表上的 split、第二球解掉，另外加分（techSpares()）。
 * 正式的分數完全不變，加分另外寫；記分表上照正式的寫法把 split 那一球圈起來。
 *
 * 照 game.ts 的 Rules 介面實作（每一球擺哪些瓶、右上角顯示什麼），Game 本身不用改。
 * 現在第幾格第幾球、這一球是不是重新擺滿，都從前面每一球的結果推回來，
 * 所以重來一局只要把 Game.history 清掉就好。
 */
import type { Game, Rules, ShotResult } from './game'
import { ALL_PINS } from './physics'
import { BONUS, findSplit, isSplit, type SpareSet } from './spares'

export const FRAMES = 10

/** 計分只需要知道每一球前擺了哪些瓶、剩下哪些（測試可以直接給這兩個） */
export type Shot = Pick<ShotResult, 'rack' | 'left'>

/** 一球在記分表上的位置和結果 */
export interface Ball {
  frame: number // 第幾格（0 起算）
  ball: number // 這一格的第幾球（0 起算）
  fresh: boolean // 這一球前是不是重新擺滿十支瓶：打光的話，擺滿的算全倒，沒擺滿的算補中
  pins: number // 打倒幾支
  clear: boolean // 打光了
  split: boolean // 擺滿十支打完，剩下的是 split（見 spares.ts 的 isSplit()）
}

/** 下一球是第幾格第幾球、要不要重新擺滿；整局打完是 null */
export type Next = Pick<Ball, 'frame' | 'ball' | 'fresh'> | null

export interface Progress {
  balls: Ball[]
  next: Next
  totals: (number | null)[] // 每一格的累計分數（一定 10 個）；還在等後面的球才能算的是 null
}

/** 記分表的一格 */
export interface SheetFrame {
  marks: string // 每一球的記號，用空白隔開；第 1～9 格 3 個字寬（全倒寫在右邊："  X"），第 10 格 5 個字寬
  slots: string[] // 同樣的記號一格一個（第 1～9 格 2 個、第 10 格 3 個）
  splits: boolean[] // 每一格記號是不是 split（要圈起來）
  total: number | null
}

/** 技術球：哪一格、哪一個球瓶陣、第幾球（history 的位置）解掉的、加幾分 */
export interface TechSpare {
  frame: number
  ball: number
  set: SpareSet
  points: number
}

/** 從每一球的結果推出：每一球是第幾格第幾球、下一球、每一格的累計分數。 */
export function progress(history: readonly Shot[]): Progress {
  const balls: Ball[] = []
  let next: Next = { frame: 0, ball: 0, fresh: true }
  for (const s of history) {
    if (next === null) break // 整局打完之後不會再丟（防呆）
    const b: Ball = { ...next, pins: s.rack.length - s.left.length, clear: s.left.length === 0, split: next.fresh && isSplit(s.left) }
    balls.push(b)
    next = advance(b, balls)
  }
  return { balls, next, totals: frameTotals(balls) }
}

/** 丟完 b 之後，下一球是什麼 */
function advance(b: Ball, balls: readonly Ball[]): Next {
  const { frame, ball } = b
  if (frame < FRAMES - 1) {
    // 第 1～9 格：第一球全倒、或丟完第二球，就換下一格
    if ((ball === 0 && b.clear) || ball === 1) return { frame: frame + 1, ball: 0, fresh: true }
    return { frame, ball: 1, fresh: false }
  }
  // 第 10 格：打光就重新擺滿；第一球全倒或前兩球補中，才有第三球
  if (ball === 0) return { frame, ball: 1, fresh: b.clear }
  if (ball === 1 && (balls[balls.length - 2].clear || b.clear)) return { frame, ball: 2, fresh: b.clear }
  return null
}

/** 每一格的累計分數。全倒、補中要等後面的球丟完才算得出來，算不出來的那一格（和後面每一格）是 null。 */
function frameTotals(balls: readonly Ball[]): (number | null)[] {
  const totals: (number | null)[] = []
  let total = 0
  let i = 0 // 這一格第一球的位置
  while (totals.length < FRAMES && i < balls.length) {
    const strike = balls[i].clear
    const spare = !strike && balls[i + 1]?.clear === true
    const count = strike || spare ? 3 : 2 // 這一格的分數要算幾球（第 10 格的加分球就是自己格子裡的球）
    if (i + count > balls.length) break
    for (let k = i; k < i + count; k++) total += balls[k].pins
    totals.push(total)
    i += strike ? 1 : 2
  }
  while (totals.length < FRAMES) totals.push(null)
  return totals
}

/** 一球的記號：X 全倒、/ 補中、- 一支都沒倒，其他是打倒幾支 */
export function mark(b: Ball): string {
  if (b.clear) return b.fresh ? 'X' : '/'
  return b.pins === 0 ? '-' : String(b.pins)
}

/** 記分表：十格，每格有每一球的記號和累計分數。 */
export function scoreSheet(p: Progress): SheetFrame[] {
  return p.totals.map((total, f) => {
    const bs = p.balls.filter((b) => b.frame === f)
    const ms = bs.map(mark)
    const pick = f < FRAMES - 1 ? (ms[0] === 'X' ? [-1, 0] : [0, 1]) : [0, 1, 2]
    const slots = pick.map((k) => ms[k] ?? ' ')
    return { marks: slots.join(' '), slots, splits: pick.map((k) => bs[k]?.split ?? false), total }
  })
}

/**
 * 技術球：擺滿十支的那一球打剩表上的 split（spares.ts 的 findSplit()），下一球（同一格、沒重新擺）解掉，就另外加分。
 * 加幾分看那個球瓶陣的難度（spares.ts 的 BONUS）；不在表上的 split（例如 2-3）不加。
 */
export function techSpares(history: readonly Shot[], p: Progress): TechSpare[] {
  const out: TechSpare[] = []
  for (let i = 0; i + 1 < p.balls.length; i++) {
    const b = p.balls[i]
    const n = p.balls[i + 1]
    if (!b.split || n.frame !== b.frame || n.fresh || !n.clear) continue
    const set = findSplit(history[i].left)
    if (set && BONUS[set.level] > 0) out.push({ frame: b.frame, ball: i + 1, set, points: BONUS[set.level] })
  }
  return out
}

/** 技術球一共加了幾分 */
export function techPoints(list: readonly TechSpare[]): number {
  return list.reduce((s, t) => s + t.points, 0)
}

/** 目前確定的總分（最後一格算得出來的累計分數） */
export function score(p: Progress): number {
  let s = 0
  for (const t of p.totals) if (t !== null) s = t
  return s
}

/** 一局的統計（打完才記進個人記錄，platform/records.ts） */
export interface MatchStats {
  score: number // 正式的總分
  tech: number // 技術球的加分（不算進 score）
  strikes: number // 全倒幾次
  strikeChances: number // 擺滿十支丟了幾球（第 10 格打光後重新擺滿的也算）
  spares: number // 補中幾次
  spareChances: number // 打剩下的瓶丟了幾球
}

/**
 * 一局的統計。全倒率照一般的算法：分母是「擺滿十支」的球，所以 12 個全倒是 12／12；
 * 補中率的分母是「打剩下的瓶」的球（第一球沒全倒的格子，第 10 格全倒後第二球沒打光的那一球也算）。
 */
export function matchStats(p: Progress, tech: readonly TechSpare[]): MatchStats {
  const s: MatchStats = { score: score(p), tech: techPoints(tech), strikes: 0, strikeChances: 0, spares: 0, spareChances: 0 }
  for (const b of p.balls) {
    if (b.fresh) {
      s.strikeChances++
      if (b.clear) s.strikes++
    } else {
      s.spareChances++
      if (b.clear) s.spares++
    }
  }
  return s
}

/**
 * 分享用的文字記分表：第一行是分數，下面三行是格數、每一球的記號、累計分數。
 * 每一格固定 3 個字寬、靠右（全倒是「  X」，跟記分表一樣寫在右邊），用 | 隔開，貼到等寬字型的地方會對齊。
 * 記號連在一起寫（「7/」，第 10 格「X81」）才放得進 3 個字；split 沒辦法圈，就不標。
 */
export function sheetText(p: Progress, tech: readonly TechSpare[]): string[] {
  const sheet = scoreSheet(p)
  const n = techPoints(tech)
  const extra = n > 0 ? `（技術球 +${n}）` : ''
  const head = p.next === null
    ? `一般比賽　${score(p)} 分${extra}${score(p) === 300 ? '　完美局！' : ''}`
    : `一般比賽　打到第 ${p.next.frame + 1} 格　目前 ${score(p)} 分${extra}`
  const row = (cells: string[]): string => `|${cells.map((c) => c.padStart(3)).join('|')}|`
  return [
    head,
    row(sheet.map((_, f) => String(f + 1))),
    row(sheet.map((f) => f.slots.join('').trimEnd())),
    row(sheet.map((f) => (f.total === null ? '' : String(f.total)))),
  ]
}

/** 一般比賽的規則。progress() 每一格畫面都會用到，所以記住上一次的結果，history 沒變就不重算。 */
export class TenPin implements Rules {
  name = '一般比賽'
  private memo: { history: readonly Shot[]; n: number; last: Shot | undefined; p: Progress; tech: TechSpare[] } | null = null

  progress(history: readonly Shot[]): Progress {
    return this.memoFor(history).p
  }

  /** 技術球的加分（見 techSpares()） */
  tech(history: readonly Shot[]): TechSpare[] {
    return this.memoFor(history).tech
  }

  private memoFor(history: readonly Shot[]): NonNullable<TenPin['memo']> {
    const last = history[history.length - 1]
    const m = this.memo
    if (m && m.history === history && m.n === history.length && m.last === last) return m
    const p = progress(history)
    this.memo = { history, n: history.length, last, p, tech: techSpares(history, p) }
    return this.memo
  }

  rack(history: readonly Shot[]): readonly number[] {
    const { next } = this.progress(history)
    return next === null || next.fresh ? ALL_PINS : history[history.length - 1].left
  }

  status(history: readonly Shot[]): string {
    const p = this.progress(history)
    const n = techPoints(this.tech(history))
    const tech = n > 0 ? `　技術球 +${n}` : ''
    if (p.next === null) return `比賽結束　${score(p)} 分${tech}`
    return `第 ${p.next.frame + 1} 格　第 ${p.next.ball + 1} 球${tech}`
  }

  over(history: readonly Shot[]): boolean {
    return this.progress(history).next === null
  }

  /**
   * 出手之後（結果還沒放進 history）修正「全倒」：ShotResult 只看擺了十支、全部打倒就算全倒，
   * 但第一球一支都沒倒、第二球打倒十支其實是補中。不修的話會出現 STRIKE! 大字。
   */
  settle(result: ShotResult, history: readonly Shot[]): void {
    const { next } = this.progress(history)
    if (next !== null && !next.fresh) result.strike = false
  }
}

/**
 * 到這一球為止連續幾次全倒（這一球不是全倒就是 0）。一般比賽、自由練習都能用。
 * current 是剛丟的這一球：還沒放進 history（滾球中）就接在後面算，已經放進去了（看結果時）就不重複算。
 * 一般比賽的 strike 要先用 TenPin.settle() 修正過（第一球一支都沒倒、第二球打倒十支是補中，不是全倒）。
 */
export function strikeStreak(history: readonly Pick<ShotResult, 'strike'>[], current: Pick<ShotResult, 'strike'> | null = null): number {
  let n = 0
  if (current !== null && history[history.length - 1] !== current) {
    if (!current.strike) return 0
    n = 1
  }
  for (let i = history.length - 1; i >= 0 && history[i].strike; i--) n++
  return n
}

/**
 * 連續全倒的大字：兩次 DOUBLE、三次以上 TURKEY!（火雞）。
 * 「火雞」是全世界通用的說法（日本也叫ターキー）：據說早年美國的球館在節慶時辦比賽，連續三次全倒就送一隻火雞。
 */
export function streakWord(n: number): 'DOUBLE' | 'TURKEY!' | null {
  return n >= 3 ? 'TURKEY!' : n === 2 ? 'DOUBLE' : null
}

/** 結果框的標題：全倒時看連續幾次 */
export function strikeTitle(n: number): string {
  if (n >= 3) return `火雞！連續 ${n} 次全倒`
  if (n === 2) return '全倒！連續 2 次（Double）'
  return '全倒！'
}

/** 補中的 SPARE 大字：跟 Game.bannerWord 的 STRIKE! 一樣，最後一支瓶倒下後閃幾下再停住。 */
export function spareBanner(g: Game, now: number): boolean {
  const r = g.result
  if (g.replay === null || r === null || r.strike || r.left.length > 0 || r.knocked.length === 0) return false
  const since = now - g.t0 - g.replay.rec.tDown! - 0.35
  return since > 0 && (since > 0.9 || Math.trunc(since / 0.15) % 2 === 0)
}
