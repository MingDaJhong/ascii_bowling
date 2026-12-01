/**
 * 技術球的個人記錄：每個球瓶陣丟過幾球、解掉幾球，還有上次練的是哪一個（回到選單時先選好它）。
 * 記在 localStorage；讀不到、寫不進去（私密瀏覽、被封鎖）的話只記在這一次打開的網頁裡。
 */
const KEY = 'ascii-bowling.spares'

export interface SpareRecord {
  tries: number
  made: number
}

interface Saved {
  last?: string
  sets: Record<string, SpareRecord>
}

let saved: Saved | null = null

function load(): Saved {
  if (saved) return saved
  saved = { sets: {} }
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved>
    if (typeof s.last === 'string') saved.last = s.last
    for (const [id, r] of Object.entries(s.sets ?? {})) {
      if (Number.isInteger(r?.tries) && Number.isInteger(r?.made)) saved.sets[id] = { tries: r.tries, made: r.made }
    }
  } catch {
    // 讀不到就從頭記
  }
  return saved
}

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(load()))
  } catch {
    // 寫不進去就算了，只是下次打開記錄不見
  }
}

export function spareRecord(id: string): SpareRecord {
  return load().sets[id] ?? { tries: 0, made: 0 }
}

/** 記一球：丟了這個球瓶陣、有沒有解掉 */
export function addSpareTry(id: string, made: boolean): void {
  const s = load()
  const r = (s.sets[id] ??= { tries: 0, made: 0 })
  r.tries++
  if (made) r.made++
  save()
}

export function lastSpare(): string | null {
  return load().last ?? null
}

export function setLastSpare(id: string): void {
  const s = load()
  if (s.last === id) return
  s.last = id
  save()
}
