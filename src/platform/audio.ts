/**
 * 音效：全部用 WebAudio 現場合成，沒有音檔（不用下載、離線也能玩；字元畫的畫面配合成的聲音也比較搭）。
 *
 *   滾球    一段一直在跑的雜訊，球道上是低沉的轟轟聲（低通濾波），溝槽裡是比較空的聲音（帶通濾波）；
 *           音量、音高跟著球速，再用球每轉一圈的頻率稍微起伏（球在轉的感覺）
 *   碰撞    球撞瓶、瓶撞瓶、瓶摔在地板上、撞到兩側的擋板，每一下都是一個短短的聲音：
 *           一小段雜訊（敲擊）加上幾個很快消失的正弦波（瓶身的共鳴），強弱照物理算出來的衝量（core/physics.ts 的 knocks）
 *   大字    STRIKE!、DOUBLE、TURKEY!、SPARE、GUTTER 各一段很短的方波小配樂（像老遊戲機）
 *
 * 什麼時候放哪個聲音由 ui/shot-sound.ts 決定，這裡只負責發出聲音。
 *
 * 瀏覽器規定要使用者碰過畫面（點、按鍵）之後才能出聲：initAudio() 在第一次點擊、按鍵時建立 AudioContext。
 * 在那之前、或音效關掉（settings.ts 的 sound）、或瀏覽器不支援的時候，所有函式都什麼都不做。
 * 分頁切到背景時暫停，切回來再繼續。
 */
import { display, onDisplay } from './settings'

export type KnockKind = 'ball' | 'pin' | 'floor' | 'wall' | 'land' | 'pit' | 'gutter'
export type Jingle = 'STRIKE!' | 'DOUBLE' | 'TURKEY!' | 'SPARE' | 'GUTTER'
export type Surface = 'lane' | 'gutter' | 'none'

const VOLUME = 0.7
const MAX_VOICES = 24 // 同時最多幾個碰撞聲（一次全倒大約 60 下，擠在一秒多裡）
const NOISE_SEC = 2

let ctx: AudioContext | null = null
let out: GainNode | null = null // 所有聲音都接到這裡（再經過壓縮器，很多下疊在一起才不會破音）
let noise: AudioBuffer | null = null
let voices = 0 // 現在還在響的碰撞聲

/** 第一次點擊、按鍵時建立（或恢復）AudioContext。main.ts 呼叫一次。 */
export function initAudio(): void {
  const Ctor = window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return
  // 觸控要等手指放開（pointerup、touchend）才算「使用者的動作」，滑鼠、鍵盤按下去就算；全部都聽。
  // 出聲以後也不拿掉：iPhone 接個電話回來，AudioContext 會被停住，要再碰一下畫面才能恢復
  const unlock = (): void => {
    try {
      if (ctx === null) setup(new Ctor())
      if (ctx!.state !== 'running' && ctx!.state !== 'closed' && !document.hidden) void ctx!.resume()
    } catch {
      // 建不起來（例如瀏覽器限制同時開的數量）：就沒有聲音
    }
  }
  for (const ev of ['pointerdown', 'pointerup', 'touchend', 'keydown', 'click']) addEventListener(ev, unlock, true)
  document.addEventListener('visibilitychange', () => {
    if (ctx === null) return
    if (document.hidden) void ctx.suspend()
    else void ctx.resume()
  })
  onDisplay(() => {
    if (!display.sound) roll(0, 'none') // 關掉音效：滾球聲馬上停（碰撞聲本來就很短）
  })
}

function setup(c: AudioContext): void {
  ctx = c
  const comp = c.createDynamicsCompressor()
  comp.threshold.value = -14
  comp.knee.value = 12
  comp.ratio.value = 4
  comp.attack.value = 0.003
  comp.release.value = 0.15
  out = c.createGain()
  out.gain.value = VOLUME
  out.connect(comp).connect(c.destination)
  // 白雜訊，所有聲音共用（每次從隨機的地方開始放，聽起來才不會一樣）
  noise = c.createBuffer(1, Math.trunc(c.sampleRate * NOISE_SEC), c.sampleRate)
  const d = noise.getChannelData(0)
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
}

