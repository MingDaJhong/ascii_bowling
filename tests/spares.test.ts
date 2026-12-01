/**
 * 技術球（core/spares.ts）：split 的判斷、模板、練習模式的規則。網頁版才有的，沒有 Python 對照。
 */
import { describe, expect, it } from 'vitest'
import type { ShotResult } from '../src/core/game'
import { SPARES, SpareChallenge, findSplit, isSplit, spareById } from '../src/core/spares'

/** 瓶號（1 起算）→ 0 起算 */
const pins = (...ns: number[]): number[] => ns.map((n) => n - 1)

describe('是不是 split（isSplit）', () => {
  it('中間有倒掉的瓶：7-10、3-10、2-7、7-9、4-6、2-10', () => {
    for (const ns of [[7, 10], [3, 10], [2, 7], [7, 9], [4, 6], [2, 10], [4, 6, 7, 10]]) {
      expect(isSplit(pins(...ns)), ns.join('-')).toBe(true)
    }
  })

  it('同一排左右相鄰、前面的瓶倒了也算：5-6、2-3、7-8', () => {
    for (const ns of [[5, 6], [2, 3], [7, 8]]) expect(isSplit(pins(...ns)), ns.join('-')).toBe(true)
  })

  it('連在一起的不算：2-4-5-8、3-6-10、5-9、2-4', () => {
    for (const ns of [[2, 4, 5, 8], [3, 6, 10], [5, 9], [2, 4]]) expect(isSplit(pins(...ns)), ns.join('-')).toBe(false)
  })

  it('1 號瓶還在、只剩一支、全倒都不算', () => {
    expect(isSplit(pins(1, 2, 10))).toBe(false)
    expect(isSplit(pins(1, 7, 10))).toBe(false)
    expect(isSplit(pins(10))).toBe(false)
    expect(isSplit([])).toBe(false)
  })
})

describe('球瓶陣模板', () => {
  it('名字就是瓶號，不重複，瓶都在 1～10 號', () => {
    const ids = SPARES.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const s of SPARES) {
      expect(s.pins.map((p) => p + 1).join('-')).toBe(s.id)
      for (const p of s.pins) expect(p >= 0 && p < 10).toBe(true)
      expect(s.split).toBe(isSplit(s.pins))
    }
  })

  it('照難度排；有職業選手資料的 split 都在「困難」以上', () => {
    const levels = SPARES.map((s) => s.level)
    expect([...levels].sort()).toEqual(levels)
    for (const s of SPARES) if (s.split && s.real !== null && s.real < 5) expect(s.level, s.id).toBeGreaterThanOrEqual(3)
  })

  it('findSplit：順序不拘；不是 split 的模板（例如 Bucket）找不到', () => {
    expect(findSplit(pins(10, 7))?.id).toBe('7-10')
    expect(findSplit(pins(6, 4))?.id).toBe('4-6')
    expect(findSplit(pins(2, 4, 5, 8))).toBeNull()
    expect(findSplit(pins(1, 2, 10))).toBeNull()
    expect(findSplit(pins(2, 3))).toBeNull() // 是 split，但表上沒有
    expect(spareById('7-10')?.nick).toBe('Bedposts')
    expect(spareById('1-2-3')).toBeNull()
  })
})

describe('技術球的規則（SpareChallenge）', () => {
  it('每一球都擺同一組瓶；狀態列寫解掉幾次', () => {
    const rules = new SpareChallenge(spareById('7-10')!)
    const shot = (left: number[]): ShotResult => ({ rack: pins(7, 10), left } as unknown as ShotResult)
    const history = [shot(pins(10)), shot([]), shot(pins(7, 10))]
    expect(rules.rack()).toEqual(pins(7, 10))
    expect(rules.status(history)).toBe('7-10　解掉 1／3')
    expect(rules.status([])).toBe('7-10　解掉 0／0')
  })
})
