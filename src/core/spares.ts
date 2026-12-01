/**
 * 技術球：做好的球瓶陣模板，挑一個一直練。（網頁版才有，Python 版沒有；測試在 tests/spares.test.ts）
 *
 * 照 game.ts 的 Rules 介面實作（每一球都擺同一組瓶），Game 本身不用改。
 * 一般比賽也用這張表：第一球打剩的瓶跟表上哪一個 split 一樣，第二球解掉就另外加分（正式的分數不變，見 match.ts）。
 *
 * 職業選手的解掉率（real）：Slate 2015 年分析 PBA 從 2003 年起有逐格記錄的比賽（約 44.7 萬格、18 萬次補中機會），
 * 只列出至少出現 50 次的球瓶陣；這裡只寫那篇文章有公布數字的。7-10 是 0.7%、4-6 是 1.8%，
 * 所以這些陣型在遊戲裡也應該「幾乎解不掉，但不是不可能」（pnpm carry spares 量）。
 */
import type { Rules, ShotResult } from './game'

export interface SpareSet {
  id: string // 用瓶號寫的名字，也是網址（#/spare/7-10）
  pins: readonly number[] // 擺哪幾支（0 是 1 號瓶）
  nick: string // 外號（英文的俗稱比較通用）
  note: string // 一句話說明
  split: boolean // 是不是 split（見 isSplit()）；一般比賽只有 split 解掉才加分
  level: 1 | 2 | 3 | 4 // 難度：1 入門、2 普通、3 困難、4 幾乎不可能
  real: number | null // 職業選手的解掉率（%），沒有資料是 null
}

/** 每一排的瓶（0 起算）：第 r 排第 c 支的正後方是第 r+1 排的第 c、c+1 支 */
const ROWS: readonly (readonly number[])[] = [[0], [1, 2], [3, 4, 5], [6, 7, 8, 9]]
const NEIGHBORS: number[][] = Array.from({ length: 10 }, () => [])
ROWS.forEach((row, r) => {
  if (r + 1 >= ROWS.length) return
  row.forEach((pin, c) => {
    for (const back of [ROWS[r + 1][c], ROWS[r + 1][c + 1]]) {
      NEIGHBORS[pin].push(back)
      NEIGHBORS[back].push(pin)
    }
  })
})

/**
 * 是不是 split（正式的定義，USBC）：第一球之後 1 號瓶倒了，剩下兩支以上，而且
 * 剩下的瓶之間有倒掉的瓶（例如 7-9、3-10），或是兩支瓶正前方的瓶倒了（例如 5-6）。
 * 換個說法：只有前後排斜對角相鄰才算連在一起（同一排左右相鄰的 5-6 中間雖然沒空，前面的 3 號瓶倒了，還是 split），
 * 剩下的瓶分成兩群以上就是 split。
 */
export function isSplit(left: readonly number[]): boolean {
  if (left.length < 2 || left.includes(0)) return false
  const up = new Set(left)
  const seen = new Set([left[0]])
  const todo = [left[0]]
  while (todo.length) {
    for (const nb of NEIGHBORS[todo.pop()!]) {
      if (up.has(nb) && !seen.has(nb)) {
        seen.add(nb)
        todo.push(nb)
      }
    }
  }
  return seen.size < up.size
}

/** 瓶號字串 → 0 起算的瓶 */
const P = (id: string): number[] => id.split('-').map((s) => Number(s) - 1)

const set = (id: string, level: SpareSet['level'], nick: string, note: string, real: number | null = null): SpareSet =>
  ({ id, pins: P(id), nick, note, split: isSplit(P(id)), level, real })

/**
 * 球瓶陣模板，照難度排。難度照 pnpm carry spares 在遊戲裡量到的解掉率（最好的站位＋方向、含出手誤差）分：
 *   入門 八成以上、普通 兩成到八成、困難 3% 到兩成、幾乎不可能 不到 3%（職業選手在比賽裡也都不到 3%）
 */
