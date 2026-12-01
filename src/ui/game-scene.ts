/**
 * 保齡球小遊戲的網頁畫面：ASCII 場景畫在 canvas 上，文字、力道表、結果、按鈕是疊在上面的 HTML。
 *
 * 文字不畫進字元格（終端機版是畫進去的）：手機上一格只有 5～6 像素，中文會看不清楚，也點不到。
 * 只有 STRIKE!、GUTTER、SPARE 大字還是畫在字元格裡。
 *
 * 畫面一律佔滿整個螢幕，字疊在上面。版面（data-layout）只分橫、直：
 *   overlay   橫式：跟終端機版的位置差不多
 *   portrait  直式：鏡頭拉近（PORTRAIT_FIT），球瓶才不會太小；力道表矮一點
 *
 * 觸控（手機、平板）的操作：
 *   站位、方向  左右拖曳畫面調整，點一下確定
 *   力道        點一下出手；滾球中點一下跳過；看結果時點一下丟下一球
 *   按鈕        左下「返回」回上一步、右下「換球」；畫面設定（彩色／灰階／單色、光暈、CRT 濾鏡）、全螢幕、
 *               重新開始、回主選單這些不常用的收在右上角的「選單」裡
 * 鍵盤的操作不變（core/game.ts 的 HELP）。拖曳、點擊、按鈕最後都轉成同樣的按鍵名稱交給 Game.handle()，遊戲本體不用改。
 * 這幾個鍵不交給 Game：
 *   Esc      打開、關掉「選單」（Game 裡 Esc 跟 Backspace 一樣是回上一步，網頁版回上一步只用 Backspace）；
 *            選單裡 ↑↓ 選擇、Enter 確定、Q 回主選單
 *   C、G、V  畫面設定是所有畫面共用的（platform/settings.ts，main.ts 處理），Game.tone 每一格照設定改
 *
 * 三種玩法共用這個畫面：自由練習（每一球都擺滿、不計分）、一般比賽（十格制計分，多一張記分表）、
 * 技術球（每一球都擺同一組瓶，見 core/spares.ts；記錄存在 platform/records.ts，選單多一項「換球瓶陣」）。
 */
import { BALL_TYPES } from '../core/balls'
import { FreePlay, Game, HELP, SEED, meterText, resultText, type Phase, type ShotResult } from '../core/game'
import { FRAMES, TenPin, score, scoreSheet, spareBanner, strikeStreak, strikeTitle, streakWord, techPoints } from '../core/match'
import { PyRandom } from '../core/py'
import { FIT_ASPECT, Frame, MAT, putBanner, render, type Grid } from '../core/render'
import { BONUS, SpareChallenge, cleared, findSplit, type SpareSet } from '../core/spares'
import { bindButton, bindDrag, inputMode, onInputMode } from '../platform/input'
import { addSpareTry, setLastSpare, spareRecord } from '../platform/records'
import { display } from '../platform/settings'
import { DisplayButtons } from './display-buttons'
import { BALL_COLORS, BOWLING_FIT, BOWLING_GLYPHS, BOWLING_SCREEN, PORTRAIT_FIT, isPortrait, type Navigate, type Scene } from './scene'
import { Stage, h, setText, setVisible } from './stage'

/** 觸控版的說明（鍵盤版的在 core/game.ts 的 HELP） */
const TOUCH_HELP: Record<Phase, string> = {
  position: '左右拖曳調整站位，點一下確定',
  direction: '左右拖曳調整方向，點一下確定',
  power: '看準時機，點畫面出手！',
  rolling: '點畫面跳過',
  result: '點畫面再丟一球',
}

/** 這個畫面會用到的按鍵（C、G、V 畫面設定在 main.ts）；up、down 是選單裡選項目用的 */
const KEYS = ['left', 'right', 'up', 'down', 'space', 'enter', 'esc', 'backspace', 'tab', 'q']

type Layout = 'overlay' | 'portrait'

