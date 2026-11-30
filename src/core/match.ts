/**
 * 一般比賽：十格制計分。（網頁版才有，Python 版沒有；所以這裡沒有 Python 對照，測試在 tests/match.test.ts）
 *
 * 規則跟正式比賽一樣：
 *   - 一局 10 格。第 1～9 格：第一球全倒（X）這一格就結束；沒全倒就再丟一球打剩下的瓶，打光就是補中（/）
 *   - 第 10 格：全倒或補中可以多丟，最多 3 球；每次打光就重新擺滿十支瓶
 *   - 分數：全倒 = 10 + 後面兩球打倒的支數，補中 = 10 + 後面一球，其他就是這一格打倒的支數
 *
 * 照 game.ts 的 Rules 介面實作（每一球擺哪些瓶、右上角顯示什麼），Game 本身不用改。
 * 現在第幾格第幾球、這一球是不是重新擺滿，都從前面每一球的結果推回來，
 * 所以重來一局只要把 Game.history 清掉就好。
 */
import type { Game, Rules, ShotResult } from './game'
import { ALL_PINS } from './physics'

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
  total: number | null
}

/** 從每一球的結果推出：每一球是第幾格第幾球、下一球、每一格的累計分數。 */
export function progress(history: readonly Shot[]): Progress {
  const balls: Ball[] = []
  let next: Next = { frame: 0, ball: 0, fresh: true }
  for (const s of history) {
    if (next === null) break // 整局打完之後不會再丟（防呆）
    const b: Ball = { ...next, pins: s.rack.length - s.left.length, clear: s.left.length === 0 }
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
    const ms = p.balls.filter((b) => b.frame === f).map(mark)
    const slots = f < FRAMES - 1 ? (ms[0] === 'X' ? [' ', 'X'] : [ms[0], ms[1]]) : [ms[0], ms[1], ms[2]]
    return { marks: slots.map((m) => m ?? ' ').join(' '), total }
  })
}

/** 目前確定的總分（最後一格算得出來的累計分數） */
export function score(p: Progress): number {
  let s = 0
  for (const t of p.totals) if (t !== null) s = t
  return s
}

/** 一般比賽的規則。progress() 每一格畫面都會用到，所以記住上一次的結果，history 沒變就不重算。 */
export class TenPin implements Rules {
  name = '一般比賽'
  private memo: { history: readonly Shot[]; n: number; last: Shot | undefined; p: Progress } | null = null

  progress(history: readonly Shot[]): Progress {
    const last = history[history.length - 1]
    const m = this.memo
    if (m && m.history === history && m.n === history.length && m.last === last) return m.p
    const p = progress(history)
    this.memo = { history, n: history.length, last, p }
    return p
  }

  rack(history: readonly Shot[]): readonly number[] {
    const { next } = this.progress(history)
    return next === null || next.fresh ? ALL_PINS : history[history.length - 1].left
  }

  status(history: readonly Shot[]): string {
    const p = this.progress(history)
    if (p.next === null) return `比賽結束　${score(p)} 分`
    return `第 ${p.next.frame + 1} 格　第 ${p.next.ball + 1} 球`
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

/** 補中的 SPARE 大字：跟 Game.bannerWord 的 STRIKE! 一樣，最後一支瓶倒下後閃幾下再停住。 */
export function spareBanner(g: Game, now: number): boolean {
  const r = g.result
  if (g.replay === null || r === null || r.strike || r.left.length > 0 || r.knocked.length === 0) return false
  const since = now - g.t0 - g.replay.rec.tDown! - 0.35
  return since > 0 && (since > 0.9 || Math.trunc(since / 0.15) % 2 === 0)
}
