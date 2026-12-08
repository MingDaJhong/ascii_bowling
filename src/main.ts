/**
 * 進入點：依網址的 #/ 切換畫面，每一格（requestAnimationFrame）更新目前的畫面，把鍵盤交給它。
 *
 *   #/       選單
 *   #/match  一般比賽（十格制計分）
 *   #/game   自由練習（每一球都擺滿、不計分）
 *   #/spare  技術球的選單；#/spare/7-10 直接練 7-10（core/spares.ts 的 id）
 *   #/demo   自動示範
 *   #/wave   波紋（不在選單裡，要直接開網址）
 *
 * 用 # 的網址，GitHub Pages 這種純靜態的主機才不會在重新整理時 404。
 */
import './style.css'
import { spareById } from './core/spares'
import { FrameWatch, drawEvery } from './platform/calibrate'
import { initAudio } from './platform/audio'
import { eventTime, initInputMode, keyName } from './platform/input'
import { cycleDensity, cycleLook, cycleQuality, setGpuCheck, toggleCrt, toggleGlow, toggleSound } from './platform/settings'
import { reloadIfWaiting, watchUpdates } from './platform/update'
import { getWebGL } from './platform/webgl'
import { DemoScene } from './ui/demo-scene'
import { GameScene } from './ui/game-scene'
import { MenuScene } from './ui/menu-scene'
import type { Scene } from './ui/scene'
import { SpareScene } from './ui/spare-scene'
import { askGpuCompare } from './ui/stage'
import { WaveScene } from './ui/wave-scene'

const MAX_FPS = 60 // 120 Hz 以上的螢幕也只畫大約 60 格（夠順，也比較省電；見 drawEvery()）

const app = document.getElementById('app')!
let scene: Scene | null = null

const nav = (hash: string, replace = false): void => {
  if (location.hash === hash) return
  if (replace) location.replace(hash)
  else location.hash = hash
}

function route(): void {
  scene?.destroy()
  scene?.root.remove()
  const hash = location.hash
  const spare = hash.startsWith('#/spare/') ? spareById(decodeURIComponent(hash.slice(8))) : null
  scene = hash === '#/match' ? new GameScene(nav, 'match')
    : spare ? new GameScene(nav, 'spare', spare)
    : hash.startsWith('#/spare') ? new SpareScene(nav)
    : hash === '#/game' ? new GameScene(nav)
    : hash === '#/demo' ? new DemoScene(nav)
    : hash === '#/wave' ? new WaveScene(nav)
    : new MenuScene(nav)
  app.append(scene.root)
  document.title = scene instanceof MenuScene ? scene.title : `${scene.title}｜ASCII 保齡球`
  reloadIfWaiting() // 玩到一半時部署了新版本：離開遊戲畫面就換成新的
}

initInputMode()
initAudio()
// ASCII 70 階要 GPU（WebGL2、夠多的貼圖單元和輸出）：不能用的話只有原本的畫質
setGpuCheck(() => getWebGL()?.scene() != null)
addEventListener('hashchange', route)
route()
// 部署了新版本就用新的（加到主畫面的網頁 App 很容易一直開到快取的舊版，見 platform/update.ts）；
// 遊戲畫面（一般比賽、技術球、自由練習）玩到一半不重新載入，等回到選單這些畫面
watchUpdates(() => !(scene instanceof GameScene))

/**
 * 畫面、聲音設定的鍵，每個畫面都一樣（畫面自己沒用掉才算）：
 * A 畫質（ASCII 70 階／原本）、D 密度、C 彩色／灰階／單色、G 光暈、V CRT 濾鏡、M 音效
 */
function displayKey(name: string): boolean {
  if (name === 'a') cycleQuality()
  else if (name === 'd') cycleDensity()
  else if (name === 'c') cycleLook()
  else if (name === 'g') toggleGlow()
  else if (name === 'v' && getWebGL()) toggleCrt()
  else if (name === 'm') toggleSound()
  else return false
  return true
}

const DEBUG = new URLSearchParams(location.search).has('debug')
if (DEBUG) (globalThis as { __askGpuCompare?: () => void }).__askGpuCompare = askGpuCompare

addEventListener('keydown', (e) => {
  const name = keyName(e)
  if (name === null || scene === null) return
  if (DEBUG && name === 'k') {
    askGpuCompare() // ASCII 70 階的光線追蹤跟 CPU 版逐格比（見 Stage.show()）
    return
  }
  if (scene.key(name, eventTime(e), e.repeat) || (!e.repeat && displayKey(name))) e.preventDefault()
})

// iOS Safari：擋掉雙指縮放、長按選單，免得玩到一半畫面被放大
document.addEventListener('gesturestart', (e) => e.preventDefault())

// 螢幕每更新幾次畫一格（見 drawEvery()）：一直量更新的間隔，每 30 次重新決定一次
// （螢幕的更新率會變：視窗拖到另一個螢幕、iPhone 的低耗電模式限制在 30 Hz）
const gaps = new FrameWatch(30)
let every = 1
let tick = 0
let prev = 0
const loop = (ts: number): void => {
  requestAnimationFrame(loop)
  if (prev > 0) gaps.push(ts - prev)
  prev = ts
  if (++tick % 30 === 0) every = drawEvery(gaps.median(), MAX_FPS)
  if (tick % every !== 0) return
  scene?.frame(performance.now() / 1000)
}
requestAnimationFrame(loop)
