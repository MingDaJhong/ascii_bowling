/** 波紋動畫（跟終端機版一樣是 60 × 20 格，放大到填滿畫面）。Q / Esc 回選單。 */
import { CHARS, H, SPEED, W, render } from '../core/wave'
import { bindButton, inputMode } from '../platform/input'
import { WAVE_TINT, type Navigate, type Scene } from './scene'
import { Stage, h, setText } from './stage'

export class WaveScene implements Scene {
  readonly title = '波紋'
  readonly root: HTMLElement
  private stage = new Stage(CHARS, () => ({ maxCols: W, maxRows: H, minCell: 1, fixed: { cols: W, rows: H } }), { ramp: CHARS, tint: WAVE_TINT })
  private start: number | null = null
  private help = h('div', { class: 'help line' })

  constructor(private nav: Navigate) {
    const menu = h('button', { class: 'btn small' }, '選單')
    this.root = h('div', { class: 'scene scene-wave', 'data-layout': 'overlay' },
      this.stage.el, h('div', { class: 'status' }, menu), this.help)
    bindButton(menu, () => this.nav('#/'))
  }

  key(name: string): boolean {
    if (name !== 'q' && name !== 'esc') return false
    this.nav('#/')
    return true
  }

  frame(now: number): void {
    this.stage.update()
    this.start ??= now
    this.stage.draw(render((now - this.start) * SPEED))
    setText(this.help, inputMode() === 'keyboard' ? 'Q／Esc 回選單' : null)
  }

  destroy(): void {
    this.stage.destroy()
  }
}
