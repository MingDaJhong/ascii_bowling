/**
 * 撞瓶的聲音跟真的錄音比：pnpm sound
 *
 * 用自動示範的找法（core/demo.ts 的 searchShot()）找幾球全倒，照遊戲一樣每秒 60 格呼叫 ShotSound，記下每一下 knock()；
 * 再照 platform/audio.ts 的 knockLayers() 和 WebAudio 的公式（BiquadFilterNode、音量的指數下滑、同時最多 MAX_VOICES 個聲音、
 * 球館的迴響 roomImpulse()）離線算出聲音，量撞瓶那一下的八度頻譜、大小聲、純音感、進壓縮器以前的峰值。
 * 壓縮器、滾球聲沒有算（壓縮器只改大小聲，不改高低）。
 *
 * 錄音（Freesound 的試聽檔，量過以後沒有留在專案裡）：
 *   A  Yarmonics「B_2 Bowling ball striking pins」（CC0，英國 Great Yarmouth，2018），一球全倒的近錄
 *   B  juskiddink「Bowling close-up」（CC BY 4.0），六條球道在打的球館，球瓶前 3 公尺錄的；第 10.86 秒那一球全倒
 * 「撞瓶」是球碰到 1 號瓶前 0.02 秒到之後 0.15 秒，「之後」是再接下去 0.75 秒（瓶到處飛、倒地、撞擋板）。
 * 錄音的「之後」混著球館本來的聲音（別條球道、置瓶機、空調；沒事的時候 300 Hz 以下最大聲），低頻只能參考。
 *
 * 用法：
 *   pnpm sound                 量 16 球全倒的平均
 *   N=40 pnpm sound            改成 40 球
 *   WAV=strike.wav pnpm sound  第一球的碰撞聲（從撞瓶前 0.5 秒開始）寫成 WAV，可以直接聽（macOS：afplay strike.wav）
 */
import { writeFileSync } from 'node:fs'
import { finish } from '../src/core/physics'
import { searchShot } from '../src/core/demo'
import { PyRandom } from '../src/core/py'
import { FAR_FREQ, FAR_GAIN, KNOCKS, MAX_VOICES, ROOM, VOLUME, knockLayers, roomImpulse, type Jingle, type KnockKind, type Layer, type SoundOut, type Surface } from '../src/platform/audio'
import { ShotSound } from '../src/ui/shot-sound'

const RATE = 44100
const FPS = 60
const N = Number(process.env.N ?? 16)
const BANDS = [63, 125, 250, 500, 1000, 2000, 4000, 8000] // 每個八度的起點（Hz）
const IMPACT: [number, number] = [-0.02, 0.15] // 撞瓶：從碰到 1 號瓶算起（秒）
const AFTER: [number, number] = [0.15, 0.9]
// 錄音量到的八度頻譜（最大的那個八度是 0 dB），量法跟這裡一樣
const RECORDED: [string, number[], number[]][] = [
  ['錄音 A', [-29, -19, -14, -3, 0, -6, -13, -19], [-8, -2, -1, 0, -7, -10, -13, -17]],
  ['錄音 B', [-21, -17, -11, 0, -4, -17, -20, -16], [-4, -3, -2, 0, -3, -9, -10, -8]],
]

/** 記下 ShotSound 放了哪些碰撞（call 是排進去的那一格，at 是要響的時間；跟遊戲一樣最多提早 50 毫秒排） */
class Tape implements SoundOut {
  T = 0
  knocks: { kind: KnockKind; power: number; call: number; at: number; rate: number }[] = []
  time(): number {
    return this.T
  }
  roll(_speed: number, _on: Surface): void {}
  knock(kind: KnockKind, power: number, _pan: number, at: number | null, rate: number): void {
    this.knocks.push({ kind, power, call: this.T, at: at ?? this.T, rate })
  }
  jingle(_word: Jingle): void {}
}

// 固定種子的亂數（碰撞的頻率隨機上下）
let seed = 1
const rand = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return seed / 0x7fffffff
}

function writeWav(file: string | URL, x: Float32Array, rate: number, scale = 1): void {
  const out = Buffer.alloc(44 + x.length * 2)
  out.write('RIFF', 0); out.writeUInt32LE(36 + x.length * 2, 4); out.write('WAVE', 8); out.write('fmt ', 12)
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(rate, 24)
  out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(x.length * 2, 40)
  for (let i = 0; i < x.length; i++) out.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(x[i] * scale * 32767))), 44 + i * 2)
  writeFileSync(file, out)
}