/** 換球的提示框顯示幾秒（之後淡掉） */
const TOAST_TIME = 1.4
const THINK_BUDGET = 4 // 出手後每一格最多花幾毫秒算球瓶區（見 Game.think()；60 fps 一格 16.7 ms）
const STILL_AFTER = 1.5 // 球瓶停下來（記錄播完）幾秒後畫面就不會再變：STRIKE!、SPARE 大字最晚在這之前停止閃爍

/**
 * 拖多少像素算一步：站位一片板、方向 0.1 度。
 * 手機上至少 12、10 像素，手指放開時抖一下才不會跑掉；平板比較寬，一步也跟著變大。
 * 範圍不夠的話，放開再拖一次就好。
 */
function dragStep(phase: Phase, width: number): number {
  return phase === 'position' ? Math.max(12, width / 32) : Math.max(10, width / 60)
}

/**
 * 連續三次以上全倒時，結果框裡的火雞，學老式球館計分螢幕上的那隻：側面、頭朝右，尾羽在左邊一層一層張開，
 * 翅膀上寫連續幾次全倒（## 那兩格，10 次以上也放得下），腳下一排 X。取代全倒時全是「.」的瓶圖。
 */
const TURKEY_ART: readonly string[] = [
  '    .---------.',
  '   (-----------\'.                 __',
  '  (--------------\\               /` o\\',
  ' (----------------\\             |   __>',
  '  (----------------\\.___         \\ (\\_)',
  '   (--------------- |   `-.____   ) )',
  '    (-------------- |   ##     `-\'  |',
  '     \'-------------\'|  ~~~~~~~~~     |',
  '           \\         \\  ~~~~~~~~    /',
  '            \'.        \'--------\'  .\'',
  '              \'-.______________.-\'',
  '                    |      |',
  '                   _|_    _|_',
]
/** 特別上色的地方：[第幾行, 從第幾個字, 到第幾個字（不含）, 部位]；其他都是輪廓。顏色在 style.css 的 .tk-* */
const TURKEY_PARTS: readonly [number, number, number, string][] = [[2, 36, 37, 'eye'], [3, 36, 39, 'beak'], [4, 35, 39, 'wattle']]
const TURKEY_MID = 24 // 身體的中間（第幾個字）：下面那排 X 對齊這裡

/** 畫 n 次連續全倒的火雞；n 跟上次一樣就不動（每一格都會呼叫） */
function drawTurkey(pre: HTMLElement, n: number): void {
  if (pre.dataset.n === String(n)) return
  pre.dataset.n = String(n)
  pre.setAttribute('aria-label', `火雞：連續 ${n} 次全倒`)
  const lines = TURKEY_ART.map((l) => l.replace('##', String(n).padEnd(2)))
  const xs = Array(n).fill('X').join(' ')
  lines.push(' '.repeat(Math.max(0, TURKEY_MID - (xs.length >> 1))) + xs)
  pre.replaceChildren()
  lines.forEach((line, row) => {
    if (row > 0) pre.append('\n')
    // 每個字是哪個部位，同一個部位連在一起的包成一段
    const part = Array.from(line, (c, col) => {
      if (c === ' ') return ''
      if (row === lines.length - 1 || (row === 6 && col >= 24 && col < 26)) return 'num'
      return TURKEY_PARTS.find(([r, a, b]) => r === row && col >= a && col < b)?.[3] ?? 'line'
    })
    for (let a = 0; a < line.length;) {
      let b = a + 1
      while (b < line.length && part[b] === part[a]) b++
      const text = line.slice(a, b)
      pre.append(part[a] ? h('span', { class: `tk-${part[a]}` }, text) : text)
      a = b
    }
  })
}

/** 記分表的一格（HTML） */
interface SheetCell {
  el: HTMLElement
  marks: HTMLElement
  slots: HTMLElement[] // 每一球的記號（split 要圈起來，所以一球一個）
  total: HTMLElement
}

