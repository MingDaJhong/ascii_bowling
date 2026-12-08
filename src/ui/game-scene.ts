/**
 * 保齡球小遊戲的網頁畫面：ASCII 場景畫在 canvas 上，文字、力道表、結果、按鈕是疊在上面的 HTML。
 *
 * 文字不畫進字元格（終端機版是畫進去的）：手機上一格只有 5～6 像素，中文會看不清楚，也點不到。
 * 只有 STRIKE!、GUTTER、SPARE 大字還是畫在字元格裡。
 *
 * 畫面一律佔滿整個螢幕，字疊在上面。版面（data-layout）只分橫、直：
 *   overlay   橫式：跟終端機版的位置差不多
 *   portrait  直式：鏡頭拉近（PORTRAIT_FIT），球瓶才不會太小；力道表矮一點。
 *             手機直拿畫面小，平常只留瞄準要看的（站位、方向、瞄第幾支箭頭，放在下面說明的上面），
 *             第幾格第幾球（記分表上有）、步驟（下面的說明有）、球種（寫在「換球」按鈕上）、球種說明（換球時的提示框有）、
 *             瓶的小圖（望遠小窗看得到）收起來；右上角「⋮⋮⋮」按鈕（鍵盤按 I）可以全部打開
 *
 * 觸控（手機、平板）的操作：
 *   站位、方向  左右拖曳畫面調整，點一下確定
 *   力道        點一下出手；滾球中點一下跳過；看結果時點一下丟下一球
 *   按鈕        左下「返回」回上一步（看結果時換成「重播」）、右下「換球」（寫著現在的球種）、直拿時右上角「⋮⋮⋮」打開全部資訊；
 *               其他的收在右上角的「選單」裡，照用途分段（buildPopup()）：這一局（技術球換球瓶陣、提示；一般比賽重新開始）、
 *               瞄準（望遠小窗、慣用手）、畫面和聲音、回主選單
 * 鍵盤的操作不變（core/game.ts 的 HELP）。拖曳、點擊、按鈕最後都轉成同樣的按鍵名稱交給 Game.handle()，遊戲本體不用改。
 * 這幾個鍵不交給 Game：
 *   Esc      打開、關掉「選單」（Game 裡 Esc 跟 Backspace 一樣是回上一步，網頁版回上一步只用 Backspace）；
 *            選單裡方向鍵照畫面上的位置移動（moveSel()）、Enter 確定、Q 回主選單
 *   [ ]      技術球：換上一個、下一個球瓶陣（選單開著也可以）
 *   Z        望遠小窗開關
 *   R        看結果時：球瓶區的慢動作重播（core/slowmo.ts）；重播中空白鍵、Enter、Esc、Backspace、點畫面都是結束重播
 *   C、G、V、M  畫面、聲音設定是所有畫面共用的（platform/settings.ts，main.ts 處理），Game.tone 每一格照設定改
 *
 * 三種玩法共用這個畫面：自由練習（每一球都擺滿、不計分）、一般比賽（十格制計分，多一張記分表）、
 * 技術球（每一球都擺同一組瓶，見 core/spares.ts；記錄存在 platform/records.ts，選單最上面可以直接換球瓶陣）。
 *
 * 瞄準時的輔助：球道的箭頭上疊一個 ^（render.ts 的 putArrows()），左上角寫瞄準線經過第幾支箭頭（core/aim.ts）；
 * 擺的瓶不到十支（一般比賽的第二球、技術球）時再畫一張瓶的小圖，手機上遠方的瓶只有一個字大，看不出剩哪幾支。
 * 還有望遠小窗（core/lens.ts）：球瓶區放大 2～3.5 倍畫在主畫面裡，橫拿放在球道右邊、直拿放在右上角球瓶的上面，
 * 小窗裡綠色的 ^ 是綠線延伸到 1 號瓶那一排的地方（render.ts 的 putAimMark()）；
 * 不能被 HTML 的字擋住，所以可以放的範圍照字的位置量（lensAreaFor()），字的大小變了就重量。
 * 直拿時球瓶上面要空出小窗的高度，畫面矮的話整個主畫面往下移幾列（measureLift()）。
 * 慣用手（platform/player.ts）：左手的木板從左邊數，球種說明的左右也跟著換。
 * 聲音：滾球、碰撞、大字的配樂由 shot-sound.ts 照播放的時間決定（platform/audio.ts 合成）。
 */
import { aimTarget, shownBoard } from '../core/aim'
import { BALL_TYPES } from '../core/balls'
import { FreePlay, Game, HELP, SEED, meterText, resultText, type Phase, type ShotResult } from '../core/game'
import { FRAMES, TenPin, matchStats, score, scoreSheet, sheetText, spareBanner, strikeStreak, strikeTitle, streakWord, techPoints } from '../core/match'
import { PyRandom } from '../core/py'
import { liftFrame, pinInset, portraitFit, type Inset, type LensArea, type PortraitFit } from '../core/lens'
import type { Picture } from '../core/picture'
import { FIT_ASPECT, Frame, MAT, type View } from '../core/render'
import { SLOW, SlowMo, canSlowMo } from '../core/slowmo'
import { BONUS, LEVEL_NAME, SPARES, SpareChallenge, bestShot, cleared, findSplit, type SpareSet } from '../core/spares'
import { speaker, type Jingle } from '../platform/audio'
import { bindButton, bindDrag, bindTap, inputMode, onInputMode } from '../platform/input'
import { HAND_NAME, player, toggleDetails, toggleHand, toggleLens } from '../platform/player'
import { addMatchGame, addSpareTry, matchRecord, matchSummary, setLastSpare, spareRecord } from '../platform/records'
import { density, display } from '../platform/settings'
import { canShare, shareText } from '../platform/share'
import { DisplayButtons } from './display-buttons'
import { pinArt } from './pin-art'
import { BALL_COLORS, BOWLING_GLYPHS, BOWLING_SCREEN, PORTRAIT_FIT, bowlingFit, isPortrait, type Navigate, type Scene } from './scene'
import { ShotSound } from './shot-sound'
import { spareStats } from './spare-scene'
import { Stage, h, setText, setVisible } from './stage'

