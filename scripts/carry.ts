/**
 * 全倒率量測：瓶區的物理跟真實數據比一比，以及每一種球實際打起來有多容易全倒。
 *
 * 用法（在專案根目錄）：
 *     pnpm carry                    兩部分都跑
 *     pnpm carry pins               只跑第 1 部分（瓶區）
 *     pnpm carry balls              只跑第 2 部分（各球種）
 *     pnpm carry pit                只跑第 4 部分（球坑反彈）
 *     pnpm carry pins E_PIN=0.6     改 physics.ts 的 DECK 參數試試看（可以好幾個），不用改程式
 *     N=400 pnpm carry pins         每一格多丟幾球（預設 200，越多越準也越慢）
 *     V=7.5 pnpm carry pins         第 1 部分的球速（m/s，預設 6.5）
 *     HAND=L pnpm carry balls       用左手丟（第 2、3 部分）：球道、瓶區都左右對稱，全倒率應該跟右手差在誤差內
 *
 * 1. 瓶區：球直接擺在瓶前、純滾動、固定球速滾進去，掃過「擊中位置 × 進瓶角度」，
 *    跟 USBC 的實測曲線比對。只看瓶子的物理，跟出手誤差、油都無關。
 * 2. 各球種：照玩家的操作（站位、方向、力道）找出最好的幾組，含出手誤差和油的變化，
 *    看每種球最多能打出幾成全倒、能打出五成以上的組合有多少。
 * 3. 技術球：每個球瓶陣最好的站位＋方向能解掉幾成（spares()）。
 * 4. 球坑反彈：照 USBC 認證置瓶機的反彈測試，打到瓶以後，有多少次球瓶掉進球坑又彈回球瓶區。
 *
 * 亂數用固定的種子，程式沒改的話每次跑出來的數字都一樣，改了物理才看得出差別。
 * 用 worker_threads 平行跑；每一格各自有種子，所以結果跟分給哪個 worker 無關。
 *
 * 這不是測試：數字沒有「過／不過」，是改物理時拿來看有沒有更接近真實。
 */
import { availableParallelism } from 'node:os'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { BALL_TYPES, REV_SPEED, ballType, type Hand } from '../src/core/balls'
import { Ball, DECK, OIL_LEN, SIM_DT, Throw, approach, laneOil, play, type Approach, type GiveUp } from '../src/core/physics'
import { PyRandom, degrees, radians } from '../src/core/py'
import { SPARES, SPARE_LIMITS } from '../src/core/spares'
import { BALL_R, LANE_HW, LANE_LEN, PIN_RMAX, PIT_Z, SPOTS, boardX } from '../src/core/world'

// ── USBC 的實測（Pin Carry Study, Bowl Expo 2009，"ALL APPROVED PINS" 三張圖，從圖上讀的，誤差約 ±2%）────
// 橫軸是球離 1 號瓶中線多遠（吋，往 3 號瓶那邊），從 0.5 到 5.5 每 0.25 吋一點。
// 同一組曲線也出現在 USBC 2018 Bowling Technology Study 的 chart 17。
const INCH = 0.0254
const OFFSETS = Array.from({ length: 21 }, (_, i) => 0.5 + i * 0.25)
const USBC_STRIKE: Record<number, number[]> = {
  2: [18, 12, 14, 53, 65, 79, 92, 93, 94, 96, 82, 72, 31, 16, 42, 29, 22, 28, 43, 28, 10],
  4: [2, 7, 48, 61, 77, 86, 94, 89, 99, 97, 91, 76, 62, 35, 50, 67, 65, 55, 38, 12, 4],
  6: [18, 58, 56, 86, 94, 93, 97, 99, 100, 99, 96, 83, 80, 49, 41, 69, 79, 61, 28, 7, 8],
}
// 同一張圖的紅點：只剩 10 號瓶的比例
const USBC_TEN: Record<number, number[]> = {
  2: [8, 2, 0, 0, 0, 0, 0, 0, 1, 3, 14, 17, 38, 29, 6, 0, 0, 0, 0, 0, 0],
  4: [2, 1, 2, 0, 0, 0, 0, 0, 1, 3, 8, 22, 37, 62, 32, 6, 0, 0, 0, 0, 0],
  6: [2, 5, 1, 1, 0, 0, 0, 0, 0, 1, 4, 18, 21, 51, 51, 25, 5, 3, 7, 3, 3],
}
const ANGLES = [0, 1, 2, 4, 6] // 0°、1° 是直球的範圍，USBC 沒量
const HAND: Hand = process.env.HAND === 'L' ? 'left' : 'right' // 第 2、3 部分用哪一隻手（worker 也讀得到環境變數）
const MIRROR = HAND === 'left' ? -1 : 1 // 左手：沒有誤差的出手也要把側旋、轉軸傾斜反過來（跟 BallType.throw() 一樣）