export class GameScene implements Scene {
  readonly title: string
  readonly root: HTMLElement
  private game: Game
  private match: TenPin | null // 一般比賽才有
  private settled: ShotResult | null = null // 一般比賽：已經用 TenPin.settle() 修正過的那一球
  private spare: SpareSet | null // 技術球才有
  private counted = 0 // 技術球：history 的前幾球已經記進個人記錄了
  private sheet: HTMLElement | null = null
  private cells: SheetCell[] = []
  private sheetOf: { history: readonly unknown[]; n: number } | null = null // 記分表現在畫的是哪一份 history
  private toastItems: HTMLElement[] = BALL_TYPES.map((t) => h('span', { class: 'toast-item' }, t.name))
  private toastType = -1 // 提示框上寫的是哪一種球（跟 game.typeI 不一樣就是剛換過）
  private toastUntil = 0 // 提示框顯示到什麼時候（秒）
  private popupOpen = false
  private popupItems: { el: HTMLElement; act: () => void }[] = [] // 選單裡的項目（照畫面上的順序），用鍵盤選
  private popupSel = 0 // 用鍵盤選到第幾個
  private restartArmed = false // 「重新開始這一局」按過一次了（要按兩次，免得不小心整局就沒了）
  private stage: Stage
  private fr: Frame | null = null
  private still: { key: string; fr: Frame; grid: Grid } | null = null // 畫面靜止時沿用的那一格（見 grid()）
  private layout: Layout | null = null
  private meterRows = 20
  private meterDirty = true
  private ro: ResizeObserver
  private offMode: () => void
  private display = new DisplayButtons()

  private el = {
    info: h('div', { class: 'info' }),
    statusBox: h('div', { class: 'status' }),
    steps: h('div', { class: 'line' }),
    ball: h('div', { class: 'line' }),
    aim: h('div', { class: 'line' }),
    shot: h('div', { class: 'line' }),
    status: h('span', { class: 'line' }),
    meter: h('div', { class: 'meter' }),
    meterBody: h('pre', { class: 'meter-body' }),
    meterPct: h('div', { class: 'meter-pct' }),
    meterSpeed: h('div', { class: 'meter-speed' }),
    meterLast: h('div', { class: 'meter-last' }),
    result: h('div', { class: 'result', role: 'status' }),
    resultTitle: h('div', { class: 'result-title' }),
    resultPins: h('pre', { class: 'result-pins' }),
    resultTurkey: h('pre', { class: 'result-pins result-turkey', hidden: '' }),
    resultExtra: h('div', { class: 'result-extra' }),
    toast: h('div', { class: 'toast', role: 'status' }),
    toastHead: h('div', { class: 'toast-head' }),
    toastName: h('div', { class: 'toast-name' }),
    toastNote: h('div', { class: 'toast-note' }),
    note: h('div', { class: 'note line' }),
    help: h('div', { class: 'help line' }),
    back: h('button', { class: 'btn corner corner-l touch-only' }, '返回'),
    ballBtn: h('button', { class: 'btn corner corner-r touch-only' }, '換球'),
    menuBtn: h('button', { class: 'btn small', 'aria-haspopup': 'dialog' }, '選單', h('span', { class: 'key key-only' }, 'Esc')),
    // 選單彈窗
    popup: h('div', { class: 'popup' }),
    fullItem: h('button', { class: 'btn' }),
    restartItem: h('button', { class: 'btn' }),
    spareItem: h('button', { class: 'btn' }, '換球瓶陣'),
    homeItem: h('button', { class: 'btn' }, '回主選單', h('span', { class: 'key key-only' }, 'Q')),
    closeItem: h('button', { class: 'btn' }, '回到遊戲'),
  }

