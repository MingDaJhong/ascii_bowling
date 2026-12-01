/**
 * 瞄準時畫面上寫的輔助文字（網頁版才有，Python 版沒有；測試在 tests/aim.test.ts）。
 *
 * 真的打球很少直接瞄球瓶（18 公尺外），而是瞄犯規線前大約 15 呎（4.6 公尺）的箭頭：
 * 7 支箭頭在第 5、10、15…35 片木板，「站第 20 片、瞄第 2 支箭頭」就是一條固定的路線。
 * 遊戲裡地上的瞄準線就是出手的方向，這裡算它經過箭頭那一排時在第幾片木板。
 *
 * 木板號碼照慣用手數：右手從右邊數、左手從左邊數（真的球館就是這樣說的）。
 * Game.board 一律從右邊數（跟 Python 版一樣），只有寫在畫面上時才換。
 */
import type { Hand } from './balls'
import { radians } from './py'
import { BALL_Z0, LANE_HW, boardOf, boardX } from './world'

export const BOARDS = 39 // 球道有幾片木板
export const ARROWS_AT = 4.57 // 箭頭那一排離犯規線多遠（公尺，15 呎）

/** 畫面上寫的木板號碼：左手從左邊數 */
export function shownBoard(board: number, hand: Hand): number {
  return hand === 'left' ? BOARDS + 1 - board : board
}

/** 瞄準線（出手的方向）經過箭頭那一排時在第幾片木板（從右邊數）；那裡已經在溝槽裡就是 null */
export function arrowBoard(board: number, aim: number): number | null {
  const x = boardX(board) + Math.tan(radians(aim)) * (ARROWS_AT - BALL_Z0)
  return Math.abs(x) > LANE_HW ? null : Math.min(BOARDS, Math.max(1, boardOf(x)))
}

/** 例如「瞄準：第 2 支箭頭」「瞄準：第 12 片板（第 2、3 支箭頭之間）」 */
export function aimTarget(board: number, aim: number, hand: Hand): string {
  const b = arrowBoard(board, aim)
  if (b === null) return '瞄準：溝槽'
  const n = shownBoard(b, hand)
  if (n % 5 === 0 && n >= 5 && n <= 35) return `瞄準：第 ${n / 5} 支箭頭`
  const k = Math.floor(n / 5)
  const where = k === 0 ? '第 1 支箭頭外側' : k >= 7 ? '第 7 支箭頭外側' : `第 ${k}、${k + 1} 支箭頭之間`
  return `瞄準：第 ${n} 片板（${where}）`
}
