/**
 * ASCII 70 階：整個畫面在 GPU 上算（WebGL2 的 fragment shader，每一步畫到一張貼圖上給下一步讀）。
 * 做法照 ../ascii_ping 的 platform/gpu/：
 *
 *   field  每個取樣點（每格 2 × 4 個）打一條光線：core/render.ts 的光線追蹤搬進 shader（platform/gpu-glsl.ts 的 FIELD_FRAG），
 *          存亮度、花紋、是什麼東西、打到哪一支瓶（16 位元整數的貼圖，不用浮點數的擴充功能）。望遠小窗另外一張
 *   cell   每一格：8 個取樣點 → 挑字（core/hifi.ts 的表上傳成貼圖）、上色、發多少光；疊上去的字照字面畫
 *   blur   光暈：橫、直各模糊兩次
 *
 * 最後 platform/webgl.ts 的 drawHiTex() 直接拿 cell、rgb、glow 三張貼圖畫字、加 CRT，中間不經過 CPU。
 * CPU 每一格只要準備幾百個數字（球、球瓶的位置和範圍、地上的影子），和疊上去的字（變了才重排、重傳）。
 *
 * 原本的 CPU 版（render.ts，跟 Python 版逐格一樣）每一格只打一條光線，手機上 6,500 格要 2～3 毫秒；
 * 這裡每格 8 條、密度 2× 的話格子多 4 倍，CPU 算不完，GPU 算只要一兩毫秒，主執行緒幾乎不用花時間。
 */
import { GLYPH_N, HiStyle, SN } from '../core/hifi'
import { buildOverlay, overlayKey, type Picture } from '../core/picture'
import { Frame, floorShades, lastShade, render } from '../core/render'
import { BALL_R, LANE_HW, PIN_H, PIN_RMAX, PIT_LEN, PY_PIT_Z, type Vec3 } from '../core/world'
import {
  BLUR_FRAG, BOARD_SEGS, CELL_FRAG, FIELD_FRAG, FULL_VERT, MAX_HOLES, MAX_PINS, MAX_ROTS, MAX_SHADES, T_SCALE, V_SCALE, boardTexture,
} from './gpu-glsl'
import { glyphCovers } from './hifi-atlas'
import { GLOW } from './screen'

type Uniforms = Map<string, WebGLUniformLocation>

interface Prog {
  prog: WebGLProgram
  u: Uniforms
}

/** 這一格要怎麼畫 */
export interface GpuLook {
  look: 'color' | 'gray' | 'mono'
  glow: boolean
  /** 每種東西的顏色（MAT 順序，RGB 0～255） */
  pal: Uint8Array
  /** 顏色改了就變（AsciiScreen.paletteVersion） */
  palVer: number
  /** 畫面不會動的時候給一樣的字串：上一次算好的貼圖還在，什麼都不用算 */
  still: string | null
}

/** 一張 FBO 和畫進去的貼圖 */
interface Target {
  fbo: WebGLFramebuffer
  texs: WebGLTexture[]
  w: number
  h: number
}

// 貼圖單元：0～3 是 webgl.ts 的原本畫質、4～7 是 drawHiTex()，這裡用 8 以後的
const U_TRACK = 8
const U_BOARD = 9
const U_FIELD = 10
const U_OVER = 11
const U_RAMP = 12
const U_SHAPE = 13
const U_INK = 14
const U_SRC = 15

const NONE_BOX = [100000, -100000, 100000, -100000]

