/**
 * 選單：背景是淡淡的波紋，前面是四個選項。↑↓ 選擇、Enter 開始，或直接按數字鍵、用點的。
 * 一般比賽下面多一行個人記錄（最高分、平均、全倒率，platform/records.ts），打完過一局才有。
 * 下面一段「畫面和聲音」（畫質、密度、彩色／灰階／單色、光暈、CRT 濾鏡、音效，排成等寬的格子），開始玩之前就能先關掉會頭暈的效果、在安靜的地方先關掉聲音；
 * 最下面一行是全螢幕，和現在的版本、重新整理（拿最新的版本）。
 * 波紋動畫只當背景，不放進選單；頁面還在，直接開 #/wave 就看得到。
 */
import { CHARS, SPEED, render } from '../core/wave'
import { bindButton } from '../platform/input'
import { matchRecord, matchSummary } from '../platform/records'
import { buildName, currentBuild, reloadFresh } from '../platform/update'
import { DisplayButtons } from './display-buttons'
import { WAVE_TINT, type Navigate, type Scene } from './scene'
import { Stage, h } from './stage'

const ITEMS = [
  { hash: '#/match', name: '一般比賽', desc: '打 10 格、計分，全倒和補中照正式規則加分' },
  { hash: '#/spare', name: '技術球', desc: '挑一個難解的球瓶陣（例如 7-10）一直練' },
  { hash: '#/game', name: '自由練習', desc: '不計分，每一球都重新擺滿十支瓶' },
  { hash: '#/demo', name: '自動示範', desc: '一直播放隨機的全倒球' },
]

/** 選項下面的個人記錄（只有一般比賽有，打完過一局才顯示） */
function stats(hash: string): HTMLElement[] {
  const text = hash === '#/match' ? matchSummary(matchRecord()) : null
  return text ? [h('span', { class: 'item-stats' }, text)] : []
}

export class MenuScene implements Scene {
  readonly title = 'ASCII 保齡球'
  readonly root: HTMLElement
  private stage = new Stage(CHARS, () => ({ maxCols: 200, maxRows: 70, minCell: 9 }), { ramp: CHARS, tint: WAVE_TINT })
  private display = new DisplayButtons('btn small')
  private start: number | null = null
  private sel = 0
  private links: HTMLAnchorElement[]

  constructor(private nav: Navigate) {
    this.links = ITEMS.map((it, i) =>
      h('a', { class: 'item', href: it.hash },
        h('span', { class: 'item-key' }, `${i + 1}`),
        h('span', { class: 'item-name' }, it.name),
        h('span', { class: 'item-desc' }, it.desc),
        ...stats(it.hash)))
    this.links.forEach((a, i) => a.addEventListener('pointerenter', () => this.select(i)))
    const full = h('button', { class: 'btn small fullscreen' }, '全螢幕')
    full.addEventListener('click', () => {
      if (document.fullscreenElement) void document.exitFullscreen()
      else void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {})
    })
    // 重新整理：不用快取地拿最新的版本（加到主畫面的網頁 App 沒有瀏覽器的重新整理鈕；有新版本平常也會自己換，見 platform/update.ts）
    const reload = h('button', { class: 'btn small' }, '重新整理')
    bindButton(reload, () => void reloadFresh())
    const build = currentBuild()
    const version = h('span', { class: 'menu-version' }, build ? `版本 ${buildName(build)}` : '開發版')
    const d = this.display
    // 設定排成等寬的格子：六個（能用 WebGL）是三個一列，上面一列是換來換去的（畫質、密度、畫面），下面一列是開關；
    // 四個（不能用 WebGL，沒有畫質、CRT）是兩個一列。不整齊地換行看起來很亂
    const grid = h('div', { class: 'menu-grid' }, ...d.items.map((it) => it.el))
    grid.style.setProperty('--cols', String(d.items.length % 3 === 0 ? 3 : 2))
    // 最下面一行：左邊全螢幕，右邊現在的版本和重新整理（拿最新的版本，放在版本旁邊）
    const extras = h('div', { class: 'menu-extras' },
      h('section', { class: 'menu-sec' }, h('h2', { class: 'menu-sec-title' }, '畫面和聲音'), grid),
      h('div', { class: 'menu-foot' }, ...(document.fullscreenEnabled ? [full] : []), h('span', { class: 'menu-build' }, version, reload)))
    if (!document.fullscreenEnabled && /iP(hone|od)/.test(navigator.userAgent)) extras.append(h('p', { class: 'hint' }, 'iPhone：按「分享」→「加入主畫面」，就能全螢幕玩'))
    this.root = h('div', { class: 'scene scene-menu', 'data-layout': 'overlay' },
      this.stage.el,
      // 左邊（直的是上面）四個選項，右邊（直的是下面）設定；橫拿的手機很矮，左右兩欄才放得下（style.css 的 .menu）
      h('div', { class: 'menu' },
        h('div', { class: 'menu-main' },
          h('h1', {}, 'ASCII 保齡球'),
          h('p', { class: 'sub' }, '用字元畫出來的保齡球，原本在終端機裡玩'),
          h('nav', {}, ...this.links),
          h('p', { class: 'hint key-only' }, `↑↓ 選擇　Enter 開始（也可以直接按 ${ITEMS.map((_, i) => i + 1).join('、')}）`),
          h('p', { class: 'hint touch-only' }, '點一下開始')),
        extras,
      ),
    )
    this.select(0)
  }

  private select(i: number): void {
    this.sel = (i + ITEMS.length) % ITEMS.length
    this.links.forEach((a, k) => a.classList.toggle('sel', k === this.sel))
  }

  key(name: string, _when: number, repeat: boolean): boolean {
    if (name === 'up') this.select(this.sel - 1)
    else if (name === 'down' || name === 'tab') this.select(this.sel + 1)
    else if (name === 'enter' || name === 'space') {
      if (!repeat) this.nav(ITEMS[this.sel].hash)
    } else if (/^[1-9]$/.test(name) && Number(name) <= ITEMS.length) this.nav(ITEMS[Number(name) - 1].hash)
    else return false
    return true
  }

  frame(now: number): void {
    this.stage.update()
    this.start ??= now
    const { cols, rows } = this.stage.screen
    if (cols > 0) this.stage.draw(render((now - this.start) * SPEED * 0.5, cols, rows))
  }

  destroy(): void {
    this.stage.destroy()
    this.display.destroy()
  }
}
