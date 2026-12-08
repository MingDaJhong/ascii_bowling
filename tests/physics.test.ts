/**
 * 網頁版自己改的物理（球瓶區的 3D 物理、外側比較短的油、轉速跟著力道變、左手），沒有 Python 對照。
 * 還有遊戲出手後把球瓶區分好幾格算（Game.think()）：結果要跟一口氣算完一樣。
 * 先用幾個簡單的情境（只擺一支瓶）檢查行為像不像真的，再檢查整球模擬一定要成立的性質：
 * 瓶子不陷進地板、不互相穿過去、最後會停下來、同一個種子同一個結果、打進口袋大多全倒。
 * 全倒率跟 USBC 實測比是用 `pnpm carry`（給人看的數字，不是測試）。
 */
import { describe, expect, it } from 'vitest'
import { REV_SPEED, ballType } from '../src/core/balls'
import { Z_AIM, searchShot } from '../src/core/demo'
import { AIM_LIMIT, BOARD_RANGE, Game, RESULT_DELAY } from '../src/core/game'
import {
  Ball, KNOCK, KNOCK_MIN, MU_DRY, MU_OIL, OIL_LEN, PIN_CM, PinBody, PinDeck, REC_DT, SIM_DT, Throw, approach, finish, floorDepth, muAt, pinRadius, play,
  type Approach, type Pose, type Recording,
} from '../src/core/physics'
import { PyRandom, radians } from '../src/core/py'
import { Frame, render } from '../src/core/render'
import { BACK_Z, BALL_R, DECK_Z, LANE_LEN, PIN_H, PIN_PROFILE, PIN_RMAX, PIT_Y, PIT_Z, WALL_X, boardX } from '../src/core/world'

const INCH = 0.0254

/** 球擺在 1 號瓶前面、純滾動，從右往左滾進 1、3 號瓶之間的口袋（跟 scripts/carry.ts 一樣）。 */
function rollIn(offsetInch: number, angleDeg: number, v = 6.5): Approach {
  const z0 = LANE_LEN - 0.45
  const th = radians(angleDeg)
  const x0 = offsetInch * INCH + Math.tan(th) * (LANE_LEN - z0)
  const vx = -v * Math.sin(th)
  const vz = v * Math.cos(th)
  return { ball: new Ball(x0, BALL_R, z0, vx, vz, vz / BALL_R, 0.0, -vx / BALL_R), balls: [], track: [], t: 0.0, step: 0 }
}

/** 只擺一支瓶（在球瓶區中間），照 setup 給它位置、速度，算到停下來（最多 T 秒）。 */
function lonePin(setup: (p: PinBody) => void, T = 4): { pin: PinBody; maxTilt: number; t: number } {
  const pin = new PinBody(0.0, LANE_LEN + 0.3, new PyRandom(1))
  setup(pin)
  pin.moving = true
  const deck = new PinDeck(null, [pin], null)
  let maxTilt = 0
  let t = 0
  for (; t < T && pin.moving; t += SIM_DT) {
    deck.step(t, OIL_LEN)
    maxTilt = Math.max(maxTilt, Math.acos(Math.min(1, pin.ay)))
  }
  return { pin, maxTilt, t }
}

const deg = (d: number): number => (d * Math.PI) / 180