/** WebAudio 的 BiquadFilterNode（規格裡的公式）：[b0, b1, b2, a1, a2] */
function biquad(type: 'lowpass' | 'bandpass', f0: number, Q: number): number[] {
  const w0 = (2 * Math.PI * f0) / RATE
  const cos = Math.cos(w0)
  const alpha = type === 'lowpass' ? Math.sin(w0) / (2 * Math.pow(10, Q / 20)) : Math.sin(w0) / (2 * Q)
  const a0 = 1 + alpha
  const b = type === 'lowpass' ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2] : [alpha, 0, -alpha]
  return [b[0] / a0, b[1] / a0, b[2] / a0, (-2 * cos) / a0, (1 - alpha) / a0]
}

/** WebAudio 的 highshelf（規格裡的公式，S = 1）：f0 以上大 gain dB */
function highShelf(f0: number, gain: number): number[] {
  const A = Math.pow(10, gain / 40)
  const w0 = (2 * Math.PI * f0) / RATE
  const cos = Math.cos(w0)
  const k = 2 * Math.sqrt(A) * (Math.sin(w0) / Math.SQRT2)
  const a0 = A + 1 - (A - 1) * cos + k
  const b = [A * (A + 1 + (A - 1) * cos + k), -2 * A * (A - 1 + (A + 1) * cos), A * (A + 1 + (A - 1) * cos - k)]
  return [b[0] / a0, b[1] / a0, b[2] / a0, (2 * (A - 1 - (A + 1) * cos)) / a0, (A + 1 - (A - 1) * cos - k) / a0]
}

/** 一層聲音加到 buf 的 at 秒（照 audio.ts 的 noiseHit()、tone()：音量從 gain 指數下滑到 0.0005，再多放 0.02 秒） */
function render(buf: Float32Array, at: number, l: Layer): void {
  const i0 = Math.round(at * RATE)
  const n = Math.round((l.decay + 0.02) * RATE)
  if ('noise' in l) {
    const [b0, b1, b2, a1, a2] = biquad(l.noise, l.freq, l.q)
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0
    for (let i = 0; i < n && i0 + i < buf.length; i++) {
      const x = rand() * 2 - 1
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
      x2 = x1; x1 = x; y2 = y1; y1 = y
      const t = i / RATE
      buf[i0 + i] += y * (t < l.decay ? l.gain * Math.pow(0.0005 / l.gain, t / l.decay) : 0.0005)
    }
  } else {
    let ph = 0
    const glide = l.glide ?? 1
    for (let i = 0; i < n && i0 + i < buf.length; i++) {
      const t = i / RATE
      ph += (2 * Math.PI * l.tone * Math.pow(glide, Math.min(1, t / l.decay))) / RATE
      const g = t < 0.002 ? (l.gain * t) / 0.002 : t < l.decay ? l.gain * Math.pow(0.0005 / l.gain, (t - 0.002) / (l.decay - 0.002)) : 0.0005
      buf[i0 + i] += Math.sin(ph) * g
    }
  }
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const cr = Math.cos(ang * k)
        const ci = Math.sin(ang * k)
        const u = i + k + len / 2
        const ar = re[u] * cr - im[u] * ci
        const ai = re[u] * ci + im[u] * cr
        re[u] = re[i + k] - ar
        im[u] = im[i + k] - ai
        re[i + k] += ar
        im[i + k] += ai
      }
    }
  }
}

/** 整段經過一個 biquad（遊戲裡碰撞聲共用的低通） */
function filter(buf: Float32Array, [b0, b1, b2, a1, a2]: number[]): void {
  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i]
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1
    x1 = x
    y2 = y1
    y1 = y
    buf[i] = y
  }
}

/** 迴響：buf 的 a～b 秒跟脈衝響應做卷積（FFT），乘上 ROOM 加回 buf（跟遊戲一樣，迴響只給碰撞聲） */
function reverb(buf: Float32Array, a: number, b: number, ir: Float32Array): void {
  const i0 = Math.max(0, Math.round(a * RATE))
  const i1 = Math.min(buf.length, Math.round(b * RATE))
  let n = 1
  while (n < i1 - i0 + ir.length) n <<= 1
  const xr = new Float64Array(n)
  const xi = new Float64Array(n)
  const hr = new Float64Array(n)
  const hi = new Float64Array(n)
  for (let i = i0; i < i1; i++) xr[i - i0] = buf[i]
  hr.set(ir)
  fft(xr, xi)
  fft(hr, hi)
  // 相乘後取共軛再 FFT 一次 = 反轉換（最後除以 n）
  for (let k = 0; k < n; k++) {
    const r = xr[k] * hr[k] - xi[k] * hi[k]
    const i = xr[k] * hi[k] + xi[k] * hr[k]
    xr[k] = r
    xi[k] = -i
  }
  fft(xr, xi)
  for (let i = i0; i < buf.length && i - i0 < n; i++) buf[i] += (ROOM * xr[i - i0]) / n
}

