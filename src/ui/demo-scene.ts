/** 自動示範：一直播放隨機的全倒球。C 切換灰階，Q / Esc 回選單。 */
import { DemoShot, SEED, TONE, searchShot } from '../core/demo'
import { finish } from '../core/physics'
import { PyRandom } from '../core/py'
import { Frame } from '../core/render'
import { bindButton, inputMode } from '../platform/input'
import { BOWLING_FIT, BOWLING_GLYPHS, isPortrait, type Navigate, type Scene } from './scene'
import { Stage, h, setText } from './stage'

const BUDGET = 4 // 每一格最多花幾毫秒算下一球（60 fps 一格 16.7 ms，畫面本身約 3～4 ms）

export class DemoScene implements Scene {
  readonly title = '自動示範'
  readonly root: HTMLElement
  private stage: Stage
  private fr: Frame | null = null
  private rng = new PyRandom(SEED)
  private shot: DemoShot
  private next: Generator<void, DemoShot> // 下一球：播這一球的時候，用每一格剩下的時間慢慢算
  private ready: DemoShot | null = null // 下一球算好了
  private start: number | null = null
  private tone = TONE
  private info = h('div', { class: 'line' })
  private help = h('div', { class: 'help line' })
  private toneBtn = h('button', { class: 'btn small touch-only' }, '灰階')

  constructor(private nav: Navigate) {
    this.shot = finish(searchShot(this.rng)) // 第一球直接算完：剛切換過來，多等幾十毫秒看不出來
    this.next = searchShot(this.rng)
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
    if (T >= this.shot.length && this.ready !== null) {
      // 這一球播完了，換下一球（還沒算好就停在最後一格等）
      this.shot = this.ready
      this.ready = null
      this.next = searchShot(this.rng)
      this.start = now
      T = 0
    }
    this.stage.screen.draw(this.shot.frame(this.fr, T, this.tone))
    setText(this.info, this.shot.hudText(T))
    setText(this.help, inputMode() === 'keyboard' ? 'C 灰階　Q／Esc 回選單' : null)
    this.toneBtn.setAttribute('aria-pressed', String(this.tone))
    this.think()
  }

  /**
   * 用這一格剩下的時間算下一球。一球要算幾十到一百多毫秒（找到全倒之前常要試好幾次），
   * 一口氣算完畫面會卡一下，所以拆成很多小段，每一格只算 BUDGET 毫秒。
   */
  private think(): void {
    if (this.ready !== null) return
    const until = performance.now() + BUDGET
    do {
      const r = this.next.next()
      if (r.done) {
        this.ready = r.value
        return
      }
    } while (performance.now() < until)
  }

  destroy(): void {
    this.stage.destroy()
  }
}