describe('一支瓶', () => {
  it('擺好不動就一直站著，很快就停下來不算了', () => {
    let x0 = 0
    let z0 = 0
    const { pin, maxTilt, t } = lonePin((p) => {
      x0 = p.cx // 擺的位置本來就有幾毫米的誤差，從擺好的地方算
      z0 = p.cz
    })
    expect(pin.isDown()).toBe(false)
    expect(pin.moving).toBe(false)
    expect(maxTilt).toBeLessThan(deg(0.5))
    expect(t).toBeLessThan(0.5)
    expect(Math.hypot(pin.cx - x0, pin.cz - z0), '移動了（公尺）').toBeLessThan(0.001)
  })

  it('瓶底落地時還在滑就站不住：摩擦力在瓶底、重心在上面，會往前絆倒', () => {
    const land = (v: number): PinBody => lonePin((p) => {
      p.cy = PIN_CM + 0.02
      p.vy = -0.5
      p.vx = v
    }).pin
    expect(land(0.1).isDown(), '幾乎沒在滑').toBe(false)
    expect(land(0.6).isDown(), '0.6 m/s').toBe(true)
    expect(land(1.5).isDown(), '1.5 m/s').toBe(true)
  })

  it('輕輕推一下會晃回來，推太大力會倒（瓶底邊緣撐得住大約 10°）', () => {
    const push = (w: number): { pin: PinBody; maxTilt: number } => lonePin((p) => {
      p.wz = -w // 繞 z 軸往 +x 倒
      p.vx = w * PIN_CM
    })
    const soft = push(0.8)
    expect(soft.pin.isDown()).toBe(false)
    expect(soft.maxTilt).toBeGreaterThan(deg(1))
    expect(soft.maxTilt).toBeLessThan(deg(10))
    expect(push(2.0).pin.isDown()).toBe(true)
  })

  it('躺在地上打轉、滾動，最後會停下來（不會一直抖個不停）', () => {
    const { pin, t } = lonePin((p) => {
      p.setAxis(1, 0, 0)
      p.cy = 0.07
      p.wy = 6
      p.vz = 1
    }, 8)
    expect(pin.moving).toBe(false)
    expect(pin.isDown()).toBe(true)
    expect(t).toBeLessThan(6)
  })
})

/** 這一支瓶陷進地板多深（每一圈最低的那一點；沒碰到是負的）。 */
function sink(pose: Pose): number {
  if (pose === null) return -Infinity
  const [[bx, by, bz], [ax, ay, az]] = pose
  const s = Math.sqrt(Math.max(0, 1 - ay * ay))
  let worst = -Infinity
  for (const [h, r] of PIN_PROFILE) {
    // 這一圈最低的點
    const dx = s > 1e-6 ? (ay * ax) / s : 0
    const dz = s > 1e-6 ? (ay * az) / s : 0
    const x = bx + ax * h + r * dx
    const z = bz + az * h + r * dz
    const y = by + ay * h - r * s
    worst = Math.max(worst, floorDepth(x, y, z))
  }
  return worst
}

/** a 的表面陷進 b 裡面多深：a 的每一圈取 8 個點，看有沒有在 b 的外形裡面（沒有是負的）。 */
function inside(a: [number[], number[]], b: [number[], number[]]): number {
  const [[ax0, ay0, az0], [aux, auy, auz]] = a
  const [[bx0, by0, bz0], [bux, buy, buz]] = b
  // 跟 a 的瓶身垂直的兩個方向 p、q
  let [px, py, pz] = Math.abs(auy) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const pa = px * aux + py * auy + pz * auz
  px -= pa * aux
  py -= pa * auy
  pz -= pa * auz
  const pn = Math.hypot(px, py, pz)
  px /= pn
  py /= pn
  pz /= pn
  const qx = auy * pz - auz * py
  const qy = auz * px - aux * pz
  const qz = aux * py - auy * px
  let worst = -Infinity
  for (const [h, r] of PIN_PROFILE) {
    if (r === 0) continue
    for (let k = 0; k < 8; k++) {
      const c = Math.cos((k * Math.PI) / 4) * r
      const s = Math.sin((k * Math.PI) / 4) * r
      const x = ax0 + aux * h + px * c + qx * s - bx0 // 相對於 b 的瓶底
      const y = ay0 + auy * h + py * c + qy * s - by0
      const z = az0 + auz * h + pz * c + qz * s - bz0
      const hb = x * bux + y * buy + z * buz
      if (hb <= 0 || hb >= PIN_H) continue
      worst = Math.max(worst, pinRadius(hb) - Math.hypot(x - hb * bux, y - hb * buy, z - hb * buz))
    }
  }
  return worst
}

