/**
 * 球種。（移植自 bowling/balls.py）
 *
 * 每一種球是一個 BallType：決定「力道 → 球速」，以及轉速、轉軸這些球路的個性。
 * 每次出手時，轉速、轉軸會在範圍內小小地隨機，出手位置、方向、球速也會差一點點（人手不會每次都一樣，
 * 越用力越不穩，見 RELEASE_* 和 POWER_SHAKE），所以同樣的瞄準也會有一點差異。
 *
 * 要加新的球種：照下面的寫法再寫一個類別，加進 BALL_TYPES 就好（遊戲裡按 Tab 或「換球」就能選到）。
 * 例如反手曲球（ReverseHookBall）就只是把單手曲球的側旋反過來：
 *     class ReverseHookBall extends HookBall {
 *       key = 'REVERSE'; name = '反手曲球'; note = '...'
 *       axis: Range = [-58, -38]   // 沒寫到的數值（球速、轉速……）都沿用 HookBall 的
 *     }
 *
 * 左手（網頁版才有）：球道的油、瓶的位置、溝槽、擋板都左右對稱，所以左手就是右手的鏡像：
 * throw() 傳 hand = 'left'，側旋、轉軸傾斜、出手的誤差全部左右反過來（亂數的取用順序不變）。
 * 單手曲球的左手往右勾、反手曲球的左手往左勾；說明文字見 noteFor()。
 */
import { Throw, jitter } from './physics'
import { radians, type Rng } from './py'
import type { Vec3 } from './world'

// 出手的誤差（標準差）：人手不是機器，瞄得再準，每一球還是會差一點點。
// 在球瓶那裡，加起來大約差 1 片板左右；全倒的「口袋」也差不多就這麼寬，所以全倒要靠技術，但不保證。
export const RELEASE_X = 0.015 // 出手位置（公尺）≈ 0.6 片板
export const RELEASE_ANGLE = 0.12 // 出手方向（度）：滾到球瓶時大約差 1.4 片板
export const RELEASE_SPEED = 0.012 // 球速（比例）
export const RELEASE_REV = 0.06 // 轉速（比例）
export const RELEASE_AXIS = 3.0 // 側旋角度（度）
export const POWER_SHAKE: Range = [0.6, 1.5] // 力道 0 → 1 時，上面的誤差再乘上多少：越用力越難控制

// 力道小的時候，手臂甩得慢，球速和轉速一起變小：轉速跟球速的 REV_SPEED 次方成正比（全力時就是 rev 的範圍）。
// Python 版的轉速跟力道無關，力道小的勾球變成「轉很快、球很慢」，會勾得比整條球道還寬，怎麼瞄都打不進口袋。
// 1.5 次方時，力道越小還是勾得越多（放慢球速本來就是讓球多勾的方法），只是不會勾過頭。（網頁版才有）
export const REV_SPEED = 1.5

export type Range = readonly [number, number]
/** 慣用手（網頁版才有）：左手就是右手的鏡像，見 BallType.throw() */
export type Hand = 'right' | 'left'
/** 指孔：(方向, cos(角半徑)) */
export type Hole = readonly [Vec3, number]

/** 球面上的方向（球本身的座標）。lon 沿著滾動的那一圈，side 往旁邊偏。 */
export function onTrack(lon: number, side: number): Vec3 {
  return [Math.sin(side), Math.cos(side) * Math.cos(lon), Math.cos(side) * Math.sin(lon)]
}

// 指孔，跟著球一起轉
export const FINGER_HOLES: readonly Hole[] = [
  [onTrack(0.0, 0.2), Math.cos(0.19)], // 中指
  [onTrack(0.0, -0.2), Math.cos(0.19)], // 無名指
  [onTrack(-0.85, 0.0), Math.cos(0.22)], // 拇指
]
export const NO_THUMB = FINGER_HOLES.slice(0, 2) // 雙手打法不放拇指

export class BallType {
  key = 'BALL' // 英文代號
  name = '球' // 中文名稱
  note = '' // 一句話說明（右手）
  noteLeft = '' // 左手的說明（左右相反的球種才要寫；空的就跟右手一樣）
  speed: Range = [4.2, 9.6] // 力道 0 → 1 對應的球速（m/s），大約 15～35 km/h
  rev: Range = [10.0, 14.0] // 全力時的轉速（rad/s，1 rad/s ≈ 9.5 rpm），力道小的時候比較慢（見 revScale()）
  revTrim = 1.0 // 網頁版的轉速再乘上多少（只有雙手球調低，見 TwoHandedBall）
  axis: Range = [0.0, 0.0] // 側旋角度（度）：轉軸往前歪多少，正的往左勾、負的往右勾
  tilt: Range = [0.0, 5.0] // 轉軸傾斜（度）：越接近 90° 越像陀螺
  loft: Range = [0.01, 0.05] // 出手時離地多高（公尺）
  holes: readonly Hole[] = FINGER_HOLES // 球上的指孔
  control = 1.0 // 出手誤差的倍數（越大越難控制）

  speedAt(power: number): number {
    const [lo, hi] = this.speed
    return lo + (hi - lo) * Math.min(1.0, Math.max(0.0, power))
  }

