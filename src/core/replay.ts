/** 把一球的模擬記錄照時間播放：鏡頭跟在球後面往前衝，到球道 3/4 的地方停住。（移植自 bowling/replay.py） */
import type { BallType } from './balls'
import { REC_DT, quatToMat, type Recording } from './physics'
import { TRACK_DZ, type View } from './render'
import { BALL_Z0, LANE_LEN, PIT_Z, type Vec3 } from './world'

export const CAM_BACK = 1.4 // 鏡頭在球後方多遠
export const CAM_PULL = 0.45 // 出手後球先「衝出去」，跟鏡頭再拉開多少
export const CAM_HEIGHT = 0.5 // 鏡頭高度
export const CAM_STOP = LANE_LEN * 0.75 // 鏡頭跟到球道 3/4 的地方就停住
export const CAM_EASE = 1.2 // 停下前用多長的距離慢慢減速
export const CAM_FOLLOW = 0.6 // 鏡頭左右跟著球移動多少（1 = 完全跟著）
export const MOTION_BLUR = 4 // 球轉很快，每一格把幾個瞬間的指孔疊起來（殘影）；1 = 不要殘影
export const SHUTTER = 0.9 / 30 // 每一格「快門」開多久（秒）

/** 還沒出手時的鏡頭：在球的正後方。 */
export function aimCamera(x0: number): Vec3 {
  return [CAM_FOLLOW * x0, CAM_HEIGHT, BALL_Z0 - CAM_BACK]
}

export class Replay {
  track: number[] = [] // 球滾過的路線：每 TRACK_DZ 公尺記一個 x（鏡頭左右跟球、畫油痕用）
  trackEnd: number
  maxZ: number[] = [] // 鏡頭只往前、不往後退
  length: number

  constructor(
    public rec: Recording,
    public ballType: BallType,
  ) {
    const track = rec.track
    let k = 0
    const end = Math.trunc(track[track.length - 1][0] / TRACK_DZ) + 1
    for (let i = 0; i < end; i++) {
      while (k + 1 < track.length && track[k + 1][0] < i * TRACK_DZ) k += 1
      this.track.push(track[k][1])
    }
    this.trackEnd = track[track.length - 1][0]
    let m = -Infinity
    for (const b of rec.balls) {
      m = Math.max(m, b[2])
      this.maxZ.push(m)
    }
    this.length = (rec.balls.length - 1) * REC_DT
  }

  index(T: number): number {
    return Math.min(this.rec.balls.length - 1, Math.max(0, Math.trunc(T / REC_DT + 0.5)))
  }

  trackX(z: number): number {
    return this.track[Math.min(this.track.length - 1, Math.max(0, Math.trunc(z / TRACK_DZ)))]
  }

  ball(T: number): Vec3 {
    const b = this.rec.balls[this.index(T)]
    return [b[0], b[1], b[2]]
  }

  /** 鏡頭跟在球後面（出手後球先衝出去拉開距離），接近 CAM_STOP 時慢慢減速停住。 */
  camera(T: number): Vec3 {
    T = Math.max(0.0, T)
    const target = this.maxZ[this.index(T)] - CAM_BACK - CAM_PULL * (1 - Math.exp(-T / 0.5))
    const easeFrom = CAM_STOP - CAM_EASE
    const z = target < easeFrom ? target : CAM_STOP - CAM_EASE * Math.exp(-(target - easeFrom) / CAM_EASE)
    return [CAM_FOLLOW * this.trackX(z + CAM_BACK), CAM_HEIGHT, z]
  }

  view(T: number): View {
    const rec = this.rec
    const k = this.index(T)
    const nb = Math.max(1, MOTION_BLUR)
    const rots = []
    for (let i = 0; i < nb; i++) rots.push(quatToMat(rec.balls[this.index(T - (SHUTTER * i) / Math.max(1, nb - 1))][3]))
    const b = rec.balls[k]
    const ball: Vec3 = [b[0], b[1], b[2]]
    return {
      cam: this.camera(T),
      ball,
      rots,
      poses: rec.poses[k],
      holes: this.ballType.holes,
      oil: [Math.min(ball[2], this.trackEnd) - 0.25, this.track],
      pit: PIT_Z, exactPins: true,
    }
  }
}