/** 現在能不能出聲 */
function live(): AudioContext | null {
  return ctx !== null && ctx.state === 'running' && display.sound ? ctx : null
}

/** 聲音的時間（秒，AudioContext 的時鐘）；ui 用來把碰撞排在準確的時間上 */
export function audioTime(): number | null {
  return live()?.currentTime ?? null
}

// ── 滾球 ──

interface Roller {
  lane: GainNode
  laneF: BiquadFilterNode
  gutter: GainNode
  gutterF: BiquadFilterNode
  wobble: OscillatorNode
}
let roller: Roller | null = null

function makeRoller(c: AudioContext): Roller {
  const src = c.createBufferSource()
  src.buffer = noise
  src.loop = true
  // 球道：低通，轟轟聲
  const laneF = c.createBiquadFilter()
  laneF.type = 'lowpass'
  laneF.Q.value = 0.9
  const lane = c.createGain()
  lane.gain.value = 0
  // 溝槽：帶通，比較空、比較尖的聲音
  const gutterF = c.createBiquadFilter()
  gutterF.type = 'bandpass'
  gutterF.frequency.value = 420
  gutterF.Q.value = 3
  const gutter = c.createGain()
  gutter.gain.value = 0
  // 球每轉一圈，聲音稍微起伏一次（指孔、球面不完全平滑）
  const wobble = c.createOscillator()
  wobble.frequency.value = 10
  const depth = c.createGain()
  depth.gain.value = 0.25
  const swell = c.createGain()
  swell.gain.value = 1
  wobble.connect(depth).connect(swell.gain)
  src.connect(laneF).connect(lane).connect(swell)
  src.connect(gutterF).connect(gutter).connect(swell)
  swell.connect(out!)
  src.start()
  wobble.start()
  return { lane, laneF, gutter, gutterF, wobble }
}

/**
 * 滾球聲，每一格呼叫：speed 是球速（m/s，0 = 不出聲），on 是球在哪裡滾，spin 是球每秒轉幾圈，near 是遠近（1 = 就在鏡頭前）。
 * 音量用 setTargetAtTime 慢慢靠過去，每一格的值跳來跳去也不會有雜音。
 */
export function roll(speed: number, on: Surface, spin = 10, near = 1): void {
  const c = ctx
  if (c === null || c.state !== 'running') return
  if (!display.sound) speed = 0
  if (roller === null) {
    if (speed <= 0) return
    roller = makeRoller(c)
  }
  const t = c.currentTime
  const v = Math.min(10, Math.max(0, speed))
  const level = v > 0.3 ? (0.1 + 0.045 * v) * near : 0
  roller.lane.gain.setTargetAtTime(on === 'lane' ? level : 0, t, 0.03)
  roller.gutter.gain.setTargetAtTime(on === 'gutter' ? level * 1.6 : 0, t, 0.03)
  roller.laneF.frequency.setTargetAtTime(110 + 38 * v, t, 0.05)
  roller.gutterF.frequency.setTargetAtTime(300 + 30 * v, t, 0.05)
  roller.wobble.frequency.setTargetAtTime(Math.max(1, spin), t, 0.05)
}

// ── 碰撞 ──

/** 一小段濾過的雜訊：at 開始，decay 秒內消失 */
function noiseHit(c: AudioContext, dest: AudioNode, at: number, type: BiquadFilterType, freq: number, q: number, gain: number, decay: number): void {
  const src = c.createBufferSource()
  src.buffer = noise
  const f = c.createBiquadFilter()
  f.type = type
  f.frequency.value = freq
  f.Q.value = q
  const g = c.createGain()
  g.gain.setValueAtTime(gain, at)
  g.gain.exponentialRampToValueAtTime(0.0005, at + decay)
  src.connect(f).connect(g).connect(dest)
  src.start(at, Math.random() * (NOISE_SEC - 0.5), decay + 0.02)
}

