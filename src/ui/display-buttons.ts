/**
 * 畫面和聲音設定的按鈕：畫質（ASCII 70 階／原本）、密度、畫面（彩色／灰階／單色）、光暈、CRT 濾鏡、音效。主選單和遊戲的「選單」共用。
 * 按鈕上的字跟著設定變（鍵盤按 A、D、C、G、V、M 改的也一樣）；用鍵盤的話，按鈕後面多寫對應的鍵。
 * 不能用 WebGL2 的瀏覽器沒有畫質、CRT 濾鏡的按鈕（只有原本的畫質）。tap = true 是放開才觸發（遊戲的選單會捲動，見 bindTap()）。
 */
import { bindButton, bindTap } from '../platform/input'
import {
  LOOK_NAME, QUALITY_NAME, cycleDensity, cycleLook, cycleQuality, densityName, display, onDisplay, quality, toggleCrt, toggleGlow, toggleSound,
} from '../platform/settings'
import { getWebGL } from '../platform/webgl'
import { h, setText } from './stage'

export class DisplayButtons {
  readonly quality: HTMLButtonElement | null
  readonly density: HTMLButtonElement
  readonly look: HTMLButtonElement
  readonly glow: HTMLButtonElement
  readonly crt: HTMLButtonElement | null
  readonly sound: HTMLButtonElement
  /** 每個按鈕和它做的事（照畫面上的順序），給用鍵盤選的選單用 */
  readonly items: { el: HTMLButtonElement; act: () => void }[] = []
  private labels = new Map<HTMLButtonElement, HTMLElement>()
  private off: () => void

  constructor(cls = 'btn', tap = false) {
    const item = (key: string, act: () => void): HTMLButtonElement => {
      const label = h('span')
      const b = h('button', { class: cls }, label, h('span', { class: 'key key-only' }, key))
      this.labels.set(b, label)
      if (tap) bindTap(b, act)
      else bindButton(b, act)
      this.items.push({ el: b, act })
      return b
    }
    this.quality = getWebGL()?.scene() ? item('A', cycleQuality) : null
    this.density = item('D', cycleDensity)
    this.look = item('C', cycleLook)
    this.glow = item('G', toggleGlow)
    this.crt = getWebGL() ? item('V', toggleCrt) : null
    this.sound = item('M', toggleSound)
    this.off = onDisplay(() => this.refresh())
    this.refresh()
  }

  refresh(): void {
    const onOff = (on: boolean): string => (on ? '開' : '關')
    const label = (b: HTMLButtonElement, text: string): void => setText(this.labels.get(b)!, text)
    if (this.quality) label(this.quality, `畫質：${QUALITY_NAME[quality()]}`)
    label(this.density, `密度：${densityName()}`)
    label(this.look, `畫面：${LOOK_NAME[display.look]}`)
    label(this.glow, `光暈：${onOff(display.glow)}`)
    this.glow.setAttribute('aria-pressed', String(display.glow))
    if (this.crt) {
      label(this.crt, `CRT：${onOff(display.crt)}`)
      this.crt.setAttribute('aria-pressed', String(display.crt))
    }
    label(this.sound, `音效：${onOff(display.sound)}`)
    this.sound.setAttribute('aria-pressed', String(display.sound))
  }

  destroy(): void {
    this.off()
  }
}
