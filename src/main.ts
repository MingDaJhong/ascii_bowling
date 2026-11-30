/**
 * 進入點：依網址的 #/ 切換畫面，每一格（requestAnimationFrame）更新目前的畫面，把鍵盤交給它。
 *
 *   #/       選單
 *   #/match  一般比賽（十格制計分）
 *   #/game   自由練習（每一球都擺滿、不計分）
 *   #/demo   自動示範
 *   #/wave   波紋（不在選單裡，要直接開網址）
 *
 * 用 # 的網址，GitHub Pages 這種純靜態的主機才不會在重新整理時 404。
 */
import './style.css'
import { eventTime, initInputMode, keyName } from './platform/input'
import { cycleLook, toggleCrt, toggleGlow } from './platform/settings'
import { getWebGL } from './platform/webgl'
import { DemoScene } from './ui/demo-scene'
import { GameScene } from './ui/game-scene'
import { MenuScene } from './ui/menu-scene'
import type { Scene } from './ui/scene'
import { WaveScene } from './ui/wave-scene'

const MAX_FPS = 60 // 120 Hz 的螢幕也只畫 60 格（夠順，也比較省電）

const app = document.getElementById('app')!
let scene: Scene | null = null

const nav = (hash: string): void => {
  if (location.hash !== hash) location.hash = hash
}

function route(): void {
  scene?.destroy()
  scene?.root.remove()
  const hash = location.hash
  scene = hash === '#/match' ? new GameScene(nav, 'match')
    : hash === '#/game' ? new GameScene(nav)
    : hash === '#/demo' ? new DemoScene(nav)
    : hash === '#/wave' ? new WaveScene(nav)
    : new MenuScene(nav)
  app.append(scene.root)
  document.title = scene instanceof MenuScene ? scene.title : `${scene.title}｜ASCII 保齡球`
}

initInputMode()
addEventListener('hashchange', route)
route()

/** 畫面設定的鍵，每個畫面都一樣（畫面自己沒用掉才算）：C 彩色／灰階／單色、G 光暈、V CRT 濾鏡 */
function displayKey(name: string): boolean {
  if (name === 'c') cycleLook()
  else if (name === 'g') toggleGlow()
  else if (name === 'v' && getWebGL()) toggleCrt()
  else return false
  return true
}

addEventListener('keydown', (e) => {
  const name = keyName(e)
  if (name === null || scene === null) return
  if (scene.key(name, eventTime(e), e.repeat) || (!e.repeat && displayKey(name))) e.preventDefault()
})

// iOS Safari：擋掉雙指縮放、長按選單，免得玩到一半畫面被放大
document.addEventListener('gesturestart', (e) => e.preventDefault())

let last = 0
const loop = (ts: number): void => {
  requestAnimationFrame(loop)
  if (ts - last < 1000 / MAX_FPS - 2) return
  last = ts
  scene?.frame(performance.now() / 1000)
}
requestAnimationFrame(loop)