/** 一個很快消失的正弦波（瓶身、球、地板的共鳴）；glide 是音高往下滑多少（1 = 不滑） */
function tone(c: AudioContext, dest: AudioNode, at: number, freq: number, gain: number, decay: number, glide = 1): void {
  const o = c.createOscillator()
  o.frequency.setValueAtTime(freq, at)
  if (glide !== 1) o.frequency.exponentialRampToValueAtTime(freq * glide, at + decay)
  const g = c.createGain()
  g.gain.setValueAtTime(0, at)
  g.gain.linearRampToValueAtTime(gain, at + 0.002)
  g.gain.exponentialRampToValueAtTime(0.0005, at + decay)
  o.connect(g).connect(dest)
  o.start(at)
  o.stop(at + decay + 0.02)
}

const jitter = (x: number, r: number): number => x * (1 + (Math.random() * 2 - 1) * r)

/**
 * 一下碰撞。power 是 0～1 的強弱（ui 從衝量換算），pan 是左右（-1 左、1 右），at 是 AudioContext 的時間（null = 現在）。
 * rate 是播放速度：慢動作重播（rate < 1）時聲音放低、拉長，像錄影放慢（不是照比例，放慢 3 倍只低一個八度左右，不然會糊成一團）。
 */
export function knock(kind: KnockKind, power: number, pan = 0, at: number | null = null, rate = 1): void {
  const c = live()
  if (c === null || voices >= MAX_VOICES || power <= 0.01) return
  const t = Math.max(c.currentTime, at ?? 0)
  const slow = Math.pow(Math.min(1, rate), 0.6)
  const burst = (dest: AudioNode, at: number, type: BiquadFilterType, freq: number, q: number, gain: number, decay: number): void =>
    noiseHit(c, dest, at, type, freq * slow, q, gain, decay / slow)
  const ring = (dest: AudioNode, at: number, freq: number, gain: number, decay: number, glide = 1): void =>
    tone(c, dest, at, freq * slow, gain, decay / slow, glide)
  let dest: AudioNode = out!
  if (c.createStereoPanner) {
    const p = c.createStereoPanner()
    p.pan.value = Math.max(-1, Math.min(1, pan))
    p.connect(dest)
    dest = p
  }
  const a = Math.min(1, power)
  let life = 0.15
  if (kind === 'pin') {
    // 瓶撞瓶：清脆的「喀」
    const f = jitter(1150, 0.18)
    burst(dest, t, 'bandpass', jitter(2600, 0.2), 1.4, 0.9 * a, 0.035)
    ring(dest, t, f, 0.35 * a, 0.09)
    ring(dest, t, f * jitter(2.4, 0.05), 0.18 * a, 0.05)
  } else if (kind === 'ball') {
    // 球撞瓶：低沉的「碰」再加上瓶的「喀」
    burst(dest, t, 'lowpass', 1600, 0.8, 1.0 * a, 0.09)
    ring(dest, t, jitter(160, 0.1), 0.7 * a, 0.14, 0.7)
    burst(dest, t, 'bandpass', jitter(2300, 0.15), 1.2, 0.7 * a, 0.05)
    ring(dest, t, jitter(1000, 0.15), 0.3 * a, 0.1)
    life = 0.2
  } else if (kind === 'floor') {
    // 瓶摔在木頭地板上：「叩」
    burst(dest, t, 'lowpass', jitter(800, 0.2), 1.0, 0.8 * a, 0.06)
    ring(dest, t, jitter(230, 0.15), 0.45 * a, 0.07, 0.85)
    ring(dest, t, jitter(1250, 0.15), 0.12 * a, 0.06)
  } else if (kind === 'wall') {
    // 撞到兩側的擋板：比較悶的「咚」
    burst(dest, t, 'lowpass', 450, 1.0, 0.9 * a, 0.12)
    ring(dest, t, jitter(120, 0.1), 0.5 * a, 0.12, 0.8)
  } else if (kind === 'land') {
    // 出手後球落在球道上
    burst(dest, t, 'lowpass', 320, 0.7, 0.8 * a, 0.12)
    ring(dest, t, 75, 0.9 * a, 0.16, 0.8)
    life = 0.2
  } else if (kind === 'pit') {
    // 球掉進球坑、撞到後面的軟墊
    burst(dest, t, 'lowpass', 220, 0.7, 0.9 * a, 0.25)
    ring(dest, t, 58, 0.9 * a, 0.22, 0.75)
    life = 0.3
  } else {
    // 掉進溝槽：「匡」
    burst(dest, t, 'bandpass', 520, 2.0, 0.9 * a, 0.12)
    ring(dest, t, jitter(190, 0.05), 0.5 * a, 0.14, 0.9)
  }
  voices++
  setTimeout(() => voices--, (t - c.currentTime + life / slow) * 1000 + 30)
}