/** 兩支瓶重疊多深（沒碰到是負的）。 */
function overlap(a: Pose, b: Pose): number {
  if (a === null || b === null) return -Infinity
  if (Math.hypot(a[0][0] - b[0][0], a[0][1] - b[0][1], a[0][2] - b[0][2]) > 0.9) return -Infinity
  return Math.max(inside(a, b), inside(b, a))
}

describe('整球', () => {
  const shots: Recording[] = []
  const rng = new PyRandom(11)
  for (const [off, ang] of [[2.5, 6], [1.0, 2], [4.0, 4], [0.0, 0], [3.0, 2], [5.5, 6]]) {
    shots.push(play(rollIn(off, ang), OIL_LEN, rng)!)
  }

  it('同一個種子打出同一球', () => {
    const again = (seed: number): Recording => play(rollIn(2.0, 4), OIL_LEN, new PyRandom(seed))!
    const a = again(3)
    const b = again(3)
    expect(b.down).toEqual(a.down)
    expect(b.poses.length).toBe(a.poses.length)
    expect(b.poses[b.poses.length - 1]).toEqual(a.poses[a.poses.length - 1])
  })

  it('瓶子不會陷進地板，也不會互相穿過去', () => {
    for (const rec of shots) {
      let deepest = 0
      let most = 0
      rec.poses.forEach((poses, f) => {
        for (const p of poses) deepest = Math.max(deepest, sink(p))
        if (f % 3) return
        for (let i = 0; i < poses.length; i++) for (let j = i + 1; j < poses.length; j++) most = Math.max(most, overlap(poses[i], poses[j]))
      })
      // 解接觸點的時候容許陷進去一點點（SLOP），撞擊的那一步也可能多陷一點；真的穿過去會是好幾公分
      expect(deepest, '陷進地板（公尺）').toBeLessThan(0.003)
      expect(most, '兩支瓶重疊（公尺）').toBeLessThan(0.003)
    }
  })

  it('最後都會停下來（不會一直算到時間上限）', () => {
    for (const rec of shots) expect(rec.tEnd - rec.tHit!).toBeLessThan(6)
  })

  it('球從瓶子旁邊滾過去，瓶子都不會動', () => {
    const rec = play(rollIn(-12, 0), OIL_LEN, new PyRandom(1), [2, 5, 9])!
    expect(rec.tHit).toBe(null)
    expect(rec.down.filter((d, i) => !d && [2, 5, 9].includes(i)).length).toBe(3)
  })

  it('打進口袋大多全倒，正面打 1 號瓶很難全倒；進瓶角度越大越好打', () => {
    const rate = (off: number, ang: number, n: number, seed: number): number => {
      const r = new PyRandom(seed)
      let k = 0
      for (let i = 0; i < n; i++) if (play(rollIn(off, ang), OIL_LEN, r)!.down.every(Boolean)) k++
      return k / n
    }
    expect(rate(2.5, 6, 20, 1), '6°、2.5 吋').toBeGreaterThanOrEqual(0.85)
    expect(rate(0.0, 0, 20, 2), '正面').toBeLessThanOrEqual(0.3)
    const sweep = (ang: number): number => [1.0, 1.5, 3.25, 3.75, 4.25].reduce((s, off, i) => s + rate(off, ang, 12, 100 + i), 0)
    expect(sweep(6), '口袋邊緣：6° 比 2° 好打').toBeGreaterThan(sweep(2) + 0.5)
  }, 30_000) // 160 球的物理：開發用的 Mac 上約 3 秒，GitHub Actions 的機器慢一倍以上、核心又少，預設的 5 秒會逾時
})

