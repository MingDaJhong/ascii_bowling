/**
 * 畫面和聲音設定的按鈕：畫面（彩色／灰階／單色）、光暈、CRT 濾鏡、音效。主選單和遊戲的「選單」共用。
 * 按鈕上的字跟著設定變（鍵盤按 C、G、V、M 改的也一樣）；用鍵盤的話，按鈕後面多寫對應的鍵。
 * 不能用 WebGL2 的瀏覽器沒有 CRT 濾鏡的按鈕。tap = true 是放開才觸發（遊戲的選單會捲動，見 bindTap()）。
 */
import { bindButton, bindTap } from '../platform/input'
import { LOOK_NAME, cycleLook, display, onDisplay, toggleCrt, toggleGlow, toggleSound } from '../platform/settings'
import { getWebGL } from '../platform/webgl'
import { h, setText } from './stage'

export class DisplayButtons {
  readonly look: HTMLButtonElement
  readonly glow: HTMLButtonElement
  readonly crt: HTMLButtonElement | null
  readonly sound: HTMLButtonElement
  /** 每個按鈕和它做的事（照畫面上的順序），給用鍵盤選的選單用 */
  readonly items: { el: HTMLButtonElement; act: () => void }[] = []
  private labels: HTMLElement[] = []
  private off: () => void

  constructor(cls = 'btn', tap = false) {
    const item = (key: string, act: () => void): HTMLButtonElement => {
      const label = h('span')
      this.labels.push(label)
      const b = h('button', { class: cls }, label, h('span', { class: 'key key-only' }, key))
      if (tap) bindTap(b, act)
      else bindButton(b, act)
      this.items.push({ el: b, act })
      return b
    }
    this.look = item('C', cycleLook)
    this.glow = item('G', toggleGlow)
    this.crt = getWebGL() ? item('V', toggleCrt) : null
    this.sound = item('M', toggleSound)
    this.off = onDisplay(() => this.refresh())
    this.refresh()
  }

  refresh(): void {
    const onOff = (on: boolean): string => (on ? '開' : '關')
    setText(this.labels[0], `畫面：${LOOK_NAME[display.look]}`)
    setText(this.labels[1], `光暈：${onOff(display.glow)}`)
    this.glow.setAttribute('aria-pressed', String(display.glow))
    if (this.crt) {
      setText(this.labels[2], `CRT：${onOff(display.crt)}`)
      this.crt.setAttribute('aria-pressed', String(display.crt))
    }
    setText(this.labels[this.labels.length - 1], `音效：${onOff(display.sound)}`)
    this.sound.setAttribute('aria-pressed', String(display.sound))
  }

  destroy(): void {
    this.off()
  }
}
