/**
 * 全倒率量測：瓶區的物理跟真實數據比一比，以及每一種球實際打起來有多容易全倒。
 *
 * 用法（在專案根目錄）：
 *     pnpm carry                    第 1～4 部分都跑（第 5～9 部分要另外指名）
 *     pnpm carry pins               只跑第 1 部分（瓶區）
 *     pnpm carry balls              只跑第 2 部分（各球種）
 *     pnpm carry spares             只跑第 3 部分（技術球）
 *     pnpm carry pit                只跑第 4 部分（球坑反彈）
 *     pnpm carry split              只跑第 5 部分（同一排的 split，幾分鐘）
 *     pnpm carry hand               只跑第 6 部分（左右手比較，幾分鐘）
 *     pnpm carry bowlscore          只跑第 7 部分（跟 USBC Bowlscore 比，兩分鐘左右）
 *     pnpm carry backend            只跑第 8 部分（瓶撞到地板、擋板、溝槽的比例，十幾秒）
 *     pnpm carry motion             只跑第 9 部分（球路跟實測比，幾秒）
 *     pnpm carry pins E_PIN=0.6     改 physics.ts 的 DECK 參數試試看（可以好幾個），不用改程式
 *     N=400 pnpm carry pins         每一格多丟幾球（預設 200，越多越準也越慢）
 *     V=7.5 pnpm carry pins         第 1 部分的球速（m/s，預設 6.5）
 *     SEED=50000 pnpm carry pins    第 1、7 部分換一批種子（每個種子加這個數）：改了隨機變數（*_JITTER）等於重抽一次，要換一批再量一次才分得出是不是運氣
 *     HAND=L pnpm carry balls       用左手丟（第 2、3、5、8、9 部分）：球道、瓶區都左右對稱，全倒率應該跟右手差在誤差內
 *
 * 1. 瓶區：球直接擺在瓶前、純滾動、固定球速滾進去，掃過「擊中位置 × 進瓶角度」，
 *    跟 USBC 的實測曲線比對。只看瓶子的物理，跟出手誤差、油都無關。
 * 2. 各球種：照玩家的操作（站位、方向、力道）找出最好的幾組，含出手誤差和油的變化，
 *    看每種球最多能打出幾成全倒、能打出五成以上的組合有多少。
 * 3. 技術球：每個球瓶陣最好的站位＋方向能解掉幾成（spares()）。
 * 4. 球坑反彈：照 USBC 認證置瓶機的反彈測試，打到瓶以後，有多少次球瓶掉進球坑又彈回球瓶區。
 * 5. 同一排的 split（8-10、7-9、4-6、7-10）：球直接擺在瓶前面找哪裡解得掉，再找打得到那裡的站位＋方向，含出手誤差丟很多球。
 * 6. 左右手：同一組站位（左手用鏡像的那組）、同樣的種子，各丟很多球比全倒率。
 * 7. USBC Bowlscore：跟第 1 部分一樣把球擺在瓶前，照 USBC 滾球機的條件（14 mph、純滾動、0°～10°、0～5.5 吋）跟另一份實測比。
 * 8. 瓶撞到哪裡：照玩家的打法打很多格（含補中），數瓶撞到球瓶區地板、擋板、溝槽的比例，跟 USBC 看影片數的比。
 * 9. 球路：每種球、每個力道打進口袋的站位＋方向，到瓶的球速、轉速、進瓶角度、轉折點、哪裡開始純滾動，跟實測比。
 *
 * 亂數用固定的種子，程式沒改的話每次跑出來的數字都一樣，改了物理才看得出差別。
 * 用 worker_threads 平行跑；每一格各自有種子，所以結果跟分給哪個 worker 無關。
 *
 * 這不是測試：數字沒有「過／不過」，是改物理時拿來看有沒有更接近真實。
 */
import { availableParallelism } from 'node:os'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { BALL_TYPES, REV_SPEED, ballType, type Hand } from '../src/core/balls'
import {
  ALL_PINS, Ball, DECK, KNOCK_MIN, OIL_LEN, PinDeck, SIM_DT, Throw, approach, laneOil, play,
  type Approach, type GiveUp, type PinBody,
} from '../src/core/physics'
import { PyRandom, degrees, radians } from '../src/core/py'
import { SPARES, SPARE_LIMITS } from '../src/core/spares'
import { BALL_R, KICK_Z, LANE_HW, LANE_LEN, PIN_RMAX, PIT_Z, SPOTS, WALL_X, boardX } from '../src/core/world'

// ── USBC 的實測（Pin Carry Study, Bowl Expo 2009，"ALL APPROVED PINS" 三張圖，從圖上讀的，誤差約 ±2%）────
// 橫軸是球離 1 號瓶中線多遠（吋，往 3 號瓶那邊），從 0.5 到 5.5 每 0.25 吋一點。
// 同一組曲線也出現在 USBC 2018 Bowling Technology Study 的 chart 17。投影片把這三張圖放在「以前的研究」那一段：
// 1990 年代中期用 Bowl Score、Ebonite Gyro 球做的；球速、轉速、球到瓶前還在不在勾，投影片都沒寫。
// 這裡的量測是固定球速、純滾動（跟遊戲裡的球一樣），所以有些地方本來就不會一模一樣（見 README 的「全倒率量測」）。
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
const HAND: Hand = process.env.HAND === 'L' ? 'left' : 'right' // 第 2、3、5、8、9 部分用哪一隻手（worker 也讀得到環境變數）
const MIRROR = HAND === 'left' ? -1 : 1 // 左手：沒有誤差的出手也要把側旋、轉軸傾斜反過來（跟 BallType.throw() 一樣）

