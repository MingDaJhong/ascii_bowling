/**
 * 一般比賽的計分（core/match.ts）。這是網頁版才有的，沒有 Python 對照，改用已知答案的局來檢查。
 */
import { describe, expect, it } from 'vitest'
import { FRAMES, TenPin, matchStats, progress, score, scoreSheet, sheetText, strikeStreak, strikeTitle, streakWord, techPoints, techSpares, type Shot } from '../src/core/match'
import { ALL_PINS } from '../src/core/physics'

/**
 * 照規則一球一球丟：每一球擺什麼瓶由 TenPin.rack() 決定（跟遊戲裡一樣），打倒的是擺著的前 n 支。
 * rolls 是每一球打倒幾支。
 */
function bowl(rolls: number[]): { rules: TenPin; history: Shot[] } {
  const rules = new TenPin()
  const history: Shot[] = []
  for (const n of rolls) {
    expect(rules.over(history), `第 ${history.length + 1} 球之前整局就打完了`).toBe(false)
    const rack = [...rules.rack(history)]
    expect(n, '打倒的支數比擺著的多').toBeLessThanOrEqual(rack.length)
    history.push({ rack, left: rack.slice(n) })
  }
  return { rules, history }
}

const totals = (h: Shot[]): (number | null)[] => progress(h).totals
const marks = (h: Shot[]): string[] => scoreSheet(progress(h)).map((f) => f.marks)

describe('一般比賽的計分', () => {
  it('經典的範例：X 7/ 9- X -8 8/ -6 X X X81 = 167', () => {
    const { rules, history } = bowl([10, 7, 3, 9, 0, 10, 0, 8, 8, 2, 0, 6, 10, 10, 10, 8, 1])
    expect(totals(history)).toEqual([20, 39, 48, 66, 74, 84, 90, 120, 148, 167])
    expect(marks(history)).toEqual(['  X', '7 /', '9 -', '  X', '- 8', '8 /', '- 6', '  X', '  X', 'X 8 1'])
    expect(rules.over(history)).toBe(true)
    expect(rules.status(history)).toBe('比賽結束　167 分')
  })

  it('滿分：12 個全倒 = 300', () => {
    const { rules, history } = bowl(Array(12).fill(10))
    expect(score(progress(history))).toBe(300)
    expect(marks(history)[FRAMES - 1]).toBe('X X X')
    expect(rules.over(history)).toBe(true)
  })

  it('每一格都 5 / 補中，最後一球 5 = 150', () => {
    const { rules, history } = bowl(Array(21).fill(5))
    expect(score(progress(history))).toBe(150)
    expect(rules.over(history)).toBe(true)
  })

  it('全部洗溝：20 球、0 分', () => {
    const { rules, history } = bowl(Array(20).fill(0))
    expect(score(progress(history))).toBe(0)
    expect(marks(history)[0]).toBe('- -')
    expect(rules.over(history)).toBe(true)
  })

  it('第 10 格沒有全倒也沒有補中，丟兩球就結束', () => {
    const { rules, history } = bowl([...Array(18).fill(0), 9, 0])
    expect(rules.over(history)).toBe(true)
    expect(marks(history)[FRAMES - 1]).toBe('9 -  ')
  })

  it('全倒、補中要等後面的球丟完才有分數', () => {
    expect(totals(bowl([10]).history)[0]).toBeNull()
    expect(totals(bowl([10, 3]).history)[0]).toBeNull()
    expect(totals(bowl([10, 3, 4]).history).slice(0, 2)).toEqual([17, 24])
    expect(totals(bowl([6, 4]).history)[0]).toBeNull()
    expect(totals(bowl([6, 4, 2]).history)[0]).toBe(12)
    // 前一格還沒算出來，後面的格子就算打完也先不顯示累計
    expect(totals(bowl([10, 3, 4, 10, 10]).history).slice(0, 4)).toEqual([17, 24, null, null])
  })

  it('第二球打剩下的瓶，全倒或換下一格就重新擺滿', () => {
    const rules = new TenPin()
    const first: Shot = { rack: [...ALL_PINS], left: [6, 9] }
    expect(rules.rack([first])).toEqual([6, 9])
    expect(rules.rack([first, { rack: [6, 9], left: [9] }])).toEqual(ALL_PINS)
    expect(rules.rack([{ rack: [...ALL_PINS], left: [] }])).toEqual(ALL_PINS)
    expect(rules.status([first])).toBe('第 1 格　第 2 球')
  })

  it('第 10 格：全倒之後重新擺滿，第二球沒打光的話第三球打剩下的', () => {
    const { rules, history } = bowl([...Array(18).fill(0), 10, 7])
    expect(rules.rack(history)).toEqual(history[history.length - 1].left)
    expect(rules.status(history)).toBe('第 10 格　第 3 球')
    const done = bowl([...Array(18).fill(0), 10, 7, 3]).history
    expect(marks(done)[FRAMES - 1]).toBe('X 7 /')
    expect(totals(done)[FRAMES - 1]).toBe(20)
  })

  it('第一球一支都沒倒、第二球打倒十支是補中，不是全倒', () => {
    const { rules, history } = bowl([0, 10, 5, 0])
    expect(marks(history).slice(0, 2)).toEqual(['- /', '5 -'])
    expect(totals(history).slice(0, 2)).toEqual([15, 20])
    // 遊戲裡的 ShotResult 只看「擺了十支、全倒」，要靠 settle() 改回來
    const result = { strike: true }
    rules.settle(result as never, history.slice(0, 1))
    expect(result.strike).toBe(false)
    const fresh = { strike: true }
    rules.settle(fresh as never, [])
    expect(fresh.strike).toBe(true)
  })
})