describe('球坑', () => {
  /** 一支瓶照 setup 擺好、給速度，每一步呼叫 each，算到拿掉或停下來（最多 T 秒）。 */
  const pitPin = (setup: (p: PinBody) => void, each: (p: PinBody) => void = () => {}, T = 3): { pin: PinBody; t: number } => {
    const pin = new PinBody(0.0, PIT_Z - 0.3, new PyRandom(3))
    setup(pin)
    pin.moving = true
    const deck = new PinDeck(null, [pin], null)
    let t = 0
    for (; t < T && pin.moving; t += SIM_DT) {
      deck.step(t, OIL_LEN)
      each(pin)
    }
    return { pin, t }
  }

  it('滑進球坑的瓶：整支掉到球瓶區的地板以下才拿掉', () => {
    let low = Infinity // 還在場上時，重心最低到哪裡
    const { pin, t } = pitPin((p) => {
      p.setAxis(1, 0, 0) // 橫躺著往後滑
      p.cy = 0.06
      p.vz = 1.5
    }, (p) => {
      if (!p.gone) low = Math.min(low, p.cy)
    })
    expect(pin.gone).toBe(true)
    expect(pin.isDown()).toBe(true)
    expect(pin.cz).toBeGreaterThan(PIT_Z)
    expect(low + PIN_RMAX, '橫躺的瓶整支都在地板以下才拿掉').toBeLessThan(0)
    expect(low + PIN_RMAX, '不會等太久').toBeGreaterThan(-0.06)
    expect(t).toBeLessThan(1.5)
  })

  it('飛進球坑撞到後面的緩衝墊：彈回來，但慢很多，也不會穿過去', () => {
    const v = 5
    let back = 0 // 彈回來的速度
    let deepest = 0 // 瓶身最後面的地方超過緩衝墊多少
    pitPin((p) => {
      p.cy = 0.3
      p.cz = BACK_Z - 0.5
      p.vz = v
    }, (p) => {
      if (!p.gone) deepest = Math.max(deepest, p.cz + PIN_RMAX - BACK_Z)
      if (!p.gone && p.vz < back) back = p.vz
    }, 0.3)
    expect(back, '往回彈').toBeLessThan(-0.05 * v)
    expect(back, '軟墊吸收一大半的力道（E_BACK 0.35）').toBeGreaterThan(-0.5 * v)
    expect(deepest, '陷進緩衝墊（公尺）').toBeLessThan(0.01)
  })

  it('停在球坑裡的瓶也會拿掉（真的球坑底下的輸送帶會把瓶送走）', () => {
    const { pin, t } = pitPin((p) => {
      p.cz = PIT_Z + 0.3
      p.cy = PIT_Y + PIN_CM // 站在坑底
    })
    expect(pin.gone).toBe(true)
    expect(t).toBeLessThan(1)
  })
})

describe('碰撞的記錄（音效用）', () => {
  it('打到瓶：第一下是球撞瓶，就在第一次碰到瓶的時候；之後有瓶撞瓶、瓶倒在地上；照時間排', () => {
    for (const [off, ang, seed] of [[2.5, 6, 11], [0.0, 0, 12], [4.0, 3, 13]]) {
      const rec = play(rollIn(off, ang), OIL_LEN, new PyRandom(seed))!
      const ks = rec.knocks
      expect(ks[0][1]).toBe(KNOCK.BALL)
      expect(Math.abs(ks[0][0] - rec.tHit!)).toBeLessThan(0.005)
      for (let i = 1; i < ks.length; i++) expect(ks[i][0]).toBeGreaterThanOrEqual(ks[i - 1][0])
      expect(ks.some((k) => k[1] === KNOCK.PIN)).toBe(true)
      expect(ks.some((k) => k[1] === KNOCK.FLOOR)).toBe(true)
      for (const [t, , j, x] of ks) {
        expect(t).toBeLessThanOrEqual(rec.tEnd)
        expect(j).toBeGreaterThanOrEqual(KNOCK_MIN)
        expect(Math.abs(x)).toBeLessThanOrEqual(WALL_X + 0.05)
      }
    }
  })

  it('沒碰到瓶：站著的瓶不會一直發出聲音', () => {
    expect(play(rollIn(-12, 0), OIL_LEN, new PyRandom(1), [2, 5, 9])!.knocks).toEqual([])
  })
})