// ── 要平行跑的工作 ───────────────────────────────────────────────
type Task =
  | { kind: 'pins'; offset: number; angle: number; v: number; n: number; seed: number }
  | { kind: 'ball'; key: string; power: number; board: number; aim: number; n: number; seed: number }
  | { kind: 'spare'; pins: number[]; key: string; power: number; board: number; aim: number; n: number; seed: number }
  | { kind: 'pit'; pins: number[]; target: number; offset: number; angle: number; v: number; n: number; seed: number }

interface Tally {
  strikes: number // 全倒（技術球：解掉）幾次
  ten: number // 只剩 10 號瓶
  pins: number // 總共打倒幾支
  leaves: [string, number][] // 剩下哪些瓶（"5"、"7-10"……）出現幾次
}

/** 球擺在 1 號瓶前面，從右往左滾進 1、3 號瓶之間的口袋（右手曲球的方向），已經是純滾動。 */
function rollIn(offset: number, angle: number, v: number): Approach {
  const z0 = LANE_LEN - 0.45 // 還沒碰到 1 號瓶
  const th = radians(angle)
  const x0 = offset + Math.tan(th) * (LANE_LEN - z0) // 照這個方向滾到 1 號瓶那一排時，剛好在 offset
  const vx = -v * Math.sin(th)
  const vz = v * Math.cos(th)
  const ball = new Ball(x0, BALL_R, z0, vx, vz, vz / BALL_R, 0.0, -vx / BALL_R)
  return { ball, balls: [], track: [], t: 0.0, step: 0 }
}

/** 球擺在 target 號瓶前面直直滾過去（angle 往右為正），經過那支瓶那一排時，球心在瓶的中線往右 offset 的地方。 */
function aimAt(target: number, offset: number, angle: number, v: number): Approach {
  const [px, pz] = SPOTS[target]
  const z0 = pz - 0.45
  const th = radians(angle)
  const x0 = px + offset - Math.tan(th) * (pz - z0)
  const vx = v * Math.sin(th)
  const vz = v * Math.cos(th)
  const ball = new Ball(x0, BALL_R, z0, vx, vz, vz / BALL_R, 0.0, -vx / BALL_R)
  return { ball, balls: [], track: [], t: 0.0, step: 0 }
}

function tally(): Tally & { map: Map<string, number> } {
  return { strikes: 0, ten: 0, pins: 0, leaves: [], map: new Map() }
}

function count(t: ReturnType<typeof tally>, down: readonly boolean[]): void {
  const left = down.flatMap((d, i) => (d ? [] : [i + 1]))
  t.pins += 10 - left.length
  if (left.length === 0) t.strikes++
  else t.map.set(left.join('-'), (t.map.get(left.join('-')) ?? 0) + 1)
  if (left.length === 1 && left[0] === 10) t.ten++
}

