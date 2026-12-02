/**
 * 個人記錄，記在 localStorage；讀不到、寫不進去（私密瀏覽、被封鎖）的話只記在這一次打開的網頁裡。
 *   技術球    每個球瓶陣丟過幾球、解掉幾球，還有上次練的是哪一個（回到選單時先選好它）
 *   一般比賽  打完幾局、最高分、總分（算平均）、全倒和補中的次數（算全倒率、補中率）；只記打完 10 格的局
 * 測試在 Node 跑，沒有 localStorage，就是「只記在這一次」的情況。
 */
import type { MatchStats } from '../core/match'

/**
 * 一個 localStorage 項目，讀到的內容由 parse 檢查過再放進預設值。
 * 每次用到都重新讀（只在進選單、打開選單、記一筆的時候，不是每一格）：同時開兩個分頁的話，
 * 只讀一次會拿著舊的記錄去存，把另一個分頁記的蓋掉。讀不到 localStorage 就一直用記憶體裡的那一份。
 */
function stored<T>(key: string, empty: () => T, parse: (raw: Record<string, unknown>, into: T) => void): { get(): T; save(): void } {
  let value: T | null = null
  const get = (): T => {
    try {
      const text = localStorage.getItem(key)
      const fresh = empty()
      const raw = JSON.parse(text ?? '{}') as unknown
      if (raw && typeof raw === 'object') parse(raw as Record<string, unknown>, fresh)
      value = fresh
    } catch {
      // 讀不到就用記憶體裡的（第一次就從頭記）
      value ??= empty()
    }
    return value
  }
  const save = (): void => {
    try {
      localStorage.setItem(key, JSON.stringify(value ?? get())) // 存剛剛 get() 拿去改的那一份，不能重讀
    } catch {
      // 寫不進去就算了，只是下次打開記錄不見
    }
  }
  return { get, save }
}

const count = (x: unknown): number | null => (Number.isInteger(x) && (x as number) >= 0 ? (x as number) : null)

// ── 技術球 ──

export interface SpareRecord {
  tries: number
  made: number
}

interface SpareSaved {
  last?: string
  sets: Record<string, SpareRecord>
}

const spares = stored<SpareSaved>('ascii-bowling.spares', () => ({ sets: {} }), (s, into) => {
  if (typeof s.last === 'string') into.last = s.last
  const sets = s.sets && typeof s.sets === 'object' ? (s.sets as Record<string, Partial<SpareRecord> | null>) : {}
  for (const [id, r] of Object.entries(sets)) {
    const tries = count(r?.tries)
    const made = count(r?.made)
    if (tries !== null && made !== null) into.sets[id] = { tries, made }
  }
})

export function spareRecord(id: string): SpareRecord {
  return spares.get().sets[id] ?? { tries: 0, made: 0 }
}

/** 記一球：丟了這個球瓶陣、有沒有解掉 */
export function addSpareTry(id: string, made: boolean): void {
  const r = (spares.get().sets[id] ??= { tries: 0, made: 0 })
  r.tries++
  if (made) r.made++
  spares.save()
}

export function lastSpare(): string | null {
  return spares.get().last ?? null
}

export function setLastSpare(id: string): void {
  const s = spares.get()
  if (s.last === id) return
  s.last = id
  spares.save()
}

// ── 一般比賽 ──

export interface MatchRecord {
  games: number // 打完幾局
  best: number // 最高分（正式的分數，不含技術球）
  total: number // 每一局的分數加起來（平均 = total / games）
  strikes: number
  strikeChances: number
  spares: number
  spareChances: number
}

const MATCH_FIELDS = ['games', 'best', 'total', 'strikes', 'strikeChances', 'spares', 'spareChances'] as const

const emptyMatch = (): MatchRecord => ({ games: 0, best: 0, total: 0, strikes: 0, strikeChances: 0, spares: 0, spareChances: 0 })

const matches = stored<MatchRecord>('ascii-bowling.match', emptyMatch, (s, into) => {
  const vals = MATCH_FIELDS.map((k) => count(s[k]))
  if (vals.every((v) => v !== null)) MATCH_FIELDS.forEach((k, i) => (into[k] = vals[i]!))
})

export function matchRecord(): MatchRecord {
  return matches.get()
}

/** 記一局（打完 10 格才記）。回傳是不是破了最高分（第一局不算破紀錄） */
export function addMatchGame(s: MatchStats): { best: boolean } {
  const r = matches.get()
  const best = r.games > 0 && s.score > r.best
  r.games++
  r.best = Math.max(r.best, s.score)
  r.total += s.score
  r.strikes += s.strikes
  r.strikeChances += s.strikeChances
  r.spares += s.spares
  r.spareChances += s.spareChances
  matches.save()
  return { best }
}

/** 個人記錄的一行字（主選單、遊戲的選單都用）；還沒打完過一局是 null */
export function matchSummary(r: MatchRecord): string | null {
  if (r.games === 0) return null
  // 平均照保齡球的習慣無條件捨去（球館的平均分數都是這樣算）
  const pct = (a: number, b: number): string => (b > 0 ? `${Math.round((100 * a) / b)}%` : '-')
  return `${r.games} 局　最高 ${r.best}　平均 ${Math.floor(r.total / r.games)}　全倒率 ${pct(r.strikes, r.strikeChances)}　補中率 ${pct(r.spares, r.spareChances)}`
}