describe('油', () => {
  it('外側的油比較短：同一個距離，中間還在油上，外側已經咬住球道了', () => {
    expect(muAt(0.0, OIL_LEN - 1, OIL_LEN)).toBe(MU_OIL)
    expect(muAt(0.2, OIL_LEN - 1, OIL_LEN)).toBe(MU_OIL)
    expect(muAt(0.5, OIL_LEN - 1, OIL_LEN)).toBeGreaterThan(MU_OIL)
    expect(muAt(-0.5, OIL_LEN + 1, OIL_LEN)).toBe(MU_DRY)
    expect(muAt(0.5, 5, OIL_LEN)).toBe(MU_OIL)
  })
})

describe('球種', () => {
  it('力道小的時候轉速也比較小，全力時就是原本的轉速', () => {
    const hook = ballType('HOOK')
    expect(hook.revScale(1.0)).toBe(1.0)
    expect(hook.revScale(0.5)).toBeLessThan(0.7)
    expect(hook.revScale(0.5, 0)).toBe(1.0) // 傳 0 就是 Python 版
    expect(ballType('TWO-HAND').revScale(1.0)).toBe(0.8)
  })

  it('勾球力道小也打得進口袋：遊戲能調的站位、方向裡找得到路線', () => {
    // 用平均的轉速、轉軸（沒有出手誤差），站位每 2 片、方向每 0.2 度試一次，看球到 1 號瓶那排時能不能落在 1、3 號瓶之間
    const mid = (r: readonly [number, number]): number => (r[0] + r[1]) / 2
    for (const [key, power] of [['HOOK', 0.3], ['HOOK', 0.5], ['TWO-HAND', 0.3], ['TWO-HAND', 0.5], ['TWO-HAND', 0.8]] as const) {
      const bt = ballType(key)
      let hits = 0
      for (let board = BOARD_RANGE[0]; board <= BOARD_RANGE[1]; board += 2) {
        for (let aim = -AIM_LIMIT; aim <= AIM_LIMIT + 1e-9; aim += 0.2) {
          const th = new Throw(bt.speedAt(power), mid(bt.rev) * bt.revScale(power), radians(mid(bt.axis)),
            radians(mid(bt.tilt)), mid(bt.loft))
          const ball = th.ball(boardX(board), radians(aim))
          while (ball.z < Z_AIM && !ball.gutter && ball.vz > 1) ball.step(SIM_DT, OIL_LEN, false)
          if (ball.z >= Z_AIM && Math.abs(ball.x - 0.0625) < 0.015) hits++
        }
      }
      expect(hits, `${key} 力道 ${power}`).toBeGreaterThan(0)
    }
  })
})

describe('左手', () => {
  it('左手是右手的鏡像：同一個種子、對面的木板、相反的方向，球在球道上的路線剛好左右相反', () => {
    for (const key of ['UFO', 'STRAIGHT', 'HOOK', 'TWO-HAND', 'REVERSE']) {
      const bt = ballType(key)
      const rr = new PyRandom(3)
      const rl = new PyRandom(3)
      const right = approach(bt.throw(0.7, rr).ball(boardX(12), radians(1.2)), OIL_LEN)
      const left = approach(bt.throw(0.7, rl, REV_SPEED, 'left').ball(boardX(28), radians(-1.2)), OIL_LEN)
      expect(left.balls.length, key).toBe(right.balls.length)
      right.balls.forEach(([x, y, z], i) => {
        expect(left.balls[i][0], key).toBeCloseTo(-x, 12)
        expect(left.balls[i][1], key).toBeCloseTo(y, 12)
        expect(left.balls[i][2], key).toBeCloseTo(z, 12)
      })
      expect(rl.random(), `${key}：亂數取用的次數一樣`).toBe(rr.random())
    }
  })

  it('單手曲球：右手往左勾、左手往右勾', () => {
    const hook = ballType('HOOK')
    for (const [hand, sign] of [['right', 1], ['left', -1]] as const) {
      const ball = hook.throw(0.8, new PyRandom(1), REV_SPEED, hand).ball(0, 0)
      while (ball.z < LANE_LEN - 1) ball.step(SIM_DT, OIL_LEN)
      expect(Math.sign(-ball.vx), hand).toBe(sign) // x 往右是正的，往左勾 vx < 0
    }
  })

  it('Game.hand 改成左手，出手就是左手（球瓶區之前的路線跟右手左右相反）', () => {
    const lane = (hand: 'right' | 'left') => {
      const g = new Game(new PyRandom(5), null, () => 0)
      g.typeI = 2 // 單手曲球
      g.hand = hand
      g.board = hand === 'right' ? 10 : 30
      g.aim = hand === 'right' ? -0.5 : 0.5
      g.release(0.8)
      g.think()
      return g.replay!.rec.balls.filter((b) => b[2] < DECK_Z - 0.5)
    }
    const right = lane('right')
    const left = lane('left')
    expect(left.length).toBe(right.length)
    right.forEach(([x], i) => expect(left[i][0]).toBeCloseTo(-x, 12))
  })
})

