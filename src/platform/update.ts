/**
 * 新版本：一部署就用到最新的（照搬 ../ascii_ping 的 platform/update.ts，多了「玩到一半不重新載入」）。
 *
 * 為什麼要自己檢查：GitHub Pages 的 index.html 快取 10 分鐘（Cache-Control: max-age=600）；加到主畫面的網頁 App
 * 切到背景再回來是整頁留在記憶體裡（不會重新載入），刪掉重裝、重開也可能拿到快取的舊 index.html。結果部署了新版本，
 * 手機上一直是舊的（新加的按鈕沒出現），加到主畫面的網頁 App 又沒有瀏覽器的重新整理鈕。
 *
 * 怎麼判斷：Vite 打包出來的程式檔名照內容加雜湊（assets/index-XXXX.js），新版本的檔名一定不一樣。
 * 打開的時候、從背景切回來的時候（最多 RECHECK_MS 一次），不用快取地去拿一次最新的 index.html，
 * 裡面寫的程式檔名跟現在跑的不一樣就重新載入。開發的時候（pnpm dev，程式是 /src/main.ts）不檢查。
 *
 * - 重新載入之前先不用快取地重拿一次這一頁（把快取裡的舊 index.html 換掉），不然重新載入又拿到舊的；
 *   萬一還是舊的，同一個新版本只試一次（記在 sessionStorage），不會一直重新載入
 * - 玩到一半（遊戲畫面，main.ts 的 canReload）不重新載入，不然打到一半的一局就沒了：記下來，回到選單這些畫面時才重新載入
 * - 主選單的「重新整理」（reloadFresh()）不管有沒有新版本，都是不用快取地重拿這一頁再重新載入
 */

/** index.html 裡的程式檔名 */
const BUNDLE = /assets\/index-[\w-]+\.js/
/** 從背景切回來最多多久檢查一次（毫秒）：一直切來切去不用每次都問 */
const RECHECK_MS = 60_000
/** 為了哪一個新版本重新載入過（sessionStorage） */
const TRIED_KEY = 'ascii-bowling.reloaded-for'

/** HTML 裡寫的程式檔名（assets/index-XXXX.js；沒有是 null） */
export function bundleOf(html: string): string | null {
  return BUNDLE.exec(html)?.[0] ?? null
}

/** 版本的名字（程式檔名裡的雜湊，給人看的） */
export function buildName(bundle: string): string {
  return bundle.replace(/^assets\/index-/, '').replace(/\.js$/, '')
}

export type UpdateStep = 'none' | 'wait' | 'reload'

/**
 * 檢查完要做什麼：cur 是現在跑的、latest 是伺服器上最新的（拿不到是 null）、tried 是上次為了哪一版重新載入過。
 *   none    沒有新版本、拿不到，或同一個新版本已經重新載入過一次還是舊的（快取拿不掉，不要一直重新載入）
 *   wait    有新版本，但現在不能重新載入（玩到一半）：回到選單再說
 *   reload  有新版本，重新載入
 */
export function updateStep(cur: string | null, latest: string | null, tried: string | null, canReload: boolean): UpdateStep {
  if (!cur || !latest || latest === cur || tried === latest) return 'none'
  return canReload ? 'reload' : 'wait'
}

/** 現在跑的是哪一版（程式檔名；開發的時候是 null） */
export function currentBuild(): string | null {
  for (const s of document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')) {
    const b = bundleOf(s.src)
    if (b) return b
  }
  return null
}

/** 伺服器上最新的是哪一版（不用快取；拿不到、離線是 null） */
async function latestBuild(): Promise<string | null> {
  try {
    const r = await fetch(new URL('.', location.href), { cache: 'no-store' })
    if (!r.ok) return null
    return bundleOf(await r.text())
  } catch {
    return null
  }
}

/** 重新整理（主選單的按鈕、有新版本的時候）：先不用快取地重拿這一頁，再重新載入 */
export async function reloadFresh(): Promise<void> {
  try {
    await fetch(location.href, { cache: 'reload' })
  } catch {
    // 離線：照樣重新載入（拿快取的）
  }
  location.reload()
}

let checkedAt = -Infinity
let canReload: () => boolean = () => true
let waiting: string | null = null // 玩到一半發現的新版本，回到選單再重新載入

function tried(): string | null {
  try {
    return sessionStorage.getItem(TRIED_KEY)
  } catch {
    return null // 不能用 sessionStorage（隱私模式）：照樣試一次
  }
}

async function reloadFor(latest: string): Promise<void> {
  try {
    sessionStorage.setItem(TRIED_KEY, latest)
  } catch {
    // 同上
  }
  await reloadFresh()
}

/** 有新版本就重新載入（玩到一半就先記下來；沒有、拿不到就什麼都不做） */
async function check(): Promise<void> {
  const cur = currentBuild()
  if (!cur) return
  checkedAt = performance.now()
  const latest = await latestBuild()
  const step = updateStep(cur, latest, tried(), canReload())
  if (step === 'reload') await reloadFor(latest!)
  else if (step === 'wait') waiting = latest
}

/**
 * 打開的時候檢查一次；之後每次從背景切回來（最多 RECHECK_MS 一次）再檢查。
 * ok：現在可不可以重新載入（玩到一半的遊戲畫面不行）
 */
export function watchUpdates(ok: () => boolean): void {
  canReload = ok
  void check()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && performance.now() - checkedAt >= RECHECK_MS) void check()
  })
}

/** 換畫面之後呼叫：玩到一半時發現的新版本，現在可以重新載入的話就載入 */
export function reloadIfWaiting(): void {
  if (waiting !== null && canReload()) void reloadFor(waiting)
}
