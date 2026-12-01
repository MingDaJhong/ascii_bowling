/**
 * 技術球的選單：挑一個做好的球瓶陣（core/spares.ts 的 SPARES）一直練。
 * 照難度分組，每一個有瓶的小圖、外號、說明、職業選手的解掉率、自己的記錄（platform/records.ts）。
 *
 *   鍵盤  ↑↓ 選擇、Enter 開始、Esc／Q 回主選單；上次練的那一個會先選好
 *   觸控  直接點；清單比畫面長的話可以上下捲（所以用連結的 click，不用碰到就觸發的 bindButton，捲動時才不會誤點）
 *
 * 背景跟主選單一樣是淡淡的波紋。
 */
import { CHARS, SPEED, render } from '../core/wave'
import { LEVEL_NAME, SPARES, type SpareSet } from '../core/spares'
import { lastSpare, spareRecord } from '../platform/records'
import { WAVE_TINT, type Navigate, type Scene } from './scene'
import { Stage, h } from './stage'

/** 瓶的小圖（從球員這邊看過去：最後一排在上面）；擺著的瓶是 O，沒擺的是 · */
function pinArt(set: SpareSet): HTMLPreElement {
  const pre = h('pre', { class: 'spare-pins', 'aria-hidden': 'true' })
  const rows = [[6, 7, 8, 9], [3, 4, 5], [1, 2], [0]]
  rows.forEach((row, r) => {
    if (r > 0) pre.append('\n')
    pre.append(' '.repeat(r))
    row.forEach((p, k) => {
      if (k > 0) pre.append(' ')
      pre.append(set.pins.includes(p) ? h('span', { class: 'up' }, 'O') : '·')
    })
  })
  return pre
}

/** 職業選手的解掉率、自己的記錄 */
function stats(set: SpareSet): string {
  const r = spareRecord(set.id)
  const parts: string[] = []
  if (set.real !== null) parts.push(`職業選手 ${set.real}%`)
  parts.push(r.tries > 0 ? `你 ${r.made}／${r.tries}` : '還沒練過')
  return parts.join('　')
}

export class SpareScene implements Scene {
  readonly title = '技術球'
  readonly root: HTMLElement
  private stage = new Stage(CHARS, () => ({ maxCols: 200, maxRows: 70, minCell: 9 }), { ramp: CHARS, tint: WAVE_TINT })
  private start: number | null = null
  private sel = 0
  private links: HTMLAnchorElement[]
  private scrolled = false // 上次練的那一個捲進畫面了沒（建構的時候還沒放進網頁，捲不動，等第一格）

  constructor(private nav: Navigate) {
    this.links = SPARES.map((s) =>
      h('a', { class: 'spare-item', href: `#/spare/${s.id}` },
        pinArt(s),
        h('span', { class: 'spare-text' },
          h('span', { class: 'spare-name' }, s.id, ...(s.nick ? [h('span', { class: 'spare-nick' }, s.nick)] : [])),
          h('span', { class: 'spare-note' }, s.note),
          h('span', { class: 'spare-stats' }, stats(s)))))
    this.links.forEach((a, i) => a.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') this.select(i, false)
    }))
    const list = h('div', { class: 'spare-list' })
    for (const level of [1, 2, 3, 4] as const) {
      const items = this.links.filter((_, i) => SPARES[i].level === level)
      if (items.length) list.append(h('h2', { class: 'spare-level' }, LEVEL_NAME[level]), h('div', { class: 'spare-grid' }, ...items))
    }
    const back = h('a', { class: 'btn small', href: '#/' }, '回主選單', h('span', { class: 'key key-only' }, 'Esc'))
    this.root = h('div', { class: 'scene scene-menu scene-spares', 'data-layout': 'overlay' },
      this.stage.el,
      h('div', { class: 'menu spare-menu' },
        h('div', { class: 'spare-head' }, h('h1', {}, '技術球'), back),
        h('p', { class: 'sub' }, '挑一個球瓶陣一直練。split（中間有倒掉的瓶）最難，職業選手的解掉率是 PBA 比賽的統計'),
        list,
        h('p', { class: 'hint key-only' }, '↑↓ 選擇　Enter 開始　Esc 回主選單'),
      ),
    )
    const last = SPARES.findIndex((s) => s.id === lastSpare())
    this.select(Math.max(0, last), false)
  }

  private select(i: number, scroll: boolean): void {
    this.sel = (i + this.links.length) % this.links.length
    this.links.forEach((a, k) => a.classList.toggle('sel', k === this.sel))
    if (scroll) this.links[this.sel].scrollIntoView({ block: 'nearest' })
  }

  key(name: string, _when: number, repeat: boolean): boolean {
    if (name === 'up' || name === 'left') this.select(this.sel - 1, true)
    else if (name === 'down' || name === 'right' || name === 'tab') this.select(this.sel + 1, true)
    else if (name === 'enter' || name === 'space') {
      if (!repeat) this.nav(`#/spare/${SPARES[this.sel].id}`)
    } else if (name === 'esc' || name === 'q' || name === 'backspace') this.nav('#/')
    else return false
    return true
  }

  frame(now: number): void {
    if (!this.scrolled && this.root.isConnected) {
      this.scrolled = true
      this.links[this.sel].scrollIntoView({ block: 'center' })
    }
    this.stage.update()
    this.start ??= now
    const { cols, rows } = this.stage.screen
    if (cols > 0) this.stage.draw(render((now - this.start) * SPEED * 0.5, cols, rows))
  }

  destroy(): void {
    this.stage.destroy()
  }
}
