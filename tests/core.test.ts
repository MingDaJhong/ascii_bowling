/**
 * 跟 Python 版（終端機版）逐項比對：亂數、球道資料、物理、遊戲流程、自動示範。
 * 對照資料在 tests/fixtures/，用 `pnpm fixtures` 從 Python 版產生。
 *
 * 亂數、球道資料、出手參數應該完全一樣（同樣的演算法、同樣的浮點數運算順序）。
 * 物理模擬裡有 sin、cos、exp 這些函式，JS 和 Python（C 的數學函式庫）偶爾會差在最後一位，
 * 碰撞很多次之後可能放大，所以位置只要求很接近；倒了哪些瓶、有沒有掉溝這些結果要一樣。
 */
import { describe, expect, it } from 'vitest'
import { BALL_TYPES, FINGER_HOLES } from '../src/core/balls'
import { DemoShot } from '../src/core/demo'
import { Game, powerMeter } from '../src/core/game'
import { ALL_PINS, approach, laneOil, play } from '../src/core/physics'
import { PyRandom, pyMod, pyRound, pySum, radians } from '../src/core/py'
import * as world from '../src/core/world'
import demoData from './fixtures/demo.json'
import gameData from './fixtures/game.json'
import physicsData from './fixtures/physics.json'
import randomData from './fixtures/random.json'
import worldData from './fixtures/world.json'
import { expectAllClose, expectClose, toPose } from './helpers'

describe('Python 相容的小工具', () => {
  it('round 剛好一半時取偶數', () => {
    expect([0.5, 1.5, 2.5, -0.5, -1.5, -2.5, 2.4999, 2.5001].map(pyRound)).toEqual([0, 2, 2, -0, -2, -2, 2, 3])
  })
  it('% 的結果跟除數同號', () => {
    expect(pyMod(-1, 3)).toBe(2)
    expect(pyMod(7.5, 2)).toBe(1.5)
    expect(pyMod(-7.5, 2)).toBe(0.5)
  })
  it('sum 用補償加總', () => {
    expect(pySum([0.1, 0.2, 0.3])).toBe(0.6) // 一個一個加會是 0.6000000000000001
    expect(pySum([1e100, 1, -1e100])).toBe(1)
  })
})

describe('PyRandom 跟 Python 的 random.Random 產生同一串亂數', () => {
  for (const c of randomData) {
    it(`種子 ${c.seed}`, () => {
      const rng = new PyRandom(BigInt(c.seed))
      for (const [op, value] of c.ops as [string, number | string][]) {
        if (op === 'random') expect(rng.random()).toBe(value)
        else if (op === 'uniform') expect(rng.uniform(-3, 5)).toBe(value)
        else if (op === 'choice') expect(rng.choice(['HOOK', 'UFO'], [0.65, 0.35])).toBe(value)
        else if (op === 'gauss') expectClose(rng.gauss(0, 1), value as number, 1e-15, 1e-15, 'gauss')
        else expectClose(rng.gauss(2, 0.5), value as number, 1e-15, 1e-15, 'gauss2')
      }
    })
  }
})

describe('球道、球瓶的資料', () => {
  it('跟 Python 版一樣', () => {
    expectAllClose(world.PIN_RAD, worldData.PIN_RAD, 0, 0, 'PIN_RAD')
    expectAllClose(world.PIN_SLOPE, worldData.PIN_SLOPE, 0, 0, 'PIN_SLOPE')
    expect(world.PIN_RMAX).toBe(worldData.PIN_RMAX)
    expect(world.SPOTS).toEqual(worldData.SPOTS)
    expect([...world.L_BALL]).toEqual(worldData.L_BALL)
    expect([...world.L_PIN]).toEqual(worldData.L_PIN)
    for (const [n, h] of worldData.hash01) expect(world.hash01(n)).toBe(h)
    for (const [x, b] of worldData.board_of) expect(world.boardOf(x)).toBe(b)
    for (const [b, x] of worldData.board_x) expect(world.boardX(b)).toBe(x)
    expect(FINGER_HOLES.map(([d, c]) => [[...d], c])).toEqual(worldData.holes)
  })
})

