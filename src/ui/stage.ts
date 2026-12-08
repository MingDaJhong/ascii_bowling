/**
 * 畫面區：一個會自己配合大小的 <canvas>，加上幾個 DOM 小工具。
 * 能用 WebGL2 的話，畫面其實是疊在上面的 WebGL canvas 畫的（platform/webgl.ts），原本的 canvas 藏起來、不畫；
 * 不能用才用 Canvas 2D 畫在原本的 canvas 上。
 *
 * 保齡球的畫面（遊戲、自動示範）用 show() 交一格的描述（core/picture.ts 的 Picture），由這裡照畫質決定怎麼畫：
 * ASCII 70 階整個在 GPU 上算（platform/gpu-scene.ts），原本的畫質是 CPU 畫成 Grid 再 draw()。
 */
import { paintGrid, type Picture } from '../core/picture'
import type { Grid } from '../core/render'
import type { GpuLook } from '../platform/gpu-scene'
import { HiAtlas } from '../platform/hifi-atlas'
import { AsciiScreen, type FitOptions, type Look, type ScreenOptions } from '../platform/screen'
import { crtTooSlow, display, quality } from '../platform/settings'
import { getWebGL } from '../platform/webgl'

let stageIds = 0
let compareAsked = false

/**
 * 除錯（網址加 ?debug、按 K）：下一格用 GPU、CPU 各算一次，比每一格的亮度、花紋、是什麼東西（GpuScene.compare()），
 * 結果印在 console，也放在 globalThis.__gpuCompare。改了 render.ts 或 gpu-glsl.ts 的光線追蹤之後用
 */