describe('一局的統計和分享用的記分表', () => {
  it('經典的範例：全倒 5／11、補中 2／6', () => {
    // X 7/ 9- X -8 8/ -6 X X X81：擺滿十支丟了 11 球（第 10 格的 X 之後又擺滿一次），打剩下的瓶 6 球
    const { rules, history } = bowl([10, 7, 3, 9, 0, 10, 0, 8, 8, 2, 0, 6, 10, 10, 10, 8, 1])
    const p = progress(history)
    expect(matchStats(p, rules.tech(history))).toEqual({ score: 167, tech: 0, strikes: 5, strikeChances: 11, spares: 2, spareChances: 6 })
    expect(sheetText(p, [])).toEqual([
      '一般比賽　167 分',
      '|  1|  2|  3|  4|  5|  6|  7|  8|  9| 10|',
      '|  X| 7/| 9-|  X| -8| 8/| -6|  X|  X|X81|',
      '| 20| 39| 48| 66| 74| 84| 90|120|148|167|',
    ])
  })

  it('滿分：全倒 12／12，寫完美局', () => {
    const { rules, history } = bowl(Array(12).fill(10))
    const s = matchStats(progress(history), rules.tech(history))
    expect([s.strikes, s.strikeChances, s.spareChances]).toEqual([12, 12, 0])
    expect(sheetText(progress(history), [])[0]).toBe('一般比賽　300 分　完美局！')
  })

  it('第 10 格全倒後第二球沒打光，第三球算補中的機會', () => {
    const { rules, history } = bowl([...Array(18).fill(0), 10, 7, 3])
    const s = matchStats(progress(history), rules.tech(history))
    expect([s.strikes, s.strikeChances, s.spares, s.spareChances]).toEqual([1, 11, 1, 10])
  })

  it('打到一半：寫打到第幾格，還沒丟的格子空白', () => {
    const { history } = bowl([10, 7])
    const t = sheetText(progress(history), [])
    expect(t[0]).toBe('一般比賽　打到第 2 格　目前 0 分')
    expect(t[2]).toBe('|  X|  7|   |   |   |   |   |   |   |   |')
    expect(t[3]).toBe('|   |   |   |   |   |   |   |   |   |   |')
  })
})