// ── 要平行跑的工作 ───────────────────────────────────────────────
type Task =
  | { kind: 'pins'; offset: number; angle: number; v: number; n: number; seed: number }
  | { kind: 'ball'; key: string; power: number; board: number; aim: number; n: number; seed: number; hand?: Hand }
  | { kind: 'spare'; pins: number[]; key: string; power: number; board: number; aim: number; n: number; seed: number }
  | { kind: 'place'; pins: number[]; target: number; offset: number; angle: number; v: number; n: number; seed: number }
  | { kind: 'backend'; key: string; power: number; board: number; aim: number; n: number; seed: number }

interface Tally {
  strikes: number // 全倒（技術球：解掉）幾次
  ten: number // 只剩 10 號瓶
  pins: number // 總共打倒幾支
  leaves: [string, number][] // 剩下哪些瓶（"5"、"7-10"……）出現幾次；place 是各種事件的次數（見 runTask()）
}

/** leaves 裡某一項的次數 */
const leaf = (t: Tally, k: string): number => t.leaves.find(([name]) => name === k)?.[1] ?? 0

// 瓶從球坑彈回球瓶區（USBC 的定義：被球打到、進了球坑，又彈回球瓶區上面）：整支進了坑的上方以後，
// 瓶身又伸回球瓶區後緣前面這麼多（而且重心在地板以上）。最後一排的瓶離坑邊最近的地方是 1.6 公分，
// 伸回來這麼多才碰得到站著的瓶；只擦過坑邊的不算
const BACK_MIN = 0.02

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

// 第 8 部分：瓶撞到球瓶區的地板、兩側的擋板、平的溝槽，照 USBC 的數法：同一支瓶連續撞同一個地方只算一次，
// 要先撞過另外兩個地方之一才再算。球坑、緩衝墊不算。比 KNOCK_MIN 輕的不算（跟音效一樣）
const SURFACES = ['deck', 'kick', 'gutter'] as const
const surfaceAt = (x: number, z: number, ny: number): number => {
  if (z >= PIT_Z) return -1
  const ax = Math.abs(x)
  if (ny <= 0.7 && ax >= WALL_X - 0.01 && z >= KICK_Z) return 1 // 擋板
  return ax > LANE_HW ? 2 : 0 // 溝槽、球瓶區的地板
}

/** 跟 play() 一樣，只是另外數這一球瓶撞到地板、擋板、溝槽各幾次（加到 hits） */
function playCounting(start: Approach, oil: number, rng: PyRandom, standing: readonly number[], hits: number[]): boolean[] {
  const last = new Map<PinBody, number>()
  PinDeck.probe = (pin, x, z, ny, jn) => {
    if (jn < KNOCK_MIN) return
    const s = surfaceAt(x, z, ny)
    if (s < 0 || last.get(pin) === s) return
    last.set(pin, s)
    hits[s]++
  }
  try {
    return play(start, oil, rng, standing)!.down
  } finally {
    PinDeck.probe = null
  }
}