export class GpuScene {
  private field: Prog | null = null
  private cell: Prog | null = null
  private blur: Prog | null = null
  private style: HiStyle | null = null
  private board: WebGLTexture | null = null
  private ramp: WebGLTexture | null = null
  private shape: WebGLTexture | null = null
  private ink: WebGLTexture | null = null
  private track: WebGLTexture | null = null
  private trackOf: readonly number[] | null = null
  private over: WebGLTexture | null = null
  private overKey = ''
  private overBuf = new Uint8Array(0)
  private fieldT: Target | null = null
  private insetT: Target | null = null
  private cellT: Target | null = null // cell、rgb、glow（還沒模糊）
  private blurA: Target | null = null // 光暈模糊來回用的兩張，最後在 blurB
  private blurB: Target | null = null
  private maxTex = 0
  private lastStill: string | null = null
  private lastLook = ''
  /** 每格資料的貼圖大小（格） */
  W = 0
  H = 0
  // 每一格的 uniform（先配好，不每格建立陣列）
  private rotBuf = new Float32Array(9 * MAX_ROTS)
  private holeBuf = new Float32Array(4 * MAX_HOLES)
  private footBuf = new Float32Array(4 * MAX_PINS)
  private axisBuf = new Float32Array(4 * MAX_PINS)
  private boxBuf = new Int32Array(4 * MAX_PINS)
  private boxMBuf = new Int32Array(4 * MAX_PINS)
  private shadeBuf = new Float32Array(12 * MAX_SHADES)
  private palBuf = new Float32Array(32 * 3)

  constructor(private gl: WebGL2RenderingContext) {}

