/** 自動示範：一直播放隨機的全倒球。C 切換灰階，Q / Esc 回選單。 */
import { DemoShot, SEED, TONE } from '../core/demo'
import { PyRandom } from '../core/py'
import { Frame } from '../core/render'
import { bindButton, inputMode } from '../platform/input'
import { BOWLING_FIT, BOWLING_GLYPHS, isPortrait, type Navigate, type Scene } from './scene'
import { Stage, h, setText } from './stage'

export class DemoScene implements Scene {
  readonly title = '自動示範'
  readonly root: HTMLElement
  private stage: Stage
  private fr: Frame | null = null
  private rng = new PyRandom(SEED)
  private shot: DemoShot
  private start: number | null = null
  private tone = TONE
  private info = h('div', { class: 'line' })
  private help = h('div', { class: 'help line' })
  private toneBtn = h('button', { class: 'btn small touch-only' }, '灰階')

  constructor(private nav: Navigate) {
    this.shot = new DemoShot(this.rng)
    this.stage = new Stage(BOWLING_GLYPHS, () => BOWLING_FIT)
    const menu = h('button', { class: 'btn small' }, '選單')
    this.root = h('div', { class: 'scene scene-demo' },
      this.stage.el,
      h('div', { class: 'info bottom' }, this.info),
      h('div', { class: 'status' }, this.toneBtn, menu),
      this.help,
    )
    bindButton(this.toneBtn, () => (this.tone = !this.tone))
    bindButton(menu, () => this.nav('#/'))
    this.root.addEventListener('contextmenu', (ev) => ev.preventDefault())
  }

  key(name: string, _when: number, repeat: boolean): boolean {
    if (name === 'q' || name === 'esc') this.nav('#/')
    else if (name === 'c') {
      if (!repeat) this.tone = !this.tone
    } else return false
    return true
  }

  frame(now: number): void {
    const layout = isPortrait() ? 'portrait' : 'overlay'
    if (this.root.dataset.layout !== layout) {
      this.root.dataset.layout = layout
      this.stage.markDirty()
    }
    if (this.stage.update() || this.fr === null) {
      const { cols, rows } = this.stage.screen
      if (cols > 0) this.fr = new Frame(cols, rows)
    }
    if (this.fr === null) return
    this.start ??= now
    let T = now - this.start // 用真實時間算，電腦慢只會掉格、不會變慢動作
    if (T >= this.shot.length) {
      // 這一球播完了，換下一球（算一球只要幾毫秒）
      this.shot = new DemoShot(this.rng)
      this.start = performance.now() / 1000
      T = 0
    }
    this.stage.screen.draw(this.shot.frame(this.fr, T, this.tone))
    setText(this.info, this.shot.hudText(T))
    setText(this.help, inputMode() === 'keyboard' ? 'C 灰階　Q／Esc 回選單' : null)
    this.toneBtn.setAttribute('aria-pressed', String(this.tone))
  }

  destroy(): void {
    this.stage.destroy()
  }
}