  constructor(private nav: Navigate, mode: 'free' | 'match' | 'spare' = 'free', set: SpareSet | null = null) {
    this.match = mode === 'match' ? new TenPin() : null
    this.spare = mode === 'spare' ? set : null
    this.game = new Game(new PyRandom(SEED), this.match ?? (this.spare ? new SpareChallenge(this.spare) : new FreePlay()))
    this.title = this.game.rules.name
    if (this.spare) {
      setLastSpare(this.spare.id)
      // 補中一般用直球（不會勾，比較好瞄）；想用別的球一樣按 Tab、「換球」
      this.game.typeI = Math.max(0, BALL_TYPES.findIndex((t) => t.key === 'STRAIGHT'))
    }
    this.stage = new Stage(BOWLING_GLYPHS, () => BOWLING_FIT, BOWLING_SCREEN)
    const e = this.el
    e.meter.append(h('div', { class: 'meter-title' }, '力道'), e.meterBody, e.meterPct, e.meterSpeed, e.meterLast)
    e.result.append(e.resultTitle, e.resultPins, e.resultTurkey, e.resultExtra)
    e.toast.append(e.toastHead, e.toastName, h('div', { class: 'toast-list' }, ...this.toastItems), e.toastNote)
    const d = this.display
    const panel = h('div', { class: 'popup-panel', role: 'dialog', 'aria-label': '選單' },
      h('div', { class: 'popup-title' }, '選單'), d.look, h('div', { class: 'popup-row' }, d.glow, ...(d.crt ? [d.crt] : [])))
    const full = (): void => {
      if (document.fullscreenElement) void document.exitFullscreen()
      else void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {})
      this.closePopup()
    }
    const items = [...d.items]
    if (document.fullscreenEnabled) items.push({ el: e.fullItem, act: full }) // iPhone 的 Safari 不能全螢幕（要「加入主畫面」）
    if (this.match) items.push({ el: e.restartItem, act: () => this.restart() })
    if (this.spare) items.push({ el: e.spareItem, act: () => this.nav('#/spare') })
    items.push({ el: e.homeItem, act: () => this.nav('#/') }, { el: e.closeItem, act: () => this.closePopup() })
    this.popupItems = items
    panel.append(...items.slice(d.items.length).map((it) => it.el), h('div', { class: 'popup-hint key-only' }, '↑↓ 選擇　Enter 確定　Esc 關掉'))
    e.popup.append(panel)
    e.info.append(e.steps, e.ball, e.aim, e.shot)
    e.statusBox.append(e.status, e.menuBtn)
    this.root = h('div', { class: `scene scene-game${this.match ? ' match' : ''}${this.spare ? ' spare' : ''}` },
      this.stage.el, e.info, e.statusBox,
      e.meter, e.result, e.toast, e.note, e.help, e.back, e.ballBtn,
    )
    if (this.match) {
      // 記分表：每格上面是第幾格、中間是每一球的記號、下面是累計分數
      for (let f = 0; f < FRAMES; f++) {
        const slots = Array.from({ length: f < FRAMES - 1 ? 2 : 3 }, () => h('span', { class: 'sheet-mark' }, ' '))
        const cell = { el: h('div', { class: 'sheet-frame' }), marks: h('div', { class: 'sheet-marks' }), slots, total: h('div', { class: 'sheet-total' }) }
        slots.forEach((sl, k) => cell.marks.append(...(k > 0 ? [' '] : []), sl))
        cell.el.append(h('div', { class: 'sheet-no' }, String(f + 1)), cell.marks, cell.total)
        this.cells.push(cell)
      }
      this.sheet = h('div', { class: 'sheet', 'aria-label': '記分表' }, ...this.cells.map((c) => c.el))
      this.root.append(this.sheet)
    }
    this.root.append(e.popup)