describe('物理模擬跟 Python 版一樣', () => {
  for (const c of physicsData) {
    const [kind, board, aim, power, seed, standing] = c.case as [number, number, number, number, number, number[]]
    it(`${BALL_TYPES[kind].name}、第 ${board} 片板、${aim} 度、力道 ${power}、擺 ${standing.length} 支`, () => {
      const rng = new PyRandom(seed)
      const bt = BALL_TYPES[kind]
      const th = bt.throw(power, rng)
      expectAllClose([th.speed, th.rev, th.axis, th.tilt, th.loft, th.dx, th.dangle], c.throw, 1e-15, 1e-15, '出手')
      const oil = laneOil(rng)
      expectClose(oil, c.oil, 1e-15, 1e-15, '油的長度')
      const start = approach(th.ball(world.boardX(board), radians(aim)), oil)
      const b = start.ball
      const [x, y, z, vx, vy, vz, wx, wy, wz, q, gutter, gutterZ] = c.approach.ball as [
        number, number, number, number, number, number, number, number, number, number[], number, number | null]
      expectAllClose([b.x, b.y, b.z, b.vx, b.vy, b.vz, b.wx, b.wy, b.wz], [x, y, z, vx, vy, vz, wx, wy, wz], 1e-9, 1e-9, '球滾到球瓶前')
      expectAllClose(b.q, q, 1e-7, 1e-7, '球的方向')
      expect(b.gutter).toBe(gutter)
      expectClose(b.gutterZ, gutterZ, 1e-9, 1e-9, '掉溝的位置')
      expect(start.step).toBe(c.approach.step)
      expect(start.balls.length).toBe(c.approach.n)

      const rec = play(start, oil, rng, standing === null ? ALL_PINS : standing)!
      expect(rec.down, '倒了哪些瓶').toEqual(c.rec.down)
      expect(rec.gutter, '有沒有掉溝').toBe(c.rec.gutter)
      expectClose(rec.tHit, c.rec.t_hit, 1e-9, 1e-9, '第一次撞到瓶的時間')
      expect(rec.balls.length, '記錄的長度').toBe(c.rec.n)
      expect(rec.track.length).toBe(c.rec.track_n)
      for (const f of c.frames) {
        const [bx, by, bz] = rec.balls[f.i]
        expectAllClose([bx, by, bz], (f.ball as number[]).slice(0, 3), 1e-6, 1e-6, `第 ${f.i} 格的球`)
        rec.poses[f.i].forEach((p, k) => {
          const e = toPose(f.poses[k])
          if (e === null || p === null) expect(p, `第 ${f.i} 格第 ${k + 1} 號瓶`).toBe(e)
          else expectAllClose([...p[0], ...p[1]], [...e[0], ...e[1]], 1e-6, 1e-6, `第 ${f.i} 格第 ${k + 1} 號瓶`)
        })
      }
    })
  }
})

describe('遊戲流程跟 Python 版一樣', () => {
  it('同一串按鍵得到同樣的結果', () => {
    let now = gameData.t0
    const g = new Game(new PyRandom(gameData.seed), null, () => now)
    gameData.events.forEach(([key, t], k) => {
      now = t as number
      if (key === 'wait') g.update(now)
      else g.handle(key as string, now)
      const s = gameData.states[k]
      const what = `第 ${k + 1} 個按鍵（${key}）之後`
      expect({ phase: g.phase, board: g.board, aim: g.aim, type: g.ballType.key, power: g.power, tone: g.tone, done: g.done, n: g.history.length }, what).toEqual(s)
    })
    expect(g.history.length).toBe(gameData.shots.length)
    g.history.forEach((r, k) => {
      const e = gameData.shots[k]
      expect({ type: r.ballType.key, board: r.board, aim: r.aim, power: r.power, knocked: r.knocked, left: r.left, strike: r.strike, gutter: r.gutter })
        .toEqual({ type: e.type, board: e.board, aim: e.aim, power: e.power, knocked: e.knocked, left: e.left, strike: e.strike, gutter: e.gutter })
      expectClose(r.throw.speed, e.speed, 1e-15, 1e-15, '球速')
      expectClose(r.throw.rev, e.rev, 1e-15, 1e-15, '轉速')
    })
  })

  it('力道表', () => {
    for (const [t, p] of gameData.meter) expect(powerMeter(t)).toBe(p)
  })
})

describe('自動示範跟 Python 版一樣', () => {
  for (const c of demoData) {
    it(`種子 ${c.seed}`, () => {
      const rng = new PyRandom(c.seed)
      for (const e of c.shots) {
        const s = new DemoShot(rng)
        expect(s.ballType.key).toBe(e.type)
        expectClose(s.throw.speed, e.speed, 1e-15, 1e-15, '球速')
        expectClose(s.throw.rev, e.rev, 1e-15, 1e-15, '轉速')
        expect(s.replay.rec.balls.length).toBe(e.n)
        expectClose(s.length, e.length, 1e-9, 1e-9, '長度')
      }
    })
  }
})
