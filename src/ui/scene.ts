/** 一個畫面（選單、遊戲、自動示範、波紋）都長這樣，main.ts 負責切換和每一格的更新。 */
import { CHARS, INK } from '../core/render'
import type { FitOptions, RGB, ScreenOptions } from '../platform/screen'
import { density } from '../platform/settings'

export interface Scene {
  readonly root: HTMLElement
  readonly title: string
  /** 每一格（requestAnimationFrame）呼叫一次；now 是秒（performance.now() / 1000） */
  frame(now: number): void
  /** 鍵盤按鍵；回傳 true 表示這個鍵被用掉了（不要讓瀏覽器捲動頁面、移動焦點） */
  key(name: string, when: number, repeat: boolean): boolean
  destroy(): void
}

/** 換到 hash 那個畫面；replace = true 是換掉現在這一頁的瀏覽記錄（技術球換球瓶陣：換了好幾次以後，瀏覽器的「上一頁」才不用一個一個退回去） */
export type Navigate = (hash: string, replace?: boolean) => void

/** 保齡球畫面的格數（密度 1×）：瀏覽器比終端機的 Python 版快很多，可以畫得更細（終端機版最多 240 × 72） */
export const BOWLING_FIT: FitOptions = { maxCols: 320, maxRows: 100, minCell: 5 }

/** 照密度（設定）放大的格數：欄數、列數乘上密度，一格最小的寬度除以密度（字跟著變小，看到的範圍不變） */
export function bowlingFit(): FitOptions {
  const d = density()
  return { maxCols: Math.round(BOWLING_FIT.maxCols * d), maxRows: Math.round(BOWLING_FIT.maxRows * d), minCell: BOWLING_FIT.minCell / d }
}

/**
 * 直式的鏡頭（Frame 的 fitAspect）：直式畫面的大小是看寬度決定的，畫面再高球瓶也不會變大，
 * 所以比橫式的 FIT_ASPECT（2.6）拉近，球瓶大約大 2.6 / 1.7 ≈ 1.5 倍；代價是近處球道的兩側會切掉一些。
 * 再拉近（例如 1.6）的話，站在最邊邊的木板（第 5、35 片）時球會被切掉一半。
 */
export const PORTRAIT_FIT = 1.7

/** 保齡球畫面會用到的字：亮度字元、描邊字元、大字、箭頭上的 ^（render.ts 的 putArrows()） */
export const BOWLING_GLYPHS = ' .-:;+=cx*oXaO#@()/\\_^|'

/** 保齡球畫面的字型校正：亮度字元和它們原本假設的墨水量（照 Menlo 量的） */
export const BOWLING_SCREEN: ScreenOptions = { ramp: CHARS, ink: INK }

/** 波紋（主選單的背景也是）的顏色 */
export const WAVE_TINT: RGB = [110, 205, 255]

/** 每一種球的顏色（彩色畫面）：球上只差在指孔，光看形狀不容易分出換了哪一種（key 是 balls.ts 的 BallType.key） */
export const BALL_COLORS: Record<string, RGB> = {
  UFO: [196, 128, 255],
  STRAIGHT: [255, 96, 84],
  HOOK: [90, 158, 255],
  'TWO-HAND': [255, 162, 56],
  REVERSE: [96, 228, 136],
}

/** 直式（高比寬大）？ */
export function isPortrait(): boolean {
  return innerHeight > innerWidth
}