function runTask(task: Task): Tally {
  const rng = new PyRandom(task.seed)
  const t = tally()
  for (let i = 0; i < task.n; i++) {
    if (task.kind === 'pins') {
      count(t, play(rollIn(task.offset, task.angle, task.v), OIL_LEN, rng)!.down)
    } else if (task.kind === 'pit') {
      // 掉進球坑：瓶的中心超過球瓶區後緣一支瓶的半徑；彈回來：之後中心又回到球瓶區上面，而且在地板以上
      const went = new Array<boolean>(10).fill(false)
      let back = false
      let hit = false
      const watch: GiveUp = (_t, _tHit, ps) => {
        ps.forEach((p, k) => {
          if (p.gone) return
          if (p.cz > PIT_Z + PIN_RMAX) went[k] = true
          else if (went[k] && p.cz < PIT_Z && p.cy > 0) back = true
        })
        if (ps[task.target].moving) hit = true
        return false
      }
      play(aimAt(task.target, task.offset, task.angle, task.v), OIL_LEN, rng, task.pins, watch)
      if (hit) {
        t.ten++ // 打到瓶
        if (went.some((w) => w)) t.pins++ // 有瓶掉進球坑
        if (back) t.strikes++ // 有瓶彈回來
      }
    } else if (task.kind === 'spare') {
      // 跟遊戲裡一樣的順序，只是只擺這幾支瓶
      const th = ballType(task.key).throw(task.power, rng, REV_SPEED, HAND)
      const oil = laneOil(rng)
      const down = play(approach(th.ball(boardX(task.board), radians(task.aim)), oil), oil, rng, task.pins)!.down
      const n = task.pins.filter((p) => down[p]).length
      t.pins += n
      if (n === task.pins.length) t.strikes++
      else if (n === task.pins.length - 1) t.ten++ // 只差一支（給第二輪挑組合用）
    } else {
      // 跟 Game.release() 一樣的順序：出手（含誤差）→ 這一球的油 → 滾 → 撞瓶
      const th = ballType(task.key).throw(task.power, rng, REV_SPEED, HAND)
      const oil = laneOil(rng)
      count(t, play(approach(th.ball(boardX(task.board), radians(task.aim)), oil), oil, rng)!.down)
    }
  }
  return { strikes: t.strikes, ten: t.ten, pins: t.pins, leaves: [...t.map] }
}

/** 命令列上的 KEY=VALUE：改 DECK 的參數（每個 worker 也要各自改一次）。 */
type Overrides = Record<string, number>

function applyOverrides(o: Overrides): void {
  for (const [k, v] of Object.entries(o)) (DECK as Record<string, number>)[k] = v
}

let overrides: Overrides = {}

/** 把工作分給每個 CPU 核心跑，回傳的順序跟 tasks 一樣。 */
async function runAll(tasks: Task[]): Promise<Tally[]> {
  const results: Tally[] = new Array(tasks.length)
  let next = 0
  const workers = Math.min(availableParallelism(), tasks.length)
  await Promise.all(Array.from({ length: workers }, () => new Promise<void>((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: overrides })
    const feed = (): void => {
      if (next >= tasks.length) {
        void w.terminate().then(() => resolve())
        return
      }
      const i = next++
      w.postMessage({ i, task: tasks[i] })
    }
    w.on('message', ({ i, result }: { i: number; result: Tally }) => {
      results[i] = result
      feed()
    })
    w.on('error', reject)
    feed()
  })))
  return results
}

// ── 輸出用的小工具 ───────────────────────────────────────────────
const pct = (k: number, n: number): number => Math.round((100 * k) / n)
const pad = (s: string | number, w: number): string => String(s).padStart(w)

function topLeaves(list: [string, number][], k: number): string {
  return list.sort((a, b) => b[1] - a[1]).slice(0, k).map(([name, c]) => `${name}:${c}`).join('  ')
}

/** 全倒率 >= lo 的點有幾個，換算成寬度（吋） */
function zone(curve: readonly number[], lo: number): number {
  return curve.filter((v) => v >= lo).length * 0.25
}

function rms(a: readonly number[], b: readonly number[]): number {
  return Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0) / a.length)
}