  /** 編 shader、建固定的貼圖（第一次用到、context 還回來之後） */
  init(): boolean {
    const gl = this.gl
    this.field = this.program(FIELD_FRAG)
    this.cell = this.program(CELL_FRAG)
    this.blur = this.program(BLUR_FRAG)
    if (!this.field || !this.cell || !this.blur) return false
    if (gl.getParameter(gl.MAX_DRAW_BUFFERS) < 3 || gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) < 16) return false
    this.style ??= new HiStyle(glyphCovers())
    const st = this.style
    this.board = this.floatTex(BOARD_SEGS, 40, gl.R32F, gl.RED, boardTexture())
    const R = st.rampG.length
    const ramp = new Float32Array(R * 4)
    for (let m = 0; m < R; m++) {
      ramp[4 * m] = st.rampG[m]
      ramp[4 * m + 1] = st.rampB[m]
      ramp[4 * m + 2] = st.inkCurve[m]
    }
    this.ramp = this.floatTex(R, 1, gl.RGBA32F, gl.RGBA, ramp)
    const n = st.shapeG.length
    const shape = new Float32Array(n * 3 * 4)
    for (let k = 0; k < n; k++) {
      for (let s = 0; s < SN; s++) shape[(s >> 2) * n * 4 + k * 4 + (s & 3)] = st.shapeD[k * SN + s]
      shape[2 * n * 4 + k * 4] = st.shapeG[k]
    }
    this.shape = this.floatTex(n, 3, gl.RGBA32F, gl.RGBA, shape)
    this.ink = this.floatTex(GLYPH_N, 1, gl.R32F, gl.RED, st.inkOf)
    this.track = this.floatTex(1, 1, gl.R32F, gl.RED, new Float32Array(1))
    this.trackOf = null
    this.over = this.texture(gl.NEAREST)
    this.overKey = ''
    this.fieldT = this.insetT = this.cellT = this.blurA = this.blurB = null
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    this.lastStill = null
    this.W = this.H = 0
    return true
  }

  private program(frag: string): Prog | null {
    const gl = this.gl
    const shader = (type: number, src: string): WebGLShader | null => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) return s
      console.warn('ASCII 70 階的 shader：', gl.getShaderInfoLog(s))
      return null
    }
    const vs = shader(gl.VERTEX_SHADER, FULL_VERT)
    const fs = shader(gl.FRAGMENT_SHADER, frag)
    if (!vs || !fs) return null
    const prog = gl.createProgram()!
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn('ASCII 70 階的 shader：', gl.getProgramInfoLog(prog))
      return null
    }
    // 所有的 uniform 照名字記下來（陣列記第 0 個的位置，名字去掉 [0]）
    const u: Uniforms = new Map()
    const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number
    for (let k = 0; k < count; k++) {
      const info = gl.getActiveUniform(prog, k)
      if (!info) continue
      const name = info.name.replace(/\[0\]$/, '')
      const loc = gl.getUniformLocation(prog, name)
      if (loc) u.set(name, loc)
    }
    return { prog, u }
  }

  private texture(filter: number): WebGLTexture {
    const gl = this.gl
    const t = gl.createTexture()!
    gl.activeTexture(gl.TEXTURE0 + U_SRC)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return t
  }

  private floatTex(w: number, h: number, internal: number, format: number, data: Float32Array): WebGLTexture {
    const gl = this.gl
    const t = this.texture(gl.NEAREST)
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, gl.FLOAT, data)
    return t
  }

  /** 一張 FBO（texs 個貼圖，同樣大小）；大小變了才重建 */
  private target(old: Target | null, w: number, h: number, formats: [number, number, number, number][]): Target {
    const gl = this.gl
    if (old && old.w === w && old.h === h) return old
    if (old) {
      gl.deleteFramebuffer(old.fbo)
      for (const t of old.texs) gl.deleteTexture(t)
    }
    const fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    const texs = formats.map(([internal, format, type, filter], k) => {
      const t = this.texture(filter)
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + k, gl.TEXTURE_2D, t, 0)
      return t
    })
    gl.drawBuffers(texs.map((_, k) => gl.COLOR_ATTACHMENT0 + k))
    gl.bindTexture(gl.TEXTURE_2D, null)
    return { fbo, texs, w, h }
  }

  private fieldTarget(old: Target | null, w: number, h: number): Target {
    const gl = this.gl
    return this.target(old, w, h, [[gl.RGBA16UI, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, gl.NEAREST]])
  }

  /** 畫好的每格資料：字的編號和東西、顏色、模糊好的光暈（沒開光暈是 null） */
  get out(): { cells: WebGLTexture; rgb: WebGLTexture; glow: WebGLTexture | null } {
    const c = this.cellT!
    return { cells: c.texs[0], rgb: c.texs[1], glow: this.glowOn && this.blurB ? this.blurB.texs[0] : null }
  }

  private glowOn = false
  /** 上一次 render() 什麼都沒算，沿用之前的貼圖（畫面靜止） */
  reused = false

  /** 下一次 render() 一定重算（不沿用靜止的畫面） */
  forget(): void {
    this.lastStill = null
  }

  /** 畫一格。畫不了（畫面太大）回傳 false，改用原本的畫質 */
  render(p: Picture, look: GpuLook): boolean {
    const gl = this.gl
    const { W, H } = p.fr
    const max = this.maxTex
    if (W === 0 || H === 0 || W * 2 > max || H * 4 > max) return false
    if (p.inset && (p.inset.frame.W * 2 > max || p.inset.frame.H * 4 > max)) return false
    const lookKey = `${look.look} ${look.glow} ${look.palVer}`
    this.reused = look.still !== null && look.still === this.lastStill && lookKey === this.lastLook && W === this.W && H === this.H
    if (this.reused) return true
    this.lastStill = look.still
    this.lastLook = lookKey
    this.W = W
    this.H = H

    // 1. field：主畫面、望遠小窗
    this.fieldT = this.fieldTarget(this.fieldT, W * 2, H * 4)
    this.drawField(this.fieldT, p.fr, p, 2, 4, 1)
    const ins = p.inset
    if (ins) {
      this.insetT = this.fieldTarget(this.insetT, ins.frame.W * 2, ins.frame.H * 4)
      this.drawField(this.insetT, ins.frame, p, 2, 4, 1)
    }

    // 2. 疊上去的字：變了才重排、重傳
    gl.activeTexture(gl.TEXTURE0 + U_OVER)
    gl.bindTexture(gl.TEXTURE_2D, this.over)
    const key = overlayKey(p)
    if (key !== this.overKey) {
      if (this.overBuf.length !== W * H * 4) this.overBuf = new Uint8Array(W * H * 4)
      buildOverlay(p, this.overBuf)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.overBuf)
      this.overKey = key
    }

    // 3. cell：挑字、上色、發多少光
    const RGBA8: [number, number, number, number] = [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST]
    const GLOWF: [number, number, number, number] = [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR]
    this.cellT = this.target(this.cellT, W, H, [RGBA8, RGBA8, GLOWF])
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.cellT.fbo)
    gl.viewport(0, 0, W, H)
    this.drawCells(this.fieldT, [0, 0], look)
    if (ins) {
      // 望遠小窗裡面：只畫那一塊，取樣點從小窗那張讀
      const x0 = Math.max(0, ins.i0 + 1)
      const y0 = Math.max(0, ins.j0 + 1)
      const x1 = Math.min(W, ins.i0 + 1 + ins.frame.W)
      const y1 = Math.min(H, ins.j0 + 1 + ins.frame.H)
      if (x1 > x0 && y1 > y0) {
        gl.viewport(x0, y0, x1 - x0, y1 - y0)
        this.drawCells(this.insetT!, [ins.i0 + 1, ins.j0 + 1], look)
        gl.viewport(0, 0, W, H)
      }
    }

    // 4. 光暈：橫、直各模糊兩次（cellT 的第 3 張 → blurA ⇄ blurB，最後在 blurB）
    this.glowOn = look.glow
    if (look.glow) {
      this.blurA = this.target(this.blurA, W, H, [GLOWF])
      this.blurB = this.target(this.blurB, W, H, [GLOWF])
      const b = this.blur!
      gl.useProgram(b.prog)
      gl.uniform2i(b.u.get('u_size')!, W, H)
      gl.uniform1i(b.u.get('u_src')!, U_SRC)
      const pass = (src: WebGLTexture, dst: Target, dx: number, dy: number, r: number, gain: number): void => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo)
        gl.activeTexture(gl.TEXTURE0 + U_SRC)
        gl.bindTexture(gl.TEXTURE_2D, src)
        gl.uniform2i(b.u.get('u_dir')!, dx, dy)
        gl.uniform1i(b.u.get('u_r')!, r)
        gl.uniform1f(b.u.get('u_gain')!, gain)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.bindTexture(gl.TEXTURE_2D, null)
      }
      let src = this.cellT.texs[2]
      for (let k = 0; k < GLOW.passes; k++) {
        pass(src, this.blurA, 1, 0, GLOW.rx, 1)
        pass(this.blurA.texs[0], this.blurB, 0, 1, GLOW.ry, k === GLOW.passes - 1 ? GLOW.gain : 1)
        src = this.blurB.texs[0]
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return true
  }

  /** field：fr 這個畫面每個取樣點打一條光線，畫進 t（sx × sy 個取樣點一格；pad：球、球瓶的範圍再往外多看幾格） */
  private drawField(t: Target, fr: Frame, p: Picture, sx: number, sy: number, pad: number): void {
    const gl = this.gl
    const { view } = p
    const prog = this.field!
    const u = prog.u
    const U = (name: string): WebGLUniformLocation | null => u.get(name) ?? null
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo)
    gl.viewport(0, 0, t.w, t.h)
    gl.useProgram(prog.prog)
    const cam = view.cam
    gl.uniform2i(U('u_sub'), sx, sy)
    gl.uniform1i(U('u_pad'), pad)
    gl.uniform1f(U('u_cx'), fr.cx)
    gl.uniform1f(U('u_cy'), fr.cy)
    gl.uniform1f(U('u_focal'), fr.focal)
    gl.uniform1f(U('u_dsx'), fr.dsx)
    gl.uniform3f(U('u_cam'), cam[0], cam[1], cam[2])
    const pit = view.pit ?? PY_PIT_Z
    gl.uniform1f(U('u_pitZ'), pit)
    gl.uniform1f(U('u_backZ'), pit + PIT_LEN)

    // 球：這一格曝光期間的幾個方向、指孔、畫面上的範圍
    const ball = view.ball
    gl.uniform3f(U('u_ball'), ball[0], ball[1], ball[2])
    const nrot = Math.min(MAX_ROTS, view.rots.length)
    this.rotBuf.fill(0)
    for (let r = 0; r < nrot; r++) for (let k = 0; k < 9; k++) this.rotBuf[9 * r + k] = view.rots[r][k]
    gl.uniform1i(U('u_nrot'), nrot)
    gl.uniformMatrix3fv(U('u_rot'), false, this.rotBuf)
    const nh = Math.min(MAX_HOLES, view.holes.length)
    for (let k = 0; k < nh; k++) {
      const [dirB, cosR] = view.holes[k]
      for (let c = 0; c < 3; c++) this.holeBuf[4 * k + c] = dirB[c]
      this.holeBuf[4 * k + 3] = cosR
    }
    gl.uniform1i(U('u_nhole'), nh)
    gl.uniform4fv(U('u_holeB'), this.holeBuf)
    const mirrorBall = ball[1] > 0 && Math.abs(ball[0]) <= LANE_HW // 掉進溝槽的球就不畫倒影
    gl.uniform1i(U('u_ballMirror'), mirrorBall ? 1 : 0)
    gl.uniform4iv(U('u_ballBox'), box(fr, cam, ball, ball, BALL_R))
    const bm: Vec3 = [ball[0], -ball[1], ball[2]]
    gl.uniform4iv(U('u_ballBoxM'), box(fr, cam, bm, bm, BALL_R))

    // 球瓶（照 poses 的順序，跟 render() 一樣）
    let np = 0
    for (const pose of view.poses) {
      if (pose === null || np >= MAX_PINS) continue
      const [[bx, by, bz], [ux, uy, uz]] = pose
      this.footBuf.set([bx, by, bz, by < 0.02 && uy > 0.9 ? 1 : 0], 4 * np)
      this.axisBuf.set([ux, uy, uz, by > -0.05 ? 1 : 0], 4 * np)
      const top: Vec3 = [bx + ux * PIN_H, by + uy * PIN_H, bz + uz * PIN_H]
      this.boxBuf.set(box(fr, cam, [bx, by, bz], top, PIN_RMAX + 0.01), 4 * np)
      this.boxMBuf.set(box(fr, cam, [bx, -by, bz], [top[0], -top[1], top[2]], PIN_RMAX + 0.01), 4 * np)
      np++
    }
    gl.uniform1i(U('u_npin'), np)
    gl.uniform1i(U('u_exactPins'), view.exactPins ? 1 : 0)
    gl.uniform4fv(U('u_pinFoot'), this.footBuf)
    gl.uniform4fv(U('u_pinAxis'), this.axisBuf)
    gl.uniform4iv(U('u_pinBox'), this.boxBuf)
    gl.uniform4iv(U('u_pinBoxM'), this.boxMBuf)

    // 地上的影子
    const shades = floorShades(view.poses)
    const ns = Math.min(MAX_SHADES, shades.length)
    for (let k = 0; k < ns; k++) {
      const [x0, z0, x1, z1, [bx0, bx1, bz0, bz1], floorV, grow, soft] = shades[k]
      this.shadeBuf.set([x0, z0, x1, z1, bx0, bx1, bz0, bz1, floorV, grow, soft, 0], 12 * k)
    }
    gl.uniform1i(U('u_nshade'), ns)
    gl.uniform4fv(U('u_shade'), this.shadeBuf)

    // 油痕：路線變了（換一球）才重傳
    const oil = view.oil
    const track = oil ? oil[1] : null
    gl.activeTexture(gl.TEXTURE0 + U_TRACK)
    gl.bindTexture(gl.TEXTURE_2D, this.track)
    if (track && track.length > 0 && track !== this.trackOf) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, track.length, 1, 0, gl.RED, gl.FLOAT, Float32Array.from(track))
      this.trackOf = track
    }
    gl.uniform1i(U('u_track'), U_TRACK)
    gl.uniform1i(U('u_oil'), oil && track && track.length > 0 ? 1 : 0)
    gl.uniform1f(U('u_oilZ'), oil ? oil[0] : 0)
    gl.uniform1i(U('u_trackN'), track ? track.length : 1)
    const g = view.guide
    gl.uniform1i(U('u_guideOn'), g ? 1 : 0)
    if (g) gl.uniform4f(U('u_guide'), g[0], g[1], g[2], g[3])
    gl.activeTexture(gl.TEXTURE0 + U_BOARD)
    gl.bindTexture(gl.TEXTURE_2D, this.board)
    gl.uniform1i(U('u_board'), U_BOARD)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /** cell：從 field 那張（第 off 格開始）讀取樣點，挑字畫進現在的 FBO（cellT） */
  private drawCells(field: Target, off: [number, number], look: GpuLook): void {
    const gl = this.gl
    const c = this.cell!
    const U = (name: string): WebGLUniformLocation | null => c.u.get(name) ?? null
    gl.useProgram(c.prog)
    const bind = (unit: number, tex: WebGLTexture | null, name: string): void => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.uniform1i(U(name), unit)
    }
    bind(U_FIELD, field.texs[0], 'u_field')
    bind(U_OVER, this.over, 'u_over')
    bind(U_RAMP, this.ramp, 'u_ramp')
    bind(U_SHAPE, this.shape, 'u_shape')
    bind(U_INK, this.ink, 'u_ink')
    gl.uniform2i(U('u_off'), off[0], off[1])
    gl.uniform1i(U('u_nShape'), this.style!.shapeG.length)
    gl.uniform1i(U('u_firstInk'), this.style!.firstInk)
    gl.uniform1i(U('u_look'), look.look === 'color' ? 0 : look.look === 'gray' ? 1 : 2)
    for (let k = 0; k < Math.min(32 * 3, look.pal.length); k++) this.palBuf[k] = look.pal[k]
    gl.uniform3fv(U('u_pal'), this.palBuf)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /**
   * 除錯（?debug 按 K）：同一格用 GPU、CPU 各算一次，比每一格的亮度、花紋、是什麼東西。
   * GPU 每格只打正中間一條光線（跟 CPU 版一樣）；CPU 版輪廓的格子是 8 條視線平均的，那些格子不比
   */
  compare(fr: Frame, p: Picture): string {
    const gl = this.gl
    const { W, H } = fr
    const t = this.fieldTarget(null, W, H)
    this.drawField(t, fr, p, 1, 1, 0)
    const px = new Uint32Array(W * H * 4)
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo)
    gl.readPixels(0, 0, W, H, gl.RGBA_INTEGER, gl.UNSIGNED_INT, px)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.deleteFramebuffer(t.fbo)
    gl.deleteTexture(t.texs[0])
    const grid = render(fr, p.view, true)
    const cpu = lastShade(fr)!
    let n = 0
    let same = 0
    let worst = 0
    const bad: string[] = []
    for (let idx = 0; idx < W * H; idx++) {
      if (cpu.edge[idx]) continue
      n++
      const v = px[4 * idx] / V_SCALE
      const tx = px[4 * idx + 1] / T_SCALE
      const m = px[4 * idx + 2]
      const dv = Math.abs(v - cpu.vals[idx])
      const dt = Math.abs(tx - cpu.tex[idx])
      const cm = grid.mat[idx] & 0x7f
      worst = Math.max(worst, dv)
      if (dv < 2e-3 && dt < 2e-3 && m === cm) same++
      else if (bad.length < 12) {
        bad.push(`(${idx % W},${Math.trunc(idx / W)}) 亮度 GPU ${v.toFixed(4)} CPU ${cpu.vals[idx].toFixed(4)}、花紋 ${tx.toFixed(3)}／${cpu.tex[idx].toFixed(3)}、東西 ${m}／${cm}`)
      }
    }
    const msg = `GPU／CPU：${((100 * same) / n).toFixed(2)}% 的格子一樣（${n - same} / ${n} 格不同，亮度最多差 ${worst.toFixed(4)}）`
    console.log([msg, ...bad].join('\n'))
    return msg
  }
}

/** 一段東西在畫面上的範圍（格）：Frame.box()，沒有的話是空的 */
function box(fr: Frame, cam: Vec3, p0: Vec3, p1: Vec3, rad: number): number[] {
  return fr.box(cam, p0, p1, rad) ?? NONE_BOX
}