// ── 大字的小配樂 ──

const NOTE = (n: number): number => 440 * Math.pow(2, (n - 69) / 12) // MIDI 音高 → Hz
// [MIDI 音高, 第幾拍開始, 幾拍長]；一拍 BEAT 秒
type Tune = readonly (readonly [number, number, number])[]
const BEAT = 0.075
const TUNES: Record<Jingle, Tune> = {
  'STRIKE!': [[72, 0, 1], [76, 1, 1], [79, 2, 1], [84, 3, 5]],
  DOUBLE: [[72, 0, 1], [76, 1, 1], [79, 2, 1], [84, 3, 2], [79, 5, 1], [84, 6, 5]],
  'TURKEY!': [[67, 0, 1], [72, 1, 1], [76, 2, 1], [79, 3, 1], [84, 4, 2], [79, 6, 1], [84, 7, 1], [88, 8, 6]],
  SPARE: [[79, 0, 1], [84, 1, 4]],
  GUTTER: [[64, 0, 4], [63, 4, 4], [62, 8, 4], [61, 12, 8]],
}

/** 放一段大字的小配樂 */
export function jingle(word: Jingle): void {
  const c = live()
  if (c === null) return
  const t0 = c.currentTime + 0.02
  const f = c.createBiquadFilter()
  f.type = 'lowpass'
  f.frequency.value = word === 'GUTTER' ? 900 : 3200
  const g = c.createGain()
  g.gain.value = word === 'GUTTER' ? 0.16 : 0.1
  f.connect(g).connect(out!)
  const tune = TUNES[word]
  for (const [n, start, len] of tune) {
    const at = t0 + start * BEAT
    const dur = len * BEAT
    const o = c.createOscillator()
    o.type = word === 'GUTTER' ? 'sawtooth' : 'square'
    o.frequency.setValueAtTime(NOTE(n), at)
    if (word === 'GUTTER') o.frequency.exponentialRampToValueAtTime(NOTE(n - 0.7), at + dur) // 一路往下滑，洩氣的感覺
    const e = c.createGain()
    e.gain.setValueAtTime(0, at)
    e.gain.linearRampToValueAtTime(1, at + 0.006)
    e.gain.setValueAtTime(1, at + dur * 0.7)
    e.gain.linearRampToValueAtTime(0, at + dur)
    o.connect(e).connect(f)
    o.start(at)
    o.stop(at + dur + 0.02)
  }
  if (word === 'TURKEY!') {
    // 最後加一聲火雞叫：音高很快地上下抖
    const at = t0 + 15 * BEAT
    const o = c.createOscillator()
    o.type = 'triangle'
    o.frequency.value = NOTE(81)
    const lfo = c.createOscillator()
    lfo.frequency.value = 22
    const lg = c.createGain()
    lg.gain.value = 140
    lfo.connect(lg).connect(o.frequency)
    const e = c.createGain()
    e.gain.setValueAtTime(0, at)
    e.gain.linearRampToValueAtTime(1.6, at + 0.01)
    e.gain.setValueAtTime(1.6, at + 0.22)
    e.gain.linearRampToValueAtTime(0, at + 0.3)
    o.connect(e).connect(f)
    o.start(at)
    lfo.start(at)
    o.stop(at + 0.32)
    lfo.stop(at + 0.32)
  }
}

/** ui/shot-sound.ts 用的出口（測試換成假的，記下放了哪些聲音） */
export interface SoundOut {
  time(): number | null
  roll(speed: number, on: Surface, spin: number, near: number): void
  knock(kind: KnockKind, power: number, pan: number, at: number | null, rate: number): void
  jingle(word: Jingle): void
}

export const speaker: SoundOut = { time: audioTime, roll, knock, jingle }