/** a～b 秒的音量（RMS，dB） */
function level(buf: Float32Array, a: number, b: number): number {
  let e = 0
  let n = 0
  for (let i = Math.round(a * RATE); i < Math.round(b * RATE) && i < buf.length; i++, n++) e += buf[i] * buf[i]
  return 10 * Math.log10(e / Math.max(1, n) + 1e-15)
}

const W = 2048
const HANN = Float64Array.from({ length: W }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (W - 1)))
/** a～b 秒每個八度的能量（2048 點、每次往後 512 點，加總）；A 加權的總能量放在最後 */
function bands(buf: Float32Array, a: number, b: number, sum: number[]): void {
  const A = (f: number): number => {
    const f2 = f * f
    const r = (12194 ** 2 * f2 * f2) / ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2))
    return (r * 1.2589) ** 2
  }
  for (let at = Math.round(a * RATE); at + W <= Math.round(b * RATE); at += W / 4) {
    const re = new Float64Array(W)
    const im = new Float64Array(W)
    for (let i = 0; i < W; i++) re[i] = (buf[at + i] ?? 0) * HANN[i]
    fft(re, im)
    for (let k = 1; k < W / 2; k++) {
      const f = (k * RATE) / W
      const e = re[k] * re[k] + im[k] * im[k]
      const o = Math.floor(Math.log2(f / 62.5))
      if (o >= 0 && o < BANDS.length) sum[o] += e
      sum[BANDS.length] += e * A(f)
    }
  }
}

/**
 * 純音感：a～b 秒的細頻譜（8192 點，約 5 Hz 一格）加到 sum。0.8～2 kHz 裡最尖的那一格比中位數高幾 dB：
 * 真的全倒有十支不一樣的瓶，共鳴散在 800～1300 Hz，又混著很多敲擊聲，不會一直是同一個音
 */
const FINE = 8192
function fine(buf: Float32Array, a: number, b: number, sum: Float64Array): void {
  for (let at = Math.round(a * RATE); at + FINE <= Math.round(b * RATE) + FINE / 2; at += FINE / 4) {
    const re = new Float64Array(FINE)
    const im = new Float64Array(FINE)
    for (let i = 0; i < FINE; i++) re[i] = (buf[at + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FINE - 1)))
    fft(re, im)
    for (let k = 0; k < FINE / 2; k++) sum[k] += re[k] * re[k] + im[k] * im[k]
  }
}
/** 2～5 kHz（耳朵最敏感、太多會刺耳）佔全部的幾 % */
function harsh(sum: Float64Array): number {
  let all = 0
  let hi = 0
  for (let k = 1; k < FINE / 2; k++) {
    const f = (k * RATE) / FINE
    all += sum[k]
    if (f >= 2000 && f < 5000) hi += sum[k]
  }
  return (100 * hi) / all
}

function tonal(sum: Float64Array): number {
  const band: number[] = []
  for (let k = 0; k < FINE / 2; k++) {
    const f = (k * RATE) / FINE
    if (f >= 800 && f < 2000) band.push(sum[k])
  }
  const sorted = [...band].sort((p, q) => p - q)
  return 10 * Math.log10(Math.max(...band) / sorted[Math.floor(sorted.length / 2)])
}

const db = (x: number): string => (10 * Math.log10(x)).toFixed(0)
const row = (name: string, v: number[]): string => `  ${name.padEnd(8)}` + v.map((x) => String(x).padStart(6)).join('')
const rel = (s: number[]): number[] => {
  const max = Math.max(...s.slice(0, BANDS.length))
  return s.slice(0, BANDS.length).map((x) => Number(db(x / max)))
}

