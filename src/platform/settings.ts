/**
 * 畫面和聲音的設定：彩色／灰階／單色、光暈、CRT 濾鏡、音效。所有畫面共用，記在 localStorage（讀不到、寫不進去就用預設值）。
 *
 *   鍵盤  C 換畫面（彩色 → 灰階 → 單色）、G 光暈、V CRT 濾鏡、M 音效；每個畫面都能用（main.ts）
 *   觸控  遊戲右上角的「選單」、主選單下面的按鈕；自動示範的按鈕只換畫面
 *
 * 灰階、單色就是終端機版的兩種模式（render() 的 tone）；彩色是灰階再依東西上色。
 * CRT 濾鏡沒有自己選過的話：記憶體不到 4 GB 的裝置預設關掉，開著的時候一直很卡（不到 25 fps）也會自動關掉
 * （只關這一次，不記下來，下次開還會再試）。
 */
export type Look = 'color' | 'gray' | 'mono'
export const LOOKS: readonly Look[] = ['color', 'gray', 'mono']
export const LOOK_NAME: Record<Look, string> = { color: '彩色', gray: '灰階', mono: '單色' }

interface Display {
  look: Look
  glow: boolean
  crt: boolean
  sound: boolean // 音效（platform/audio.ts）
}

const KEY = 'ascii-bowling.display'
export const display: Display = { look: 'color', glow: true, crt: true, sound: true }
let crtChosen = false // 玩家自己選過 CRT 開或關（沒選過的話，太卡會自動關掉）
const listeners = new Set<() => void>()

function lowEnd(): boolean {
  const mem = (navigator as { deviceMemory?: number }).deviceMemory // 只有 Chrome 有
  return mem !== undefined && mem < 4
}

function load(): void {
  let s: Partial<Display> = {}
  try {
    s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Display>
  } catch {
    // 私密瀏覽、被封鎖：用預設值
  }
  if (s.look && LOOKS.includes(s.look)) display.look = s.look
  if (typeof s.glow === 'boolean') display.glow = s.glow
  if (typeof s.sound === 'boolean') display.sound = s.sound
  if (typeof s.crt === 'boolean') {
    display.crt = s.crt
    crtChosen = true
  } else display.crt = !lowEnd()
}

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ look: display.look, glow: display.glow, crt: crtChosen ? display.crt : undefined, sound: display.sound }))
  } catch {
    // 寫不進去就算了，只是下次要重選
  }
}

function changed(): void {
  save()
  for (const fn of listeners) fn()
}

/** 設定改了就呼叫 fn（例如更新選單上的字）；回傳取消的函式 */
export function onDisplay(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function cycleLook(): void {
  display.look = LOOKS[(LOOKS.indexOf(display.look) + 1) % LOOKS.length]
  changed()
}

export function toggleGlow(): void {
  display.glow = !display.glow
  changed()
}

export function toggleCrt(): void {
  display.crt = !display.crt
  crtChosen = true
  changed()
}

export function toggleSound(): void {
  display.sound = !display.sound
  changed()
}

/** CRT 開著一直很卡：沒自己選過的話就關掉（這次而已，不記下來） */
export function crtTooSlow(): void {
  if (crtChosen || !display.crt) return
  display.crt = false
  for (const fn of listeners) fn()
  console.info('CRT 濾鏡：畫面太卡，先關掉了（選單裡可以再打開）')
}

load()