export function askGpuCompare(): void {
  compareAsked = true
}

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
  private glOn = false
  private look: Look = { color: true, glow: true }
  private drawn2d: { grid: Grid; color: boolean; glow: boolean; atlas: number; pal: number } | null = null
  private fitKey = ''
  private readonly id = ++stageIds // GPU 那邊只有一份，靜止的畫面要分得出是哪個畫面的
  private hiAtlas: HiAtlas | null = null
  private gpuLook: GpuLook = { look: 'color', glow: true, pal: new Uint8Array(0), palVer: 0, still: null }
  private stillGrid: { key: string; fr: Picture['fr']; grid: Grid } | null = null // 原本的畫質：畫面靜止時沿用的那一格
  private lastFr: Picture['fr'] | null = null
  private frVer = 0 // Frame 換了一個（格數一樣、鏡頭不同也算）就加 1

  constructor(glyphs: string, private fitOptions: () => FitOptions, opt: ScreenOptions = {}) {
    const canvas = h('canvas', { class: 'screen', 'aria-hidden': 'true' })
    this.el = h('div', { class: 'stage' }, canvas)
    this.screen = new AsciiScreen(canvas, glyphs, opt)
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
    const opt = this.fitOptions()
    const key = `${opt.maxCols} ${opt.maxRows} ${opt.minCell}` // 密度改了，格數也要重算
    if (!this.dirty && dpr === this.screen.dpr && key === this.fitKey) return false
    this.dirty = false
    const rect = this.el.getBoundingClientRect()
    if (rect.width < 10 || rect.height < 10) return false
    this.fitKey = key
    const changed = this.screen.fit(rect.width, rect.height, opt)
    // 置中，並對齊實體像素（不然字會糊）
    const cssW = this.screen.canvas.width / dpr
    const cssH = this.screen.canvas.height / dpr
    const left = Math.round((rect.left + (rect.width - cssW) / 2) * dpr) / dpr - rect.left
    const top = Math.round((rect.top + (rect.height - cssH) / 2) * dpr) / dpr - rect.top
    this.screen.canvas.style.left = `${left}px`
    this.screen.canvas.style.top = `${top}px`
    return changed
  }

  /**
   * 畫一格：照設定上色、加光暈、CRT 濾鏡。用 WebGL 畫，不能用的話改用 Canvas 2D（沒有 CRT 濾鏡）。
   * 畫面沒變的時候（例如瞄準時）傳上一格同一個 Grid 進來：不重算、不重傳，沒開 CRT 的話連畫都不用畫。
   * 所以畫好的 Grid 不要再改它（要改就重新 render 一個）
   */
  draw(grid: Grid): void {
    const { screen, look } = this
    look.color = display.look === 'color'
    look.glow = display.glow
    const gl = getWebGL()
    let on = false
    if (gl) {
      this.adopt(gl)
      on = gl.draw(screen, grid, look, display.crt)
      if (on && display.crt && gl.slow) crtTooSlow()
    }
    if (!on) {
      // Canvas 2D：同一格、同樣的設定（畫面靜止時）就不用再畫，canvas 上還是上一次畫的
      const d = this.drawn2d
      if (!(d && d.grid === grid && d.color === look.color && d.glow === look.glow
        && d.atlas === screen.atlasVersion && d.pal === screen.paletteVersion)) {
        screen.draw(grid, look)
        this.drawn2d = { grid, color: look.color, glow: look.glow, atlas: screen.atlasVersion, pal: screen.paletteVersion }
      }
    } else this.drawn2d = null // 換回 Canvas 2D 時（WebGL 掉了）一定要重畫
    this.setGlOn(on)
  }

  /**
   * 畫保齡球的一格（遊戲、自動示範）。畫質是 ASCII 70 階、GPU 也能用的話整個在 GPU 上算；不然 CPU 畫成 Grid（原本的畫質）。
   * still：畫面不會動的時候（瞄準、球瓶停下來之後）給一樣的字串，上一次算好的就直接沿用，不用重算
   * （不同的畫面要給不同的字串；同一個字串、同一個 Frame 一定要是同一個畫面）
   */
  show(pic: Picture, still: string | null): void {
    const gl = quality() === 'ascii' ? getWebGL() : null
    const gpu = gl?.scene() ?? null
    if (gl && gpu) {
      const { screen } = this
      const look = this.gpuLook
      look.look = display.look
      look.glow = display.glow
      look.pal = screen.palette
      look.palVer = screen.paletteVersion
      if (pic.fr !== this.lastFr) {
        this.lastFr = pic.fr
        this.frVer++
      }
      look.still = still === null ? null : `${this.id} ${this.frVer} ${still}`
      if (compareAsked) {
        compareAsked = false
        const msg = gpu.compare(pic.fr, pic)
        ;(globalThis as { __gpuCompare?: string }).__gpuCompare = msg
        gpu.forget() // compare() 動過 GPU 的狀態，下一格整個重算
      }
      if (gpu.render(pic, look)) {
        this.adopt(gl)
        this.hiAtlas ??= new HiAtlas()
        const o = gpu.out
        if (gl.drawHiTex(screen, this.hiAtlas, pic.fr.W, pic.fr.H, o.cells, o.rgb, o.glow, display.crt, gpu.reused)) {
          if (display.crt && gl.slow) crtTooSlow()
          this.drawn2d = null
          this.setGlOn(true)
          return
        }
      }
    }
    const tone = display.look !== 'mono'
    const key = still === null ? null : `${still} ${tone}`
    const c = this.stillGrid
    let grid: Grid
    if (key !== null && c !== null && c.key === key && c.fr === pic.fr) grid = c.grid
    else {
      grid = paintGrid(pic, tone)
      this.stillGrid = key === null ? null : { key, fr: pic.fr, grid }
    }
    this.draw(grid)
  }

  /** 整個網頁共用一個 WebGL canvas：搬到這個畫面來 */
  private adopt(gl: NonNullable<ReturnType<typeof getWebGL>>): void {
    if (gl.canvas.parentElement !== this.el) {
      this.el.append(gl.canvas)
      gl.resetWatch()
    }
  }

  private setGlOn(on: boolean): void {
    if (on !== this.glOn) {
      this.glOn = on
      this.el.classList.toggle('gl-on', on)
    }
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
