/**
 * 玩家的設定：慣用手、瞄準時的望遠小窗、直拿時要不要顯示全部的資訊。所有玩法共用，記在 localStorage（讀不到、寫不進去就用預設值）。
 * 遊戲的「選單」裡可以換（ui/game-scene.ts）；左手怎麼丟見 core/balls.ts 的 BallType.throw()，小窗見 core/lens.ts。
 * 全部的資訊是直拿時右上角的「⋮⋮⋮」按鈕切換的（手機畫面小，平常只留瞄準用的）。
 */
import type { Hand } from '../core/balls'

interface Player {
  hand: Hand
  lens: boolean // 瞄準時的望遠小窗
  details: boolean // 直拿時顯示全部的資訊（第幾格第幾球、步驟、球種、球種說明、瓶的小圖）
}

const KEY = 'ascii-bowling.player'
export const player: Player = { hand: 'right', lens: true, details: false }

function load(): void {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Player>
    if (s.hand === 'right' || s.hand === 'left') player.hand = s.hand
    if (typeof s.lens === 'boolean') player.lens = s.lens
    if (typeof s.details === 'boolean') player.details = s.details
  } catch {
    // 私密瀏覽、被封鎖：用預設值
  }
}

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(player))
  } catch {
    // 寫不進去就算了，只是下次要重選
  }
}

export function toggleHand(): void {
  player.hand = player.hand === 'right' ? 'left' : 'right'
  save()
}

export function toggleLens(): void {
  player.lens = !player.lens
  save()
}

export function toggleDetails(): void {
  player.details = !player.details
  save()
}

export const HAND_NAME: Record<Hand, string> = { right: '右手', left: '左手' }

load()