/** 觸控版的說明（鍵盤版的在 core/game.ts 的 HELP） */
const TOUCH_HELP: Record<Phase, string> = {
  position: '左右拖曳調整站位，點一下確定',
  direction: '左右拖曳調整方向，點一下確定',
  power: '看準時機，點畫面出手！',
  rolling: '點畫面跳過',
  result: '點畫面再丟一球',
}

/** 這個畫面會用到的按鍵（C、G、V、M 畫面和聲音的設定在 main.ts）；up、down 是選單裡選項目用的 */
const KEYS = ['left', 'right', 'up', 'down', 'space', 'enter', 'esc', 'backspace', 'tab', 'q', 'z', 'r', 'i', 'h', 's', '[', ']']

type Layout = 'overlay' | 'portrait'

/** 換球的提示框顯示幾秒（之後淡掉） */
const TOAST_TIME = 1.4
const HINT_TIME = 4 // 技術球的提示框顯示幾秒
const NOTICE_TIME = 2 // 「已複製記分表」這種短訊息在下面的說明那一行顯示幾秒
const THINK_BUDGET = 4 // 出手後每一格最多花幾毫秒算球瓶區（見 Game.think()；60 fps 一格 16.7 ms）
const STILL_AFTER = 1.5 // 球瓶停下來（記錄播完）幾秒後畫面就不會再變：STRIKE!、SPARE 大字最晚在這之前停止閃爍
const SLOW_HOLD = 0.8 // 慢動作重播播完後，停在最後一格多久才回到結果
const LOW_OVERLAP = 1 // 直拿時主畫面往下移，瞄準時的球底最多可以被下面的站位、瞄準的字蓋住幾列
const METER_RESERVE = 84 // 橫拿時右邊留給力道表的寬（CSS 像素）；力道表出現時量到比較寬就改用量到的（望遠小窗不能跟它疊）

/**
 * 慢慢拖的時候，多少像素算一步：站位一片板、方向 0.1 度。
 * 手機上至少 12、10 像素，手指放開時抖一下才不會跑掉；平板比較寬，一步也跟著變大。
 * 拖得快會加速（platform/input.ts 的 dragGain()），技術球比較寬的範圍一甩就到；範圍不夠的話，放開再拖一次就好。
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

/** 選單裡的一個項目和它做的事（照畫面上的順序），用鍵盤選；spare 是技術球的球瓶陣小圖 */
interface PopupItem {
  el: HTMLElement
  act: () => void
  spare?: SpareSet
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
  private savedGame: readonly unknown[] | null = null // 一般比賽：已經記進個人記錄的那一局（history；重新開始會換一份新的）
  private newBest = false // 一般比賽：剛打完的這一局破了最高分
  private notice: { text: string; until: number } | null = null // 下面的說明那一行暫時改寫的短訊息（flash()）
  private sheet: HTMLElement | null = null
  private cells: SheetCell[] = []
  private sheetOf: { history: readonly unknown[]; n: number } | null = null // 記分表現在畫的是哪一份 history
  private toastItems: HTMLElement[] = BALL_TYPES.map((t) => h('span', { class: 'toast-item' }, t.name))
  private toastType = -1 // 提示框上寫的是哪一種球（跟 game.typeI 不一樣就是剛換過）
  private toastUntil = 0 // 換球的提示框顯示到什麼時候（秒）
  private hintUntil = 0 // 技術球的提示框（hint()）顯示到什麼時候（秒）
  private popupOpen = false
  private popupItems: PopupItem[] = [] // 選單裡的項目（照畫面上的順序），用鍵盤選
  private popupSel = 0 // 用鍵盤選到第幾個
  private restartArmed = false // 「重新開始這一局」按過一次了（要按兩次，免得不小心整局就沒了）
  private stage: Stage
  private fr: Frame | null = null
  private fit: PortraitFit = { lift: 0, scale: 1 } // 直拿：主畫面往下移幾列、鏡頭拉遠幾倍（core/lens.ts 的 portraitFit()）
  private liftDirty = true // 畫面大小變了，下次瞄準時要重量 fit
  private still: { key: string; fr: Frame; view: View } | null = null // 畫面靜止時沿用的鏡頭（見 show()）
  private pic: Picture = { fr: null!, view: null!, arrows: false, inset: null, aimScale: 1, banner: null } // 每一格重用，不每格建立
  private layout: Layout | null = null
  private meterRows = 20
  private meterDirty = true
  private ro: ResizeObserver
  private offMode: () => void
  private display = new DisplayButtons('btn', true)
  private rackShown: string | null = null // 瓶的小圖現在畫的是哪幾支（null = 沒顯示）
  private sound = new ShotSound(speaker)
  private lensArea: { fr: Frame; area: LensArea } | null = null // 望遠小窗可以放的範圍（null = 要重量）
  private lensVer = 0 // 範圍重量過幾次（畫面靜止時沿用的那一格要跟著重畫）
  private meterReserve = METER_RESERVE
  private meterMeasured = false
  private slow: { mo: SlowMo; fr: Frame; start: number } | null = null // 慢動作重播中
  private slowSound = new ShotSound(speaker) // 重播用另一份：一般的播放記得大字的配樂放過了，重播完不會再放一次

