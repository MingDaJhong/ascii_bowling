/**
 * 球瓶區的慢動作重播（網頁版才有）：看結果時再播一次球撞進球瓶的那一段，鏡頭擺在球瓶前面、放慢 SLOW 倍。
 *
 * 一般的播放鏡頭停在球道 3/4 的地方，離球瓶 4 公尺多，手機上一支瓶只有幾列高，看不出是怎麼倒的。
 * 這裡用同一份記錄（Recording），只換鏡頭：離球瓶區中間 PIN_CAM 公尺左右（畫面窄的話再往後退，兩邊的瓶才不會被切掉），
 * 高度讓球瓶落在畫面正中間（鏡頭不會轉，只能靠移動）。從球進到鏡頭前面一點開始播，播到最後一支瓶倒下再過一下。
 * 物理、亂數都不碰，跟 Python 版的比對無關。
 */
import { REC_DT, quatToMat } from './physics'
import { CAM_PITCH, Frame, type View } from './render'
import { MOTION_BLUR, SHUTTER, type Replay } from './replay'
import { LANE_LEN, PIN_GAP, PIT_Z, ROW_GAP, type Vec3 } from './world'

export const SLOW = 0.3 // 放慢成幾倍速
export const PIN_CAM = 2.4 // 鏡頭離球瓶區中間多遠（公尺），畫面夠寬的時候
const VIEW_W = 1.35 // 畫面至少要看得到多寬（公尺）：四支後排的瓶加上兩邊一點
const VIEW_H = 0.75 // 至少要看得到多高：瓶高 38 公分，飛起來的瓶也要看得到
const DECK_MID = LANE_LEN + 1.5 * ROW_GAP // 球瓶區的中間（2、3 號瓶和 5 號瓶之間）
const MID_Y = 0.2 // 畫面中間對著這個高度
const BALL_IN = 0.9 // 球到鏡頭前面這麼遠才開始播（再近的話球大到佔滿畫面）
const LEAD = 0.25 // 最晚在第一次碰到瓶之前這麼久開始播（秒，記錄的時間）
const AFTER = 0.7 // 最後一支瓶倒下後再播多久

/** 這一球能不能慢動作重播：要有碰到瓶 */
export function canSlowMo(replay: Replay | null): boolean {
  return replay !== null && replay.rec.tHit !== null
}

export class SlowMo {
  readonly cam: Vec3
  readonly from: number // 從記錄的第幾秒開始播
  readonly to: number // 播到第幾秒
  readonly length: number // 實際播多久（秒）

  constructor(
    readonly replay: Replay,
    fr: Frame,
  ) {
    const rec = replay.rec
    // 畫面上 1 公尺遠的地方看得到多寬、多高；不夠寬（直拿）就往後退
    const perW = fr.W * fr.dsx
    const perH = fr.H / fr.focal
    const dist = Math.max(PIN_CAM, VIEW_W / perW, VIEW_H / perH)
    const z = DECK_MID - dist
    this.cam = [0, MID_Y + dist * Math.tan(-CAM_PITCH), z]
    // 從球過了鏡頭前面 BALL_IN 公尺、而且離第一次碰到瓶不到 LEAD 秒的時候開始
    const tHit = rec.tHit ?? 0
    let k = 0
    while (k < rec.balls.length - 1 && rec.balls[k][2] < z + BALL_IN) k++
    this.from = Math.max(k * REC_DT, tHit - LEAD)
    const end = rec.tDown ?? tHit
    this.to = Math.min(replay.length, Math.max(end, tHit + 2 * PIN_GAP) + AFTER)
    this.length = (this.to - this.from) / SLOW
  }

  /** 記錄的時間（重播開始後 T 秒） */
  recTime(T: number): number {
    return this.from + Math.min(this.length, Math.max(0, T)) * SLOW
  }

  /** 重播開始後 T 秒的畫面（T 超過 length 就停在最後一格） */
  view(T: number): View {
    const r = this.replay
    const t = this.recTime(T)
    const k = r.index(t)
    const b = r.rec.balls[k]
    // 殘影：快門也跟著放慢，不然慢動作的球還是糊成一團
    const nb = Math.max(1, MOTION_BLUR)
    const rots = []
    for (let i = 0; i < nb; i++) rots.push(quatToMat(r.rec.balls[r.index(t - (SHUTTER * SLOW * i) / Math.max(1, nb - 1))][3]))
    return {
      cam: this.cam,
      ball: [b[0], b[1], b[2]],
      rots,
      poses: r.rec.poses[k],
      holes: r.ballType.holes,
      oil: [Math.min(b[2], r.trackEnd) - 0.25, r.track],
      pit: PIT_Z, exactPins: true,
    }
  }
}