export const SPARES: readonly SpareSet[] = [
  // 入門：補中的基本功（遊戲裡最好的打法 82～99%）
  set('10', 1, '', '右手球員最常剩、也最常漏的一支：從左邊斜斜丟過去'),
  set('7', 1, '', '左邊角落的一支：從右邊斜斜丟過去', 95),
  set('2-4-5-8', 1, 'Bucket', '四支擠成一個菱形，打 2 號瓶的正面'),
  set('3-5-6-9', 1, 'Bucket', '右邊的菱形，打 3 號瓶的正面'),
  // 普通（22～69%）
  set('1-2-10', 2, 'Washout', '1 號瓶還在，不算 split：從 1、2 號瓶的左邊打進去，讓瓶飛去撞 10 號'),
  set('3-10', 2, 'Baby split', '中間隔一支 6 號瓶：打在兩支中間'),
  set('2-7', 2, 'Baby split', '中間隔一支 4 號瓶：打在兩支中間'),
  set('3-7', 2, '', '打 3 號瓶的右邊，讓它往左斜斜飛過去撞 7 號'),
  set('2-10', 2, '', '打 2 號瓶的左邊，讓它往右斜斜飛過去撞 10 號'),
  set('5-7', 2, 'Dime store', '打 5 號瓶的右邊，讓它往左飛去撞 7 號'),
  set('5-10', 2, 'Dime store', '打 5 號瓶的左邊，讓它往右飛去撞 10 號'),
  // 困難（5～7%）：要讓一支瓶飛過去撞另一支
  set('4-7-10', 3, '', '4、7 號一起打掉，10 號要靠瓶子飛過去'),
  set('6-7-10', 3, '', '6、10 號一起打掉，7 號要靠瓶子飛過去'),
  // 幾乎不可能：同一排的 split，瓶要橫著滑過去
  set('8-10', 4, '', '同一排、中間隔一支：薄薄擦過一支的外側，讓它橫著滑過去', 3.1),
  set('7-9', 4, '', '同一排、中間隔一支：跟 8-10 一樣要讓瓶橫著滑過去', 2.6),
  set('4-6', 4, '', '同一排、中間隔一支 5 號瓶：擦過一支的外側，讓它橫著滑過去', 1.8),
  set('4-6-7-10', 4, 'Big four', '兩邊各兩支：打掉一邊，另一邊要靠瓶飛過去', 1.0),
  set('7-10', 4, 'Bedposts', '最有名的 split：兩支在最後一排的兩端，只能讓一支瓶橫著飛過去', 0.7),
  set('4-6-7-8-10', 4, 'Greek church', '左邊三支、右邊兩支', 1.3),
  set('4-6-7-9-10', 4, 'Greek church', '左邊兩支、右邊三支：職業比賽裡最難解的陣型', 0.3),
]

export const LEVEL_NAME: Record<SpareSet['level'], string> = { 1: '入門', 2: '普通', 3: '困難', 4: '幾乎不可能' }

/** 一般比賽解掉表上的 split 另外加幾分（照難度；入門的都不是 split）。正式的分數不變，見 match.ts 的 techSpares() */
export const BONUS: Record<SpareSet['level'], number> = { 1: 0, 2: 5, 3: 10, 4: 30 }

export function spareById(id: string): SpareSet | null {
  return SPARES.find((s) => s.id === id) ?? null
}

/** 這一組剩下的瓶是表上的哪一個 split（沒有就是 null；順序不拘） */
export function findSplit(left: readonly number[]): SpareSet | null {
  const key = [...left].sort((a, b) => a - b).join(',')
  return SPARES.find((s) => s.split && [...s.pins].sort((a, b) => a - b).join(',') === key) ?? null
}

/** 這一球有沒有把擺著的瓶全打光 */
export function cleared(shot: Pick<ShotResult, 'left'>): boolean {
  return shot.left.length === 0
}

/** 技術球的規則：每一球都擺同一組瓶。 */
export class SpareChallenge implements Rules {
  name: string

  constructor(public set: SpareSet) {
    this.name = `技術球 ${set.id}`
  }

  rack(): readonly number[] {
    return this.set.pins
  }

  status(history: readonly ShotResult[]): string {
    const made = history.filter(cleared).length
    return `${this.set.id}　解掉 ${made}／${history.length}`
  }
}