  private el = {
    info: h('div', { class: 'info' }),
    statusBox: h('div', { class: 'status' }),
    steps: h('div', { class: 'line' }),
    ball: h('div', { class: 'line' }),
    aim: h('div', { class: 'line' }),
    target: h('div', { class: 'line' }),
    rack: h('pre', { class: 'line rack-pins empty' }),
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
    aimBox: h('div', { class: 'aimbox' }), // 直拿：站位、方向、瞄準（和打開全部資訊時的球種說明）放在下面說明的上面
    help: h('div', { class: 'help line' }),
    back: h('button', { class: 'btn corner corner-l touch-only' }, '返回'),
    replayBtn: h('button', { class: 'btn corner corner-l touch-only' }, '重播'),
    ballBtn: h('button', { class: 'btn corner corner-r touch-only ball-btn' }, h('span', { class: 'btn-sub' }, '換球')),
    ballName: h('span'), // 「換球」按鈕上寫現在的球種（直拿時左上角不寫）
    infoBtn: h('button', { class: 'btn small info-btn', 'aria-label': '顯示全部資訊' }, h('span', { class: 'dots' })),
    menuBtn: h('button', { class: 'btn small', 'aria-haspopup': 'dialog' }, '選單', h('span', { class: 'key key-only' }, 'Esc')),
    // 選單彈窗
    popup: h('div', { class: 'popup' }),
    handItem: h('button', { class: 'btn' }),
    lensItem: h('button', { class: 'btn' }, h('span'), h('span', { class: 'key key-only' }, 'Z')),
    fullItem: h('button', { class: 'btn' }),
    restartItem: h('button', { class: 'btn' }),
    shareItem: h('button', { class: 'btn' }, h('span'), h('span', { class: 'key key-only' }, 'S')),
    matchStats: h('div', { class: 'popup-stats' }), // 一般比賽的個人記錄（最高分、平均、全倒率）
    hintItem: h('button', { class: 'btn' }, '提示', h('span', { class: 'key key-only' }, 'H')),
    prevItem: h('button', { class: 'btn' }, '‹ 上一個', h('span', { class: 'key key-only' }, '[')),
    nextItem: h('button', { class: 'btn' }, '下一個 ›', h('span', { class: 'key key-only' }, ']')),
    homeItem: h('button', { class: 'btn' }, '回主選單', h('span', { class: 'key key-only' }, 'Q')),
    closeItem: h('button', { class: 'btn' }, '回到遊戲', h('span', { class: 'key key-only' }, 'Esc')),
    // 技術球：選單最上面寫現在練的（用鍵盤、滑鼠選到別的小圖時，改寫那一個）
    pickLabel: h('div', { class: 'pick-label' }),
    pickPins: h('pre', { class: 'pick-pins', 'aria-hidden': 'true' }),
    pickName: h('div', { class: 'pick-name' }),
    pickNote: h('div', { class: 'pick-note' }),
    pickStats: h('div', { class: 'pick-stats' }),
  }

  constructor(private nav: Navigate, mode: 'free' | 'match' | 'spare' = 'free', set: SpareSet | null = null) {
    this.match = mode === 'match' ? new TenPin() : null
    this.spare = mode === 'spare' ? set : null
    this.game = new Game(new PyRandom(SEED), this.match ?? (this.spare ? new SpareChallenge(this.spare) : new FreePlay()))
    this.title = this.game.rules.name
    this.game.hand = player.hand
    if (this.spare) {
      setLastSpare(this.spare.id)
      // 補中一般用直球（不會勾，比較好瞄）；想用別的球一樣按 Tab、「換球」
      this.game.typeI = Math.max(0, BALL_TYPES.findIndex((t) => t.key === 'STRAIGHT'))
    }
    this.stage = new Stage(BOWLING_GLYPHS, bowlingFit, BOWLING_SCREEN)
    const e = this.el
    e.meter.append(h('div', { class: 'meter-title' }, '力道'), e.meterBody, e.meterPct, e.meterSpeed, e.meterLast)
    e.result.append(e.resultTitle, e.resultPins, e.resultTurkey, e.resultExtra)
    e.toast.append(e.toastHead, e.toastName, h('div', { class: 'toast-list' }, ...this.toastItems), e.toastNote)
    const full = (): void => {
      if (document.fullscreenElement) void document.exitFullscreen()
      else void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {})
      this.closePopup()
    }
    this.buildPopup(full)
    e.info.append(e.steps, e.ball, e.aim, e.target, e.rack, e.shot)
    e.statusBox.append(e.status, e.infoBtn, e.menuBtn)
    e.ballBtn.append(e.ballName)
    this.root = h('div', { class: `scene scene-game${this.match ? ' match' : ''}${this.spare ? ' spare' : ''}` },
      this.stage.el, e.info, e.statusBox,
      e.meter, e.result, e.toast, e.note, e.aimBox, e.help, e.back, e.replayBtn, e.ballBtn,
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
    bindButton(e.replayBtn, (when) => this.startSlow(when))
    bindButton(e.menuBtn, (when) => this.openPopup(when))
    bindButton(e.infoBtn, () => this.switchDetails())
    // 選單裡的按鈕放開才觸發（選單比畫面長時要捲，捲的時候不能誤按）；全螢幕本來就要等放開才能要求，瀏覽器規定的
    for (const it of this.popupItems) if (!it.spare && !this.display.items.some((d) => d.el === it.el)) bindTap(it.el, it.act)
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
    // 畫面、左上的字、右上的狀態、記分表變大變小：力道表的高度、望遠小窗可以放的範圍都要重算
    this.ro = new ResizeObserver(() => {
      this.meterDirty = true
      this.meterMeasured = false
      this.lensArea = null
      this.lensVer++
    })
    for (const el of [this.root, e.info, e.statusBox, ...(this.sheet ? [this.sheet] : [])]) this.ro.observe(el)
    this.offMode = onInputMode(() => (this.meterDirty = true))
  }

