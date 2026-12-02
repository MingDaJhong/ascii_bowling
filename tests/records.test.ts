/**
 * 個人記錄（platform/records.ts）。Node 沒有 localStorage，記錄只留在記憶體裡（跟私密瀏覽一樣），所以可以直接測。
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { MatchStats } from '../src/core/match'
import { addMatchGame, matchRecord, matchSummary } from '../src/platform/records'

const game = (score: number, strikes: number, strikeChances: number, spares: number, spareChances: number): MatchStats =>
  ({ score, tech: 0, strikes, strikeChances, spares, spareChances })

describe('一般比賽的個人記錄', () => {
  it('還沒打完過一局：沒有記錄的字', () => {
    expect(matchSummary(matchRecord())).toBeNull()
  })

  it('記每一局：最高分、平均（無條件捨去）、全倒率、補中率；第一局不算破紀錄', () => {
    expect(addMatchGame(game(150, 4, 12, 3, 8)).best).toBe(false)
    expect(addMatchGame(game(120, 2, 11, 5, 9)).best).toBe(false)
    expect(addMatchGame(game(167, 6, 13, 2, 7)).best).toBe(true)
    expect(addMatchGame(game(167, 0, 10, 0, 10)).best).toBe(false) // 平手不算破紀錄
    const r = matchRecord()
    expect(r).toMatchObject({ games: 4, best: 167, total: 604 })
    // 平均 604 / 4 = 151；全倒 12／46 = 26%，補中 10／34 = 29%
    expect(matchSummary(r)).toBe('4 局　最高 167　平均 151　全倒率 26%　補中率 29%')
  })
})

describe('有 localStorage 的時候', () => {
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage
  })

  it('每次都重新讀：另一個分頁記的局不會被蓋掉', () => {
    const store = new Map<string, string>()
    ;(globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    }
    addMatchGame(game(100, 1, 10, 1, 9))
    // 另一個分頁打完一局（直接改 localStorage）
    const other = JSON.parse(store.get('ascii-bowling.match')!) as Record<string, number>
    store.set('ascii-bowling.match', JSON.stringify({ ...other, games: 2, best: 200, total: 300 }))
    expect(addMatchGame(game(150, 2, 10, 2, 8)).best).toBe(false)
    expect(matchRecord()).toMatchObject({ games: 3, best: 200, total: 450 })
  })
})
