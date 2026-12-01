/**
 * 一球的聲音：照播放到第幾秒，決定什麼時候放哪個聲音；發出聲音是 platform/audio.ts 的事。
 * 遊戲畫面、自動示範每一格呼叫 update()。
 *
 *   碰撞    物理記下的球瓶區碰撞（Recording.knocks），加上從球的路線看出來的：出手後落地、掉進溝槽、掉進球坑
 *   滾球    球速、球在球道還是溝槽，每一格更新；離鏡頭越遠越小聲
 *   大字    STRIKE!、SPARE 這些字第一次出現時放一段小配樂（閃爍時不會重放）
 *
 * 碰撞先排好接下來 AHEAD 秒內的，用 AudioContext 的時鐘排在準確的時間上：畫面一格 16 毫秒，
 * 直接在畫面那一格放的話，一次全倒的幾十下會被對齊到格子上，聽起來一頓一頓的。
 * 播放時間一下子跳很多（跳過、分頁切回來）就不補放中間的，免得幾十下擠在一起。
 * 慢動作重播（rate < 1）：碰撞照放慢後的時間排，聲音也放低、拉長（platform/audio.ts 的 knock() 的 rate）。
 */
import { KNOCK, REC_DT, type Recording } from '../core/physics'
import type { Replay } from '../core/replay'
import { BALL_R, LANE_HW, PIT_Z } from '../core/world'
import type { Jingle, KnockKind, SoundOut } from '../platform/audio'

const AHEAD = 0.05
const JUMP = 0.25
const PER_FRAME = 8 // 一格最多排幾下（挑最用力的；同一格裡再多也聽不出來）
const QUIET = 0.04 // 比這小聲的碰撞（瓶子倒了還在地上輕輕滾）不放
/** 物理的碰撞種類 → 聲音，和「很用力」大概是幾 N·s（一次全倒裡最用力的那幾下；一般的大約是這個的 1/3） */
const KNOCK_SOUND: Record<number, [KnockKind, number]> = {
  [KNOCK.BALL]: ['ball', 10],
  [KNOCK.PIN]: ['pin', 5],
  [KNOCK.FLOOR]: ['floor', 2.5],
  [KNOCK.WALL]: ['wall', 2.5],
}
const PIT_SPAN = 8 // 球撞上球坑後面的軟墊：看幾筆記錄（約 33 毫秒）內掉了多少速度
const PAN_X = 0.76 // 球道加溝槽的半寬：碰撞在這裡的話聲音完全偏一邊（再乘 PAN）
const PAN = 0.7

/** 一個聲音：[時間, 種類, 強弱 0～1, 左右 -1～1] */
type Cue = [number, KnockKind, number, number]

/** 一球要放的碰撞聲（照時間排好） */
export function cues(rec: Recording): Cue[] {
  const pan = (x: number): number => PAN * Math.max(-1, Math.min(1, x / PAN_X))
  const out: Cue[] = []
  for (const [t, kind, j, x] of rec.knocks) {
    const [name, ref] = KNOCK_SOUND[kind]
    const power = Math.min(1, Math.pow(j / ref, 0.6))
    if (power >= QUIET) out.push([t, name, power, pan(x)])
  }
  const b = rec.balls
  // 出手後落地：有拋高的話在落到球道那一刻，沒有的話一出手就放（輕一點）
  let land = 0
  let drop = 0
  if (b[0][1] > BALL_R + 0.01) {
    for (let i = 1; i < b.length; i++) {
      if (b[i][1] <= BALL_R + 0.002) {
        land = i
        drop = (b[i - 1][1] - b[i][1]) / REC_DT
        break
      }
    }
  }
  if (land > 0 || b[0][1] <= BALL_R + 0.01) out.push([land * REC_DT, 'land', Math.min(1, 0.35 + drop * 0.4), pan(b[land][0])])
  // 掉進溝槽
  for (let i = 1; i < b.length && b[i][2] < PIT_Z; i++) {
    if (Math.abs(b[i][0]) > LANE_HW + 0.01) {
      out.push([i * REC_DT, 'gutter', 0.7, pan(b[i][0])])
      break
    }
  }
  // 掉進球坑：過了球瓶區後緣，速度一下子掉最多的那一刻（撞到後面的軟墊）。
  // 撞上去要好幾筆記錄才停下來，強弱看接下來 PIT_SPAN 筆裡總共掉了多少
  let pit = -1
  let most = 0
  for (let i = 2; i < b.length; i++) {
    if (b[i][2] < PIT_Z - 0.2) continue
    const lost = speedAt(rec, i - 1) - speedAt(rec, i)
    if (lost > most) {
      most = lost
      pit = i
    }
  }
  if (pit > 0) {
    let slow = speedAt(rec, pit)
    for (let i = pit + 1; i < Math.min(b.length, pit + PIT_SPAN); i++) slow = Math.min(slow, speedAt(rec, i))
    const lost = speedAt(rec, pit - 1) - slow
    if (lost > 0.8) out.push([pit * REC_DT, 'pit', Math.min(1, lost / 3), pan(b[pit][0])])
  }
  return out.sort((p, q) => p[0] - q[0])
}