  private press(key: string, when: number): void {
    if (this.slow) {
      if (key === 'space' || key === 'enter' || key === 'backspace' || key === 'esc') this.stopSlow()
      return // 重播中不操作遊戲
    }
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

  /** 一般比賽：打完 10 格就把這一局記進個人記錄（只記一次；看結果時才進 history，跳過也一樣） */
  private recordMatch(): void {
    const m = this.match
    const h = this.game.history
    if (m === null || this.savedGame === h || !m.over(h)) return
    this.savedGame = h
    this.newBest = addMatchGame(matchStats(m.progress(h), m.tech(h))).best
  }

  key(name: string, when: number, repeat: boolean): boolean {
    if (!KEYS.includes(name)) return false
    if (name === 's') {
      if (!repeat && this.match) void this.share()
      return this.match !== null
    }
    if (name === 'z') {
      if (!repeat) this.switchLens()
      return true
    }
    if (name === 'i') {
      if (!repeat && this.layout === 'portrait') this.switchDetails()
      return this.layout === 'portrait'
    }
    if (name === '[' || name === ']') {
      if (!repeat && this.spare) this.switchSpare(name === '[' ? -1 : 1)
      return this.spare !== null
    }
    if (this.popupOpen) {
      // 選單開著的時候，不要操作到後面的遊戲
      if (name === 'up') this.moveSel(0, -1)
      else if (name === 'down') this.moveSel(0, 1)
      else if (name === 'left') this.moveSel(-1, 0)
      else if (name === 'right') this.moveSel(1, 0)
      else if (name === 'tab') this.selectItem(this.popupSel + 1)
      else if (repeat) return true
      else if (name === 'space' || name === 'enter') this.popupItems[this.popupSel].act()
      else if (name === 'esc' || name === 'backspace') this.closePopup()
      else if (name === 'q') this.nav('#/')
      return true
    }
    if (name === 'esc' && this.slow) {
      if (!repeat) this.stopSlow()
      return true
    }
    if (name === 'esc') {
      if (!repeat) this.openPopup(when)
      return true
    }
    if (name === 'h') {
      if (!repeat && this.spare) this.hint()
      return this.spare !== null
    }
    if (name === 'r') {
      if (!repeat) {
        if (this.slow) this.stopSlow()
        else this.startSlow(when)
      }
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
    setText(e.handItem, `慣用手：${HAND_NAME[player.hand]}`)
    this.lensText()
    setText(e.fullItem, document.fullscreenElement ? '離開全螢幕' : '全螢幕')
    setText(e.restartItem, '重新開始這一局')
    if (this.match) {
      setText(e.shareItem.firstChild as HTMLElement, canShare(inputMode() === 'touch') ? '分享記分表' : '複製記分表')
      setText(e.matchStats, matchSummary(matchRecord()) ?? '還沒打完過一局（打完 10 格會記下最高分、平均、全倒率）')
    }
    // 字都寫好、顯示出來以後才選（要量位置、捲到看得到）。技術球先選好現在練的那一個（方向鍵一按就是隔壁的球瓶陣）；其他選第一個
    e.popup.classList.add('open')
    const cur = this.popupItems.findIndex((it) => it.spare === this.spare && it.spare !== undefined)
    this.selectItem(Math.max(0, cur))
    // 觸控看不到選到哪一個，從最上面（現在練的、上一個／下一個）開始
    const panel = e.popup.firstElementChild
    if (panel && inputMode() === 'touch') panel.scrollTop = 0
  }

  /** 用鍵盤選選單裡的第 i 個（頭尾相接）；選到的框起來（只有用鍵盤時看得到），選單太長的話捲到看得到 */
  private selectItem(i: number): void {
    const n = this.popupItems.length
    this.popupSel = ((i % n) + n) % n
    this.popupItems.forEach((it, k) => it.el.classList.toggle('sel', k === this.popupSel))
    const it = this.popupItems[this.popupSel]
    if (this.spare) this.showPick(it.spare ?? null) // 先改上面的字（高度會變），再捲
    it.el.scrollIntoView({ block: 'nearest' })
  }

  /**
   * 方向鍵：照畫面上的位置，往那個方向找最近的項目（球瓶陣的小圖排成好幾列、設定是兩欄，用「下一個」不好找）。
   * 距離 = 往那個方向走多遠 + 3 × 旁邊錯開多少（兩個框重疊的部分不算錯開），同一列、同一欄的優先。找不到就不動。
   */
  private moveSel(dx: number, dy: number): void {
    const rect = (el: HTMLElement): DOMRect => el.getBoundingClientRect()
    const a = rect(this.popupItems[this.popupSel].el)
    let best = -1
    let bestD = Infinity
    this.popupItems.forEach((it, k) => {
      if (k === this.popupSel) return
      const b = rect(it.el)
      if (b.width === 0) return
      const along = dx !== 0 ? (b.left + b.right - a.left - a.right) / 2 * dx : (b.top + b.bottom - a.top - a.bottom) / 2 * dy
      if (along <= 1) return
      const gap = dx !== 0 ? Math.max(0, b.top - a.bottom, a.top - b.bottom) : Math.max(0, b.left - a.right, a.left - b.right)
      const d = along + 3 * gap
      if (d < bestD) {
        bestD = d
        best = k
      }
    })
    if (best >= 0) this.selectItem(best)
  }

  /**
   * 選單彈窗。常用的放上面，照用途分段，每段有標題，一眼找得到：
   *   這一局    技術球：現在練的球瓶陣、上一個／提示／下一個、全部的球瓶陣（小圖，點一下就換）；一般比賽：重新開始
   *   瞄準      望遠小窗、慣用手
   *   畫面和聲音  畫面、光暈、CRT 濾鏡、音效、全螢幕
   *   最下面    回主選單、回到遊戲
   * 技術球、橫拿的話分成左右兩欄（左邊球瓶陣、右邊其他的），不用捲。
   */
  private buildPopup(full: () => void): void {
    const e = this.el
    const d = this.display
    const items: PopupItem[] = []
    const add = <T extends HTMLElement>(el: T, act: () => void, spare?: SpareSet): T => {
      items.push({ el, act, spare })
      return el
    }
    const section = (title: string, ...kids: HTMLElement[]): HTMLElement =>
      h('section', { class: 'popup-sec' }, h('h2', { class: 'popup-sec-title' }, title), ...kids)
    // 每一段在橫拿的版面放哪一欄（style.css 的 .popup-body：橫拿時左邊這一局、瞄準，右邊畫面和聲音）
    const area = (el: HTMLElement, name: string): HTMLElement => {
      el.classList.add(`sec-${name}`)
      return el
    }
    const grid = (...kids: HTMLElement[]): HTMLElement => h('div', { class: 'popup-grid' }, ...kids)

    let main: HTMLElement | null = null
    const sp = this.spare
    if (sp) {
      // 全部的球瓶陣照難度分組，小圖點一下就換（用連結的 click：選單比畫面長時可以捲，捲動時才不會誤點）
      const groups = ([1, 2, 3, 4] as const).map((level) => {
        const tiles = SPARES.filter((s) => s.level === level).map((s) => {
          const a = h('a', { class: `pick${s.id === sp.id ? ' cur' : ''}`, href: `#/spare/${s.id}`, 'aria-label': s.nick ? `${s.id}（${s.nick}）` : s.id },
            pinArt(h('pre', { class: 'pick-art', 'aria-hidden': 'true' }), s.pins), h('span', { class: 'pick-id' }, s.id))
          a.tabIndex = -1
          a.addEventListener('click', (ev) => {
            ev.preventDefault()
            this.pickSpare(s)
          })
          a.addEventListener('pointerenter', (ev) => {
            if (ev.pointerType === 'mouse') this.showPick(s, true)
          })
          a.addEventListener('pointerleave', (ev) => {
            if (ev.pointerType === 'mouse') this.showPick(this.popupItems[this.popupSel]?.spare ?? null)
          })
          return add(a, () => this.pickSpare(s), s)
        })
        return h('div', { class: 'pick-group' }, h('div', { class: 'pick-level' }, LEVEL_NAME[level]), h('div', { class: 'pick-tiles' }, ...tiles))
      })
      main = section('球瓶陣',
        h('div', { class: 'pick-now' }, e.pickPins, h('div', { class: 'pick-text' }, e.pickLabel, e.pickName, e.pickNote, e.pickStats)),
        h('div', { class: 'popup-grid three' },
          add(e.prevItem, () => this.switchSpare(-1)), add(e.hintItem, () => this.hint()), add(e.nextItem, () => this.switchSpare(1))),
        ...groups)
    } else if (this.match) {
      main = section('這一局', e.matchStats, grid(add(e.restartItem, () => this.restart()), add(e.shareItem, () => void this.share())))
    }
    if (main) area(main, 'main')
    const aim = area(section('瞄準', grid(add(e.lensItem, () => this.switchLens()), add(e.handItem, () => this.switchHand()))), 'aim')
    const looks = d.items.map((it) => add(it.el, it.act))
    // iPhone 的 Safari 不能全螢幕（要「加入主畫面」）
    if (document.fullscreenEnabled) looks.push(add(e.fullItem, full))
    const screen = area(section('畫面和聲音', grid(...looks)), 'screen')
    const foot = h('div', { class: 'popup-foot' }, add(e.homeItem, () => this.nav('#/')), add(e.closeItem, () => this.closePopup()))
    const keys = sp ? '方向鍵選擇　Enter 確定　[ ] 換球瓶陣　Esc 關掉' : '方向鍵選擇　Enter 確定　Esc 關掉'
    // 回主選單、回到遊戲放在右邊那一欄的最下面（技術球橫拿時左邊比較高，右邊有空位；一欄的時候就是整個選單的最下面）
    const side = h('div', { class: 'popup-side' }, aim, screen, foot, h('div', { class: 'popup-hint key-only' }, keys))
    const body = h('div', { class: `popup-body${sp ? ' spare' : main ? ' has-main' : ''}` }, ...(main ? [main] : []), side)
    const panel = h('div', { class: `popup-panel${sp ? ' wide' : ''}`, role: 'dialog', 'aria-label': '選單' }, body)
    this.popupItems = items
    e.popup.append(panel)
  }

  /** 技術球的選單上面那一塊：s 是用鍵盤選到、滑鼠指著（mouse = true）的球瓶陣（null 或現在練的 = 寫現在練的） */
  private showPick(s: SpareSet | null, mouse = false): void {
    const cur = this.spare
    if (!cur) return
    const set = s ?? cur
    const e = this.el
    const other = set.id !== cur.id
    setText(e.pickLabel, !other ? '現在練' : mouse ? '點一下換成這個' : inputMode() === 'keyboard' ? '按 Enter 換成這個' : '換成這個？')
    e.pickLabel.classList.toggle('other', other)
    if (e.pickPins.dataset.id !== set.id) {
      e.pickPins.dataset.id = set.id
      pinArt(e.pickPins, set.pins)
    }
    setText(e.pickName, `${set.id}${set.nick ? `　${set.nick}` : ''}　${LEVEL_NAME[set.level]}`)
    setText(e.pickNote, set.note)
    setText(e.pickStats, spareStats(set))
  }

  /** 換成 s 這個球瓶陣（重新進技術球的畫面，跟從技術球的選單挑一樣）；就是現在練的就只關掉選單 */
  private pickSpare(s: SpareSet): void {
    if (this.spare && s.id === this.spare.id) this.closePopup()
    else this.nav(`#/spare/${s.id}`, true)
  }

  /** 技術球：換上一個（d = -1）、下一個（d = 1）球瓶陣，照技術球選單的順序，頭尾相接 */
  private switchSpare(d: number): void {
    if (!this.spare) return
    const n = SPARES.length
    const i = SPARES.findIndex((s) => s.id === this.spare!.id)
    this.nav(`#/spare/${SPARES[(((i + d) % n) + n) % n].id}`, true)
  }

  private closePopup(): void {
    this.popupOpen = false
    this.el.popup.classList.remove('open')
  }

  /** 換慣用手（記下來，下次也是）。選單不關，看得到換成哪一隻手 */
  private switchHand(): void {
    toggleHand()
    this.game.hand = player.hand
    setText(this.el.handItem, `慣用手：${HAND_NAME[player.hand]}`)
  }

  /** 看結果時：球瓶區的慢動作重播（球沒碰到瓶就沒有） */
  private startSlow(when: number): void {
    const g = this.game
    if (g.phase !== 'result' || this.slow || this.fr === null || !canSlowMo(g.replay)) return
    this.slow = { mo: new SlowMo(g.replay!, this.fr), fr: this.fr, start: when }
  }

  private stopSlow(): void {
    this.slow = null
    this.slowSound.stop()
  }

  /**
   * 技術球的提示：換成量出來最好的球種、站位和方向（core/spares.ts 的 BEST_R、BEST_L），
   * 回到「站位」這一步，畫面中間跳出提示框寫要用多少力道、這樣丟大約解掉幾成。正在滾的話，下一球才用得到。
   */
  private hint(): void {
    this.closePopup()
    const g = this.game
    const best = this.spare && bestShot(this.spare.id, player.hand)
    if (!best) return
    const [ball, power, board, aim, rate] = best
    g.typeI = Math.max(0, BALL_TYPES.findIndex((t) => t.key === ball))
    this.toastType = g.typeI // 換球的提示框不要跳
    this.toastUntil = 0
    g.board = board
    g.aim = aim
    while (g.phase === 'direction' || g.phase === 'power') g.handle('backspace', 0)
    this.hintUntil = performance.now() / 1000 + HINT_TIME
    const e = this.el
    setText(e.toastHead, '提示')
    setText(e.toastName, `站第 ${shownBoard(board, player.hand)} 片　${g.aimText()}`)
    const how = `${g.ballType.name}、力道 ${Math.round(power * 100)}%${power < 1 ? ' 左右' : ''}`
    const pct = rate < 1 ? rate.toFixed(1) : String(Math.round(rate))
    setText(e.toastNote, rate < 0.5 ? `${how}：遊戲裡幾乎解不掉，這樣丟最常只剩一支` : `${how}：遊戲裡這樣丟大約解掉 ${pct}%`)
  }

  /** 望遠小窗開關（記下來，下次也是）。選單不關 */
  private switchLens(): void {
    toggleLens()
    this.lensText()
    this.liftDirty = true // 小窗關掉的話主畫面不用往下移
  }

  /** 直拿：全部的資訊打開、收起來；字的多少變了，小窗的位置、主畫面往下移幾列都要重量 */
  private switchDetails(): void {
    toggleDetails()
    this.liftDirty = true
  }

  private lensText(): void {
    setText(this.el.lensItem.firstChild as HTMLElement, `望遠小窗：${player.lens ? '開' : '關'}`)
    this.el.lensItem.setAttribute('aria-pressed', String(player.lens))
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

  /**
   * 一般比賽：分享（觸控）或複製（鍵盤、滑鼠）文字的記分表，打到一半也可以。
   * 按鈕上的字改成結果（已複製），選單不關；選單關著（按 S）的話，下面的說明跳一下提示框。
   */
  private async share(): Promise<void> {
    const m = this.match
    if (!m) return
    const h = this.game.history
    const text = ['ASCII 保齡球', ...sheetText(m.progress(h), m.tech(h))].join('\n')
    const url = location.href.split('#')[0]
    const r = await shareText('ASCII 保齡球', text, url, inputMode() === 'touch')
    const msg = r === 'copied' ? '已複製記分表' : r === 'failed' ? '沒辦法複製（瀏覽器不允許）' : null
    if (msg === null) return
    if (this.popupOpen) setText(this.el.shareItem.firstChild as HTMLElement, msg)
    else this.flash(msg)
  }

  /** 下面的說明那一行暫時改寫成 text（NOTICE_TIME 秒） */
  private flash(text: string): void {
    this.notice = { text, until: performance.now() / 1000 + NOTICE_TIME }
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
      // 直式的站位、方向、瞄準、球種說明放在下面說明的上面（上面要留給望遠小窗）；橫式放回原位
      const e = this.el
      if (layout === 'portrait') {
        e.info.prepend(e.status)
        e.aimBox.append(e.note, e.aim, e.target)
      } else {
        e.statusBox.prepend(e.status)
        e.ball.after(e.aim, e.target)
        e.aimBox.before(e.note)
      }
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
    const resized = this.stage.update()
    if (resized) this.liftDirty = true
    if (resized || this.fr === null) {
      const { cols, rows } = this.stage.screen
      if (cols > 0) this.fr = this.layout === 'portrait' ? liftFrame(cols, rows, PORTRAIT_FIT, this.fit.lift, this.fit.scale) : new Frame(cols, rows, FIT_ASPECT)
    }
    if (this.fr === null) return
    this.fitMeter()
    this.game.think(performance.now() + THINK_BUDGET)
    this.settle()
    this.game.update(now)
    this.settle()
    this.record()
    this.recordMatch()
    if (this.slow && (this.game.phase !== 'result' || now - this.slow.start > this.slow.mo.length + SLOW_HOLD)) this.stopSlow()
    this.game.tone = display.look !== 'mono'
    this.stage.screen.setColor(MAT.BALL, BALL_COLORS[this.game.ballType.key])
    this.show(this.fr, now)
    const sl = this.slow
    if (sl) this.slowSound.update(sl.mo.replay, sl.mo.recTime(now - sl.start), null, SLOW)
    else this.sound.update(this.game.replay, now - this.game.t0, this.bannerWord(now))
    this.updateHud(now)
    if (this.match) this.updateSheet()
    if (this.liftDirty) this.measureLift()
  }

  /**
   * 直拿：主畫面要往下移幾列（平板還要把鏡頭拉遠），望遠小窗才放得下（core/lens.ts 的 portraitFit()）。
   * 瞄準時量上面的字蓋到哪裡、下面的說明從哪裡開始；只在畫面大小變了之後量一次，
   * 之後字換行、換成滾球時的字都不重算，畫面才不會跳上跳下。改了的話下一格重建 Frame。
   */
  private measureLift(): void {
    const fr = this.fr
    const phase = this.game.phase
    if (fr === null || !(phase === 'position' || phase === 'direction' || phase === 'power')) return
    this.liftDirty = false
    const hud = this.layout === 'portrait' && player.lens ? this.portraitHud(fr) : null
    const fit = hud ? portraitFit(fr.W, fr.H, PORTRAIT_FIT, this.portraitArea(fr, hud), hud.low, this.game.limits.boards) : { lift: 0, scale: 1 }
    if (fit.lift !== this.fit.lift || fit.scale !== this.fit.scale) {
      this.fit = fit
      this.fr = null
    }
  }

  /**
   * 直拿時 HTML 的字蓋到哪裡（格，連續的）：上面的記分表、「選單」蓋到第 top 列，左上的字（打開全部資訊、瓶的小圖、
   * 出手後的球速）的右緣在第 left 欄（沒有字是 0），下面的站位、瞄準從第 low 列開始。
   */
  private portraitHud(fr: Frame): { top: number; left: number; low: number } | null {
    const c = this.stage.screen.canvas.getBoundingClientRect()
    if (c.width <= 0 || c.height <= 0) return null
    const box = (el: Element): DOMRect | null => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 ? r : null
    }
    const e = this.el
    const tops = [e.statusBox, ...(this.sheet ? [this.sheet] : [])].map((el) => box(el)?.bottom ?? c.top)
    const rights = [...e.info.children].map((el) => box(el)?.right ?? c.left)
    const lows = [...e.aimBox.children, e.help].map((el) => box(el)?.top ?? c.bottom)
    const row = (y: number): number => ((y - c.top) / c.height) * fr.H
    return {
      top: row(Math.max(c.top, ...tops)),
      left: ((Math.max(c.left, ...rights) - c.left) / c.width) * fr.W,
      low: row(Math.min(c.bottom, ...lows)) + LOW_OVERLAP,
    }
  }

  /** 直拿時望遠小窗可以放的範圍：記分表、「選單」下面，左上的字的右邊（隔一格） */
  private portraitArea(fr: Frame, hud: { top: number; left: number }): LensArea {
    return { left: hud.left > 0 ? Math.ceil(hud.left) + 1 : 0, right: fr.W, top: Math.ceil(hud.top), bottom: fr.H }
  }

  /**
   * 這一格要畫什麼（core/picture.ts 的 Picture；怎麼畫由 Stage.show() 照畫質決定）。
   * 畫面不會動的時候（瞄準的三步、球瓶停下來一陣子之後）給 stillKey()：上一格算好的直接沿用，
   * 不用重跑光線追蹤、也不重傳、不重畫。玩家大部分時間都在瞄準，手機上可以省不少電。
   */
  private show(fr: Frame, now: number): void {
    const pic = this.pic
    pic.fr = fr
    pic.arrows = false
    pic.inset = null
    pic.banner = null
    const sl = this.slow
    if (sl) {
      // 慢動作重播：鏡頭的位置看畫面的形狀決定，畫面大小變了就重算
      if (sl.fr !== fr) Object.assign(sl, { mo: new SlowMo(sl.mo.replay, fr), fr })
      pic.view = sl.mo.view(now - sl.start)
      this.stage.show(pic, null)
      return
    }
    const g = this.game
    const key = this.stillKey(now)
    // 畫面靜止的時候不用重算鏡頭（Stage 會沿用上一格；Frame 變了的話它會重畫，那時 still 也會清掉）
    if (key === null || key !== this.still?.key || this.still.fr !== fr) {
      // 跟 Game.frame() 一樣，只是大字由這裡決定（多了 SPARE、DOUBLE、TURKEY!）；瞄準時箭頭上疊 ^、望遠小窗
      this.still = key === null ? null : { key, fr, view: g.view(now) }
    }
    pic.view = this.still?.view ?? g.view(now)
    if (g.replay === null) {
      pic.arrows = true
      pic.inset = this.inset(fr, pic.view.cam)
      pic.aimScale = Math.max(1, Math.round(density())) // 1.5× 以上箭頭放大（格子變小，箭頭不能跟著變小）
    }
    const word = this.bannerWord(now)
    if (word) pic.banner = { word, row: g.bannerRow(fr.H), scale: Math.max(1, Math.floor(density())) }
    this.stage.show(pic, key)
  }

  /** 瞄準時的望遠小窗：放多大、放在哪裡（關掉、放不下是 null） */
  private inset(fr: Frame, cam: readonly [number, number, number]): Inset | null {
    if (!player.lens) return null
    const area = this.lensAreaFor(fr)
    const place = this.layout === 'portrait' ? 'top' : 'side'
    return area && pinInset(fr, [cam[0], cam[1], cam[2]], area, place, this.game.limits.boards)
  }

  /**
   * 望遠小窗可以放的範圍（格）：不能蓋到 HTML 的字和按鈕。
   *   直拿：放在右上角，記分表、「選單」的下面，左上的字的右邊；下緣在球瓶上面（core/lens.ts 的 topSpot()）
   *   橫拿：放在右上角，「選單」的下面、力道表的左邊，下緣在下面的說明、「換球」按鈕的上面
   * 量一次就記住，字的大小變了（ResizeObserver）才重量。
   */
  private lensAreaFor(fr: Frame): LensArea | null {
    if (this.lensArea?.fr === fr) return this.lensArea.area
    const c = this.stage.screen.canvas.getBoundingClientRect()
    if (c.width <= 0 || c.height <= 0) return null
    const cw = c.width / fr.W
    const ch = c.height / fr.H
    const row = (y: number): number => (y - c.top) / ch
    const box = (el: HTMLElement): DOMRect | null => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 ? r : null
    }
    const e = this.el
    let area: LensArea
    if (this.layout === 'portrait') {
      area = this.portraitArea(fr, this.portraitHud(fr)!)
    } else {
      const status = box(e.statusBox)
      const lows = [e.note, e.help, e.ballBtn].map((el) => box(el)?.top ?? c.bottom)
      area = {
        left: 0,
        right: Math.floor((c.width - this.meterReserve) / cw),
        top: Math.ceil(row(status?.bottom ?? c.top)),
        bottom: Math.floor(row(Math.min(...lows))),
      }
    }
    this.lensArea = { fr, area }
    return area
  }

  /** 這一刻的大字：全倒時看連續幾次（DOUBLE、TURKEY!），補中是 SPARE；什麼時候出現、閃幾下都跟 STRIKE! 一樣 */
  private bannerWord(now: number): Jingle | null {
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
    if (g.replay === null) return `aim ${g.board} ${g.aim} ${g.typeI} ${g.rack.join(',')} ${tone} ${player.lens} ${this.lensVer}`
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
    // 直拿、沒打開全部資訊：只留瞄準要看的（見檔案開頭）
    const brief = this.layout === 'portrait' && !player.details
    setText(e.steps, aiming && !brief ? g.stepsText() : null)
    const hand = player.hand
    const left = hand === 'left' ? '・左手' : ''
    setText(e.ball, aiming && !(brief && !keyboard) ? `球種：${g.ballType.name}${left}${keyboard && phase !== 'power' ? '（Tab 換球）' : ''}` : null)
    setText(e.ballName, g.ballType.name)
    setText(e.aim, aiming ? `站位：第 ${shownBoard(g.board, hand)} 片板　方向：${g.aimText()}` : null)
    setText(e.target, aiming ? aimTarget(g.board, g.aim, hand) : null)
    this.showRack(aiming && g.rack.length < 10 && !(brief && player.lens) ? g.rack : null)
    setText(e.shot, aiming ? null : g.shotText())
    setText(e.status, brief ? null : g.rules.status(g.history))
    // 站位時的說明：技術球寫這個陣型怎麼解，其他寫球種的特色（換球的提示框裡也有）
    const sp = this.spare
    setText(e.note, phase !== 'position' || brief ? null : sp ? `${sp.id}${sp.nick ? `（${sp.nick}）` : ''}：${sp.note}` : g.ballType.noteFor(hand))
    e.infoBtn.setAttribute('aria-pressed', String(player.details))

    // 換球（Tab 或「換球」按鈕）：畫面中間跳出提示框，左上角的球種也亮一下；剛進畫面時不跳
    if (g.typeI !== this.toastType) {
      if (this.toastType >= 0) this.toastUntil = now + TOAST_TIME
      this.hintUntil = 0 // 自己換了球，提示框就收起來
      this.toastType = g.typeI
      setText(e.toastHead, `換球　${g.typeI + 1} / ${BALL_TYPES.length}`)
      setText(e.toastName, g.ballType.name)
      setText(e.toastNote, g.ballType.noteFor(hand))
      this.toastItems.forEach((s, i) => s.classList.toggle('cur', i === g.typeI))
    }
    const hinting = now < this.hintUntil && (phase === 'position' || phase === 'direction')
    const toast = (now < this.toastUntil || hinting) && (phase === 'position' || phase === 'direction')
    e.toast.classList.toggle('hint', hinting)
    e.toast.classList.toggle('show', toast)
    e.ball.classList.toggle('flash', toast)
    e.ballName.classList.toggle('flash', toast) // 直拿時左上角不寫球種，改亮「換球」按鈕上的
    const over = this.match?.over(g.history) ?? false // 一般比賽打完 10 格了（看最後一球的結果時）
    const next = over ? '再來一局' : '丟下一球'
    const slowable = phase === 'result' && canSlowMo(g.replay)
    const slowKey = slowable ? '　R 慢動作重播' : ''
    const shareKey = over ? '　S 複製記分表' : ''
    if (this.notice && now < this.notice.until) setText(e.help, this.notice.text)
    else if (this.slow) setText(e.help, keyboard ? `慢動作重播（${SLOW} 倍速）　空白鍵、R 結束` : `慢動作重播（${SLOW} 倍速）　點畫面結束`)
    else if (this.match && phase === 'result') setText(e.help, keyboard ? `空白鍵 ${next}${shareKey}${slowKey}　Esc 選單` : over ? '點畫面再來一局（分享記分表在選單裡）' : `點畫面${next}`)
    else if (phase === 'result') setText(e.help, keyboard ? `空白鍵 再丟一球${slowKey}　Esc 選單` : TOUCH_HELP[phase])
    else if (this.spare && phase === 'position' && keyboard) setText(e.help, `${HELP[phase]}　H 提示　[ ] 換球瓶陣`)
    else setText(e.help, keyboard ? HELP[phase] : TOUCH_HELP[phase])

    // 直式畫面窄，滾球、看結果時力道表會擋住右邊的瓶，所以只在抓力道時顯示（出手的球速左上角有寫）
    // 慢動作重播時也收起來，不擋住畫面右邊的瓶
    const mv = this.slow || (this.layout === 'portrait' && phase !== 'power') ? null : g.meterValue(now)
    setVisible(e.meter, mv !== null)
    if (mv) {
      const m = meterText(mv.p, this.meterRows, g.ballType, mv.last)
      setText(e.meterBody, m.lines.join('\n'))
      setText(e.meterPct, m.percent)
      setText(e.meterSpeed, m.speed)
      setText(e.meterLast, m.last)
      if (!this.meterMeasured && this.layout === 'overlay') {
        // 力道表第一次出現：量它實際多寬，比預留的寬的話，望遠小窗往左讓
        this.meterMeasured = true
        const w = this.stage.el.getBoundingClientRect().right - e.meter.getBoundingClientRect().left
        if (w > this.meterReserve) {
          this.meterReserve = w
          this.lensArea = null
          this.lensVer++
        }
      }
    }

    const r = phase === 'result' && !this.slow ? g.result : null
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
    setVisible(e.replayBtn, slowable && !this.slow)
  }

  /** 瞄準時瓶的小圖：擺了哪幾支（pins 是 null 就不顯示）；有變才重畫（每一格都會呼叫） */
  private showRack(pins: readonly number[] | null): void {
    const key = pins === null ? null : pins.join(',')
    if (key === this.rackShown) return
    this.rackShown = key
    const el = this.el.rack
    el.classList.toggle('empty', pins === null)
    if (pins === null) return
    pinArt(el, pins)
    el.setAttribute('aria-label', `剩下的瓶：${pins.map((p) => p + 1).join('、')} 號`)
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
    const best = this.newBest ? '　最高分！' : ''
    return `比賽結束　總分 ${total}${total === 300 ? '　完美局！' : best}${tech > 0 ? `　技術球 +${tech}` : ''}`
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
    this.sound.stop()
    this.slowSound.stop()
    this.ro.disconnect()
    this.offMode()
    this.display.destroy()
  }
}
