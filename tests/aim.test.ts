/** 瞄準時畫面上寫的輔助文字（core/aim.ts，網頁版才有）：木板照慣用手數、瞄準線經過第幾支箭頭 */
import { describe, expect, it } from 'vitest'
import { aimTarget, arrowBoard, shownBoard } from '../src/core/aim'

describe('木板號碼', () => {
  it('右手從右邊數、左手從左邊數；中間都是第 20 片', () => {
    expect(shownBoard(5, 'right')).toBe(5)
    expect(shownBoard(5, 'left')).toBe(35)
    expect(shownBoard(20, 'left')).toBe(20)
  })
})

describe('瞄準線經過第幾支箭頭', () => {
  it('直直丟出去，箭頭那裡就是站的那片木板', () => {
    for (let b = 1; b <= 39; b++) expect(arrowBoard(b, 0)).toBe(b)
    expect(aimTarget(20, 0, 'right')).toBe('瞄準：第 4 支箭頭')
    expect(aimTarget(10, 0, 'right')).toBe('瞄準：第 2 支箭頭')
    expect(aimTarget(10, 0, 'left')).toBe('瞄準：第 6 支箭頭')
  })

  it('不在箭頭上的話寫第幾片板、在哪兩支之間', () => {
    expect(aimTarget(12, 0, 'right')).toBe('瞄準：第 12 片板（第 2、3 支箭頭之間）')
    expect(aimTarget(12, 0, 'left')).toBe('瞄準：第 28 片板（第 5、6 支箭頭之間）')
    expect(aimTarget(3, 0, 'right')).toBe('瞄準：第 3 片板（第 1 支箭頭外側）')
    expect(aimTarget(37, 0, 'right')).toBe('瞄準：第 37 片板（第 7 支箭頭外側）')
  })

  it('往右丟，箭頭那裡的木板號碼變小（從右邊數）；丟出球道就是溝槽', () => {
    expect(arrowBoard(20, 1)!).toBeLessThan(20)
    expect(arrowBoard(20, -1)!).toBeGreaterThan(20)
    expect(arrowBoard(5, 3)).toBeNull()
    expect(aimTarget(5, 3, 'right')).toBe('瞄準：溝槽')
  })
})