function runTask(task: Task): Tally {
  const rng = new PyRandom(task.seed)
  const t = tally()
  for (let i = 0; i < task.n; i++) {
    if (task.kind === 'backend') {
      // 一格：第一球（跟遊戲裡一樣含出手誤差）；沒全倒的話補一球：直球直接擺在剩下最前面的那支瓶前面，
      // 從另一邊斜 1.5° 過來（剩在中間的就直直來），打在瓶的中線左右 3 公分以內
      const hits = [0, 0, 0]
      const th = ballType(task.key).throw(task.power, rng, REV_SPEED, HAND)
      const oil = laneOil(rng)
      const down = playCounting(approach(th.ball(boardX(task.board), radians(task.aim)), oil), oil, rng, ALL_PINS, hits)
      const left = down.flatMap((d, k) => (d ? [] : [k]))
      const add = (k: string, v: number): void => void t.map.set(k, (t.map.get(k) ?? 0) + v)
      SURFACES.forEach((name, k) => add(`${name}1`, hits[k]))
      if (left.length === 0) t.strikes++
      else {
        const target = left.reduce((a, b) => (SPOTS[b][1] < SPOTS[a][1] ? b : a))
        const px = SPOTS[target][0]
        const angle = px > 0.01 ? 1.5 : px < -0.01 ? -1.5 : 0
        const offset = (rng.random() - 0.5) * 0.06
        const h2 = [0, 0, 0]
        const down2 = playCounting(aimAt(target, offset, angle, 7.0), OIL_LEN, rng, left, h2)
        SURFACES.forEach((name, k) => add(`${name}2`, h2[k]))
        add('spares', 1)
        if (left.every((p) => down2[p])) add('made', 1)
      }
    } else if (task.kind === 'pins') {
      count(t, play(rollIn(task.offset, task.angle, task.v), OIL_LEN, rng)!.down)
    } else if (task.kind === 'place') {
      // 球直接擺在瓶前面（第 4、5 部分）。記在 map 裡：hit 打到瓶、fell 有瓶整支進了球坑的上方、
      // back 有瓶彈回球瓶區（BACK_MIN）、center 彈回來而且重心也回到球瓶區上面（以前的算法：瓶橫著飛回來、
      // 瓶頭伸回來撞倒站著的瓶會漏掉，7-10 就是這樣解的）、made 擺的瓶全倒、madeBack 全倒而且有瓶彈回來
      const went = new Array<boolean>(10).fill(false)
      let back = false
      let center = false
      let hit = false
      const watch: GiveUp = (_t, _tHit, ps) => {
        ps.forEach((p, k) => {
          if (p.gone) return
          const near = p.nearZ()
          if (near > PIT_Z) went[k] = true
          else if (went[k] && p.cy > 0 && near < PIT_Z - BACK_MIN) {
            back = true
            if (p.cz < PIT_Z) center = true
          }
        })
        if (ps[task.target].moving) hit = true
        return false
      }
      const down = play(aimAt(task.target, task.offset, task.angle, task.v), OIL_LEN, rng, task.pins, watch)!.down
      if (hit) {
        const made = task.pins.every((p) => down[p])
        const add = (k: string): void => void t.map.set(k, (t.map.get(k) ?? 0) + 1)
        add('hit')
        if (went.some((w) => w)) add('fell')
        if (back) add('back')
        if (center) add('center')
        if (made) add('made')
        if (made && back) add('madeBack')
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
      const th = ballType(task.key).throw(task.power, rng, REV_SPEED, task.hand ?? HAND)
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
  const seed0 = Number(process.env.SEED ?? 0)
  const t0 = Date.now()
  const tasks: Task[] = []
  ANGLES.forEach((angle, a) => OFFSETS.forEach((off, o) => {
    tasks.push({ kind: 'pins', offset: off * INCH, angle, v, n, seed: seed0 + 1000 + a * 100 + o })
  }))
  const res = await runAll(tasks)
  const at = (a: number, o: number): Tally => res[a * OFFSETS.length + o]
  const strike = ANGLES.map((_, a) => OFFSETS.map((_, o) => pct(at(a, o).strikes, n)))
  const ten = ANGLES.map((_, a) => OFFSETS.map((_, o) => pct(at(a, o).ten, n)))

  console.log(`\n1. 瓶區：擊中位置 × 進瓶角度 → 全倒率 %（球速 ${v} m/s、純滾動，每格 ${n} 球${seed0 ? `、種子加 ${seed0}` : ''}；括號是 USBC 實測）`)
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

/** 沒有誤差、油長正好 OIL_LEN 時，球到 1 號瓶的位置和進瓶角度（往左為正）；掉溝或停下來回傳 null。m：-1 是左手 */
function meanPath(key: string, power: number, board: number, aim: number, m = MIRROR): [number, number] | null {
  const bt = ballType(key)
  const th = new Throw(bt.speedAt(power), mid(bt.rev) * bt.revScale(power), m * radians(mid(bt.axis)), m * radians(mid(bt.tilt)), mid(bt.loft))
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
    tasks.push({ kind: 'place', pins: st.pins, target: st.target, offset, angle, v, n, seed: 150000 + tasks.length })
    owner.push(si)
  })))
  const res = await runAll(tasks)
  console.log(`\n4. 球坑反彈：USBC 的置瓶機認證，打到瓶 100 次，掉進球坑又彈回球瓶區的不能超過 4 次（球速 ${v} m/s、純滾動）\n`)
  console.log(`   彈回來：整支進了球坑以後，瓶身又伸回球瓶區 ${BACK_MIN * 100} 公分以上（碰得到站著的瓶）；「重心也回來」是以前的算法\n`)
  console.log(`  ${'擺法'.padEnd(16)}  打到瓶   有瓶掉進坑   彈回來   每 100 次   重心也回來`)
  sets.forEach((st, si) => {
    const mine = res.filter((_, i) => owner[i] === si)
    const sum = (k: string): number => mine.reduce((s, r) => s + leaf(r, k), 0)
    const hits = sum('hit')
    const fell = sum('fell')
    const back = sum('back')
    const center = sum('center')
    const per = (k: number): string => ((100 * k) / Math.max(1, hits)).toFixed(1)
    console.log(`  ${st.name.padEnd(16)}  ${pad(hits, 6)}   ${pad(fell, 10)}   ${pad(back, 6)}   ${pad(per(back), 8)}   ${pad(center, 5)}（${per(center)}）`)
  })
  console.log(`\n  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
}

// ── 第 5 部分：同一排的 split ────────────────────────────────────
/**
 * 同一排的 split（8-10、7-9、4-6、7-10）：職業選手解掉 0.7～3.1%，遊戲裡幾乎解不掉（原因見 README 的「技術球」）。
 *   a. 球直接擺在瓶前面（純滾動，跟第 4 部分一樣）：兩支瓶各自打，擊中位置 × 角度掃一遍，看哪裡解得掉、幾次是靠球坑彈回來
 *   b. 含出手誤差：a 裡解掉最多的兩個擊中位置，找沒有誤差時剛好打在那裡的站位＋方向（技術球的範圍，直球、勾球、反手球
 *      各兩組），每組丟 N 球。這是專門找的，玩家要知道打哪裡才打得出來；技術球的提示（第 3 部分）只看站位＋方向的格子
 * ONLY=7-10 只量這幾個、N 改 b 每組幾球（預設 2000）、V 改 a 的球速（預設 7.5 m/s）；HAND=L 用左手丟（b）。
 */
async function split(): Promise<void> {
  const t0 = Date.now()
  const ids = process.env.ONLY?.split(',') ?? ['8-10', '7-9', '4-6', '7-10']
  const sets = ids.map((id) => SPARES.find((st) => st.id === id)!).filter(Boolean)
  const v = Number(process.env.V ?? 7.5)
  const N = Number(process.env.N ?? 2000)
  const power = 0.8
  const reach = BALL_R + PIN_RMAX - 0.003
  const offsets = Array.from({ length: 33 }, (_, i) => -reach + (2 * reach * i) / 32)
  const angles = [-8, -6, -4, -2, 0, 2, 4, 6, 8]
  type Cell = { set: number; target: number; offset: number }
  const cells: Cell[] = []
  const tasks: Task[] = []
  sets.forEach((st, si) => st.pins.forEach((target) => angles.forEach((angle) => offsets.forEach((offset) => {
    const [px] = SPOTS[target]
    const x0 = px + offset - Math.tan(radians(angle)) * 0.45
    if (Math.abs(px + offset) > LANE_HW - 0.003 || Math.abs(x0) > LANE_HW - 0.003) return
    cells.push({ set: si, target, offset })
    tasks.push({ kind: 'place', pins: [...st.pins], target, offset, angle, v, n: 40, seed: 200000 + tasks.length })
  }))))
  const ra = await runAll(tasks)

  // b：解掉最多的擊中位置（角度合起來算），找站位＋方向
  const KEYS = ['STRAIGHT', 'HOOK', 'REVERSE']
  const [lo, hi] = SPARE_LIMITS.boards
  const lim = Math.round(SPARE_LIMITS.aim * 10)
  type Pick = { set: number; target: number; offset: number; key: string; board: number; aim: number }
  const picks: Pick[] = []
  const spots: { target: number; offset: number; made: number }[][] = sets.map((_, si) => {
    const m = new Map<string, { target: number; offset: number; made: number }>()
    cells.forEach((c, i) => {
      if (c.set !== si) return
      const k = `${c.target} ${c.offset}`
      if (!m.has(k)) m.set(k, { target: c.target, offset: c.offset, made: 0 })
      m.get(k)!.made += leaf(ra[i], 'made')
    })
    return [...m.values()].filter((e) => e.made > 0).sort((a, b) => b.made - a.made).slice(0, 2)
  })
  sets.forEach((_, si) => spots[si].forEach(({ target, offset }) => KEYS.forEach((key) => {
    const [px, pz] = SPOTS[target]
    const cands: { board: number; aim: number; err: number }[] = []
    for (let board = lo; board <= hi; board++) {
      for (let a = -lim; a <= lim; a++) {
        const x = pathX(key, power, board, a / 10, [pz])
        if (x === null) continue
        const err = Math.abs(x[0] - (px + offset))
        if (err < 0.01) cands.push({ board, aim: a / 10, err })
      }
    }
    cands.sort((a, b) => a.err - b.err)
    const chosen: typeof cands = []
    for (const c of cands) if (chosen.length < 2 && !chosen.some((q) => Math.abs(q.board - c.board) < 3)) chosen.push(c)
    for (const c of chosen) picks.push({ set: si, target, offset, key, board: c.board, aim: c.aim })
  })))
  const rb = await runAll(picks.map((c, i) => ({ kind: 'spare', pins: [...sets[c.set].pins], key: c.key, power, board: c.board, aim: c.aim, n: N, seed: 260000 + i })))

  console.log(`\n5. 同一排的 split：a. 球直接擺在瓶前面（${v} m/s、純滾動，兩支瓶各自打，擊中位置 × 角度掃一遍）`)
  console.log(`   b. ${HAND === 'left' ? '左手，' : ''}含出手誤差：a 解掉最多的擊中位置，沒有誤差時剛好打在那裡的站位＋方向，每組丟 ${N} 球（力道 ${power}）`)
  console.log(`   擊中位置：球的路線延長到那支瓶那一排時，球心在瓶的中線往右幾公分；彈回來的算法跟第 4 部分一樣\n`)
  sets.forEach((st, si) => {
    const mine = ra.filter((_, i) => cells[i].set === si)
    const sum = (k: string): number => mine.reduce((acc, r) => acc + leaf(r, k), 0)
    const hit = sum('hit')
    const made = sum('made')
    const real = st.real === null ? '' : `，職業選手 ${st.real}%`
    console.log(`  ${st.id}${real}`)
    console.log(`    a. 打到 ${hit} 次，解掉 ${made} 次（${((100 * made) / Math.max(1, hit)).toFixed(2)}%），其中有瓶從球坑彈回來 ${sum('madeBack')} 次`)
    if (spots[si].length === 0) {
      console.log('    b. 直接擺都解不掉，不用找了')
      return
    }
    console.log(`       解掉最多：${spots[si].map((e) => `打 ${e.target + 1} 號瓶 ${(e.offset * 100).toFixed(1)} cm（${e.made} 次）`).join('、')}`)
    const mineB = picks.map((c, i) => ({ c, made: rb[i].strikes })).filter((e) => e.c.set === si)
    const total = mineB.reduce((acc, e) => acc + e.made, 0)
    const top = [...mineB].sort((a, b) => b.made - a.made)[0]
    if (!top) {
      console.log('    b. 站位＋方向打不到那裡')
      return
    }
    console.log(`    b. ${mineB.length} 組共 ${mineB.length * N} 球，解掉 ${total} 次（${((100 * total) / (mineB.length * N)).toFixed(3)}%）；`
      + `最好的一組 ${ballType(top.c.key).name} 站第 ${top.c.board} 片 方向 ${top.c.aim.toFixed(1)}°（打 ${top.c.target + 1} 號瓶）${top.made} 次（${((100 * top.made) / N).toFixed(2)}%）`)
  })
  console.log(`\n  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
}

// ── 第 6 部分：左右手 ────────────────────────────────────────────
/**
 * 左右手：同一組站位＋方向（左手用鏡像的那組：站 40 減那一片、方向相反）、同樣的種子，各丟 N 球比全倒率（力道 0.8）。
 * 球道、瓶區左右對稱，左手只是把側旋、轉軸傾斜、出手的誤差反過來，差別應該在誤差內；
 * 「最好的那組」（第 2 部分）每組只丟 200 球，誤差太大，不能拿來比左右手。
 * 站位＋方向：沒有誤差時打進口袋（離 1 號瓶中線 2.5 吋，球往哪邊走就打另一邊）、進瓶角度最大的那組；
 * 不用是最好的，左右一樣就好。N 改每手幾球（預設 4000；1000 球不夠，兩手相減的誤差有 ±2.2 個百分點）。
 */
async function hand(): Promise<void> {
  const t0 = Date.now()
  const N = Number(process.env.N ?? 4000)
  const CH = 8 // 分成幾段平行跑（每段一個種子，左右手用同樣的種子）
  const power = 0.8
  const POCKET = 2.5 * INCH
  type Pick = { key: string; board: number; aim: number; angle: number }
  const picks: Pick[] = []
  for (const bt of BALL_TYPES) {
    let best: Pick | null = null
    for (let board = 5; board <= 35; board++) {
      for (let a = -30; a <= 30; a++) {
        const r = meanPath(bt.key, power, board, a / 10, 1)
        if (r === null || Math.abs(r[0] - Math.sign(r[1]) * POCKET) > 0.005) continue
        if (best === null || Math.abs(r[1]) > Math.abs(best.angle)) best = { key: bt.key, board, aim: a / 10, angle: r[1] }
      }
    }
    if (best) picks.push(best)
  }
  const tasks: Task[] = []
  for (const c of picks) {
    for (const h of ['right', 'left'] as const) {
      for (let k = 0; k < CH; k++) {
        const board = h === 'right' ? c.board : 40 - c.board
        const aim = h === 'right' ? c.aim : -c.aim
        tasks.push({ kind: 'ball', key: c.key, power, board, aim, n: Math.round(N / CH), seed: 300000 + k, hand: h })
      }
    }
  }
  const res = await runAll(tasks)
  const n = Math.round(N / CH) * CH
  console.log(`\n6. 左右手：同一組站位＋方向（左手用鏡像的那組）、同樣的種子，各丟 ${n} 球（力道 ${power}；站位是沒有誤差時打進口袋、進瓶角度最大的那組）\n`)
  console.log(`  球種        右手的站位、方向       進瓶     右手      左手    左－右`)
  picks.forEach((c, ci) => {
    const rate = (hi: number): number => {
      const base = (ci * 2 + hi) * CH
      return res.slice(base, base + CH).reduce((acc, r) => acc + r.strikes, 0) / n
    }
    const r = rate(0)
    const l = rate(1)
    console.log(`  ${c.key.padEnd(10)}  站第 ${pad(c.board, 2)} 片 方向 ${pad(c.aim.toFixed(1), 4)}°   ${pad(c.angle.toFixed(1), 4)}°   ${pad((100 * r).toFixed(1), 5)}%   ${pad((100 * l).toFixed(1), 5)}%   ${pad(((l - r) * 100 >= 0 ? '+' : '') + ((l - r) * 100).toFixed(1), 5)}`)
  })
  const p = 0.4
  console.log(`\n  ${n} 球的全倒率（四成左右）誤差大約 ±${(100 * Math.sqrt((p * (1 - p)) / n)).toFixed(1)} 個百分點，兩手相減 ±${(100 * Math.sqrt((2 * p * (1 - p)) / n)).toFixed(1)}`)
  console.log(`\n  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
}

// ── 第 7 部分：USBC Bowlscore ────────────────────────────────────
// USBC 研究置瓶機時（String Pinsetter Research Report，2020 年 12 月、2021 年 9 月）用自由落下式置瓶機打的對照組：
// Bowlscore 滾球機照一般玩家的球（出手 17 mph、250 rpm）調成到瓶時 14 mph（6.26 m/s）、550 rpm（= 這個球速的純滾動），
// 進瓶角度 0°～10° 每 1°、擊中位置 0～5.5 吋每 0.25 吋（23 個），六種認證過的球瓶共 12 輪，每個角度 2760 球。
// 這是條件寫得最清楚的一份：球速、轉速都有，也量了 0°、1°（遊戲的直球）和 7° 以上。
// 下面是 2020 年報告的「EXPECTED (FREE-FALL)」：每個角度 230 球裡全倒、9 支、8 支、7 支以下各幾次（12 輪平均）；
// 全倒的比例跟 2021 年報告的表（例如 0° 1001／2760 = 36.3%）一樣。
const BOWLSCORE_V = 14 * 0.44704
const BOWLSCORE_OFFSETS = Array.from({ length: 23 }, (_, i) => i * 0.25)
const BOWLSCORE: number[][] = [
  [83.4, 70.0, 54.3, 22.3], // 0°
  [90.0, 68.8, 47.5, 23.7],
  [95.3, 70.4, 44.6, 19.7],
  [111.4, 57.3, 39.8, 21.4],
  [122.5, 53.7, 31.8, 22.1],
  [131.6, 44.8, 26.3, 27.3],
  [135.2, 47.7, 21.8, 25.3],
  [138.4, 39.9, 16.9, 34.8],
  [135.2, 41.0, 18.2, 35.7],
  [117.4, 55.6, 19.6, 37.4],
  [90.5, 80.0, 32.7, 26.8], // 10°
]

// 2021 年報告的圖 1～4（自由落下式，六種球瓶合起來的粗線）：0°～10° 合起來，每個擊中位置的全倒、9 支、8 支、7 支以下（%）。
// 從圖上讀的，誤差約 ±2%；四個加起來每個位置都是 100 左右，全倒的平均 49.6（報告的表是 49.4）。
// 同一張圖上六種球瓶各自的線，報告寫「每個位置大約差 10%」，從圖上讀有的位置到 20（例如 1.5 吋 56～78）：認證過的球瓶之間就差這麼多，
// 所以這裡跟 USBC 差個幾個百分點，分不出是物理不對還是剛好像比較難打倒的那幾種球瓶。
const BOWLSCORE_BY_OFFSET: number[][] = [
  [3, 4, 10, 25, 39, 55, 68, 76, 77.5, 85, 91, 93.5, 92, 80, 60, 45, 46, 47, 45, 39, 28, 19, 12],
  [13, 16, 23, 27, 29.5, 27, 23.5, 22, 21.5, 15, 9, 6.5, 7, 16, 25, 35, 41, 43.5, 41, 35, 35, 34, 26],
  [31.5, 29.5, 30.5, 28.5, 23, 15, 7, 2, 0.5, 0, 0, 0, 1, 3, 9.5, 15, 10.5, 8.5, 12, 17, 23, 25.5, 27],
  [52.5, 51, 37, 21, 9, 3.5, 1, 0.3, 0, 0, 0, 0, 0.5, 1.5, 4.5, 3.5, 2, 1, 3, 9, 14, 22, 35],
]

/**
 * 照 Bowlscore 的條件：每個角度 23 個擊中位置、每個位置 N 球（預設 120，每個角度 2760 球，跟 USBC 一樣多），
 * 球直接擺在瓶前、純滾動。比全倒、9 支、8 支、7 支以下的比例（%）。
 */
async function bowlscore(): Promise<void> {
  const n = Number(process.env.N ?? 120)
  const seed0 = Number(process.env.SEED ?? 0)
  const t0 = Date.now()
  const tasks: Task[] = []
  BOWLSCORE.forEach((_, angle) => BOWLSCORE_OFFSETS.forEach((off, o) => {
    tasks.push({ kind: 'pins', offset: off * INCH, angle, v: BOWLSCORE_V, n, seed: seed0 + 700000 + angle * 100 + o })
  }))
  const res = await runAll(tasks)
  const shots = n * BOWLSCORE_OFFSETS.length
  console.log(`\n7. USBC Bowlscore：到瓶時 14 mph（${BOWLSCORE_V.toFixed(2)} m/s）、純滾動，擊中位置 0～5.5 吋、每個角度 ${shots} 球（括號是 USBC 自由落下式置瓶機的對照組）\n`)
  console.log('  角度     全倒           9 支          8 支          7 支以下')
  const err: number[] = []
  const errAll: number[] = []
  BOWLSCORE.forEach((ref, angle) => {
    const cat = [0, 0, 0, 0]
    for (let o = 0; o < BOWLSCORE_OFFSETS.length; o++) {
      const t = res[angle * BOWLSCORE_OFFSETS.length + o]
      cat[0] += t.strikes
      for (const [k, c] of t.leaves) cat[Math.min(3, k.split('-').length)] += c
    }
    const mine = cat.map((c) => (100 * c) / shots)
    const usbc = ref.map((c) => (100 * c) / 230)
    err.push(mine[0] - usbc[0])
    mine.forEach((m, k) => errAll.push(m - usbc[k]))
    const cells = mine.map((m, k) => `${pad(m.toFixed(1), 5)} (${pad(usbc[k].toFixed(1), 4)})`)
    console.log(`  ${pad(`${angle}°`, 3)}   ${cells.join('  ')}`)
  })
  const r = (a: number[]): string => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length).toFixed(1)
  console.log(`\n  全倒率跟 USBC 差多少（RMS，11 個角度）：${r(err)}；0°～6°：${r(err.slice(0, 7))}；四種結果合起來：${r(errAll)}`)
  console.log(`  平均全倒率：${(err.reduce((s, v) => s + v, 0) / err.length >= 0 ? '高' : '低')} ${Math.abs(err.reduce((s, v) => s + v, 0) / err.length).toFixed(1)} 個百分點`)

  // 每個擊中位置（0°～10° 合起來），跟報告的圖比
  const nOff = n * BOWLSCORE.length
  console.log('\n  每個擊中位置（0°～10° 合起來，括號是報告的圖讀出來的）：')
  console.log('  擊中位置     全倒           9 支          8 支          7 支以下     最常剩下的')
  const errOff: number[][] = [[], [], [], []]
  BOWLSCORE_OFFSETS.forEach((off, o) => {
    const cat = [0, 0, 0, 0]
    const leaves = new Map<string, number>()
    BOWLSCORE.forEach((_, angle) => {
      const t = res[angle * BOWLSCORE_OFFSETS.length + o]
      cat[0] += t.strikes
      for (const [k, c] of t.leaves) {
        cat[Math.min(3, k.split('-').length)] += c
        leaves.set(k, (leaves.get(k) ?? 0) + c)
      }
    })
    const mine = cat.map((c) => (100 * c) / nOff)
    mine.forEach((m, k) => errOff[k].push(m - BOWLSCORE_BY_OFFSET[k][o]))
    const cells = mine.map((m, k) => `${pad(m.toFixed(0), 3)} (${pad(BOWLSCORE_BY_OFFSET[k][o].toFixed(0), 3)})   `)
    console.log(`  ${off.toFixed(2)}" ${pad((off * 2.54).toFixed(1), 4)}cm  ${cells.join('  ')}  ${topLeaves([...leaves], 3)}`)
  })
  console.log(`\n  每個擊中位置跟報告的圖差多少（RMS）：全倒 ${r(errOff[0])}、9 支 ${r(errOff[1])}、8 支 ${r(errOff[2])}、7 支以下 ${r(errOff[3])}`)
  console.log(`\n  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
}

// ── 第 8 部分：瓶撞到哪裡 ────────────────────────────────────────
// USBC 的 Backend/Carry Study（Pin Carry Study, Bowl Expo 2009 的投影片）：三位球員（轉速型、平均型、球速型）在
// 一般的油（house）和比賽用的油（sport）各打一局（含補中），看影片數瓶撞到球瓶區地板、擋板、平的溝槽各幾次。
// 同一支瓶連續撞同一個地方只算一次，要先撞過別的地方才再算。六局合計：
const BACKEND_USBC = [362, 310, 143] // 地板、擋板、溝槽（44.4%、38.0%、17.5%；每局 122～152 次，平均 136）
const BACKEND_GAMES = 6

/**
 * 每種球拿第 6 部分那樣的站位＋方向（沒有誤差時打進口袋、進瓶角度最大，力道 0.8），含出手誤差丟 N 格（預設 400）：
 * 第一球，沒全倒就補一球（見 runTask()）。比地板、擋板、溝槽的比例；每局的次數照每格的次數乘 10 估（沒算第 10 格多的球）。
 */
async function backend(): Promise<void> {
  const t0 = Date.now()
  const N = Number(process.env.N ?? 400)
  const CH = 8
  const power = 0.8
  const POCKET = 2.5 * INCH
  type Pick = { key: string; board: number; aim: number; angle: number }
  const picks: Pick[] = []
  for (const bt of BALL_TYPES) {
    let best: Pick | null = null
    for (let board = 5; board <= 35; board++) {
      for (let a = -30; a <= 30; a++) {
        const r = meanPath(bt.key, power, board, a / 10, MIRROR)
        if (r === null || Math.abs(r[0] - Math.sign(r[1]) * POCKET) > 0.005) continue
        if (best === null || Math.abs(r[1]) > Math.abs(best.angle)) best = { key: bt.key, board, aim: a / 10, angle: r[1] }
      }
    }
    if (best) picks.push(best)
  }
  const tasks: Task[] = []
  picks.forEach((c, ci) => {
    for (let k = 0; k < CH; k++) {
      tasks.push({ kind: 'backend', key: c.key, power, board: c.board, aim: c.aim, n: Math.round(N / CH), seed: 400000 + ci * 100 + k })
    }
  })
  const res = await runAll(tasks)
  const n = Math.round(N / CH) * CH
  const sum = (rs: Tally[], k: string): number => rs.reduce((acc, r) => acc + leaf(r, k), 0)
  const share = (h: number[]): string => {
    const tot = h.reduce((a, b) => a + b, 0)
    return h.map((v) => `${pad(((100 * v) / Math.max(1, tot)).toFixed(1), 5)}%`).join('  ')
  }
  console.log(`\n8. 瓶撞到哪裡：每種球 ${n} 格（第一球含出手誤差，沒全倒就補一球），數瓶撞到球瓶區地板、擋板、溝槽幾次（USBC 2009）\n`)
  console.log(`  球種        全倒   補中     每格  每局（估）   地板     擋板     溝槽    第一球的比例             補中那一球的比例`)
  const all = [0, 0, 0, 0, 0, 0]
  let frames = 0
  picks.forEach((c, ci) => {
    const rs = res.slice(ci * CH, ci * CH + CH)
    const h1 = SURFACES.map((name) => sum(rs, `${name}1`))
    const h2 = SURFACES.map((name) => sum(rs, `${name}2`))
    const h = h1.map((v, k) => v + h2[k])
    h1.forEach((v, k) => (all[k] += v))
    h2.forEach((v, k) => (all[3 + k] += v))
    frames += n
    const strikes = rs.reduce((acc, r) => acc + r.strikes, 0)
    const spares = sum(rs, 'spares')
    const per = h.reduce((a, b) => a + b, 0) / n
    console.log(`  ${c.key.padEnd(10)}  ${pad(pct(strikes, n), 3)}%  ${pad(pct(sum(rs, 'made'), Math.max(1, spares)), 3)}%   ${pad(per.toFixed(1), 5)}   ${pad((per * 10).toFixed(0), 6)}     ${share(h)}   ${share(h1)}   ${share(h2)}`)
  })
  const h = [all[0] + all[3], all[1] + all[4], all[2] + all[5]]
  const per = h.reduce((a, b) => a + b, 0) / frames
  console.log(`  合起來                     ${pad(per.toFixed(1), 5)}   ${pad((per * 10).toFixed(0), 6)}     ${share(h)}   ${share(all.slice(0, 3))}   ${share(all.slice(3))}`)
  const usbc = BACKEND_USBC.reduce((a, b) => a + b, 0) / BACKEND_GAMES
  console.log(`  USBC（六局）                        ${pad(usbc.toFixed(0), 6)}     ${share(BACKEND_USBC)}`)
  console.log(`\n  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
}

// ── 第 9 部分：球路 ──────────────────────────────────────────────
// 球在球道上的那一段（從 Python 版一對一移植的）跟實測比。能找到、條件寫清楚的數字：
// - USBC Bowlscore（String Pinsetter Research Report 2020）：一般玩家出手大約 17 mph、250 rpm，到瓶時 14 mph、
//   轉速因為摩擦變成 550 rpm 左右（= 純滾動）
// - Specto（職業比賽用的球路追蹤系統）：球從出手到瓶會少 3～4 mph；職業選手出手 17.5～21 mph；
//   進瓶角度量 52～55 呎那一段的方向，打到瓶的位置量 59.5 呎，全倒最多的是第 16.5～17.5 片板
// - USBC（同一份報告）：平均 180～200 分的聯盟球員進瓶角度 3～4°，頂尖職業 5～7°，最多量過 10°
// - USBC Ball Motion Study（ASQ 的論文）：「一般的進階球員」17 mph、275 rpm、側旋 55°、轉軸傾斜 13°
const FT = 0.3048
const MPH = 0.44704
const RPM = 30 / Math.PI // rad/s → rpm

interface Path {
  x: number // 到 1 號瓶（Z_AIM）時的位置
  angle: number // 那時的方向（往左為正，跟 meanPath() 一樣）
  v0: number // 出手的球速、轉速
  rev0: number
  v: number // 到瓶時的球速、轉速
  rev: number
  entry: number // Specto 的進瓶角度：52～55 呎那一段的方向（往左為正）
  board: number // 59.5 呎時在第幾片板（照慣用手數）
  bp: [number, number] | null // 轉折點：往外走變成往內走的地方（第幾片板、幾呎）；一直往內走的是 null
  roll: number | null // 開始純滾動的地方（呎）；到瓶還在打滑的是 null
}

const toBoard = (x: number, m: number): number => (LANE_HW - m * x) / (2 * LANE_HW / 39) + 0.5

/** 沒有誤差、油長正好 OIL_LEN 時的球路（跟 meanPath() 一樣的出手），記下跟實測比的數字。 */
function trace(key: string, power: number, board: number, aim: number, m = MIRROR): Path | null {
  const bt = ballType(key)
  const th = new Throw(bt.speedAt(power), mid(bt.rev) * bt.revScale(power), m * radians(mid(bt.axis)), m * radians(mid(bt.tilt)), mid(bt.loft))
  const ball = th.ball(boardX(board), radians(aim))
  const v0 = Math.hypot(ball.vx, ball.vz)
  const rev0 = Math.hypot(ball.wx, ball.wy, ball.wz)
  let prev = ball.vx
  let bp: [number, number] | null = null
  let roll: number | null = null
  let p52: [number, number] | null = null
  let p55: [number, number] | null = null
  let x595: number | null = null
  while (ball.z < Z_AIM) {
    ball.step(SIM_DT, OIL_LEN, false)
    if (ball.gutter || ball.vz < 1) return null
    if (bp === null && prev !== 0 && Math.sign(ball.vx) !== Math.sign(prev)) bp = [toBoard(ball.x, m), ball.z / FT]
    prev = ball.vx
    const slip = Math.hypot(ball.vx + BALL_R * ball.wz, ball.vz - BALL_R * ball.wx)
    if (slip > 0.02) roll = null
    else if (roll === null) roll = ball.z / FT
    if (p52 === null && ball.z >= 52 * FT) p52 = [ball.z, ball.x]
    if (p55 === null && ball.z >= 55 * FT) p55 = [ball.z, ball.x]
    if (x595 === null && ball.z >= 59.5 * FT) x595 = ball.x
  }
  if (p52 === null || p55 === null || x595 === null) return null
  return {
    x: ball.x, angle: -degrees(Math.atan2(ball.vx, ball.vz)), v0, rev0,
    v: Math.hypot(ball.vx, ball.vz), rev: Math.hypot(ball.wx, ball.wy, ball.wz),
    entry: -degrees(Math.atan2(p55[1] - p52[1], p55[0] - p52[0])), board: toBoard(x595, m), bp, roll,
  }
}

/**
 * 每種球、每個力道：找出沒有誤差時打進口袋（離 1 號瓶中線 2.5 吋、±0.2 吋）的所有站位＋方向，
 * 寫進瓶角度的範圍，和進瓶角度最大的那組的球路。幾秒就跑完（不用 worker）。
 */
function motion(): void {
  const t0 = Date.now()
  const POWERS = [0.5, 0.6, 0.8, 1.0]
  const POCKET = 2.5 * INCH
  console.log(`\n9. 球路：沒有誤差、油長 ${OIL_LEN} 公尺（${(OIL_LEN / FT).toFixed(1)} 呎）時，打進口袋的站位＋方向（${HAND === 'left' ? '左' : '右'}手）\n`)
  console.log('                  出手            到瓶（進瓶角度最大的那組）                                   打進口袋的組合')
  console.log('  球種       力道  mph   rpm      mph  少了   rpm   進瓶   52～55 呎  59.5 呎  轉折點          純滾動     幾組  進瓶角度')
  for (const bt of BALL_TYPES) {
    for (const power of POWERS) {
      const hits: { board: number; aim: number; p: Path }[] = []
      for (let board = 5; board <= 35; board++) {
        for (let a = -30; a <= 30; a++) {
          const p = trace(bt.key, power, board, a / 10)
          if (p === null || Math.abs(p.x - Math.sign(p.angle) * POCKET) > 0.005) continue
          hits.push({ board, aim: a / 10, p })
        }
      }
      const head = `  ${bt.key.padEnd(10)} ${power.toFixed(1)}`
      if (hits.length === 0) {
        console.log(`${head}  （打不進口袋）`)
        continue
      }
      const best = hits.reduce((a, b) => (Math.abs(b.p.angle) > Math.abs(a.p.angle) ? b : a)).p
      const angles = hits.map((h) => Math.abs(h.p.angle))
      const bp = best.bp ? `第 ${pad(best.bp[0].toFixed(1), 4)} 片 ${pad(best.bp[1].toFixed(0), 2)} 呎` : '（一直往內）   '
      const roll = best.roll === null ? '到瓶還在滑' : `${pad(best.roll.toFixed(0), 2)} 呎      `
      console.log(`${head}  ${pad((best.v0 / MPH).toFixed(1), 4)}  ${pad((best.rev0 * RPM).toFixed(0), 4)}     `
        + `${pad((best.v / MPH).toFixed(1), 4)}  ${pad(((best.v0 - best.v) / MPH).toFixed(1), 3)}  ${pad((best.rev * RPM).toFixed(0), 4)}  `
        + `${pad(Math.abs(best.angle).toFixed(1), 4)}°  ${pad(Math.abs(best.entry).toFixed(1), 6)}°   第 ${pad(best.board.toFixed(1), 4)} 片  ${bp}  ${roll}  `
        + `${pad(hits.length, 3)}  ${Math.min(...angles).toFixed(1)}～${Math.max(...angles).toFixed(1)}°`)
    }
  }
  console.log('\n  實測：出手 17 mph、250 rpm 的一般玩家到瓶 14 mph（少 3 mph）、純滾動 550 rpm（USBC Bowlscore）；球會少 3～4 mph（Specto）')
  console.log('        進瓶角度：聯盟球員（平均 180～200）3～4°、頂尖職業 5～7°、最多 10°（USBC）；全倒最多打在第 16.5～17.5 片（Specto）')
  console.log(`\n  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
}

// ── 進入點 ───────────────────────────────────────────────────────
if (isMainThread) {
  const args = process.argv.slice(2)
  const part = ['pins', 'balls', 'spares', 'pit', 'split', 'hand', 'bowlscore', 'backend', 'motion'].includes(args[0]) ? args.shift() : undefined
  for (const kv of args) {
    const m = /^([A-Z_]+)=(-?[0-9.]+(?:e-?[0-9]+)?)$/.exec(kv)
    if (!m || !(m[1] in DECK)) {
      console.error(`用法：pnpm carry [pins|balls|spares|pit|split|hand|bowlscore|backend|motion] [參數=值 ...]\n可以改的參數：${Object.keys(DECK).join(' ')}`)
      process.exit(1)
    }
    overrides[m[1]] = Number(m[2])
  }
  if (args.length) console.log(`改了參數：${args.join(' ')}`)
  if (part === undefined || part === 'pins') await pins()
  if (part === undefined || part === 'balls') await balls()
  if (part === undefined || part === 'spares') await spares()
  if (part === undefined || part === 'pit') await pit()
  if (part === 'split') await split()
  if (part === 'hand') await hand()
  if (part === 'bowlscore') await bowlscore()
  if (part === 'backend') await backend()
  if (part === 'motion') motion()
} else {
  overrides = workerData as Overrides
  applyOverrides(overrides)
  parentPort!.on('message', ({ i, task }: { i: number; task: Task }) => {
    parentPort!.postMessage({ i, result: runTask(task) })
  })
}
