/**
 * 一球的聲音（ui/shot-sound.ts）：什麼時候放哪個聲音。真的發出聲音（platform/audio.ts，WebAudio）在 Node 測不了，
 * 這裡換成假的出口，記下放了哪些聲音、排在什麼時間。
 */
import { describe, expect, it } from 'vitest'
import type { Jingle, KnockKind, SoundOut, Surface } from '../src/platform/audio'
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
