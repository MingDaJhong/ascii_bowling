/**
 * 音效：全部用 WebAudio 現場合成，沒有音檔（不用下載、離線也能玩；字元畫的畫面配合成的聲音也比較搭）。
 *
 *   滾球    一段一直在跑的雜訊，球道上是低沉的轟轟聲（低通濾波），溝槽裡是比較空的聲音（帶通濾波）；
 *           音量、音高跟著球速，再用球每轉一圈的頻率稍微起伏（球在轉的感覺）
 *   碰撞    球撞瓶、瓶撞瓶、瓶摔在地板上、撞到兩側的擋板，每一下都是一個短短的聲音：
 *           一小段雜訊（敲擊）加上幾個很快消失的正弦波（瓶身的共鳴），強弱照物理算出來的衝量（core/physics.ts 的 knocks）；
 *           每種碰撞用哪幾層聲音寫在 KNOCKS，照真的錄音校過（scripts/sound.ts，pnpm sound）；
 *           另外送一份到合成的球館迴響（roomImpulse()），一球全倒才不會在最後一下突然斷掉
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

export const VOLUME = 0.7 // 所有聲音進壓縮器以前乘上的音量
// 迴響的音量（見 roomImpulse()）、多久小 60 dB（秒）：照錄音 A（球館裡的近錄）全倒之後的尾巴校的，
// 碰到 1 號瓶後 0.8～1.1 秒比撞瓶那一下小 16～24 dB（pnpm sound 的「尾巴」）
export const ROOM = 0.3
export const ROOM_RT = 1.0
// 所有碰撞聲共用的 high-shelf：FAR_FREQ Hz 以上小 FAR_GAIN dB。聽的人站在犯規線，離瓶 18 公尺，
// 聽到的比近錄暗（錄音 B 離瓶 3 公尺，2 kHz 那一個八度就比近錄的 A 小 11 dB）；不用低通，8 kHz 才不會被切光
export const FAR_FREQ = 2000
export const FAR_GAIN = -6
export const MAX_VOICES = 24 // 同時最多幾個碰撞聲（一次全倒大約 60 下，擠在一秒多裡）
const NOISE_SEC = 2

let ctx: AudioContext | null = null
let out: GainNode | null = null // 所有聲音都接到這裡（再經過壓縮器，很多下疊在一起才不會破音）
let noise: AudioBuffer | null = null
let far: BiquadFilterNode | null = null // 碰撞聲都接到這裡（FAR_FREQ 以上小一點），再分給 out 和迴響
let room: GainNode | null = null // 迴響的入口，經過迴響再接到 out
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
  // 球館的迴響（只給碰撞聲）
  const [l, r] = roomImpulse(c.sampleRate, Math.random)
  const ir = c.createBuffer(2, l.length, c.sampleRate)
  ir.getChannelData(0).set(l)
  ir.getChannelData(1).set(r)
  const conv = c.createConvolver()
  conv.normalize = false
  conv.buffer = ir
  room = c.createGain()
  room.gain.value = ROOM
  room.connect(conv).connect(out)
  far = c.createBiquadFilter()
  far.type = 'highshelf'
  far.frequency.value = FAR_FREQ
  far.gain.value = FAR_GAIN
  far.connect(out)
  far.connect(room)
}

/**
 * 球館的迴響：合成的脈衝響應，沒有音檔。15 毫秒後開始的雜訊，照 ROOM_RT 指數變小；高頻消失得比較快
 * （另外一份低通到 2.5 kHz 的雜訊，時間長 1.6 倍）。左右聲道用不一樣的雜訊，聽起來比較寬。每個聲道的總能量是 1，
 * 所以迴響的總能量是直達聲的 ROOM² 倍。scripts/sound.ts 也用它算。
 */
