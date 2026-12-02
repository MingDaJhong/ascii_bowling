/**
 * 技術球：做好的球瓶陣模板，挑一個一直練。（網頁版才有，Python 版沒有；測試在 tests/spares.test.ts）
 *
 * 照 game.ts 的 Rules 介面實作：每一球都擺同一組瓶，站位、方向的範圍比一般的玩法寬（SPARE_LIMITS）。
 * 一般比賽也用這張表：第一球打剩的瓶跟表上哪一個 split 一樣，第二球解掉就另外加分（正式的分數不變，見 match.ts）。
 *
 * 職業選手的解掉率（real）：Slate 2015 年分析 PBA 從 2003 年起有逐格記錄的比賽（約 44.7 萬格、18 萬次補中機會），
 * 只列出至少出現 50 次的球瓶陣；這裡只寫那篇文章有公布數字的。7-10 是 0.7%、4-6 是 1.8%，
 * 所以這些陣型在遊戲裡也應該「幾乎解不掉，但不是不可能」（pnpm carry spares 量）。
 */
import type { Hand } from './balls'
import type { AimLimits, Rules, ShotResult } from './game'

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
  // 入門：補中的基本功（遊戲裡最好的打法 81～99%）
  set('10', 1, '', '右手球員最常剩、也最常漏的一支：從左邊斜斜丟過去'),
  set('7', 1, '', '左邊角落的一支：從右邊斜斜丟過去', 95),
  set('2-4-5-8', 1, 'Bucket', '四支擠成一個菱形，打 2 號瓶的正面'),
  set('3-5-6-9', 1, 'Bucket', '右邊的菱形，打 3 號瓶的正面'),
  // 普通（23～73%）
  set('1-2-10', 2, 'Washout', '1 號瓶還在，不算 split：從 1、2 號瓶的左邊打進去，讓瓶飛去撞 10 號'),
  set('3-10', 2, 'Baby split', '中間隔一支 6 號瓶：打在兩支中間'),
  set('2-7', 2, 'Baby split', '中間隔一支 4 號瓶：打在兩支中間'),
  set('3-7', 2, '', '打 3 號瓶的右邊，讓它往左斜斜飛過去撞 7 號'),
  set('2-10', 2, '', '打 2 號瓶的左邊，讓它往右斜斜飛過去撞 10 號'),
  set('5-7', 2, 'Dime store', '打 5 號瓶的右邊，讓它往左飛去撞 7 號'),
  set('5-10', 2, 'Dime store', '打 5 號瓶的左邊，讓它往右飛去撞 10 號'),
  // 困難（5～8%）：要讓一支瓶飛過去撞另一支
  set('4-7-10', 3, '', '4、7 號一起打掉，10 號要靠瓶子飛過去'),
  set('6-7-10', 3, '', '6、10 號一起打掉，7 號要靠瓶子飛過去'),
  // 幾乎不可能：同一排的 split，瓶要橫著滑過去
  set('8-10', 4, '', '同一排、中間隔一支：薄薄擦過一支的外側，讓它橫著滑過去', 3.1),
  set('7-9', 4, '', '同一排、中間隔一支：跟 8-10 一樣要讓瓶橫著滑過去', 2.6),
  set('4-6', 4, '', '同一排、中間隔一支 5 號瓶：擦過一支的外側，讓它橫著滑過去', 1.8),
  set('4-6-7-10', 4, 'Big four', '兩邊各兩支：打掉一邊，另一邊要靠瓶飛過去', 1.0),
  set('7-10', 4, 'Bedposts', '最有名的 split：兩支在最後一排的兩端，電視轉播上解掉的四次都是瓶從球坑彈回來', 0.7),
  set('4-6-7-8-10', 4, 'Greek church', '左邊三支、右邊兩支', 1.3),
  set('4-6-7-9-10', 4, 'Greek church', '左邊兩支、右邊三支：職業比賽裡最難解的陣型', 0.3),
]

/** 遊戲裡最好的打法：[球種（BallType.key）, 力道, 站第幾片（從右邊數，跟 Game.board 一樣）, 方向（度，往右為正）, 這樣丟解掉幾 %] */
export type Best = readonly [string, number, number, number, number]

/**
 * 每個球瓶陣在遊戲裡最好的打法（技術球選單的「提示」）：pnpm carry spares 量的（直球、力道 0.8、含出手誤差，最好的那組丟 400 球）。
 * 解掉 0% 的（同一排的 split）是「最常只剩一支」的打法。BEST_R 是右手、BEST_L 是左手（HAND=L）。
 * 物理、球改了要重跑，把輸出最後的「提示」那段貼過來；換別的球種、力道量（BALL=HOOK POWER=1）比較好的話，也可以貼那一行。
 */