// ── 第 1 部分：瓶區 ──────────────────────────────────────────────
async function pins(): Promise<void> {
  const n = Number(process.env.N ?? 200)
  const v = Number(process.env.V ?? 6.5)
  const t0 = Date.now()
  const tasks: Task[] = []
  ANGLES.forEach((angle, a) => OFFSETS.forEach((off, o) => {
    tasks.push({ kind: 'pins', offset: off * INCH, angle, v, n, seed: 1000 + a * 100 + o })
  }))
  const res = await runAll(tasks)
  const at = (a: number, o: number): Tally => res[a * OFFSETS.length + o]
  const strike = ANGLES.map((_, a) => OFFSETS.map((_, o) => pct(at(a, o).strikes, n)))
  const ten = ANGLES.map((_, a) => OFFSETS.map((_, o) => pct(at(a, o).ten, n)))

  console.log(`\n1. 瓶區：擊中位置 × 進瓶角度 → 全倒率 %（球速 ${v} m/s、純滾動，每格 ${n} 球；括號是 USBC 實測）`)
  console.log('   擊中位置：球的路線延長到 1 號瓶那一排時，球心離 1 號瓶中線多遠（往 3 號瓶那邊）\n')
  console.log(`  擊中位置    ${ANGLES.map((a) => pad(`${a}°`, USBC_STRIKE[a] ? 9 : 5)).join('  ')}`)
  OFFSETS.forEach((off, o) => {
    const cells = ANGLES.map((a, ai) => {
      const ref = USBC_STRIKE[a]
      return ref ? `${pad(strike[ai][o], 3)} (${pad(ref[o], 3)})` : pad(strike[ai][o], 5)
    })
    console.log(`  ${off.toFixed(2)}" ${pad((off * 2.54).toFixed(1), 4)}cm  ${cells.join('  ')}`)
  })
  const row = (label: string, f: (ai: number, a: number) => string): void => {
    console.log(`  ${label}${ANGLES.map((a, ai) => pad(f(ai, a), USBC_STRIKE[a] ? 9 : 5)).join('  ')}`)
  }
  console.log('')
  for (const lo of [90, 80]) {
    row(`好球帶≥${lo}%  `, (ai, a) => {
      const w = `${zone(strike[ai], lo).toFixed(2)}"`
      return USBC_STRIKE[a] ? `${w}(${zone(USBC_STRIKE[a], lo).toFixed(2)}")` : w
    })
  }
  row('最高全倒率  ', (ai, a) => {
    const m = Math.max(...strike[ai])
    return USBC_STRIKE[a] ? `${m} (${Math.max(...USBC_STRIKE[a])})` : String(m)
  })
  // 曲線下面積：在這些擊中位置平均的全倒率。低角度跟高角度差多少，就是進瓶角度值多少
  const area = (c: readonly number[]): string => (c.reduce((x, y) => x + y, 0) / c.length).toFixed(0)
  row('平均全倒率  ', (ai, a) => (USBC_STRIKE[a] ? `${area(strike[ai])} (${area(USBC_STRIKE[a])})` : area(strike[ai])))
  row('跟USBC差RMS ', (ai, a) => (USBC_STRIKE[a] ? rms(strike[ai], USBC_STRIKE[a]).toFixed(1) : ''))
  row('只剩10號RMS ', (ai, a) => (USBC_TEN[a] ? rms(ten[ai], USBC_TEN[a]).toFixed(1) : ''))
  const usbc = ANGLES.flatMap((a, ai) => (USBC_STRIKE[a] ? [ai] : []))
  const all = (f: (ai: number) => number[], g: (a: number) => number[]): number =>
    rms(usbc.flatMap(f), usbc.flatMap((ai) => g(ANGLES[ai])))
  console.log(`  三種角度合起來的 RMS：全倒率 ${all((ai) => strike[ai], (a) => USBC_STRIKE[a]).toFixed(1)}、只剩 10 號 ${all((ai) => ten[ai], (a) => USBC_TEN[a]).toFixed(1)}`)

  // 口袋（1.5"～3.25"）裡最常剩下的瓶
  console.log('\n  口袋（1.50"～3.25"）最常剩下的瓶：')
  ANGLES.forEach((a, ai) => {
    const all = new Map<string, number>()
    OFFSETS.forEach((off, o) => {
      if (off < 1.5 || off > 3.25) return
      for (const [k, c] of at(ai, o).leaves) all.set(k, (all.get(k) ?? 0) + c)
    })
    console.log(`  ${pad(`${a}°`, 3)}  ${topLeaves([...all], 6)}`)
  })
  console.log(`\n  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
}

// ── 第 2 部分：各球種 ────────────────────────────────────────────
const Z_AIM = LANE_LEN - 0.16 // 看球在這裡的位置（差不多是碰到 1 號瓶的地方，跟 demo.ts 一樣）
const mid = (r: readonly [number, number]): number => (r[0] + r[1]) / 2

/** 沒有誤差、油長正好 OIL_LEN 時，球到 1 號瓶的位置和進瓶角度（往左為正）；掉溝或停下來回傳 null。 */
function meanPath(key: string, power: number, board: number, aim: number): [number, number] | null {
  const bt = ballType(key)
  const th = new Throw(bt.speedAt(power), mid(bt.rev) * bt.revScale(power), MIRROR * radians(mid(bt.axis)), MIRROR * radians(mid(bt.tilt)), mid(bt.loft))
  const ball = th.ball(boardX(board), radians(aim))
  while (ball.z < Z_AIM) {
    ball.step(SIM_DT, OIL_LEN, false)
    if (ball.gutter || ball.vz < 1) return null
  }
  return [ball.x, -degrees(Math.atan2(ball.vx, ball.vz))]
}

async function balls(): Promise<void> {
  const t0 = Date.now()
  const POWERS = [0.5, 0.8]
  const N1 = 20 // 第一輪：每一組先丟幾球，挑出最好的幾組
  const N2 = 200 // 第二輪：最好的幾組再丟幾球
  const TOP = 6
  type Combo = { key: string; power: number; board: number; aim: number; x: number; angle: number }
  const combos: Combo[] = []
  for (const bt of BALL_TYPES) {
    for (const power of POWERS) {
      for (let board = 5; board <= 35; board++) {
        for (let a = -30; a <= 30; a++) {
          const aim = a / 10
          const r = meanPath(bt.key, power, board, aim)
          if (r && Math.abs(r[0]) < 0.16) combos.push({ key: bt.key, power, board, aim, x: r[0], angle: r[1] })
        }
      }
    }
  }
  const r1 = await runAll(combos.map((c, i) => ({ kind: 'ball', ...c, n: N1, seed: 50000 + i })))
  const groups = new Map<string, { c: Combo; t: Tally }[]>()
  combos.forEach((c, i) => {
    const g = `${c.key} ${c.power}`
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g)!.push({ c, t: r1[i] })
  })
  const best = [...groups.values()].flatMap((g) => [...g].sort((a, b) => b.t.strikes - a.t.strikes || b.t.pins - a.t.pins).slice(0, TOP).map((e) => e.c))
  const r2 = await runAll(best.map((c, i) => ({ kind: 'ball', ...c, n: N2, seed: 90000 + i })))

  console.log(`\n2. 各球種：照玩家的操作找最好的站位＋方向（${HAND === 'left' ? '左手，' : ''}含出手誤差、油的變化；最好的 ${TOP} 組各丟 ${N2} 球）`)
  console.log('   進瓶角度往左為正；擊中位置是球到 1 號瓶那一排時離中線多遠（正的是往 3 號瓶那邊）')
  console.log(`   「≥50% 的組合」是第一輪每組 ${N1} 球時，全倒率五成以上的站位＋方向有幾組（越多越好打）\n`)
  for (const [g, list] of groups) {
    const idx = best.findIndex((c) => `${c.key} ${c.power}` === g)
    const top = best.slice(idx, idx + TOP).map((c, k) => ({ c, t: r2[idx + k] })).sort((a, b) => b.t.strikes - a.t.strikes)
    const { c, t } = top[0]
    const good = list.filter((e) => e.t.strikes >= N1 / 2).length
    console.log(`  ${g.padEnd(13)} 最高 ${pad(pct(t.strikes, N2), 3)}%  平均倒 ${(t.pins / N2).toFixed(2)} 支  ≥50% 的組合 ${pad(good, 3)}/${pad(list.length, 3)}`
      + `   站第 ${c.board} 片 方向 ${c.aim.toFixed(1)}°  進瓶 ${c.angle.toFixed(1)}°  擊中 ${(c.x * 100).toFixed(1)}cm   剩：${topLeaves(t.leaves, 4)}`)
  }
  console.log(`\n  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
}

// ── 第 3 部分：技術球 ────────────────────────────────────────────
/** 沒有誤差、油長正好 OIL_LEN 時，球在這幾個 z 的 x（還沒到就掉溝或停下來的回傳 null） */
function pathX(key: string, power: number, board: number, aim: number, zs: readonly number[]): number[] | null {
  const bt = ballType(key)
  const th = new Throw(bt.speedAt(power), mid(bt.rev) * bt.revScale(power), MIRROR * radians(mid(bt.axis)), MIRROR * radians(mid(bt.tilt)), mid(bt.loft))
  const ball = th.ball(boardX(board), radians(aim))
  const out: number[] = []
  for (const z of zs) {
    while (ball.z < z) {
      ball.step(SIM_DT, OIL_LEN, false)
      if (ball.gutter || ball.vz < 1) return null
    }
    out.push(ball.x)
  }
  return out
}

/**
 * 每個球瓶陣在遊戲裡最多能解掉幾成：照玩家的操作（站位、方向，技術球的範圍 SPARE_LIMITS）找最好的幾組，含出手誤差、油的變化，
 * 跟職業選手的解掉率（spares.ts 的 real）比。真實的職業選手會挑最好的打法，所以比的是「最好的那一組」。
 *   第一輪：球（沒有誤差時）會經過某支瓶旁邊的站位＋方向，每組丟 N1 球
 *   第二輪：解掉最多的幾組（附近的組合加起來算，出手誤差本來就會散到隔壁；都沒解掉就挑只差一支最多的）各丟 N 球
 * BALL、POWER 換球種、力道（預設直球、0.8：補中一般用直球），ONLY=7-10,4-6 只量這幾個。
 */
async function spares(): Promise<void> {
  const t0 = Date.now()
  const key = process.env.BALL ?? 'STRAIGHT'
  const power = Number(process.env.POWER ?? 0.8)
  const N1 = Number(process.env.N1 ?? 12)
  const N2 = Number(process.env.N ?? 400)
  const TOP = 4
  const only = process.env.ONLY?.split(',')
  const sets = SPARES.filter((s) => !only || only.includes(s.id))
  type Combo = { set: number; board: number; aim: number }
  const combos: Combo[] = []
  sets.forEach((st, si) => {
    const zs = st.pins.map((p) => SPOTS[p][1] - 0.1)
    const [lo, hi] = SPARE_LIMITS.boards
    const lim = Math.round(SPARE_LIMITS.aim * 10)
    for (let board = lo; board <= hi; board++) {
      for (let a = -lim; a <= lim; a += 2) {
        const xs = pathX(key, power, board, a / 10, zs)
        if (xs && st.pins.some((p, k) => Math.abs(xs[k] - SPOTS[p][0]) < BALL_R + 0.12)) combos.push({ set: si, board, aim: a / 10 })
      }
    }
  })
  const task = (c: Combo, n: number, seed: number): Task =>
    ({ kind: 'spare', pins: [...sets[c.set].pins], key, power, board: c.board, aim: c.aim, n, seed })
  const r1 = await runAll(combos.map((c, i) => task(c, N1, 70000 + i)))
  const best: Combo[] = []
  sets.forEach((_, si) => {
    const mine = combos.map((c, i) => ({ c, t: r1[i] })).filter((e) => e.c.set === si)
    const around = (e: (typeof mine)[number], f: (t: Tally) => number): number => mine
      .filter((o) => Math.abs(o.c.board - e.c.board) <= 1 && Math.abs(o.c.aim - e.c.aim) <= 0.21)
      .reduce((s, o) => s + f(o.t), 0)
    const ranked = mine.map((e) => ({ e, s: around(e, (t) => t.strikes), m: around(e, (t) => t.ten), own: e.t.strikes }))
      .sort((a, b) => b.s - a.s || b.own - a.own || b.m - a.m)
    best.push(...ranked.slice(0, TOP).map((r) => r.e.c))
  })
  const r2 = await runAll(best.map((c, i) => task(c, N2, 110000 + i)))

  console.log(`\n3. 技術球：照玩家的操作找最好的站位＋方向（${HAND === 'left' ? '左手，' : ''}${ballType(key).name}、力道 ${power}，含出手誤差；最好的 ${TOP} 組各丟 ${N2} 球）`)
  console.log('   職業選手：Slate 2015 年分析 PBA 比賽（約 44.7 萬格）的解掉率；「解得掉的組合」是第一輪至少解掉一次的站位＋方向\n')
  console.log(`  ${'球瓶陣'.padEnd(12)}  職業選手   遊戲最好的一組          解得掉的組合`)
  const hints: string[] = []
  sets.forEach((st, si) => {
    const mine = r1.filter((_, i) => combos[i].set === si)
    const tried = best.map((c, i) => ({ c, t: r2[i] })).filter((e) => e.c.set === si).sort((a, b) => b.t.strikes - a.t.strikes)
    const top = tried[0]
    const rate = top ? (100 * top.t.strikes) / N2 : 0
    const real = st.real === null ? '     ' : `${pad(st.real.toFixed(1), 4)}%`
    const where = top ? `站第 ${pad(top.c.board, 2)} 片 方向 ${pad(top.c.aim.toFixed(1), 4)}°` : '（球到不了）'
    console.log(`  ${st.id.padEnd(12)}  ${real}      ${pad(rate.toFixed(1), 5)}%  ${where}   ${pad(mine.filter((t) => t.strikes > 0).length, 3)}/${pad(mine.length, 3)}`)
    if (top) hints.push(`  '${st.id}': ['${key}', ${power}, ${top.c.board}, ${top.c.aim.toFixed(1)}, ${rate.toFixed(1)}],`)
  })
  console.log(`\n  提示：貼到 core/spares.ts 的 BEST_${HAND === 'left' ? 'L' : 'R'}（[球種, 力道, 站位, 方向, 解掉幾 %]；不同球種量的，挑最好的貼）`)
  for (const line of hints) console.log(line)
  console.log(`\n  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
}

// ── 第 4 部分：球坑反彈 ──────────────────────────────────────────
/**
 * USBC 認證置瓶機的「球瓶反彈測試」（String Pinsetter Approval SOP）：19 mph 以上的球，擺 2-7-8-10 打 10 號瓶、
 * 擺 4-6-7-10 打 6 號瓶，各打到 100 次；球瓶被打進球坑、又彈回球瓶區的，每 100 次不能超過 4 次。
 * 真實的球坑會彈回來，但很少：電視轉播上解掉的四次 7-10 都是這樣解的。
 * 這裡把球直接擺在瓶前面，擊中位置（打得到的範圍）× 角度掃一遍；球心不能超出球道（不然就掉溝了）。
 */
async function pit(): Promise<void> {
  const t0 = Date.now()
  const n = Number(process.env.N ?? 40)
  const v = Number(process.env.V ?? 7.8)
  const sets: { name: string; pins: number[]; target: number }[] = [
    { name: '2-7-8-10 打 10 號', pins: [1, 6, 7, 9], target: 9 },
    { name: '4-6-7-10 打 6 號', pins: [3, 5, 6, 9], target: 5 },
  ]
  const reach = BALL_R + PIN_RMAX - 0.005
  const offsets = Array.from({ length: 17 }, (_, i) => -reach + (2 * reach * i) / 16)
  const angles = [-6, -3, 0, 3, 6]
  const tasks: Task[] = []
  const owner: number[] = []
  sets.forEach((st, si) => angles.forEach((angle) => offsets.forEach((offset) => {
    const [px] = SPOTS[st.target]
    const x0 = px + offset - Math.tan(radians(angle)) * 0.45
    if (Math.abs(px + offset) > LANE_HW - 0.005 || Math.abs(x0) > LANE_HW - 0.005) return
    tasks.push({ kind: 'pit', pins: st.pins, target: st.target, offset, angle, v, n, seed: 150000 + tasks.length })
    owner.push(si)
  })))
  const res = await runAll(tasks)
  console.log(`\n4. 球坑反彈：USBC 的置瓶機認證，打到瓶 100 次，掉進球坑又彈回球瓶區的不能超過 4 次（球速 ${v} m/s、純滾動）\n`)
  console.log(`  ${'擺法'.padEnd(16)}  打到瓶   有瓶掉進坑   彈回來   每 100 次`)
  sets.forEach((st, si) => {
    const mine = res.filter((_, i) => owner[i] === si)
    const hits = mine.reduce((s, r) => s + r.ten, 0)
    const fell = mine.reduce((s, r) => s + r.pins, 0)
    const back = mine.reduce((s, r) => s + r.strikes, 0)
    console.log(`  ${st.name.padEnd(16)}  ${pad(hits, 6)}   ${pad(fell, 10)}   ${pad(back, 6)}   ${pad(((100 * back) / Math.max(1, hits)).toFixed(1), 8)}`)
  })
  console.log(`\n  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
}

// ── 進入點 ───────────────────────────────────────────────────────
if (isMainThread) {
  const args = process.argv.slice(2)
  const part = ['pins', 'balls', 'spares', 'pit'].includes(args[0]) ? args.shift() : undefined
  for (const kv of args) {
    const m = /^([A-Z_]+)=(-?[0-9.]+(?:e-?[0-9]+)?)$/.exec(kv)
    if (!m || !(m[1] in DECK)) {
      console.error(`用法：pnpm carry [pins|balls|spares|pit] [參數=值 ...]\n可以改的參數：${Object.keys(DECK).join(' ')}`)
      process.exit(1)
    }
    overrides[m[1]] = Number(m[2])
  }
  if (args.length) console.log(`改了參數：${args.join(' ')}`)
  if (part === undefined || part === 'pins') await pins()
  if (part === undefined || part === 'balls') await balls()
  if (part === undefined || part === 'spares') await spares()
  if (part === undefined || part === 'pit') await pit()
} else {
  overrides = workerData as Overrides
  applyOverrides(overrides)
  parentPort!.on('message', ({ i, task }: { i: number; task: Task }) => {
    parentPort!.postMessage({ i, result: runTask(task) })
  })
}