export function roomImpulse(rate: number, rand: () => number): [Float32Array, Float32Array] {
  const pre = Math.round(0.015 * rate)
  const len = Math.round(rate * ROOM_RT * 1.6)
  const a = Math.exp((-2 * Math.PI * 2500) / rate)
  // 每個樣本乘一次：RT 秒小 60 dB（振幅小 1000 倍）
  const fall = Math.pow(10, -3 / (ROOM_RT * rate))
  const fallLow = Math.pow(10, -3 / (ROOM_RT * 1.6 * rate))
  const make = (): Float32Array => {
    const ir = new Float32Array(len)
    let lp = 0
    let e = 0
    let g = 0.6
    let gLow = 1.2
    for (let i = pre; i < len; i++) {
      const w = rand() * 2 - 1
      lp = (1 - a) * w + a * lp
      ir[i] = g * w + gLow * lp
      e += ir[i] * ir[i]
      g *= fall
      gLow *= fallLow
    }
    const k = 1 / Math.sqrt(e)
    for (let i = 0; i < len; i++) ir[i] *= k
    return ir
  }
  return [make(), make()]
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

/**
 * 一層聲音：一小段濾過的雜訊（noise：濾波器的種類，敲擊的聲音），或一個很快消失的正弦波（tone：頻率，共鳴）。
 * decay 秒內消失；q 照 WebAudio 的 BiquadFilterNode（bandpass 是寬窄，lowpass 是截止那裡凸起幾 dB）；
 * glide 是音高往下滑多少（1 = 不滑）；spread 是頻率隨機上下多少（0.2 = ±20%）；
 * pin 是瓶身的共鳴：同一下的幾個 pin 一起隨機高低 PIN_SPREAD（每支瓶的木頭、做法不一樣，泛音跟著基音走）
 */
export type Layer =
  | { noise: 'lowpass' | 'bandpass'; freq: number; q: number; gain: number; decay: number; spread?: number }
  | { tone: number; gain: number; decay: number; glide?: number; spread?: number; pin?: boolean }

const PIN_SPREAD = 0.25 // 錄音裡十支瓶的共鳴散在 820～1330 Hz

/**
 * 每種碰撞的聲音：layers 一起放，強弱乘上碰撞的力道；life 是佔用一個聲音多久（算同時幾個聲音用）。
 *
 * 照真的全倒錄音校的（scripts/sound.ts，pnpm sound，數字在 README 的「音效」）：
 *   - 撞瓶那一下的聲音集中在 500～2000 Hz，125 Hz 那一個八度小 15 dB 以上
 *   - 發出聲音的主要是瓶本身（楓木瓶身的共鳴在 950 Hz 左右，泛音 2.7 倍），球、地板、擋板只是被撞的那一邊：
 *     瓶倒在地上、撞到擋板也有一點瓶的共鳴，地板、擋板自己是木頭的「叩」（300～600 Hz）
 *   - 共鳴不能太響：真的全倒是很多支瓶、很多下敲擊混在一起，不會一直是同一個音（「純音感」跟錄音差不多），
 *     太響、太像單一個正弦波就刺耳。每一層共鳴是兩個差一點點的音：楓木有木紋，兩個方向硬度不一樣，
 *     同一個彎曲的共鳴會分成兩個很接近的音，像鐘一樣有一點拍頻（沒有量到，照物理推的）
 *   - 2 kHz 以上再經過共用的 high-shelf（FAR_FREQ、FAR_GAIN）小一點，像站在犯規線聽
 *   - 瓶倒在地上（一球二十幾下）大多是躺著、互相壓著，共鳴很短，主要是木頭的碰撞聲
 * 出手後落地、球掉進溝槽、球坑是球的聲音，沒有瓶，比較低沉
 */
export const KNOCKS: Record<KnockKind, { life: number; layers: readonly Layer[] }> = {
  // 瓶撞瓶：木頭的「喀」，加上瓶身的共鳴
  pin: {
    life: 0.15,
    layers: [
      { noise: 'bandpass', freq: 1250, spread: 0.2, q: 0.9, gain: 1.25, decay: 0.025 },
      { noise: 'bandpass', freq: 540, spread: 0.2, q: 0.8, gain: 1.1, decay: 0.04 },
      { tone: 945, pin: true, gain: 0.165, decay: 0.1 },
      { tone: 951, pin: true, gain: 0.165, decay: 0.1 },
      { tone: 560, pin: true, gain: 0.083, decay: 0.06 }, // 比較低的共鳴（錄音 B 的峰有 689 Hz）
      { tone: 2565, pin: true, gain: 0.06, decay: 0.04 },
    ],
  },
  // 球撞瓶：最響的一下，瓶被撞得最用力；球很重，留一點點低頻
  ball: {
    life: 0.2,
    layers: [
      { noise: 'bandpass', freq: 990, q: 0.7, gain: 1.95, decay: 0.06 },
      { noise: 'bandpass', freq: 340, q: 1.0, gain: 0.84, decay: 0.05 },
      { noise: 'bandpass', freq: 2160, spread: 0.15, q: 1.2, gain: 0.49, decay: 0.03 },
      { tone: 945, pin: true, gain: 0.21, decay: 0.12 },
      { tone: 952, pin: true, gain: 0.21, decay: 0.12 },
      { tone: 2520, pin: true, gain: 0.083, decay: 0.05 },
      { tone: 180, spread: 0.1, gain: 0.07, decay: 0.08, glide: 0.8 },
    ],
  },
  // 瓶摔在球瓶區的地板上：木頭的「叩」和碰撞的雜音，瓶的共鳴很短
  floor: {
    life: 0.15,
    layers: [
      { noise: 'bandpass', freq: 495, spread: 0.2, q: 1.0, gain: 1.75, decay: 0.05 },
      { noise: 'bandpass', freq: 1080, spread: 0.25, q: 0.8, gain: 0.84, decay: 0.03 },
      { noise: 'bandpass', freq: 3150, spread: 0.2, q: 1.0, gain: 0.28, decay: 0.015 },
      { tone: 430, spread: 0.2, gain: 0.49, decay: 0.05 },
      { tone: 945, pin: true, gain: 0.06, decay: 0.05 },
      { tone: 951, pin: true, gain: 0.06, decay: 0.05 },
      { tone: 200, spread: 0.1, gain: 0.049, decay: 0.05, glide: 0.85 },
    ],
  },
  // 撞到兩側的擋板、溝槽、球坑的邊：比地板低一點的「叩」
  wall: {
    life: 0.15,
    layers: [
      { noise: 'bandpass', freq: 380, spread: 0.15, q: 1.0, gain: 1.47, decay: 0.07 },
      { noise: 'bandpass', freq: 990, spread: 0.25, q: 0.8, gain: 0.63, decay: 0.03 },
      { tone: 305, spread: 0.15, gain: 0.49, decay: 0.08, glide: 0.9 },
      { tone: 945, pin: true, gain: 0.053, decay: 0.05 },
      { tone: 951, pin: true, gain: 0.053, decay: 0.05 },
    ],
  },
  // 出手後球落在球道上
  land: {
    life: 0.2,
    layers: [
      { noise: 'lowpass', freq: 320, q: 0.7, gain: 0.8, decay: 0.12 },
      { tone: 75, gain: 0.9, decay: 0.16, glide: 0.8 },
    ],
  },
  // 球掉進球坑、撞到後面的軟墊
  pit: {
    life: 0.3,
    layers: [
      { noise: 'lowpass', freq: 450, q: 0.7, gain: 0.9, decay: 0.2 },
      { tone: 65, gain: 0.5, decay: 0.2, glide: 0.75 },
    ],
  },
  // 球掉進溝槽：「匡」
  gutter: {
    life: 0.15,
    layers: [
      { noise: 'bandpass', freq: 520, q: 2.0, gain: 0.9, decay: 0.12 },
      { tone: 190, spread: 0.05, gain: 0.5, decay: 0.14, glide: 0.9 },
    ],
  },
}

/**
 * 一下碰撞實際要放的每一層：頻率抽好了（沒有 spread、pin），強弱、慢動作（rate < 1 時聲音放低、拉長）都算進去了。
 * rand 是 0～1 的亂數：遊戲用 Math.random，scripts/sound.ts 用固定的種子。
 */
export function knockLayers(kind: KnockKind, power: number, rate: number, rand: () => number): Layer[] {
  const slow = Math.pow(Math.min(1, rate), 0.6)
  const a = Math.min(1, power)
  const vary = (x: number, r = 0): number => (r === 0 ? x : x * (1 + (rand() * 2 - 1) * r))
  const pin = vary(1, PIN_SPREAD)
  return KNOCKS[kind].layers.map((l) =>
    'noise' in l
      ? { noise: l.noise, freq: vary(l.freq, l.spread) * slow, q: l.q, gain: l.gain * a, decay: l.decay / slow }
      : { tone: vary(l.tone, l.spread) * (l.pin ? pin : 1) * slow, gain: l.gain * a, decay: l.decay / slow, glide: l.glide ?? 1 },
  )
}

/**
 * 一下碰撞。power 是 0～1 的強弱（ui 從衝量換算），pan 是左右（-1 左、1 右），at 是 AudioContext 的時間（null = 現在）。
 * rate 是播放速度：慢動作重播（rate < 1）時聲音放低、拉長，像錄影放慢（不是照比例，放慢 3 倍只低一個八度左右，不然會糊成一團）。
 */
export function knock(kind: KnockKind, power: number, pan = 0, at: number | null = null, rate = 1): void {
  const c = live()
  if (c === null || voices >= MAX_VOICES || power <= 0.01) return
  const t = Math.max(c.currentTime, at ?? 0)
  // 每一下的出口：左右（不支援的瀏覽器用一般的 GainNode），再接到共用的低通
  let dest: AudioNode
  if (c.createStereoPanner) {
    const p = c.createStereoPanner()
    p.pan.value = Math.max(-1, Math.min(1, pan))
    dest = p
  } else dest = c.createGain()
  dest.connect(far!)
  for (const l of knockLayers(kind, power, rate, Math.random)) {
    if ('noise' in l) noiseHit(c, dest, t, l.noise, l.freq, l.q, l.gain, l.decay)
    else tone(c, dest, t, l.tone, l.gain, l.decay, l.glide)
  }
  voices++
  const slow = Math.pow(Math.min(1, rate), 0.6)
  setTimeout(() => voices--, (t - c.currentTime + KNOCKS[kind].life / slow) * 1000 + 30)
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
