/** 測試用的小工具：把 Python 版存下來的 JSON 轉回 TS 的型別、比較浮點數。 */
import { expect } from 'vitest'
import type { Hole } from '../src/core/balls'
import type { Pose } from '../src/core/physics'
import type { View } from '../src/core/render'
import type { Vec3 } from '../src/core/world'

/** 兩個數字差不多一樣（相對誤差 rel，或絕對誤差 abs 以內） */
export function expectClose(actual: number | null, expected: number | null, rel = 1e-12, abs = 1e-12, what = ''): void {
  if (expected === null || actual === null) {
    expect(actual, what).toBe(expected)
    return
  }
  const tol = Math.max(abs, rel * Math.abs(expected))
  if (!(Math.abs(actual - expected) <= tol)) {
    expect.fail(`${what}: ${actual} 跟 Python 的 ${expected} 差了 ${Math.abs(actual - expected)}（容許 ${tol}）`)
  }
}

export function expectAllClose(actual: readonly number[], expected: readonly number[], rel = 1e-12, abs = 1e-12, what = ''): void {
  expect(actual.length, `${what} 的長度`).toBe(expected.length)
  actual.forEach((a, i) => expectClose(a, expected[i], rel, abs, `${what}[${i}]`))
}

type JsonPose = number[][] | null

export interface JsonView {
  cam: number[]
  ball: number[]
  rots: number[][]
  poses: JsonPose[]
  holes: (number[] | number)[][]
  oil: (number | number[])[] | null
  guide: number[] | null
}

export const toPose = (p: JsonPose): Pose => (p === null ? null : [p[0] as Vec3, p[1] as Vec3])

export function toView(v: JsonView): View {
  return {
    cam: v.cam as Vec3,
    ball: v.ball as Vec3,
    rots: v.rots,
    poses: v.poses.map(toPose),
    holes: v.holes.map((h) => [h[0] as Vec3, h[1] as number] as Hole),
    oil: v.oil === null ? null : [v.oil[0] as number, v.oil[1] as number[]],
    guide: v.guide === null ? null : (v.guide as [number, number, number, number]),
  }
}
