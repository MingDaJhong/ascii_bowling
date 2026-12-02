/**
 * 分享、複製一段文字（一般比賽的記分表）。
 *
 * 觸控（手機、平板）而且瀏覽器有 navigator.share：打開系統的分享選單，可以直接傳到聊天軟體。
 * 其他情況複製到剪貼簿：電腦的 navigator.share 會跳出一個不常用的選單，複製比較直接。
 * navigator.clipboard 只在 https、localhost 才有（用 pnpm dev --host 在手機上開的區網網址沒有），
 * 沒有的話退回舊的做法：放一個看不見的 textarea、選起來、execCommand('copy')。
 * 兩種都要在點擊、按鍵的事件裡呼叫（瀏覽器規定要使用者自己按的）。
 */
export type ShareResult = 'shared' | 'copied' | 'cancelled' | 'failed'

/** 這個裝置會用分享選單（true）還是複製（false），按鈕上的字照這個寫 */
export function canShare(touch: boolean): boolean {
  return touch && typeof navigator.share === 'function'
}

export async function shareText(title: string, text: string, url: string, touch: boolean): Promise<ShareResult> {
  if (canShare(touch)) {
    try {
      await navigator.share({ title, text, url })
      return 'shared'
    } catch (e) {
      // 自己按取消是 AbortError；其他錯誤（例如不允許分享）就改成複製
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled'
    }
  }
  return (await copyText(`${text}\n${url}`)) ? 'copied' : 'failed'
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 被拒絕的話試試舊的做法
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none'
  document.body.append(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  ta.remove()
  return ok
}
