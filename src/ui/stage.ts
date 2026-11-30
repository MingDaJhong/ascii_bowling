/** 畫面區：一個會自己配合大小的 <canvas>，加上幾個 DOM 小工具。 */
import { AsciiScreen, type FitOptions } from '../platform/screen'

/** 建立元素：h('div', { class: 'x' }, '文字', 子元素…) */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  el.append(...children)
  return el
}

/** 內容有變才改（每一格都會呼叫，避免一直重排版面） */
export function setText(el: HTMLElement, text: string | null): void {
  const t = text ?? ''
  if (el.textContent !== t) el.textContent = t
  el.classList.toggle('empty', !t)
}

export function setVisible(el: HTMLElement, on: boolean): void {
  el.classList.toggle('off', !on)
}

export class Stage {
  readonly el: HTMLDivElement
  readonly screen: AsciiScreen
  private dirty = true
  private ro: ResizeObserver

  constructor(glyphs: string, private fitOptions: () => FitOptions) {
    const canvas = h('canvas', { class: 'screen', 'aria-hidden': 'true' })
    this.el = h('div', { class: 'stage' }, canvas)
    this.screen = new AsciiScreen(canvas, glyphs)
    this.ro = new ResizeObserver(() => (this.dirty = true))
    this.ro.observe(this.el)
    addEventListener('resize', this.markDirty)
  }

  markDirty = (): void => {
    this.dirty = true
  }

  /** 需要的話重新決定格數、格子大小；格數變了回傳 true（要重建 Frame）。 */
  update(): boolean {
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
    if (!this.dirty && dpr === this.screen.dpr) return false
    this.dirty = false
    const rect = this.el.getBoundingClientRect()
    if (rect.width < 10 || rect.height < 10) return false
    const changed = this.screen.fit(rect.width, rect.height, this.fitOptions())
    // 置中，並對齊實體像素（不然字會糊）
    const cssW = this.screen.canvas.width / dpr
    const cssH = this.screen.canvas.height / dpr
    const left = Math.round((rect.left + (rect.width - cssW) / 2) * dpr) / dpr - rect.left
    const top = Math.round((rect.top + (rect.height - cssH) / 2) * dpr) / dpr - rect.top
    this.screen.canvas.style.left = `${left}px`
    this.screen.canvas.style.top = `${top}px`
    return changed
  }

  /** 畫面（canvas）在畫面區裡的上緣，CSS 像素 */
  get canvasTop(): number {
    return parseFloat(this.screen.canvas.style.top) || 0
  }

  destroy(): void {
    this.ro.disconnect()
    removeEventListener('resize', this.markDirty)
  }
}