export const BEST_R: Record<string, Best> = {
  '10': ['STRAIGHT', 0.8, 31, 2.2, 99.3],
  '7': ['STRAIGHT', 0.8, 14, -1.8, 98.0],
  '2-4-5-8': ['STRAIGHT', 0.8, 9, -1.4, 85.3],
  '3-5-6-9': ['STRAIGHT', 0.8, 12, -0.2, 81.3],
  '1-2-10': ['STRAIGHT', 0.8, 15, -0.8, 43.3],
  '3-10': ['STRAIGHT', 0.8, 32, 1.8, 71.5],
  '2-7': ['STRAIGHT', 0.8, 8, -1.8, 68.3],
  '3-7': ['STRAIGHT', 0.8, 26, 1.4, 30.0],
  '2-10': ['STRAIGHT', 0.8, 26, -0.4, 26.5],
  '5-7': ['STRAIGHT', 0.8, 7, -0.6, 23.3],
  '5-10': ['STRAIGHT', 0.8, 33, 0.6, 25.0],
  '4-7-10': ['STRAIGHT', 0.8, 28, -0.8, 6.3],
  '6-7-10': ['STRAIGHT', 0.8, 34, 2.6, 5.0],
  '8-10': ['STRAIGHT', 0.8, 17, -1.0, 0.3],
  '7-9': ['STRAIGHT', 0.8, 7, -0.6, 0.0],
  '4-6': ['STRAIGHT', 0.8, 8, 0.0, 0.0],
  '4-6-7-10': ['STRAIGHT', 0.8, 2, -2.8, 0.0],
  '7-10': ['STRAIGHT', 0.8, 7, -2.4, 0.0],
  '4-6-7-8-10': ['STRAIGHT', 0.8, 19, 1.2, 0.0],
  '4-6-7-9-10': ['STRAIGHT', 0.8, 3, -0.2, 0.0],
}
export const BEST_L: Record<string, Best> = {
  '10': ['STRAIGHT', 0.8, 26, 1.8, 98.5],
  '7': ['STRAIGHT', 0.8, 9, -2.2, 99.5],
  '2-4-5-8': ['STRAIGHT', 0.8, 16, -0.8, 82.8],
  '3-5-6-9': ['STRAIGHT', 0.8, 3, -1.0, 81.3],
  '1-2-10': ['STRAIGHT', 0.8, 22, -0.2, 48.8],
  '3-10': ['STRAIGHT', 0.8, 34, 2.0, 73.3],
  '2-7': ['STRAIGHT', 0.8, 11, -1.6, 70.8],
  '3-7': ['STRAIGHT', 0.8, 23, 1.2, 30.5],
  '2-10': ['STRAIGHT', 0.8, 30, 0.0, 27.0],
  '5-7': ['STRAIGHT', 0.8, 6, -0.8, 23.3],
  '5-10': ['STRAIGHT', 0.8, 27, 0.2, 23.8],
  '4-7-10': ['STRAIGHT', 0.8, 26, -0.8, 6.0],
  '6-7-10': ['STRAIGHT', 0.8, 17, 1.2, 7.5],
  '8-10': ['STRAIGHT', 0.8, 26, 0.0, 0.3],
  '7-9': ['STRAIGHT', 0.8, 29, -0.6, 0.5],
  '4-6': ['STRAIGHT', 0.8, 25, -0.8, 0.0],
  '4-6-7-10': ['STRAIGHT', 0.8, 12, -1.0, 0.0],
  '7-10': ['STRAIGHT', 0.8, 31, 2.2, 0.0],
  '4-6-7-8-10': ['STRAIGHT', 0.8, 37, 0.2, 0.3],
  '4-6-7-9-10': ['STRAIGHT', 0.8, 32, -0.4, 0.5],
}

export function bestShot(id: string, hand: Hand): Best | null {
  return (hand === 'left' ? BEST_L : BEST_R)[id] ?? null
}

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

/**
 * 技術球的站位、方向範圍：比一般的玩法（5～35 片、±3°）寬。真實的球員可以站到助走道的最邊邊、往斜角丟，
 * 一般的範圍只夠打全倒；補角落的瓶、split 要從另一邊斜斜丟過去，多出來的這些角度才用得到（多出來的大多是掉溝）。
 * 1 片、39 片是球道最邊邊的木板，球心還在球道上。
 */
export const SPARE_LIMITS: AimLimits = { boards: [1, 39], aim: 5.0 }

/** 技術球的規則：每一球都擺同一組瓶。 */
export class SpareChallenge implements Rules {
  name: string
  limits = SPARE_LIMITS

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
