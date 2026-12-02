/**
 * 一球的聲音（ui/shot-sound.ts）：什麼時候放哪個聲音。真的發出聲音（platform/audio.ts，WebAudio）在 Node 測不了，
 * 這裡換成假的出口，記下放了哪些聲音、排在什麼時間。
 */
import { describe, expect, it } from 'vitest'
import { KNOCKS, knockLayers, roomImpulse, type Jingle, type KnockKind, type Layer, type SoundOut, type Surface } from '../src/platform/audio'
import { DemoShot, searchShot } from '../src/core/demo'
import { Game } from '../src/core/game'
import { finish } from '../src/core/physics'
import { PyRandom } from '../src/core/py'
import { ShotSound, cues } from '../src/ui/shot-sound'

const FPS = 60
const AUDIO0 = 100 // 假的 AudioContext 時鐘：播放時間 T 的那一刻是 AUDIO0 + T

class FakeOut implements SoundOut {
  T = 0
  on = true // false = 還沒能出聲（沒點過畫面）或音效關掉
  knocks: { kind: KnockKind; power: number; at: number | null; rate: number }[] = []
  rolls: { speed: number; on: Surface }[] = []
  jingles: Jingle[] = []
  time(): number | null {
    return this.on ? AUDIO0 + this.T : null
  }
  roll(speed: number, on: Surface): void {
    this.rolls.push({ speed, on })
  }
  knock(kind: KnockKind, power: number, _pan: number, at: number | null, rate: number): void {
    this.knocks.push({ kind, power, at, rate })
  }
  jingle(word: Jingle): void {
    this.jingles.push(word)
  }
}

/** 沒有重複放的：同一個時間、同一種聲音只有一個（物理每一步每種碰撞最多記一筆，不同種的可以同時） */
function once(out: FakeOut): boolean {
  return new Set(out.knocks.map((k) => `${k.at} ${k.kind}`)).size === out.knocks.length
}

/** 照 60 fps 從 from 播到 to（秒），每一格呼叫 update() */
function play(s: ShotSound, out: FakeOut, shot: DemoShot, from: number, to: number): void {
  for (let T = from; T <= to; T += 1 / FPS) {
    out.T = T
    s.update(shot.replay, T, T > shot.tStrike ? 'STRIKE!' : null)
  }
}