describe('自動示範', () => {
  it('每一球都是全倒', () => {
    const rng = new PyRandom(0)
    for (let i = 0; i < 4; i++) {
      const s = finish(searchShot(rng))
      expect(s.replay.rec.down.every(Boolean)).toBe(true)
      expect(s.length).toBeGreaterThan(s.tStrike)
    }
  })
})

describe('遊戲出手：球瓶區分好幾格算', () => {
  /** 用同一個種子丟兩球；slices = true 的話每次 think() 只算一小段 */
  function shoot(slices: boolean) {
    let now = 10
    const g = new Game(new PyRandom(7), null, () => now)
    const throws = []
    for (const power of [0.9, 1.3]) {
      g.handle('space', now) // 站位 → 方向
      g.handle('space', now) // 方向 → 力道
      now += power
      g.handle('space', now) // 出手
      expect(g.phase).toBe('rolling')
      expect(g.result).toBeNull()
      const lane = g.replay!
      let n = 0
      if (slices) {
        while (g.result === null) {
          g.think(-1) // 期限早就過了：每次只算一小段
          n++
        }
        expect(n).toBeGreaterThan(10)
      } else g.think()
      throws.push({ lane, full: g.replay!, result: g.result! })
      now = g.t0 + g.replay!.length + RESULT_DELAY + 0.01
      g.update(now)
      expect(g.phase).toBe('result')
      g.handle('space', now)
    }
    return throws
  }

  it('分幾次算跟一口氣算完一模一樣', () => {
    const a = shoot(true)
    const b = shoot(false)
    a.forEach((s, k) => {
      expect(s.full.rec).toEqual(b[k].full.rec)
      expect(s.result.knocked).toEqual(b[k].result.knocked)
    })
  })

  it('撞到瓶之前，站著的瓶一動也不動（球進到球瓶區的那一格也不會跳）', () => {
    for (const { full } of shoot(false)) {
      const rec = full.rec
      // 第 k 格記的是第 (k + 1) × REC_DT 秒；撞到的那一格之前（再留一格，免得浮點數差一點點）
      const last = Math.floor(rec.tHit! / REC_DT) - 2
      expect(last).toBeGreaterThan(rec.balls.findIndex((b) => b[2] > LANE_LEN - 0.4)) // 球道那一段跟球瓶區都有算到
      for (let k = 1; k <= last; k++) expect(rec.poses[k], `第 ${k} 格`).toEqual(rec.poses[0])
    }
  })

  it('算完之前先播的球道部分，畫出來跟整球的開頭一樣', () => {
    const fr = new Frame(80, 30, 0)
    for (const { lane, full } of shoot(false)) {
      expect(lane.length).toBeGreaterThan(1.5) // 球滾到球瓶前有足夠的時間算球瓶區
      for (let T = 0; T <= lane.length; T += 0.1) {
        const want = render(fr, full.view(T), true)
        const got = render(fr, lane.view(T), true)
        expect(got.chars, `T=${T}`).toEqual(want.chars)
        expect(got.tone, `T=${T}`).toEqual(want.tone)
        expect(got.mat, `T=${T}`).toEqual(want.mat)
      }
    }
  })
})
