/**
 * 畫面和聲音的設定：畫質（ASCII 70 階／原本）、密度、彩色／灰階／單色、光暈、CRT 濾鏡、音效。
 * 所有畫面共用，記在 localStorage（讀不到、寫不進去就用預設值）。
 *
 *   鍵盤  A 畫質、D 密度、C 換畫面（彩色 → 灰階 → 單色）、G 光暈、V CRT 濾鏡、M 音效；每個畫面都能用（main.ts）
 *   觸控  遊戲右上角的「選單」、主選單下面的按鈕；自動示範的按鈕只換畫面
 *
 * 畫質：ASCII 70 階每格 2 × 4 條光線、70 階的字加上形狀比對，整個在 GPU 上算（platform/gpu-scene.ts）；
 * 原本就是終端機版的 16 階（core/render.ts，跟 Python 版逐格一樣），CPU 算。不能用 WebGL2 的話只有原本。
 * 密度：格子的欄數、列數乘幾倍（字跟著變小，看到的範圍不變），1× 就是原本的格數。照搬 ../ascii_ping。
 * 沒自己選過的話：桌機 2×、手機和平板 1.5×（格子多、手機的 GPU 也比較慢）；原本的畫質、不能用 WebGL2 是 1×（CPU 一格一格算）。
 * 灰階、單色就是終端機版的兩種模式（render() 的 tone）；彩色是灰階再依東西上色。
 * CRT 濾鏡沒有自己選過的話：記憶體不到 4 GB 的裝置預設關掉，開著的時候一直很卡（不到 25 fps）也會自動關掉
 * （只關這一次，不記下來，下次開還會再試）。
 */
export type Look = 'color' | 'gray' | 'mono'
export const LOOKS: readonly Look[] = ['color', 'gray', 'mono']
export const LOOK_NAME: Record<Look, string> = { color: '彩色', gray: '灰階', mono: '單色' }

export type Quality = 'ascii' | 'orig'
export const QUALITIES: readonly Quality[] = ['ascii', 'orig']
/** 畫質的名字（按鈕上的字，要短：橫拿時選單的按鈕很窄） */
export const QUALITY_NAME: Record<Quality, string> = { ascii: '70 階', orig: '原本' }

/** 密度：格子的欄數、列數乘幾倍 */
export const DENSITIES: readonly number[] = [1, 1.5, 2, 2.5]

interface Display {
  quality: Quality
  density: number
  look: Look
  glow: boolean
  crt: boolean
  sound: boolean // 音效（platform/audio.ts）
}

const KEY = 'ascii-bowling.display'
export const display: Display = { quality: 'ascii', density: 1, look: 'color', glow: true, crt: true, sound: true }
let crtChosen = false // 玩家自己選過 CRT 開或關（沒選過的話，太卡會自動關掉）
let densityChosen = false // 玩家自己選過密度（沒選過的話照裝置決定，見 defaultDensity()）
let gpuOk: () => boolean = () => true // 能不能用 GPU 畫 ASCII 70 階（main.ts 接上 platform/webgl.ts，這裡不直接 import，測試才不用碰 WebGL）
const listeners = new Set<() => void>()

function lowEnd(): boolean {
  const mem = (navigator as { deviceMemory?: number }).deviceMemory // 只有 Chrome 有
  return mem !== undefined && mem < 4
}

/** 手機、平板（沒有滑鼠的觸控裝置） */
function handheld(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches
}

/** 沒自己選過的密度：桌機 2×、手機和平板 1.5×；原本的畫質（不能用 GPU 也是）是 1×（CPU 一格一格算，格子多了會很慢） */
function defaultDensity(): number {
  if (quality() === 'orig') return 1
  return handheld() ? 1.5 : 2
}

function load(): void {
  let s: Partial<Display> = {}
  try {
    s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Display>
  } catch {
    // 私密瀏覽、被封鎖：用預設值
  }
  if (s.quality && QUALITIES.includes(s.quality)) display.quality = s.quality
  if (typeof s.density === 'number' && DENSITIES.includes(s.density)) {
    display.density = s.density
    densityChosen = true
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
    localStorage.setItem(KEY, JSON.stringify({
      quality: display.quality, density: densityChosen ? display.density : undefined,
      look: display.look, glow: display.glow, crt: crtChosen ? display.crt : undefined, sound: display.sound,
    }))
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

/**
 * 接上「能不能用 GPU 畫 ASCII 70 階」（main.ts 呼叫一次）。不能的話畫質固定是原本、密度預設 1×（還是可以自己調）
 */
export function setGpuCheck(fn: () => boolean): void {
  gpuOk = fn
}

/** 現在實際用的密度：沒自己選過的話照裝置和畫質決定（defaultDensity()） */
export function density(): number {
  return densityChosen ? display.density : defaultDensity()
}

/** 現在實際用的畫質：不能用 GPU 的話一定是原本 */
export function quality(): Quality {
  return display.quality === 'ascii' && gpuOk() ? 'ascii' : 'orig'
}

/** 換畫質（不能用 GPU 的話沒有 ASCII 70 階，不換） */
export function cycleQuality(): void {
  if (!gpuOk()) return
  display.quality = QUALITIES[(QUALITIES.indexOf(display.quality) + 1) % QUALITIES.length]
  changed()
}

/** 換密度：1× → 1.5× → 2× → 2.5× → 1× */
export function cycleDensity(): void {
  const k = DENSITIES.indexOf(density())
  display.density = DENSITIES[(k + 1) % DENSITIES.length]
  densityChosen = true
  changed()
}

/** 密度的名字（按鈕上的字） */
export function densityName(d = density()): string {
  return `${d}×`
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