describe('一球的聲音', () => {
  const shot = finish(searchShot(new PyRandom(3))) // 一次全倒
  const rec = shot.replay.rec
  const list = cues(rec)

  it('從記錄找出來的聲音：出手後落地、球撞瓶（在第一次碰到瓶的時候）、瓶撞瓶、瓶倒地、球掉進球坑', () => {
    for (let i = 1; i < list.length; i++) expect(list[i][0]).toBeGreaterThanOrEqual(list[i - 1][0])
    const first = (kind: KnockKind): number => list.find((c) => c[1] === kind)?.[0] ?? NaN
    expect(first('land')).toBeLessThan(0.3)
    expect(Math.abs(first('ball') - rec.tHit!)).toBeLessThan(0.01)
    expect(first('pit')).toBeGreaterThan(rec.tHit!)
    expect(list.filter((c) => c[1] === 'pin').length).toBeGreaterThan(5)
    expect(list.filter((c) => c[1] === 'floor').length).toBeGreaterThan(5)
    expect(list.some((c) => c[1] === 'gutter')).toBe(false)
    for (const [, , power, pan] of list) {
      expect(power).toBeGreaterThan(0)
      expect(power).toBeLessThanOrEqual(1)
      expect(Math.abs(pan)).toBeLessThanOrEqual(1)
    }
  })

  it('照 60 fps 播：每個聲音都排在它真正的時間（AudioContext 的時鐘），不會重複放', () => {
    const out = new FakeOut()
    const s = new ShotSound(out)
    play(s, out, shot, 0, shot.length + 1)
    const want = list.map((c) => AUDIO0 + c[0])
    const got = out.knocks.map((k) => k.at!)
    expect(once(out)).toBe(true)
    for (const at of got) expect(want.some((w) => Math.abs(w - at) < 1e-9)).toBe(true)
    expect(got.length).toBeGreaterThanOrEqual(list.length * 0.9) // 一格太多的話只放最用力的 8 下
    expect(out.jingles).toEqual(['STRIKE!']) // 大字閃好幾下，配樂只放一次
    expect(out.rolls.some((r) => r.on === 'lane' && r.speed > 5)).toBe(true)
    expect(out.rolls[out.rolls.length - 1].speed).toBe(0) // 播完了，球停在球坑裡
  })

  it('跳過（播放時間一下子跳到最後）：中間的碰撞不補放', () => {
    const out = new FakeOut()
    const s = new ShotSound(out)
    play(s, out, shot, 0, 1.0)
    const before = out.knocks.length
    play(s, out, shot, shot.length + 0.5, shot.length + 1)
    expect(out.knocks.length).toBe(before)
    expect(out.jingles).toEqual(['STRIKE!'])
  })

  it('沒聲音的時候也照樣往前走：中途打開音效，不會把前面的一次補放', () => {
    const out = new FakeOut()
    const s = new ShotSound(out)
    out.on = false
    const mid = (rec.tHit! + rec.tDown!) / 2
    play(s, out, shot, 0, mid)
    expect(out.knocks.length).toBe(0)
    out.on = true
    out.T = mid + 1 / FPS
    s.update(shot.replay, out.T, null)
    expect(out.knocks.length).toBeLessThanOrEqual(8)
    expect(out.knocks.every((k) => k.at! >= AUDIO0 + out.T)).toBe(true)
  })

  it('下一球（時間倒回 0）、回到瞄準：重新開始，配樂也會再放', () => {
    const out = new FakeOut()
    const s = new ShotSound(out)
    play(s, out, shot, 0, shot.length)
    const n = out.knocks.length
    play(s, out, shot, 0, shot.length) // 自動示範換下一球（這裡是同一球再播一次）
    expect(out.knocks.length).toBe(2 * n)
    s.update(null, 0, null) // 遊戲回到瞄準
    play(s, out, shot, 0, shot.length)
    expect(out.knocks.length).toBe(3 * n)
    expect(out.jingles).toEqual(['STRIKE!', 'STRIKE!', 'STRIKE!'])
  })

  it('慢動作重播：從中間開始播不會補放前面的；碰撞照放慢後的時間排，聲音也標上播放速度', () => {
    const out = new FakeOut()
    const s = new ShotSound(out)
    const from = rec.tHit! - 0.25
    const rate = 0.3
    for (let k = 0; from + (k / FPS) * rate <= shot.length; k++) {
      out.T = k / FPS // 真的時間
      s.update(shot.replay, from + out.T * rate, null, rate)
    }
    const want = list.filter((c) => c[0] > from - 0.1)
    expect(out.knocks.some((k) => k.kind === 'land')).toBe(false)
    expect(out.knocks.length).toBeGreaterThanOrEqual(want.length * 0.9)
    for (const k of out.knocks) {
      // 記錄的第 t 秒，放慢後是第 (t - from) / rate 秒
      expect(want.some((c) => Math.abs(AUDIO0 + (c[0] - from) / rate - k.at!) < 1e-6)).toBe(true)
      expect(k.rate).toBe(rate)
    }
  })

  it('遊戲出手時先播球道的部分，球瓶區算完再換成整球：聲音接著播，落地聲不會放兩次', () => {
    let now = 10
    const g = new Game(new PyRandom(7), null, () => now)
    g.handle('space', now)
    g.handle('space', now)
    now += 1.2
    g.handle('space', now) // 出手
    const out = new FakeOut()
    const s = new ShotSound(out)
    const step = (until: number): void => {
      for (; now - g.t0 <= until; now += 1 / FPS) {
        out.T = now - g.t0
        s.update(g.replay, out.T, null)
      }
    }
    step(0.8)
    const lane = g.replay
    g.think() // 球瓶區算完，換成整球
    expect(g.replay).not.toBe(lane)
    step(g.replay!.length)
    const want = cues(g.replay!.rec)
    expect(out.knocks.filter((k) => k.kind === 'land').length).toBe(1)
    expect(out.knocks.length).toBeGreaterThanOrEqual(want.length * 0.9)
    expect(once(out)).toBe(true)
  })
})