describe('連續全倒（DOUBLE、火雞）', () => {
  const s = (strike: boolean): { strike: boolean } => ({ strike })

  it('滾球中（這一球還沒放進 history）：接在後面算', () => {
    const h = [s(false), s(true), s(true)]
    expect(strikeStreak(h, s(true))).toBe(3)
    expect(strikeStreak(h, s(false))).toBe(0)
    expect(strikeStreak([], s(true))).toBe(1)
  })

  it('看結果時（這一球已經在 history 裡）：不重複算', () => {
    const cur = s(true)
    const h = [s(true), s(false), s(true), cur]
    expect(strikeStreak(h, cur)).toBe(2)
    expect(strikeStreak(h)).toBe(2)
    const miss = s(false)
    expect(strikeStreak([s(true), s(true), miss], miss)).toBe(0)
  })

  it('兩次 DOUBLE、三次以上 TURKEY!', () => {
    expect([1, 2, 3, 4, 12].map(streakWord)).toEqual([null, 'DOUBLE', 'TURKEY!', 'TURKEY!', 'TURKEY!'])
    expect(strikeTitle(3)).toBe('火雞！連續 3 次全倒')
  })

  it('一般比賽：補中（第一球沒倒、第二球打倒十支）會中斷連續全倒', () => {
    const rules = new TenPin()
    const history: (Shot & { strike: boolean })[] = []
    for (const n of [10, 10, 0, 10, 10]) {
      const rack = [...rules.rack(history)]
      const shot = { rack, left: rack.slice(n), strike: rack.length === 10 && n === 10 } // 跟 ShotResult 一樣
      rules.settle(shot as never, history)
      history.push(shot)
    }
    expect(history.map((h) => h.strike)).toEqual([true, true, false, false, true])
    expect(strikeStreak(history)).toBe(1)
  })
})

describe('split、技術球（正式的分數不變，另外加分）', () => {
  /** 照規則丟，每一球直接指定剩下哪些瓶（瓶號 1 起算） */
  function play(lefts: number[][]): { rules: TenPin; history: Shot[] } {
    const rules = new TenPin()
    const history: Shot[] = []
    for (const left of lefts) {
      const rack = [...rules.rack(history)]
      const l = left.map((n) => n - 1)
      for (const p of l) expect(rack.includes(p), `${p + 1} 號瓶沒擺`).toBe(true)
      history.push({ rack, left: l })
    }
    return { rules, history }
  }

  it('第一球剩 split 的那一球要圈起來；1 號瓶還在、或第二球剩的不算', () => {
    const { history } = play([[7, 10], [10], [1, 7, 10], [], [2, 3], [2]])
    const sheet = scoreSheet(progress(history))
    expect(sheet.slice(0, 3).map((f) => f.splits)).toEqual([[true, false], [false, false], [true, false]])
    expect(sheet[0].slots).toEqual(['8', '1'])
  })

  it('解掉表上的 split 另外加分，正式的分數照算；沒解掉、不在表上的不加', () => {
    // 第 1 格 7-10 解掉、第 2 格 4-6 沒解掉、第 3 格 2-3（是 split，但不在表上）解掉
    const { rules, history } = play([[7, 10], [], [4, 6], [6], [2, 3], []])
    const p = progress(history)
    expect(p.totals.slice(0, 2)).toEqual([18, 27]) // 補中 10 + 下一球 8；9
    const tech = techSpares(history, p)
    expect(tech.map((t) => [t.frame, t.set.id, t.ball])).toEqual([[0, '7-10', 1]])
    expect(techPoints(tech)).toBe(tech[0].points)
    expect(tech[0].points).toBeGreaterThan(0)
    expect(rules.status(history)).toBe(`第 4 格　第 1 球　技術球 +${tech[0].points}`)
  })

  it('第 10 格：全倒之後重新擺滿，剩 split 再解掉也算', () => {
    const { history } = play([...Array.from({ length: 9 }, (): number[] => []), [], [4, 6], []])
    const p = progress(history)
    expect(p.next).toBeNull()
    expect(scoreSheet(p)[FRAMES - 1].splits).toEqual([false, true, false])
    expect(techSpares(history, p).map((t) => [t.frame, t.set.id])).toEqual([[9, '4-6']])
  })
})
