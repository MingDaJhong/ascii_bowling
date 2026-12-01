/** 球瓶的小圖（HTML）：技術球的選單、遊戲裡瞄準時剩哪幾支都用這個。 */
import { h } from './stage'

const ROWS = [[6, 7, 8, 9], [3, 4, 5], [1, 2], [0]] // 從球員這邊看過去：最後一排在上面

/** 把 pins（0 是 1 號瓶）畫進 pre：擺著的瓶是 O（包在 .up 裡），沒擺的是 · */
export function pinArt(pre: HTMLElement, pins: readonly number[]): HTMLElement {
  pre.replaceChildren()
  ROWS.forEach((row, r) => {
    if (r > 0) pre.append('\n')
    pre.append(' '.repeat(r))
    row.forEach((p, k) => {
      if (k > 0) pre.append(' ')
      pre.append(pins.includes(p) ? h('span', { class: 'up' }, 'O') : '·')
    })
  })
  return pre
}