const t0 = Date.now()
const IR = roomImpulse(RATE, rand)[0]
const impact = new Array(BANDS.length + 1).fill(0)
const after = new Array(BANDS.length + 1).fill(0)
const kinds = new Map<KnockKind, number>()
let skipped = 0
const fineImpact = new Float64Array(FINE / 2)
const fineAfter = new Float64Array(FINE / 2)
const peaks: number[] = [] // 每球進壓縮器以前的峰值（乘上 VOLUME）
let over = 0 // 超過壓縮器門檻（-14 dB）的時間（秒，全部加起來）
const TAIL = [0.8, 0.9, 1.0] // 尾巴：碰到 1 號瓶後這幾個時間起的 0.1 秒
const tail = TAIL.map(() => 0) // 比撞瓶那一下小幾 dB（每球加起來）
for (let s = 1; s <= N; s++) {
  const shot = finish(searchShot(new PyRandom(s)))
  const tHit = shot.replay.rec.tHit!
  const tape = new Tape()
  const sound = new ShotSound(tape)
  for (let T = 0; T <= shot.length; T += 1 / FPS) {
    tape.T = T
    sound.update(shot.replay, T, null)
  }
  const buf = new Float32Array(Math.ceil((shot.length + 1) * RATE))
  // 同時最多 MAX_VOICES 個：排進去的那一刻算一個，響完（life，慢動作拉長）再過 30 毫秒才放掉
  const busy: number[] = []
  for (const k of tape.knocks) {
    for (let i = busy.length - 1; i >= 0; i--) if (busy[i] <= k.call) busy.splice(i, 1)
    if (busy.length >= MAX_VOICES || k.power <= 0.01) {
      skipped++
      continue
    }
    for (const l of knockLayers(k.kind, k.power, k.rate, rand)) render(buf, k.at, l)
    busy.push(k.at + KNOCKS[k.kind].life / Math.pow(Math.min(1, k.rate), 0.6) + 0.03)
    kinds.set(k.kind, (kinds.get(k.kind) ?? 0) + 1)
  }
  filter(buf, highShelf(FAR_FREQ, FAR_GAIN))
  reverb(buf, 0, buf.length / RATE, IR)
  let peak = 0
  for (const v of buf) {
    const a = Math.abs(v) * VOLUME
    peak = Math.max(peak, a)
    if (a > 0.2) over += 1 / RATE
  }
  peaks.push(peak)
  let top = -Infinity
  for (let a = tHit + IMPACT[0]; a < tHit + IMPACT[1]; a += 0.005) top = Math.max(top, level(buf, a, a + 0.02))
  TAIL.forEach((a, i) => (tail[i] += level(buf, tHit + a, tHit + a + 0.1) - top))
  bands(buf, tHit + IMPACT[0], tHit + IMPACT[1], impact)
  bands(buf, tHit + AFTER[0], tHit + AFTER[1], after)
  fine(buf, tHit + IMPACT[0], tHit + IMPACT[1], fineImpact)
  fine(buf, tHit + AFTER[0], tHit + AFTER[1], fineAfter)
  if (s === 1 && process.env.WAV) {
    const from = Math.round(Math.max(0, tHit - 0.5) * RATE)
    const n = Math.min(buf.length - from, Math.round(2.5 * RATE))
    let peak = 0
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(buf[from + i]))
    writeWav(process.env.WAV, buf.subarray(from, from + n), RATE, 0.7 / peak)
  }
}

console.log(`\n撞瓶的聲音：${N} 球全倒（自動示範的找法），每球平均 ${[...kinds].map(([k, n]) => `${k} ${(n / N).toFixed(0)}`).join('、')} 下` +
  (skipped > 0 ? `（${(skipped / N).toFixed(1)} 下因為同時太多個沒放）` : ''))
console.log('\n八度頻譜（每個八度的起點 Hz；最大的那個八度是 0 dB）\n')
console.log(row('', BANDS))
console.log('  撞瓶（碰到 1 號瓶前 0.02 秒到之後 0.15 秒）')
console.log(row('遊戲', rel(impact)))
for (const [name, imp] of RECORDED) console.log(row(name, imp))
console.log('  之後（再接下去 0.75 秒；錄音混著球館本來的聲音，低頻只能參考）')
console.log(row('遊戲', rel(after)))
for (const [name, , aft] of RECORDED) console.log(row(name, aft))
console.log(`\n  A 加權的響度（改之前、之後比大小聲用，不是絕對的分貝）：撞瓶 ${db(impact[BANDS.length] / N)} dB、之後 ${db(after[BANDS.length] / N)} dB`)
console.log(`  純音感（0.8～2 kHz 最尖的峰比中位數高幾 dB）：撞瓶 ${tonal(fineImpact).toFixed(0)}、之後 ${tonal(fineAfter).toFixed(0)}（錄音 A 12、11；B 21、11）`)
console.log(`  全倒之後的尾巴（碰到 1 號瓶後 ${TAIL.join('、')} 秒起的 0.1 秒，比撞瓶那一下最大聲的 20 毫秒小幾 dB）：${tail.map((x) => (x / N).toFixed(0)).join('、')}（錄音 A -16、-20、-24；B 混著球館的底噪，量不出來）`)
console.log(`  2～5 kHz 佔全部：撞瓶 ${harsh(fineImpact).toFixed(0)}%、之後 ${harsh(fineAfter).toFixed(0)}%（錄音 A 5%、3%；B 2%、5%）`)
const db20 = (x: number): string => (20 * Math.log10(x)).toFixed(1)
console.log(`  進壓縮器以前的峰值（滿格是 0 dB）：每球 ${db20(Math.min(...peaks))}～${db20(Math.max(...peaks))} dB，超過門檻（-14 dB）的時間每球 ${((over / N) * 1000).toFixed(0)} 毫秒`)
console.log(`\n  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
