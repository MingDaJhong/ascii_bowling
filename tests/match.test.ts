/**
 * 一般比賽的計分（core/match.ts）。這是網頁版才有的，沒有 Python 對照，改用已知答案的局來檢查。
 */
import { describe, expect, it } from 'vitest'
import { FRAMES, TenPin, progress, score, scoreSheet, type Shot } from '../src/core/match'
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