/** 第 i 筆記錄時的球速（m/s） */
function speedAt(rec: Recording, i: number): number {
  const b = rec.balls
  if (i < 1 || i >= b.length) return 0
  const p = b[i - 1]
  const q = b[i]
  return Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) / REC_DT
}

export class ShotSound {
  private rec: Recording | null = null
  private list: Cue[] = []
  private next = 0 // list 裡下一個還沒放的
  private cursor: number | null = null // 播到第幾秒的聲音已經排好了（null = 這一球還沒開始）
  private jingled = false // 這一球的大字配樂放過了
  private pick: number[] = [] // 這一格要放的（list 的索引），重複使用
  private rate = 1

  constructor(private out: SoundOut) {}

  /**
   * 每一格呼叫：replay 是正在播的那一球（瞄準時是 null），T 是播到記錄的第幾秒，word 是這一刻畫面上的大字，
   * rate 是播放速度（慢動作重播是 0.3）。
   * 同一球的記錄可以中途換掉（Game 先播球道的部分，球瓶區算完再換成整球），聲音接著播。
   */
  update(replay: Replay | null, T: number, word: Jingle | null, rate = 1): void {
    if (replay === null) {
      this.reset()
      this.out.roll(0, 'none', 0, 1)
      return
    }
    this.rate = rate
    if (this.cursor !== null && T < this.cursor - (AHEAD + JUMP) * rate) this.reset() // 時間倒回去了：換下一球（自動示範）
    if (replay.rec !== this.rec) {
      this.rec = replay.rec
      this.list = cues(replay.rec)
      // 接著播的話從排到的地方開始；剛開始播的話只補剛剛那一下（出手後的第一格），慢動作重播從中間開始也不會補放前面的
      const done = this.cursor ?? T - JUMP * rate
      this.next = 0
      while (this.next < this.list.length && this.list[this.next][0] <= done) this.next++
    }
    this.knocks(T)
    this.roll(replay, T)
    if (word !== null && !this.jingled) {
      this.jingled = true
      this.out.jingle(word)
    }
  }

  /** 離開畫面：滾球聲停掉 */
  stop(): void {
    this.update(null, 0, null)
  }

  private reset(): void {
    this.rec = null
    this.list = []
    this.next = 0
    this.cursor = null
    this.jingled = false
  }

  private knocks(T: number): void {
    const list = this.list
    const rate = this.rate
    const until = T + AHEAD * rate // AHEAD、JUMP 是真的時間，換成記錄的時間要乘上播放速度
    if (this.cursor !== null && T - this.cursor > JUMP * rate) {
      // 跳過了一大段：中間的不放
      while (this.next < list.length && list[this.next][0] <= T) this.next++
    }
    const now = this.out.time()
    const pick = this.pick
    pick.length = 0
    for (; this.next < list.length && list[this.next][0] <= until; this.next++) pick.push(this.next)
    this.cursor = until
    if (now === null || pick.length === 0) return // 沒聲音的時候還是要往前走，打開音效時才不會一次補放
    if (pick.length > PER_FRAME) {
      pick.sort((a, b) => list[b][2] - list[a][2])
      pick.length = PER_FRAME
    }
    for (const i of pick) {
      const [t, kind, power, pan] = list[i]
      this.out.knock(kind, power, pan, now + Math.max(0, t - T) / rate, rate)
    }
  }

  /** 滾球聲：球速、在哪裡滾、離鏡頭多遠 */
  private roll(replay: Replay, T: number): void {
    const rec = replay.rec
    const k = replay.index(T)
    const b = rec.balls[k]
    const end = T >= replay.length
    const speed = end ? 0 : (speedAt(rec, k) + speedAt(rec, k - 1)) / 2
    const air = b[1] > BALL_R + 0.004 && Math.abs(b[0]) <= LANE_HW + 0.01
    const on = b[2] > PIT_Z || air ? 'none' : Math.abs(b[0]) > LANE_HW + 0.01 ? 'gutter' : 'lane'
    const cam = replay.camera(T)
    const far = Math.hypot(b[0] - cam[0], b[2] - cam[2])
    const near = Math.max(0.35, Math.min(1, 1.9 / far))
    const rate = this.rate
    this.out.roll(speed * rate, on, (speed / (2 * Math.PI * BALL_R)) * rate, near)
  }
}