describe('一下碰撞的聲音（platform/audio.ts 的 knockLayers()）', () => {
  const tones = (ls: readonly Layer[]): number[] => ls.flatMap((l) => ('tone' in l ? [l.tone] : []))
  const gain = (ls: readonly Layer[], keep: (l: Layer) => boolean): number => ls.reduce((s, l) => s + (keep(l) ? l.gain : 0), 0)

  it('有瓶的碰撞：有瓶身的共鳴但不大（真的撞瓶聲不會一直是同一個音），300 Hz 以下只留一點（見 scripts/sound.ts）', () => {
    for (const kind of ['pin', 'ball', 'floor', 'wall'] as const) {
      const ls = KNOCKS[kind].layers
      const ring = gain(ls, (l) => 'tone' in l && l.pin === true)
      expect(ring).toBeGreaterThan(0)
      expect(ring / gain(ls, () => true)).toBeLessThan(0.25)
      const low = gain(ls, (l) => ('tone' in l ? l.tone : l.freq) < 300)
      expect(low / gain(ls, () => true)).toBeLessThan(0.05)
    }
  })

  it('同一下的瓶身共鳴一起隨機高低（泛音跟著基音走、拍頻不變），每一下不一樣', () => {
    const want = tones(KNOCKS.pin.layers)
    const seen = new Set<number>()
    let r = 0.05
    const rand = (): number => (r = (r * 7.31 + 0.137) % 1)
    for (let i = 0; i < 20; i++) {
      const t = tones(knockLayers('pin', 1, 1, rand))
      t.forEach((f, j) => expect(f / t[0]).toBeCloseTo(want[j] / want[0], 9))
      expect(t[0]).toBeGreaterThanOrEqual(want[0] * 0.75 - 1e-9)
      expect(t[0]).toBeLessThanOrEqual(want[0] * 1.25 + 1e-9)
      seen.add(Math.round(t[0]))
    }
    expect(seen.size).toBeGreaterThan(10)
  })

  it('強弱乘上力道（最多 1）；慢動作的聲音放低、拉長', () => {
    const half = () => 0.5 // 不隨機：頻率就是表上的
    const a = knockLayers('floor', 0.5, 1, half)
    const b = knockLayers('floor', 2, 1, half)
    const slow = knockLayers('floor', 1, 0.3, half)
    KNOCKS.floor.layers.forEach((l, i) => {
      expect(a[i].gain).toBeCloseTo(l.gain * 0.5, 12)
      expect(b[i].gain).toBeCloseTo(l.gain, 12)
      expect(slow[i].decay).toBeCloseTo(l.decay / Math.pow(0.3, 0.6), 12)
    })
    expect(tones(slow)[0]).toBeCloseTo(tones(b)[0] * Math.pow(0.3, 0.6), 9)
  })

  it('迴響的脈衝響應：每個聲道的總能量是 1，越後面越小，左右不一樣', () => {
    let r = 0.3
    const rand = (): number => (r = (r * 9.17 + 0.071) % 1)
    const [left, right] = roomImpulse(48000, rand)
    const energy = (x: Float32Array, a: number, b: number): number => {
      let e = 0
      for (let i = Math.round(a * 48000); i < Math.round(b * 48000); i++) e += x[i] * x[i]
      return e
    }
    expect(energy(left, 0, left.length / 48000)).toBeCloseTo(1, 6)
    expect(energy(right, 0, right.length / 48000)).toBeCloseTo(1, 6)
    expect(energy(left, 0, 0.01)).toBe(0) // 15 毫秒後才開始
    expect(energy(left, 0.5, 0.6)).toBeLessThan(energy(left, 0.02, 0.12) / 100) // RT60 1 秒：0.5 秒後小 30 dB 左右
    expect(left[1000]).not.toBe(right[1000])
  })
})
