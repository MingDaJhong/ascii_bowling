/**
 * 自動示範：一直播放隨機的全倒球。Q / Esc 回選單。
 * 畫面設定（C 彩色／灰階／單色、G 光暈、V CRT 濾鏡）和音效（M）在 main.ts 統一處理；觸控的按鈕只換畫面，其他的在主選單。
 */
import { DemoShot, SEED, searchShot, strikeRow } from '../core/demo'
import { finish } from '../core/physics'
import type { Picture } from '../core/picture'
import { PyRandom } from '../core/py'
import { Frame, MAT } from '../core/render'
import { speaker } from '../platform/audio'
import { bindButton, inputMode } from '../platform/input'
import { LOOK_NAME, cycleLook, density, display } from '../platform/settings'
import { getWebGL } from '../platform/webgl'
import { BALL_COLORS, BOWLING_GLYPHS, BOWLING_SCREEN, bowlingFit, isPortrait, type Navigate, type Scene } from './scene'
import { ShotSound } from './shot-sound'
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
  private info = h('div', { class: 'line' })
  private help = h('div', { class: 'help line' })
  private lookBtn = h('button', { class: 'btn small touch-only' })
  private sound = new ShotSound(speaker)
  private pic: Picture = { fr: null!, view: null!, arrows: false, inset: null, aimScale: 1, banner: null } // 每一格重用
  private banner = { word: 'STRIKE!', row: 0, scale: 1 }

  constructor(private nav: Navigate) {
    this.shot = finish(searchShot(this.rng)) // 第一球直接算完：剛切換過來，多等幾十毫秒看不出來
    this.next = searchShot(this.rng)
    this.stage = new Stage(BOWLING_GLYPHS, bowlingFit, BOWLING_SCREEN)
    const menu = h('button', { class: 'btn small' }, '選單')
    this.root = h('div', { class: 'scene scene-demo' },
      this.stage.el,
      h('div', { class: 'info bottom' }, this.info),
      h('div', { class: 'status' }, this.lookBtn, menu),
      this.help,
    )
    bindButton(this.lookBtn, cycleLook)
    bindButton(menu, () => this.nav('#/'))
    this.root.addEventListener('contextmenu', (ev) => ev.preventDefault())
  }

  key(name: string): boolean {
    if (name !== 'q' && name !== 'esc') return false
    this.nav('#/')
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
    this.stage.screen.setColor(MAT.BALL, BALL_COLORS[this.shot.ballType.key])
    // 跟 DemoShot.frame() 一樣的畫面（STRIKE! 大字閃幾下再停住），畫法由 Stage.show() 照畫質決定
    const pic = this.pic
    pic.fr = this.fr
    pic.view = this.shot.replay.view(T)
    this.banner.row = strikeRow(this.fr.H)
    this.banner.scale = Math.max(1, Math.floor(density()))
    pic.banner = this.shot.strikeShown(T) ? this.banner : null
    this.stage.show(pic, null)
    this.sound.update(this.shot.replay, T, T > this.shot.tStrike ? 'STRIKE!' : null)
    setText(this.info, this.shot.hudText(T))
    setText(this.help, inputMode() === 'keyboard' ? `${getWebGL() ? 'A 畫質　' : ''}D 密度　C 畫面　G 光暈${getWebGL() ? '　V CRT 濾鏡' : ''}　M 音效　Q／Esc 回選單` : null)
    setText(this.lookBtn, LOOK_NAME[display.look])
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
    this.sound.stop()
  }
}
