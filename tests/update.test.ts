/**
 * 新版本的檢查（platform/update.ts）：從 index.html 找出程式檔名、檢查完要做什麼。
 * 真的去拿 index.html、重新載入要在瀏覽器裡試（見 README 的「新版本」）
 */
import { describe, expect, it } from 'vitest'
import { buildName, bundleOf, updateStep } from '../src/platform/update'

const BUILT = `<!doctype html>
<html lang="zh-Hant" data-input="keyboard">
  <head>
    <link rel="manifest" href="./manifest.webmanifest" />
    <script type="module" crossorigin src="./assets/index-DXlPJJ5X.js"></script>
    <link rel="stylesheet" crossorigin href="./assets/index-q4Kq8C9Z.css">
  </head>
</html>`

describe('新版本', () => {
  it('建置好的 index.html 找得到程式檔名（CSS 不算）；開發用的找不到', () => {
    expect(bundleOf(BUILT)).toBe('assets/index-DXlPJJ5X.js')
    expect(bundleOf('https://example.github.io/bowling/assets/index-Ab_c-12.js')).toBe('assets/index-Ab_c-12.js')
    expect(bundleOf('<script type="module" src="/src/main.ts"></script>')).toBeNull()
    expect(buildName('assets/index-DXlPJJ5X.js')).toBe('DXlPJJ5X')
  })

  it('有新版本才重新載入；玩到一半先等；同一個新版本只試一次', () => {
    const [a, b] = ['assets/index-A.js', 'assets/index-B.js']
    expect(updateStep(a, a, null, true)).toBe('none') // 已經是最新的
    expect(updateStep(a, null, null, true)).toBe('none') // 拿不到（離線）
    expect(updateStep(null, b, null, true)).toBe('none') // 開發的時候
    expect(updateStep(a, b, null, true)).toBe('reload')
    expect(updateStep(a, b, null, false)).toBe('wait')
    expect(updateStep(a, b, b, true)).toBe('none') // 為了 b 重新載入過還是 a：快取拿不掉，不要一直重新載入
    expect(updateStep(a, b, 'assets/index-C.js', true)).toBe('reload') // 上次是為了別的版本
  })
})