  /**
   * 力道 power 時，轉速要乘上多少：跟球速的 revSpeed 次方成正比（見 REV_SPEED），再乘上 revTrim。
   * revSpeed 傳 0 就是 Python 版（轉速跟力道無關，測試用 0 跟 Python 版比對）。
   */
  revScale(power: number, revSpeed = REV_SPEED): number {
    if (revSpeed === 0) return 1.0
    return this.revTrim * Math.pow(this.speedAt(power) / this.speed[1], revSpeed)
  }

  /** 照慣用手的說明 */
  noteFor(hand: Hand): string {
    return hand === 'left' && this.noteLeft ? this.noteLeft : this.note
  }

  /**
   * 用 power（0~1）的力道出手一次（含這一次出手的誤差）。亂數的使用順序跟 Python 版一樣；revSpeed 見 revScale()。
   * hand = 'left' 是左手（網頁版才有）：亂數照同樣的順序取完，再把側旋、轉軸傾斜、出手的誤差左右反過來，
   * 所以同一個種子，左手站在對面的木板、往相反的方向丟，球在球道上的路線剛好左右相反。
   */
  throw(power: number, rng: Rng, revSpeed = REV_SPEED, hand: Hand = 'right'): Throw {
    const [lo, hi] = POWER_SHAKE
    const k = this.control * (lo + (hi - lo) * Math.min(1.0, Math.max(0.0, power)))
    const speed = this.speedAt(power) * (1 + jitter(rng, RELEASE_SPEED * k))
    const rev = rng.uniform(this.rev[0], this.rev[1]) * (1 + jitter(rng, RELEASE_REV * k)) * this.revScale(power, revSpeed)
    const axis = rng.uniform(this.axis[0], this.axis[1]) + jitter(rng, RELEASE_AXIS * k)
    const tilt = radians(rng.uniform(this.tilt[0], this.tilt[1]))
    const loft = rng.uniform(this.loft[0], this.loft[1])
    const dx = jitter(rng, RELEASE_X * k)
    const dangle = radians(jitter(rng, RELEASE_ANGLE * k))
    if (hand === 'left') return new Throw(speed, rev, -radians(axis), -tilt, loft, -dx, -dangle)
    return new Throw(speed, rev, radians(axis), tilt, loft, dx, dangle)
  }
}

export class UFOBall extends BallType {
  key = 'UFO'
  name = '飛碟球'
  note = '轉軸幾乎直立，球像陀螺一樣轉；球路直，尾段才往左勾幾片板（球速越慢勾越多）'
  noteLeft = '轉軸幾乎直立，球像陀螺一樣轉；球路直，尾段才往右勾幾片板（球速越慢勾越多）'
  speed: Range = [3.8, 8.8]
  rev: Range = [42.0, 52.0]
  axis: Range = [18, 30]
  tilt: Range = [70, 78]
}

export class StraightBall extends BallType {
  key = 'STRAIGHT'
  name = '直球'
  note = '幾乎沒有側旋，往哪裡丟就往哪裡走'
  speed: Range = [4.2, 9.6]
  rev: Range = [9.0, 13.0]
  axis: Range = [-3, 3]
  tilt: Range = [0, 6]
}

export class HookBall extends BallType {
  key = 'HOOK'
  name = '單手曲球'
  note = '側旋很強，過了油會大幅往左勾；從右邊往外丟，讓它勾回口袋'
  noteLeft = '側旋很強，過了油會大幅往右勾；從左邊往外丟，讓它勾回口袋（左手的口袋在 1、2 號瓶之間）'
  speed: Range = [4.6, 9.6]
  rev: Range = [28.0, 40.0]
  axis: Range = [38, 58]
  tilt: Range = [6, 18]
}

export class ReverseHookBall extends HookBall {
  key = 'REVERSE'
  name = '反手曲球'
  note = '側旋跟一般曲球相反，過了油往右勾；站左邊、往左丟，讓它勾回 1、2 號瓶之間'
  noteLeft = '側旋跟一般曲球相反，過了油往左勾；站右邊、往右丟，讓它勾回 1、3 號瓶之間'
  axis: Range = [-58, -38]
}

export class TwoHandedBall extends HookBall {
  key = 'TWO-HAND'
  name = '雙手曲球'
  note = '雙手出手、不放拇指（球上只有兩個指孔），轉速很高，比單手曲球勾得更猛'
  noteLeft = '' // 說明沒有寫方向，左右手一樣（不要沿用單手曲球的）
  rev: Range = [45.0, 58.0]
  // 網頁版調低兩成（全力時大約 340～440 rpm）：照原本的轉速，在這個物理模型裡勾得太多，力道不到 0.8 就怎麼瞄都打不進口袋
  revTrim = 0.8
  holes = NO_THUMB
}

/** 遊戲裡按 Tab（或「換球」）照這個順序切換 */
export const BALL_TYPES: readonly BallType[] = [
  new UFOBall(), new StraightBall(), new HookBall(), new TwoHandedBall(), new ReverseHookBall(),
]

export function ballType(key: string): BallType {
  const b = BALL_TYPES.find((t) => t.key === key)
  if (!b) throw new Error(`沒有這種球：${key}`)
  return b
}
