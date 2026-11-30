/**
 * 跟 Python 行為一致的小工具。
 *
 * 移植時最容易出錯的是 Python 和 JS 在這幾個地方算法不同：
 *   round(x)   Python 剛好一半時取偶數（round(2.5) = 2），JS 的 Math.round 一律往上（3）→ pyRound
 *   a % b      Python 的結果跟 b 同號（-1 % 3 = 2），JS 跟 a 同號（-1）→ pyMod
 *   int(x)     Python 往 0 截斷，跟 Math.floor 在負數時不同 → 一律用 Math.trunc
 *   random     Python 用 Mersenne Twister；PyRandom 照 CPython 的演算法重寫，
 *              同一個種子在兩邊會得到同一串亂數（SEED 除錯時兩個版本的結果才對得起來）
 */

/** Python 的 round(x)（不帶小數位數）：剛好一半時取偶數。 */
export function pyRound(x: number): number {
  return Math.abs(x % 1) === 0.5 ? 2 * Math.round(x / 2) : Math.round(x)
}

/** Python 的 round(x, 2)。 */
export function round2(x: number): number {
  return Math.round(x * 100) / 100
}

/** Python 的 a % b（浮點數）：結果跟 b 同號。 */
export function pyMod(a: number, b: number): number {
  const m = a % b
  return m !== 0 && m < 0 !== b < 0 ? m + b : m
}

/** Python 的 math.copysign。 */
export function copysign(a: number, b: number): number {
  return b < 0 || Object.is(b, -0) ? -Math.abs(a) : Math.abs(a)
}

/**
 * Python 3.12 之後的 sum()：浮點數用 Neumaier 補償加總，結果比一個一個加更準，
 * 跟 JS 直接相加可能差在最後一位。要跟 Python 算出一樣的結果就用這個。
 */
export function pySum(values: ArrayLike<number>, n = values.length): number {
  let f = 0.0
  let c = 0.0
  for (let i = 0; i < n; i++) {
    const x = values[i]
    const t = f + x
    if (Math.abs(f) >= Math.abs(x)) c += f - t + x
    else c += x - t + f
    f = t
  }
  if (c && Number.isFinite(c)) f += c
  return f
}

/** 跟 Python 的 f"{x:{width}.{digits}f}" 一樣的格式。 */
export function fmtFixed(x: number, digits: number, width: number): string {
  return x.toFixed(digits).padStart(width)
}

export const radians = (deg: number): number => deg * (Math.PI / 180)
export const degrees = (rad: number): number => rad * (180 / Math.PI)

const N = 624
const M = 397
const TWOPI = 2 * Math.PI

/** Python 的 random.Random（CPython 的 Mersenne Twister，以及 uniform、gauss、choices 的演算法）。 */
export class PyRandom {
  private mt = new Uint32Array(N)
  private index = N + 1
  private gaussNext: number | null = null

  /** seed 不給（或 null）就用瀏覽器的密碼學亂數，跟 Python 的 Random(None) 一樣每次都不同。 */
  constructor(seed?: number | bigint | null) {
    this.seed(seed)
  }

  seed(a?: number | bigint | null): void {
    let key: number[]
    if (a === undefined || a === null) {
      const buf = new Uint32Array(N)
      crypto.getRandomValues(buf)
      key = Array.from(buf)
    } else {
      let n = BigInt(a)
      if (n < 0n) n = -n
      key = []
      while (n > 0n) {
        key.push(Number(n & 0xffffffffn))
        n >>= 32n
      }
      if (key.length === 0) key.push(0)
    }
    this.initByArray(key)
    this.gaussNext = null
  }

  private initGenrand(s: number): void {
    const mt = this.mt
    mt[0] = s >>> 0
    for (let i = 1; i < N; i++) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30)
      mt[i] = (Math.imul(1812433253, prev) + i) >>> 0
    }
    this.index = N
  }

  private initByArray(key: number[]): void {
    const mt = this.mt
    this.initGenrand(19650218)
    let i = 1
    let j = 0
    const len = key.length
    for (let k = Math.max(N, len); k > 0; k--) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30)
      mt[i] = ((mt[i] ^ Math.imul(prev, 1664525)) + key[j] + j) >>> 0
      i++
      j++
      if (i >= N) {
        mt[0] = mt[N - 1]
        i = 1
      }
      if (j >= len) j = 0
    }
    for (let k = N - 1; k > 0; k--) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30)
      mt[i] = ((mt[i] ^ Math.imul(prev, 1566083941)) - i) >>> 0
      i++
      if (i >= N) {
        mt[0] = mt[N - 1]
        i = 1
      }
    }
    mt[0] = 0x80000000
  }

  private next32(): number {
    const mt = this.mt
    if (this.index >= N) {
      let kk = 0
      let y: number
      for (; kk < N - M; kk++) {
        y = (mt[kk] & 0x80000000) | (mt[kk + 1] & 0x7fffffff)
        mt[kk] = mt[kk + M] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0)
      }
      for (; kk < N - 1; kk++) {
        y = (mt[kk] & 0x80000000) | (mt[kk + 1] & 0x7fffffff)
        mt[kk] = mt[kk + (M - N)] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0)
      }
      y = (mt[N - 1] & 0x80000000) | (mt[0] & 0x7fffffff)
      mt[N - 1] = mt[M - 1] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0)
      this.index = 0
    }
    let y = mt[this.index++]
    y ^= y >>> 11
    y ^= (y << 7) & 0x9d2c5680
    y ^= (y << 15) & 0xefc60000
    y ^= y >>> 18
    return y >>> 0
  }

  /** [0, 1) 之間的亂數（53 位元精度，跟 CPython 的 random() 一樣）。 */
  random(): number {
    const a = this.next32() >>> 5
    const b = this.next32() >>> 6
    return (a * 67108864 + b) * (1 / 9007199254740992)
  }

  uniform(a: number, b: number): number {
    return a + (b - a) * this.random()
  }

  gauss(mu = 0, sigma = 1): number {
    let z = this.gaussNext
    this.gaussNext = null
    if (z === null) {
      const x2pi = this.random() * TWOPI
      const g2rad = Math.sqrt(-2 * Math.log(1 - this.random()))
      z = Math.cos(x2pi) * g2rad
      this.gaussNext = Math.sin(x2pi) * g2rad
    }
    return mu + z * sigma
  }

  /** Python 的 rng.choices(population, weights)[0]：照權重挑一個。 */
  choice<T>(population: readonly T[], weights: readonly number[]): T {
    const cum: number[] = []
    let acc = 0
    for (const w of weights) cum.push((acc += w))
    const x = this.random() * (cum[cum.length - 1] + 0)
    let lo = 0
    let hi = population.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (x < cum[mid]) hi = mid
      else lo = mid + 1
    }
    return population[lo]
  }
}

/** 遊戲裡用到的亂數介面（測試時可以換成別的實作）。 */
export type Rng = Pick<PyRandom, 'random' | 'uniform' | 'gauss' | 'choice'>