    const press = (key: string) => (when: number): void => this.press(key, when)
    bindButton(e.back, press('backspace'))
    bindButton(e.ballBtn, press('tab'))
    bindButton(e.menuBtn, (when) => this.openPopup(when))
    // 全螢幕要等手指放開（click）才能要求，瀏覽器規定的；所以不用 bindButton
    e.fullItem.tabIndex = -1
    e.fullItem.addEventListener('click', full)
    bindButton(e.restartItem, () => this.restart())
    bindButton(e.spareItem, () => this.nav('#/spare'))
    bindButton(e.homeItem, () => this.nav('#/'))
    bindButton(e.closeItem, () => this.closePopup())
    e.popup.addEventListener('pointerdown', (ev) => {
      if (ev.target === e.popup) this.closePopup() // 點彈窗外面也是關掉
    })
    // 畫面：站位、方向時左右拖曳、點一下確定；其他時候點一下 = 出手、跳過、丟下一球
    bindDrag(this.stage.el, {
      active: () => this.game.phase === 'position' || this.game.phase === 'direction',
      step: () => dragStep(this.game.phase, this.stage.el.clientWidth),
      fire: (key, when) => this.press(key, when),
      tap: (when) => this.press('space', when),
    })
    this.root.addEventListener('contextmenu', (ev) => ev.preventDefault())
    this.ro = new ResizeObserver(() => (this.meterDirty = true))
    this.ro.observe(this.root)
    this.offMode = onInputMode(() => (this.meterDirty = true))
  }

  private press(key: string, when: number): void {
    const g = this.game
    const before = g.phase
    if (this.match && before === 'result' && (key === 'space' || key === 'enter') && this.match.over(g.history)) {
      g.history = [] // 打完 10 格了，再來一局：清掉記錄就從第 1 格開始（站位、方向、球種照舊）
    }
    g.handle(key, when)
    this.settle()
    if (g.done) this.nav('#/')
  }

  /**
   * 一般比賽：一球算完、還沒進到 history 之前，修正它算不算全倒（見 TenPin.settle()）。
   * 出手後球瓶區是分好幾格算的（Game.think()），result 要過幾格才有，所以每次可能算完的地方都檢查一次。
   */
  private settle(): void {
    const g = this.game
    if (this.match && g.phase === 'rolling' && g.result !== null && g.result !== this.settled) {
      this.match.settle(g.result, g.history)
      this.settled = g.result
    }
  }

  /** 技術球：剛進到 history 的球記進個人記錄（看結果時才進 history，跳過也一樣） */
  private record(): void {
    const h = this.game.history
    if (this.spare === null || h.length === this.counted) return
    for (let k = Math.min(this.counted, h.length); k < h.length; k++) addSpareTry(this.spare.id, cleared(h[k]))
    this.counted = h.length
  }

  key(name: string, when: number, repeat: boolean): boolean {
    if (!KEYS.includes(name)) return false
    if (this.popupOpen) {
      // 選單開著的時候，不要操作到後面的遊戲
      if (name === 'up' || name === 'left') this.selectItem(this.popupSel - 1)
      else if (name === 'down' || name === 'right' || name === 'tab') this.selectItem(this.popupSel + 1)
      else if (repeat) return true
      else if (name === 'space' || name === 'enter') this.popupItems[this.popupSel].act()
      else if (name === 'esc' || name === 'backspace') this.closePopup()
      else if (name === 'q') this.nav('#/')
      return true
    }
    if (name === 'esc') {
      if (!repeat) this.openPopup(when)
      return true
    }
    // 按住不放：方向鍵可以一直移動；其他鍵只算一次（免得按住空白鍵就連續出手）
    if (!repeat || name === 'left' || name === 'right') this.press(name, when)
    return true
  }

  // ── 選單彈窗 ──
  private openPopup(when: number): void {
    const e = this.el
    if (this.game.phase === 'power') this.press('backspace', when) // 力道表在跑的話先退回「方向」，不然選單開著表還在跑
    this.popupOpen = true
    this.restartArmed = false
    this.selectItem(0)
    setText(e.fullItem, document.fullscreenElement ? '離開全螢幕' : '全螢幕')
    setText(e.restartItem, '重新開始這一局')
    e.popup.classList.add('open')
  }

  /** 用鍵盤選選單裡的第 i 個（頭尾相接）；選到的框起來（只有用鍵盤時看得到） */
  private selectItem(i: number): void {
    const n = this.popupItems.length
    this.popupSel = ((i % n) + n) % n
    this.popupItems.forEach((it, k) => it.el.classList.toggle('sel', k === this.popupSel))
  }

  private closePopup(): void {
    this.popupOpen = false
    this.el.popup.classList.remove('open')
  }

  /** 一般比賽：從第 1 格重新開始。要按兩次，免得不小心按到整局就沒了。 */
  private restart(): void {
    if (!this.restartArmed) {
      this.restartArmed = true
      setText(this.el.restartItem, '再按一次就重新開始')
      return
    }
    this.game.history = []
    this.game.nextThrow()
    this.closePopup()
  }

  private relayout(): void {
    const layout: Layout = isPortrait() ? 'portrait' : 'overlay'
    if (layout !== this.layout) {
      this.layout = layout
      this.root.dataset.layout = layout
      this.stage.markDirty()
      this.meterDirty = true
      this.fr = null // 直式、橫式的鏡頭不一樣，要重建
      // 狀態（第幾格第幾球）：橫式在右上角「選單」旁邊；直式太窄，會跟記分表撞在一起，改放左邊資訊的第一行
      if (layout === 'portrait') this.el.info.prepend(this.el.status)
      else this.el.statusBox.prepend(this.el.status)
    }
  }

  /** 力道表要幾列高：直式畫面比較窄，表疊在球道上，矮一點 */
  private fitMeter(): void {
    if (!this.meterDirty) return
    this.meterDirty = false
    const lineH = parseFloat(getComputedStyle(this.el.meterBody).lineHeight) || 13
    const avail = this.stage.el.clientHeight * (this.layout === 'portrait' ? 0.5 : 0.78)
    this.meterRows = Math.max(4, Math.min(40, Math.floor(avail / lineH) - 6))
  }

  frame(now: number): void {
    this.relayout()
    if (this.stage.update() || this.fr === null) {
      const { cols, rows } = this.stage.screen
      if (cols > 0) this.fr = new Frame(cols, rows, this.layout === 'portrait' ? PORTRAIT_FIT : FIT_ASPECT)
    }
    if (this.fr === null) return
    this.fitMeter()
    this.game.think(performance.now() + THINK_BUDGET)
    this.settle()
    this.game.update(now)
    this.settle()
    this.record()
    this.game.tone = display.look !== 'mono'
    this.stage.screen.setColor(MAT.BALL, BALL_COLORS[this.game.ballType.key])
    this.stage.draw(this.grid(this.fr, now))
    this.updateHud(now)
    if (this.match) this.updateSheet()
  }

  /**
   * 這一格的畫面。畫面不會動的時候（瞄準的三步、球瓶停下來一陣子之後）沿用上一格畫好的 Grid：
   * 不用重跑光線追蹤，stage.draw() 看到同一個 Grid 也不重傳、不重畫。玩家大部分時間都在瞄準，手機上可以省不少電。
   */
  private grid(fr: Frame, now: number): Grid {
    const key = this.stillKey(now)
    const s = this.still
    if (key !== null && s !== null && s.key === key && s.fr === fr) return s.grid
    const g = this.game
    // 跟 Game.frame() 一樣，只是大字由這裡決定（多了 SPARE、DOUBLE、TURKEY!）
    const grid = render(fr, g.view(now), g.tone)
    const word = this.bannerWord(now)
    if (word) putBanner(grid, word, g.bannerRow(fr.H))
    this.still = key === null ? null : { key, fr, grid }
    return grid
  }

  /** 這一刻的大字：全倒時看連續幾次（DOUBLE、TURKEY!），補中是 SPARE；什麼時候出現、閃幾下都跟 STRIKE! 一樣 */
  private bannerWord(now: number): string | null {
    const g = this.game
    const word = g.bannerWord(now)
    if (word === 'STRIKE!') return streakWord(strikeStreak(g.history, g.result)) ?? word
    if (word) return word
    return spareBanner(g, now) ? 'SPARE' : null
  }

  /**
   * 畫面不會動的話，回傳描述這一格內容的字串（一樣就沿用上一格）；會動就回傳 null。
   *   瞄準時：畫面只跟站位、方向、球種（指孔）、擺了哪些瓶、灰階有關（力道表是 HTML）
   *   球瓶停下來 STILL_AFTER 秒以後：大字也不閃了。鏡頭還在極慢地往前靠（不到 1 mm），看不出來，就停在這裡
   */
  private stillKey(now: number): string | null {
    const g = this.game
    const tone = g.tone ? 'tone' : 'mono'
    if (g.replay === null) return `aim ${g.board} ${g.aim} ${g.typeI} ${g.rack.join(',')} ${tone}`
    if (g.result !== null && now - g.t0 > g.replay.length + STILL_AFTER) return `end ${g.history.length} ${tone}`
    return null
  }

  /** 記分表：history 變了才重算每一格的字；現在這一格（看結果時是剛丟的那一格）框起來 */
  private updateSheet(): void {
    const g = this.game
    const p = this.match!.progress(g.history)
    if (this.sheetOf?.history !== g.history || this.sheetOf.n !== g.history.length) {
      this.sheetOf = { history: g.history, n: g.history.length }
      scoreSheet(p).forEach((f, i) => {
        f.slots.forEach((m, k) => {
          setText(this.cells[i].slots[k], m)
          this.cells[i].slots[k].classList.toggle('split', f.splits[k])
        })
        setText(this.cells[i].total, f.total === null ? ' ' : String(f.total))
      })
    }
    const last = p.balls[p.balls.length - 1]
    const cur = g.phase === 'result' && last ? last.frame : p.next?.frame ?? -1
    this.cells.forEach((c, i) => c.el.classList.toggle('cur', i === cur))
  }

  private updateHud(now: number): void {
    const g = this.game
    const e = this.el
    const phase = g.phase
    const keyboard = inputMode() === 'keyboard'
    const aiming = phase === 'position' || phase === 'direction' || phase === 'power'
    setText(e.steps, aiming ? g.stepsText() : null)
    setText(e.ball, aiming ? `球種：${g.ballType.name}${keyboard && phase !== 'power' ? '（Tab 換球）' : ''}` : null)
    setText(e.aim, aiming ? `站位：第 ${g.board} 片板　方向：${g.aimText()}` : null)
    setText(e.shot, aiming ? null : g.shotText())
    setText(e.status, g.rules.status(g.history))
    // 站位時的說明：技術球寫這個陣型怎麼解，其他寫球種的特色（換球的提示框裡也有）
    const sp = this.spare
    setText(e.note, phase !== 'position' ? null : sp ? `${sp.id}${sp.nick ? `（${sp.nick}）` : ''}：${sp.note}` : g.ballType.note)

    // 換球（Tab 或「換球」按鈕）：畫面中間跳出提示框，左上角的球種也亮一下；剛進畫面時不跳
    if (g.typeI !== this.toastType) {
      if (this.toastType >= 0) this.toastUntil = now + TOAST_TIME
      this.toastType = g.typeI
      setText(e.toastHead, `換球　${g.typeI + 1} / ${BALL_TYPES.length}`)
      setText(e.toastName, g.ballType.name)
      setText(e.toastNote, g.ballType.note)
      this.toastItems.forEach((s, i) => s.classList.toggle('cur', i === g.typeI))
    }
    const toast = now < this.toastUntil && (phase === 'position' || phase === 'direction')
    e.toast.classList.toggle('show', toast)
    e.ball.classList.toggle('flash', toast)
    const over = this.match?.over(g.history) ?? false // 一般比賽打完 10 格了（看最後一球的結果時）
    const next = over ? '再來一局' : '丟下一球'
    if (this.match && phase === 'result') setText(e.help, keyboard ? `空白鍵 ${next}　Esc 選單` : `點畫面${next}`)
    else setText(e.help, keyboard ? HELP[phase] : TOUCH_HELP[phase])

    // 直式畫面窄，滾球、看結果時力道表會擋住右邊的瓶，所以只在抓力道時顯示（出手的球速左上角有寫）
    const mv = this.layout === 'portrait' && phase !== 'power' ? null : g.meterValue(now)
    setVisible(e.meter, mv !== null)
    if (mv) {
      const m = meterText(mv.p, this.meterRows, g.ballType, mv.last)
      setText(e.meterBody, m.lines.join('\n'))
      setText(e.meterPct, m.percent)
      setText(e.meterSpeed, m.speed)
      setText(e.meterLast, m.last)
    }

    const r = phase === 'result' ? g.result : null
    setVisible(e.result, r !== null)
    if (r) {
      const t = resultText(r)
      const spare = r.left.length === 0 && !r.strike // 打光了但不是全倒：一般比賽的補中（自由練習每球都擺滿，不會有）
      const streak = r.strike ? strikeStreak(g.history, r) : 0
      setText(e.resultTitle, spare ? (this.spare ? '解掉了！' : this.techTitle(r) ?? '補中！') : r.strike ? strikeTitle(streak) : t.title)
      // 全倒時瓶的圖全是「.」，沒什麼好看的：連續三次以上換成火雞
      setText(e.resultPins, t.pins.join('\n'))
      if (e.resultPins.hidden !== streak >= 3) e.resultPins.hidden = streak >= 3 // 有變才改（每一格都會跑到這裡）
      if (e.resultTurkey.hidden !== streak < 3) e.resultTurkey.hidden = streak < 3
      if (streak >= 3) drawTurkey(e.resultTurkey, streak)
      setText(e.resultExtra, over ? this.overText() : this.spare ? this.spareText() : this.match ? this.splitText(r) : null)
      e.result.classList.toggle('good', r.strike || spare)
      // 放在 STRIKE!、SPARE 大字下面（沒有大字就放在畫面 45% 的地方），不擋住還站著的瓶
      const H = this.stage.screen.rows
      const j = r.strike || spare || r.gutter ? g.bannerBottom(H) : Math.trunc(H * 0.45)
      const top = this.stage.canvasTop + j * this.stage.screen.cssCellH
      const max = this.stage.el.clientHeight - e.result.offsetHeight - 8
      e.result.style.marginTop = `${Math.max(0, Math.min(top, max))}px`
    }

    setVisible(e.ballBtn, phase === 'position' || phase === 'direction')
    setVisible(e.back, phase === 'direction' || phase === 'power')
  }

  /** 一般比賽：剛丟的這一球解掉了表上的 split（技術球），結果框的標題寫加幾分 */
  private techTitle(r: ShotResult): string | null {
    const h = this.game.history
    if (!this.match || h[h.length - 1] !== r) return null
    const t = this.match.tech(h).find((x) => x.ball === h.length - 1)
    return t ? `技術球！解掉 ${t.set.id}　+${t.points}` : null
  }

  /** 一般比賽：第一球打剩 split 的話寫出來；是表上的，提醒第二球解掉有加分 */
  private splitText(r: ShotResult): string | null {
    const h = this.game.history
    if (h[h.length - 1] !== r || !this.match!.progress(h).balls[h.length - 1]?.split) return null
    const set = findSplit(r.left)
    return set && BONUS[set.level] > 0 ? `split！${set.id}${set.nick ? `（${set.nick}）` : ''}：解掉另外加 ${BONUS[set.level]} 分` : 'split！'
  }

  /** 一般比賽打完：正式的總分，技術球的加分另外寫 */
  private overText(): string {
    const h = this.game.history
    const total = score(this.match!.progress(h))
    const tech = techPoints(this.match!.tech(h))
    return `比賽結束　總分 ${total}${total === 300 ? '　完美局！' : ''}${tech > 0 ? `　技術球 +${tech}` : ''}`
  }

  /** 技術球的結果框：這個陣型累計解掉幾球（含以前練的），有資料的話跟職業選手比 */
  private spareText(): string {
    const sp = this.spare!
    const r = spareRecord(sp.id)
    const pct = r.tries > 0 ? `（${((100 * r.made) / r.tries).toFixed(r.tries >= 100 ? 1 : 0)}%）` : ''
    return `累計解掉 ${r.made}／${r.tries}${pct}${sp.real !== null ? `　職業選手 ${sp.real}%` : ''}`
  }

  destroy(): void {
    this.stage.destroy()
    this.ro.disconnect()
    this.offMode()
    this.display.destroy()
  }
}
