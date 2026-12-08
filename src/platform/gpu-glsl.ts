/**
 * ASCII 70 階的 shader（platform/gpu-scene.ts 用）。
 *
 *   FIELD_FRAG  每個取樣點（每格 2 × 4 個）打一條光線：背景（球道、溝槽、擋板、遮板、球坑）、地上的記號和影子、
 *               打蠟球道上的倒影、球和球瓶。是 core/render.ts 的 drawBackground()、drawFloor()、ballHitter()、pinHitter()、
 *               pinHitterExact()（View.exactPins）一行一行搬過來的，公式、常數都一樣（常數直接從 core 讀進來）：改 render.ts 的公式要一起改這裡，
 *               改完用 ?debug 按 K 跟 CPU 版逐格比（見 GpuScene.compare()）
 *   CELL_FRAG   每一格：8 個取樣點 → 平均亮度、要不要用形狀挑字 → 挑字（core/hifi.ts 的表）、上色、發多少光；
 *               疊上去的字（大字、箭頭的 ^、望遠小窗的框）照字面畫
 *   BLUR_FRAG   光暈：橫、直各模糊兩次（跟 platform/calibrate.ts 的 boxBlur() 一樣）
 *
 * CPU 版每一列只算一次的東西（燈條、地上橫線的覆蓋比例、整列一樣的球道亮度）這裡每個取樣點各算一次：
 * 取樣點的範圍是格子的 1/2 寬、1/4 高，覆蓋比例照取樣點的範圍算，所以細線、燈條的邊緣比原本細。
 * u_sub = (1, 1) 時每格只打正中間一條光線，跟 CPU 版（不是輪廓的格子）一模一樣，比對用。
 */
import { CONTRAST, EDGE_REL, EDGE_T, GLYPH_N, RES, SN, VMAX } from '../core/hifi'
import {
  ARROW_LEN, ARROW_STAGGER, ARROW_TIP, CAM_PITCH, GLOSS, GRAIN, GUIDE_LINE, MAT, OIL_LINE, REFLECT, SEAMS, SHEEN, SWIRL, TRACK_DZ,
} from '../core/render'
import {
  BALL_R, BOARD_W, DECK_Z, GUTTER_W, KICK_H, KICK_Z, LANE_HW, LANE_LEN, L_BALL, L_PIN, MASK_Y, MASK_Z, PIN_H, PIN_N, PIN_PROFILE,
  PIN_RAD, PIN_RMAX, PIN_SLOPE, PIN_STRIPE, PIN_VSLOPE, PIT_Y, SPOTS, WALL_X, hash01,
} from '../core/world'
import { GLOW } from './screen'

/** 最多幾支瓶、幾個殘影的方向、幾個指孔、地上幾塊影子（uniform 陣列的大小） */
export const MAX_PINS = 10
export const MAX_ROTS = 8
export const MAX_HOLES = 3
export const MAX_SHADES = 20
/** 欄位的亮度、花紋存成 16 位元整數：乘上這個 */
export const V_SCALE = 8192
export const T_SCALE = 16384
/** 木紋的表：每條木板 140 段（render.ts 的 BOARD_TEX） */
export const BOARD_SEGS = 140

/** 數字 → GLSL 的浮點數字面（一定要有小數點或指數） */
const f = (x: number): string => {
  const s = String(x)
  return /[.eE]/.test(s) ? s : `${s}.0`
}
const arr = (xs: readonly number[]): string => `float[${xs.length}](${xs.map(f).join(', ')})`

/** 木紋：每條木板從哪一段開始（render.ts 的 BOARD_OFF） */
const BOARD_OFF: number[] = []
for (let b = 0; b < 40; b++) BOARD_OFF.push(hash01(b) * 7 + 100)

/** 木紋每一段的深淺（render.ts 的 BOARD_TEX），上傳成一張 BOARD_SEGS × 40 的貼圖 */
export function boardTexture(): Float32Array {
  const out = new Float32Array(BOARD_SEGS * 40)
  for (let b = 0; b < 40; b++) for (let seg = 0; seg < BOARD_SEGS; seg++) out[b * BOARD_SEGS + seg] = hash01(b * 7919 + seg) - 0.5
  return out
}

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
`

const MATS = Object.entries(MAT).map(([k, v]) => `const int M_${k} = ${v};`).join('\n')

/** 鏡頭的方向（render.ts 的 FWD、UP：鏡頭只會移動、不會轉） */
const FWD_Y = Math.sin(CAM_PITCH)
const FWD_Z = Math.cos(CAM_PITCH)
const UP_Y = Math.cos(CAM_PITCH)
const UP_Z = -Math.sin(CAM_PITCH)
const STRIP_H = 0.05 // render.ts 的 STRIP_H

export const FULL_VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

// ── field：每個取樣點打一條光線 ────────────────────────────────────
export const FIELD_FRAG = HEAD + `
${MATS}
const float INF = 1e30;
const float FWD_Y = ${f(FWD_Y)};
const float FWD_Z = ${f(FWD_Z)};
const float UP_Y = ${f(UP_Y)};
const float UP_Z = ${f(UP_Z)};
const float STRIP_H = ${f(STRIP_H)};
const float LANE_LEN = ${f(LANE_LEN)};
const float LANE_HW = ${f(LANE_HW)};
const float BOARD_W = ${f(BOARD_W)};
const float GUTTER_W = ${f(GUTTER_W)};
const float WALL_X = ${f(WALL_X)};
const float KICK_Z = ${f(KICK_Z)};
const float KICK_H = ${f(KICK_H)};
const float DECK_Z = ${f(DECK_Z)};
const float PIT_Y = ${f(PIT_Y)};
const float MASK_Z = ${f(MASK_Z)};
const float MASK_Y = ${f(MASK_Y)};
const float BALL_R = ${f(BALL_R)};
const float PIN_H = ${f(PIN_H)};
const int PIN_N = ${PIN_N};
const float PIN_RAD[${PIN_N}] = ${arr(PIN_RAD)};
const float PIN_SLOPE[${PIN_N}] = ${arr(PIN_SLOPE)};
const float PIN_RMAX = ${f(PIN_RMAX)};
const int PIN_NP = ${PIN_PROFILE.length}; // 剖面有幾個點（pinHitterExact()）
const float PIN_PH[${PIN_PROFILE.length}] = ${arr(PIN_PROFILE.map(([h]) => h))};
const float PIN_PR[${PIN_PROFILE.length}] = ${arr(PIN_PROFILE.map(([, r]) => r))};
const float PIN_VS[${PIN_PROFILE.length}] = ${arr(PIN_VSLOPE)};
const float STRIPE0 = ${f(PIN_STRIPE[0])};
const float STRIPE1 = ${f(PIN_STRIPE[1])};
const vec3 L_BALL = vec3(${L_BALL.map(f).join(', ')});
const vec3 L_PIN = vec3(${L_PIN.map(f).join(', ')});
const float SHEEN = ${f(SHEEN)};
const float OIL_LINE = ${f(OIL_LINE)};
const float GUIDE_LINE = ${f(GUIDE_LINE)};
const float GRAIN = ${f(GRAIN)};
const float SEAMS = ${f(SEAMS)};
const float GLOSS = ${f(GLOSS)};
const float SWIRL = ${f(SWIRL)};
const float REFLECT = ${f(REFLECT)};
const float TRACK_DZ = ${f(TRACK_DZ)};
const float ARROW_TIP = ${f(ARROW_TIP)};
const float ARROW_STAGGER = ${f(ARROW_STAGGER)};
const float ARROW_LEN = ${f(ARROW_LEN)};
const float BOARD_OFF[40] = ${arr(BOARD_OFF)};
const vec2 SPOTS[10] = vec2[10](${SPOTS.map(([x, z]) => `vec2(${f(x)}, ${f(z)})`).join(', ')});
const float SPOT_N[5] = float[5](3.0, 5.0, 8.0, 11.0, 14.0);
const float V_SCALE = ${f(V_SCALE)};
const float T_SCALE = ${f(T_SCALE)};

uniform ivec2 u_sub;   // 每格幾欄、幾列取樣點（平常 2 × 4，比對用 1 × 1）
uniform int u_pad;     // 球、球瓶的範圍（格）再往外多看幾格
uniform float u_cx;    // Frame 的 cx、cy、focal、dsx
uniform float u_cy;
uniform float u_focal;
uniform float u_dsx;
uniform vec3 u_cam;
uniform float u_pitZ;  // 球瓶區後緣（View.pit）
uniform float u_backZ; // 球坑後面的布幕
// 球
uniform vec3 u_ball;
uniform int u_nrot;
uniform mat3 u_rot[${MAX_ROTS}]; // CPU 的 Mat3（一列一列）直接傳進來，所以這裡是轉置：u_rot * n = 球本身的座標、b * u_rot = 世界座標
uniform int u_nhole;
uniform vec4 u_holeB[${MAX_HOLES}]; // 指孔：球本身座標的方向、cos(角半徑)
uniform bool u_ballMirror;
uniform ivec4 u_ballBox;  // 畫面上的範圍（格）：i0, i1, j0, j1
uniform ivec4 u_ballBoxM; // 倒影的範圍
// 球瓶
uniform int u_npin;
uniform bool u_exactPins; // 照真的旋轉體畫（View.exactPins，pinHitterExact()）
uniform vec4 u_pinFoot[${MAX_PINS}]; // 瓶底、w = 站在地上（瓶底附近比較暗）
uniform vec4 u_pinAxis[${MAX_PINS}]; // 瓶身方向、w = 要畫倒影
uniform ivec4 u_pinBox[${MAX_PINS}];
uniform ivec4 u_pinBoxM[${MAX_PINS}];
// 地上的暗影（render.ts 的 floorShades()）：(x0, z0, x1, z1)、範圍 (x0, x1, z0, z1)、(最暗剩多少, 加寬, 邊緣柔和的寬度)
uniform int u_nshade;
uniform vec4 u_shade[${MAX_SHADES * 3}];
// 油痕、瞄準線
uniform bool u_oil;
uniform float u_oilZ;
uniform int u_trackN;
uniform sampler2D u_track;
uniform bool u_guideOn;
uniform vec4 u_guide;
uniform sampler2D u_board;

layout(location = 0) out uvec4 o;

float sq(float x) { return x * x; }
float cover(float lo, float hi, float c0, float c1) {
  float w = min(hi, c1) - max(lo, c0);
  return w <= 0.0 ? 0.0 : w / (c1 - c0);
}
float smooth01(float x) {
  if (x <= 0.0) return 0.0;
  if (x >= 1.0) return 1.0;
  return x * x * (3.0 - 2.0 * x);
}
vec2 rowDir(float y) {
  float s = (u_cy - y) / u_focal;
  return vec2(FWD_Y + s * UP_Y, FWD_Z + s * UP_Z);
}
bool inBox(ivec2 c, ivec4 b) {
  return c.x >= b.x - u_pad && c.x < b.y + u_pad && c.y >= b.z - u_pad && c.y < b.w + u_pad;
}

// ── 地板（drawFloor() 的一格）────────────────────────────────────
float zNear;
float zFar;
float zc(float lo, float hi) { return cover(lo, hi, zNear, zFar); }

/** 把 x 在 [lo, hi] 的地方畫成深色記號（mark()） */
void mark(inout float v, inout int mat, float lo, float hi, float cz, float value, int m, float xl, float xr) {
  float cc = cz * cover(lo, hi, xl, xr);
  if (cc > 0.0) v += (value - v) * cc;
  if (m != 0 && cc > 0.3) mat = m;
}

/**
 * t：視線打到地板的參數（沒正規化的視線），x：打到的地方。wx：一格在地上多寬，wxs：一個取樣點多寬。
 * uu：這個取樣點照 CPU 版的欄算是第幾欄（影子的範圍用）
 */
void floorAt(float t, float a, float b, float x, float wx, float wxs, float uu, vec2 e0, vec2 e1,
  out float v, out float tex, out bool shiny, out int mat) {
  float ox = u_cam.x;
  float oy = u_cam.y;
  float oz = u_cam.z;
  float z = oz + t * b;
  zFar = e0.x < -1e-9 ? oz - oy * e0.y / e0.x : z + 50.0;
  zNear = oz - oy * e1.y / e1.x;

  float lane = 0.15 + 0.03 * zc(0.0, INF);
  lane += 0.04 * zc(DECK_Z, INF);
  lane += 0.1 * exp(-sq((z - LANE_LEN - 0.4) / 1.6));
  if (SHEEN > 0.0 && z < DECK_Z) {
    float yRef = -a * (MASK_Z - z) / b;
    float spread = 0.02 + 0.035 * (MASK_Z - z);
    float g = exp(-sq((yRef - MASK_Y - STRIP_H / 2.0) / spread));
    float cosI = -a / sqrt(a * a + b * b);
    lane += SHEEN * g * (0.1 + 0.9 * pow(max(0.0, 1.0 - cosI), 5.0));
  }
  float c = zc(-0.05, 0.0);
  if (c > 0.0) lane = lane * (1.0 - c) + 0.03 * c;

  float fade = 1.0 - wxs / BOARD_W;
  bool grain = fade > 0.0 && GRAIN > 0.0;
  float amp = GRAIN * fade;
  float seamK = SEAMS * max(0.0, 1.0 - wxs / (BOARD_W * 0.5));
  int laneMat = z < 0.0 ? M_APPROACH : z < DECK_Z ? M_LANE : M_DECK;
  float ax = abs(x);
  tex = 1.0;
  shiny = false;
  mat = M_NONE;
  if (ax <= LANE_HW) {
    v = lane;
    shiny = true;
    mat = laneMat;
    if (grain) {
      float p = (x + LANE_HW) / BOARD_W;
      int bd = int(p);
      float g = 1.0;
      if (bd < 39) {
        int seg = int(z / 1.7 + BOARD_OFF[bd]);
        g = seg >= 0 && seg < ${BOARD_SEGS} ? 1.0 + amp * texelFetch(u_board, ivec2(seg, bd), 0).r : 1.0;
      }
      if (seamK > 0.0) {
        float fr = p - float(bd);
        float d = (fr < 0.5 ? fr : 1.0 - fr) * BOARD_W;
        if (d < wxs) g *= 1.0 - seamK * max(0.0, 1.0 - d / wxs) * min(1.0, 0.004 / wxs);
      }
      tex = g;
    }
    if (LANE_HW - ax < wxs) v += 0.12 * max(0.0, 1.0 - (LANE_HW - ax) / wxs);
  } else if (ax <= WALL_X) {
    float u = (ax - LANE_HW) / GUTTER_W;
    v = 0.015 + 0.1 * u * u;
    mat = M_GUTTER;
  } else {
    float xn = ax - WALL_X;
    v = xn < 0.1 ? 0.12 : xn < 0.1 + GUTTER_W ? 0.0 : 0.06;
    mat = M_SIDE;
  }

  float xl = x - wxs * 0.5;
  float xr = x + wxs * 0.5;
  // 球道上的記號：7 個箭頭、犯規線後 7 呎的定位點、34～40 呎的定位線
  if (z > 4.2 && z < 5.0) {
    for (int k = 1; k < 8; k++) {
      float back = ARROW_TIP - ARROW_STAGGER * abs(float(k - 4)) - z;
      if (back >= 0.0 && back <= ARROW_LEN) {
        float xa = LANE_HW - (5.0 * float(k) - 0.5) * BOARD_W;
        float hw = 0.05 * back / ARROW_LEN + 0.004;
        mark(v, mat, xa - hw, xa + hw, 1.0, 0.03, 0, xl, xr);
      }
    }
  }
  float cz = zc(2.1, 2.16);
  if (cz > 0.0) {
    for (int k = 0; k < 5; k++) {
      for (int sd = 0; sd < 2; sd++) {
        float xc = (sd == 0 ? 1.0 : -1.0) * (LANE_HW - (SPOT_N[k] - 0.5) * BOARD_W);
        mark(v, mat, xc - 0.45 * BOARD_W, xc + 0.45 * BOARD_W, cz, 0.03, 0, xl, xr);
      }
    }
  }
  cz = zc(10.4, 12.2);
  if (cz > 0.0) {
    for (int k = 0; k < 2; k++) {
      for (int sd = 0; sd < 2; sd++) {
        float xc = (sd == 0 ? 1.0 : -1.0) * (LANE_HW - (k == 0 ? 9.5 : 14.5) * BOARD_W);
        mark(v, mat, xc - 0.5 * BOARD_W, xc + 0.5 * BOARD_W, cz, 0.03, 0, xl, xr);
      }
    }
  }
  // 油痕、瞄準線
  if (u_oil && z > 0.0 && z < u_oilZ) {
    float tx = texelFetch(u_track, ivec2(min(u_trackN - 1, int(z / TRACK_DZ)), 0), 0).r;
    float cc = cover(tx - 0.03, tx + 0.03, xl, xr);
    v += OIL_LINE * cc;
    if (cc > 0.3 && mat == laneMat) mat = M_OIL;
  }
  if (u_guideOn) {
    float d = z - u_guide.y;
    if (d > 0.3 && d < u_guide.w) {
      float gx = u_guide.x + u_guide.z * d;
      float hw = max(0.008, 0.45 * wxs);
      mark(v, mat, gx - hw, gx + hw, 1.0, GUIDE_LINE * (1.0 - 0.45 * d / u_guide.w), M_GUIDE, xl, xr);
    }
  }
  // 球的影子（燈在球的左後上方，影子稍微偏右前）
  if (u_ball.y > 0.0) {
    float cx = u_ball.x + u_ball.y * 0.35;
    float czb = u_ball.z + u_ball.y * 0.45;
    if (abs(z - czb) < 0.13) {
      float d = length(vec2(x - cx, z - czb)) / BALL_R;
      if (d < 1.15) v *= 0.15 + 0.85 * max(0.0, (d - 0.65) / 0.5);
    }
  }
  if (z > DECK_Z - 0.7) {
    for (int k = 0; k < 10; k++) {
      // 瓶位的記號
      vec2 sp = SPOTS[k];
      float cs = zc(sp.y - 0.03, sp.y + 0.03);
      if (cs > 0.0) v *= 1.0 - 0.5 * cs * cover(sp.x - 0.03, sp.x + 0.03, xl, xr);
    }
    float halfW = u_cx - 0.5;
    for (int k = 0; k < ${MAX_SHADES}; k++) {
      if (k >= u_nshade) break;
      vec4 S0 = u_shade[3 * k];
      vec4 B = u_shade[3 * k + 1];
      vec4 S2 = u_shade[3 * k + 2];
      if (!(B.z < z && z < B.w)) continue;
      // CPU 版只算 colsLo(B.x)～colsHi(B.y) 那幾欄
      if (!(uu > floor((B.x - u_cam.x) / wx + halfW - 0.5) - 0.5 && uu < ceil((B.y - u_cam.x) / wx + halfW + 1.5) - 0.5)) continue;
      float ex = S0.z - S0.x;
      float ez = S0.w - S0.y;
      float ll = ex * ex + ez * ez;
      float pen = S2.z + 0.5 * wxs;
      float u = ll < 1e-9 ? 0.0 : clamp(((x - S0.x) * ex + (z - S0.y) * ez) / ll, 0.0, 1.0);
      float d = length(vec2(x - S0.x - u * ex, z - S0.y - u * ez));
      float r = PIN_RAD[int(u * float(PIN_N - 1))] + S2.y;
      float fv = smooth01((d - r + pen) / (2.0 * pen));
      if (fv < 1.0) v *= S2.x + (1.0 - S2.x) * fv;
    }
  }
}

// ── 球（ballHitter()）────────────────────────────────────────────
float stripE;
float stripX;

/** 反射方向看出去的亮度：前方的燈條最亮，球瓶區次之，地上是球道，上面是暗的天花板 */
float env(vec3 r) {
  if (r.z > 0.05) {
    float e = r.y / r.z;
    float hh = abs(r.x / r.z);
    if (hh < stripX) {
      float d = (e - stripE) / 0.025;
      if (d > -3.0 && d < 3.0) return 1.4 * exp(-d * d);
      if (e > -0.06 && e < stripE) return 0.35;
    }
  }
  if (r.y < 0.0) return 0.18;
  return 0.03 + 0.25 * max(0.0, r.y - 0.75) * 4.0;
}

float ballHit(vec3 d, bool mirror, out float hv, out float hs) {
  vec3 c = u_ball;
  if (mirror) c.y = -c.y; // 倒影 = 鏡射到地板下面的球
  vec3 o = u_cam - c;
  float cc = dot(o, o) - BALL_R * BALL_R;
  float b = dot(d, o);
  float disc = b * b - cc;
  if (disc < 0.0) return -1.0;
  float t = -b - sqrt(disc);
  if (t <= 0.0) return -1.0;
  vec3 n = (o + t * d) / BALL_R;
  if (mirror) {
    n.y = -n.y;
    d.y = -d.y;
  }
  float v = 0.05 + 0.65 * max(0.0, dot(n, L_BALL));
  float dn = dot(d, n);
  float fres = 0.08 + 0.92 * pow(max(0.0, 1.0 + dn), 5.0);
  v += GLOSS * fres * env(d - 2.0 * dn * n);
  if (!mirror) {
    vec3 h = L_BALL - d;
    float s = max(0.0, dot(n, h) / length(h));
    v += 0.9 * pow(s, 30.0);
  }
  if (n.y < -0.3) v *= 0.55 + 0.45 * max(0.0, (n.y + 0.9) / 0.6);
  // 指孔：曝光期間有幾個瞬間落在孔裡（孔裡是暗的，孔邊稍微亮一點）
  int nrot = mirror ? 1 : u_nrot;
  float total = 0.0;
  int inside = 0;
  for (int r = 0; r < ${MAX_ROTS}; r++) {
    if (r >= nrot) break;
    for (int k = 0; k < ${MAX_HOLES}; k++) {
      if (k >= u_nhole) break;
      vec3 w = u_holeB[k].xyz * u_rot[r];
      float cosR = u_holeB[k].w;
      float dt = dot(n, w);
      if (dt > cosR) {
        inside++;
        if ((dt - cosR) / (1.0 - cosR) <= 0.35) total += 0.08;
      }
    }
  }
  v = (v * float(nrot - inside) + total) / float(nrot);
  float pattern = 1.0;
  if (SWIRL > 0.0 && !mirror) {
    // 樹脂球面上的大理石花紋（換回球本身的座標，跟著球轉）
    float p = 0.0;
    for (int r = 0; r < ${MAX_ROTS}; r++) {
      if (r >= nrot) break;
      vec3 q = u_rot[r] * n;
      p += sin(4.0 * q.x + 2.2 * sin(3.0 * q.y + 1.7 * q.z) + 1.3 * q.z);
    }
    pattern = 1.0 - SWIRL * (0.5 + 0.5 * p / float(nrot));
  }
  hv = v;
  hs = pattern;
  return t;
}

// ── 球瓶（pinHitter()、pinHitterExact()）：繞著中心軸的旋轉體 ─────────────
// 表面一點的亮度（pinShade()）
float pinShade(vec3 d, vec3 n, float hh, bool mirror, bool grounded, out int hm) {
  if (mirror) {
    n.y = -n.y;
    d.y = -d.y;
  }
  float lam = max(0.0, dot(n, L_PIN));
  vec3 hv3 = normalize(L_PIN - d);
  float v = 0.08 + 0.8 * lam + 0.45 * pow(max(0.0, dot(n, hv3)), 25.0);
  float rim = 1.0 + dot(d, n); // 白色亮面塑膠：輪廓附近映出周圍的燈光
  v += 0.18 * rim * rim * rim * rim;
  bool stripe = STRIPE0 < hh && hh < STRIPE1;
  if (stripe) v *= 0.45;
  if (grounded && hh < 0.05) v *= 0.55 + 0.45 * hh / 0.05;
  hm = stripe ? M_STRIPE : M_PIN;
  return v;
}

// pinHitterExact()：瓶身的每一截圓錐直接解方程式，從視線上離中心軸最近的地方開始量（32 位元也算得準）
float pinHitExact(vec3 d, vec3 w, vec3 u, bool mirror, bool grounded, out float hv, out int hm) {
  float e = dot(u, w);
  float b = dot(d, u);
  float dd = dot(d, w);
  float a2 = 1.0 - b * b;
  float to = a2 > 1e-4 ? (e * b - dd) / a2 : (abs(b) > 1e-9 ? (PIN_H / 2.0 - e) / b : -dd);
  vec3 p = w + to * d;
  float ho = dot(p, u);
  vec3 q = p - ho * u;
  vec3 vv = d - b * u;
  float a0 = dot(q, q);
  float a1 = dot(q, vv);
  float r2max = PIN_RMAX * PIN_RMAX;
  float hLo = -1e9;
  float hHi = 1e9;
  if (a2 > 1e-9) {
    float disc = a1 * a1 - a2 * (a0 - r2max);
    if (disc < 0.0) return -1.0;
    float sq = sqrt(disc);
    float h0 = ho + b * ((-a1 - sq) / a2);
    float h1 = ho + b * ((-a1 + sq) / a2);
    hLo = min(h0, h1);
    hHi = max(h0, h1);
  } else if (a0 >= r2max) return -1.0;
  float best = 1e30;
  int seg = -2;
  for (int k = 0; k < PIN_NP - 1; k++) {
    float g0 = PIN_PH[k];
    float g1 = PIN_PH[k + 1];
    if (g1 < hLo || g0 > hHi) continue;
    float r0 = PIN_PR[k];
    float sl = (PIN_PR[k + 1] - r0) / (g1 - g0);
    float c0 = r0 + sl * (ho - g0);
    float c1 = sl * b;
    float qa = a2 - c1 * c1;
    float qb = a1 - c0 * c1;
    float qc = a0 - c0 * c0;
    float t1;
    float t2;
    if (abs(qa) < 1e-12) {
      if (abs(qb) < 1e-12) continue;
      t1 = -qc / (2.0 * qb);
      t2 = t1;
    } else {
      float disc = qb * qb - qa * qc;
      if (disc < 0.0) continue;
      float sq = sqrt(disc);
      t1 = (-qb - sq) / qa;
      t2 = (-qb + sq) / qa;
      if (t1 > t2) {
        float tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
    }
    for (int r = 0; r < 2; r++) {
      float tau = r == 0 ? t1 : t2;
      float t = to + tau;
      if (t <= 0.0 || t >= best) continue;
      float h = ho + b * tau;
      if (h < g0 || h > g1) continue;
      best = t;
      seg = k;
      break;
    }
  }
  // 平的瓶底
  if (abs(b) > 1e-9) {
    float tau = -ho / b;
    float t = to + tau;
    if (t > 0.0 && t < best && a2 * tau * tau + 2.0 * a1 * tau + a0 <= PIN_PR[0] * PIN_PR[0]) {
      best = t;
      seg = -1;
    }
  }
  if (seg == -2) return -1.0;
  float tau = best - to;
  float hh = ho + b * tau;
  vec3 n;
  if (seg < 0) {
    n = -u;
  } else {
    vec3 rr = q + tau * vv;
    float rl = length(rr);
    if (rl == 0.0) rl = 1.0;
    float g0 = PIN_PH[seg];
    float g1 = PIN_PH[seg + 1];
    float fr = clamp((hh - g0) / (g1 - g0), 0.0, 1.0);
    float sl = PIN_VS[seg] + (PIN_VS[seg + 1] - PIN_VS[seg]) * fr;
    n = normalize(rr / rl - u * sl);
  }
  hv = pinShade(d, n, hh, mirror, grounded, hm);
  return best;
}

float pinHit(vec3 d, int k, bool mirror, out float hv, out int hm) {
  vec4 F = u_pinFoot[k];
  vec4 A = u_pinAxis[k];
  vec3 foot = F.xyz;
  vec3 u = A.xyz;
  bool grounded = F.w > 0.5 && !mirror;
  if (mirror) {
    foot.y = -foot.y;
    u.y = -u.y;
  }
  vec3 w = u_cam - foot;
  if (u_exactPins) return pinHitExact(d, w, u, mirror, grounded, hv, hm);
  float e = dot(u, w);
  float b = dot(d, u);
  float dd = dot(d, w);
  float den = 1.0 - b * b;
  if (den < 1e-4) return -1.0;
  float h = clamp((e - b * dd) / den, 0.0, PIN_H); // 最接近的地方在瓶身的哪個高度
  float s = h * b - dd;
  vec3 q = w + s * d - h * u;
  float dist2 = dot(q, q);
  int ki = int(h / PIN_H * float(PIN_N - 1));
  float r = PIN_RAD[ki];
  if (dist2 >= r * r) return -1.0;
  float t = s - sqrt(r * r - dist2) / sqrt(den);
  if (t <= 0.0) return -1.0;
  vec3 p = w + t * d;
  float hh = dot(p, u);
  vec3 rr = p - hh * u;
  float rl = length(rr);
  if (rl == 0.0) rl = 1.0;
  vec3 n = normalize(rr / rl - u * PIN_SLOPE[ki]);
  hv = pinShade(d, n, hh, mirror, grounded, hm);
  return t;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy); // 第幾個取樣點（列從上面數）
  ivec2 cell = p / u_sub;
  float SXf = float(u_sub.x);
  float SYf = float(u_sub.y);
  float xs = (float(p.x) + 0.5) / SXf; // 在畫面上的位置（欄、列，連續的）
  float ys = (float(p.y) + 0.5) / SYf;
  vec2 ab = rowDir(ys);
  float a = ab.x;
  float b = ab.y;
  vec2 e0 = rowDir(float(p.y) / SYf); // 這個取樣點的上下邊緣
  vec2 e1 = rowDir(float(p.y + 1) / SYf);
  float s = (xs - u_cx) * u_dsx;
  float dlen = sqrt(s * s + a * a + b * b);
  vec3 dir = vec3(s, a, b) / dlen;
  float ox = u_cam.x;
  float oy = u_cam.y;
  float oz = u_cam.z;

  // 背景（drawBackground()）：地板、球坑底、遮板、後面的布幕
  float best = INF;
  int kind = 0; // 1 地板、2 暗的、3 遮板
  float maskLit = 0.0;
  if (a < -1e-9) {
    float t = -oy / a;
    if (oz + t * b < u_pitZ) {
      best = t;
      kind = 1;
    } else {
      t = (PIT_Y - oy) / a;
      if (oz + t * b < u_backZ) {
        best = t;
        kind = 2; // 球坑底
      }
    }
  }
  if (b > 1e-9) {
    float t = (MASK_Z - oz) / b;
    if (t < best) {
      float y = oy + t * a;
      float yHi = e0.y > 1e-9 ? oy + t * b / e0.y * e0.x : INF; // 這個取樣點在遮板上涵蓋的高度
      float yLo = e1.y > 1e-9 ? oy + t * b / e1.y * e1.x : -INF;
      float lit;
      if (yHi - yLo > STRIP_H * 0.4) {
        // 燈條不到兩三個取樣點高：只點亮燈條中線落在的那一個（才不會被拆開變糊）
        lit = yLo <= MASK_Y + STRIP_H / 2.0 && MASK_Y + STRIP_H / 2.0 < yHi ? 1.0 : 0.0;
      } else {
        lit = cover(MASK_Y, MASK_Y + STRIP_H, yLo, yHi);
      }
      if ((y >= MASK_Y || lit > 0.05) && yLo <= MASK_Y + 1.4) {
        best = t;
        kind = 3;
        maskLit = min(1.0, lit);
      }
    }
    t = (u_backZ - oz) / b; // 球坑後面的布幕
    if (t < best && PIT_Y <= oy + t * a && oy + t * a <= MASK_Y + 1.4) {
      best = t;
      kind = 2;
    }
  }

  float v = 0.0;
  float tex = 1.0;
  float depth = INF;
  bool shiny = false;
  int mat = M_NONE;
  float wx = best * u_dsx; // 一格在那裡多寬（公尺）
  if (kind == 1) {
    floorAt(best, a, b, ox + best * s, wx, wx / SXf, xs - 0.5, e0, e1, v, tex, shiny, mat);
    depth = best * dlen;
  } else if (kind != 0) {
    mat = kind == 3 ? M_MASK : M_DARK;
    depth = best * dlen;
    if (kind == 3 && maskLit > 0.0) {
      float xc = ox + best * s;
      if (xc >= -WALL_X && xc < WALL_X) {
        v = 0.95 * maskLit;
        mat = M_LIGHT;
      }
    }
  }
  // 球瓶區兩側的擋板
  if (abs(s) >= 1e-9) {
    float t = ((s > 0.0 ? WALL_X : -WALL_X) - ox) / s;
    if (t > 0.0 && t < best) {
      float y = oy + t * a;
      float z = oz + t * b;
      if (y >= 0.0 && y <= KICK_H && z >= KICK_Z && z <= u_backZ) {
        v = 0.03 + 0.04 * exp(-sq((z - LANE_LEN - 0.4) / 1.6));
        if (mod(z - KICK_Z, 0.5) < t * dlen * u_dsx * 2.0 / SXf) v *= 0.4; // 擋板的接縫
        depth = t * dlen;
        shiny = false;
        tex = 1.0;
        mat = M_KICK;
      }
    }
  }

  // 倒影：只畫在球道表面上
  float distMask = max(0.5, MASK_Z - u_ball.z);
  stripE = (MASK_Y + STRIP_H / 2.0 - u_ball.y) / distMask;
  stripX = WALL_X / distMask;
  float hv;
  float hs;
  int hm;
  if (shiny && REFLECT > 0.0) {
    float base = v;
    float rdepth = INF;
    if (u_ballMirror && inBox(cell, u_ballBoxM)) {
      float t = ballHit(dir, true, hv, hs);
      if (t > 0.0 && t < rdepth) {
        rdepth = t;
        v = base + (hv - base) * REFLECT;
      }
    }
    for (int k = 0; k < ${MAX_PINS}; k++) {
      if (k >= u_npin) break;
      if (u_pinAxis[k].w < 0.5 || !inBox(cell, u_pinBoxM[k])) continue;
      float t = pinHit(dir, k, true, hv, hm);
      if (t > 0.0 && t < rdepth) {
        rdepth = t;
        v = base + (hv - base) * REFLECT;
      }
    }
  }

  // 球和球瓶
  int oid = 0;
  if (inBox(cell, u_ballBox)) {
    float t = ballHit(dir, false, hv, hs);
    if (t > 0.0 && t < depth) {
      depth = t;
      v = hv;
      tex = hs;
      oid = 1;
      mat = M_BALL;
    }
  }
  for (int k = 0; k < ${MAX_PINS}; k++) {
    if (k >= u_npin) break;
    if (!inBox(cell, u_pinBox[k])) continue;
    float t = pinHit(dir, k, false, hv, hm);
    if (t > 0.0 && t < depth) {
      depth = t;
      v = hv;
      tex = 1.0;
      oid = 2 + k;
      mat = hm;
    }
  }
  o = uvec4(uint(clamp(v, 0.0, 7.99) * V_SCALE + 0.5), uint(clamp(tex, 0.0, 3.99) * T_SCALE + 0.5), uint(mat), uint(oid));
}`

// ── cell：取樣點 → 字、顏色、光 ──────────────────────────────────
export const CELL_FRAG = HEAD + `
${MATS}
uniform usampler2D u_field;
uniform ivec2 u_off;       // 這一格的取樣點在 u_field 的第幾格（望遠小窗另外一張）
uniform sampler2D u_over;  // 疊上去的字（每格 RGBA：字碼、東西、灰階、旗標）
uniform sampler2D u_ramp;  // RES + 1：亮度字、亮度、墨水量曲線
uniform sampler2D u_shape; // 形狀比對的字：第 0、1 列是 8 個區域的墨水，第 2 列是字的編號
uniform sampler2D u_ink;   // 每個字的墨水量
uniform int u_nShape;
uniform int u_firstInk;
uniform int u_look;        // 0 彩色、1 灰階、2 單色
uniform vec3 u_pal[32];    // 每種東西的顏色（0～255）
layout(location = 0) out vec4 oCell; // 字的編號、東西
layout(location = 1) out vec4 oRgb;
layout(location = 2) out vec4 oGlow; // 這一格發的光（還沒模糊）

const float RES = ${f(RES)};
const float VMAX = ${f(VMAX)};
const float V_SCALE = ${f(V_SCALE)};
const float T_SCALE = ${f(T_SCALE)};

int level(float v) { return min(int(RES), max(0, int(v * (RES / VMAX)))); }

/** 用形狀挑的字的亮度（core/hifi.ts 的 edgeTone()） */
float edgeTone(float v) { return 0.35 + 0.65 * pow(clamp(v, 0.0, 1.0), 0.55); }

void put(int g, int mt, vec3 col, float k) {
  vec3 rgb;
  if (u_look == 2) {
    rgb = vec3(229.0);
    k = 0.9;
  } else if (u_look == 1) {
    rgb = vec3(min(255.0, 255.0 * k));
  } else {
    rgb = min(vec3(255.0), col * k);
  }
  float light = min(1.5, texelFetch(u_ink, ivec2(g, 0), 0).r * k);
  oCell = vec4(float(g), float(mt), 0.0, 0.0) / 255.0;
  oRgb = vec4(floor(rgb) / 255.0, 1.0);
  float L = (light - ${f(GLOW.threshold)}) / ${f(1 - GLOW.threshold)};
  oGlow = L <= 0.0 ? vec4(0.0) : vec4(u_look == 0 ? L * u_pal[mt] / 255.0 : vec3(L), 1.0);
}

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  ivec2 fc = c - u_off;
  float sv[8];
  float st[8];
  int sm[8];
  float sum = 0.0;
  float tsum = 0.0;
  float lo = 1e30;
  float hi = -1e30;
  int best = 0;
  bool mixed = false;
  bool solid = false;
  int o0 = 0;
  int lane = 0;
  bool obj = false; // 有球或球瓶
  for (int s = 0; s < 8; s++) {
    uvec4 F = texelFetch(u_field, ivec2(fc.x * 2 + (s & 1), fc.y * 4 + (s >> 1)), 0);
    float v = float(F.r) / V_SCALE;
    float tx = float(F.g) / T_SCALE;
    int m = int(F.b);
    int ob = int(F.a);
    if (u_look == 2) v *= 0.5 + 0.5 * tx; // 單色：木紋只算一半（跟 render.ts 一樣，才不會到處跳字）
    sv[s] = v;
    st[s] = tx;
    sm[s] = m;
    sum += v;
    tsum += tx;
    if (v < lo) lo = v;
    if (v > hi) {
      hi = v;
      best = s;
    }
    if (s == 0) o0 = ob;
    else if (ob != o0) mixed = true;
    if (ob != 0 && v > 0.0) solid = true;
    if (ob != 0) obj = true;
    if (m == M_LANE) lane++;
  }
  float vq = sum / 8.0;
  float tq = u_look == 2 ? 1.0 : tsum / 8.0;
  int mt = sm[best];
  vec3 pc = u_pal[mt];

  // 疊上去的字（大字、箭頭的 ^ 只疊在看得到球道的格子、望遠小窗的框和瞄準箭頭、箭頭周圍不是球和球瓶的地方塗黑）：照字面畫
  vec4 O = texelFetch(u_over, c, 0);
  int flags = int(O.a * 255.0 + 0.5);
  if ((flags & 1) != 0 && ((flags & 2) == 0 || lane * 2 >= 8) && ((flags & 4) == 0 || !obj)) {
    int g = int(O.r * 255.0 + 0.5) - 32;
    int om = int(O.g * 255.0 + 0.5);
    put(max(0, g), om, u_pal[om], O.b);
    return;
  }

  bool edge = hi > 0.05 && (mixed || hi - lo > max(${f(EDGE_T)}, ${f(EDGE_REL)} * hi));
  if (!edge) {
    vec4 R = texelFetch(u_ramp, ivec2(level(vq), 0), 0);
    int g = int(R.r + 0.5);
    float k = R.g;
    if (g == 0 && solid && vq > 0.0) {
      g = u_firstInk; // 球和球瓶再暗也至少畫一個字
      k = 0.3;
    }
    put(g, mt, pc, k * tq);
    return;
  }
  // 細分的格子：2 × 4 個取樣點的形狀 → 最像的字
  float t[8];
  float M = 0.0;
  for (int s = 0; s < 8; s++) {
    t[s] = texelFetch(u_ramp, ivec2(level(sv[s]), 0), 0).b;
    M = max(M, t[s]);
  }
  if (M <= 0.0) {
    put(0, mt, vec3(0.0), 0.0);
    return;
  }
  for (int s = 0; s < 8; s++) t[s] = t[s] > 0.0 ? M * pow(t[s] / M, ${f(CONTRAST)}) : 0.0;
  vec4 t0 = vec4(t[0], t[1], t[2], t[3]);
  vec4 t1 = vec4(t[4], t[5], t[6], t[7]);
  int bk = 0;
  float bd = 1e30;
  for (int k = 0; k < ${GLYPH_N}; k++) {
    if (k >= u_nShape) break;
    vec4 e0 = t0 - texelFetch(u_shape, ivec2(k, 0), 0);
    vec4 e1 = t1 - texelFetch(u_shape, ivec2(k, 1), 0);
    float d = dot(e0, e0) + dot(e1, e1);
    if (d < bd) {
      bd = d;
      bk = k;
    }
  }
  int g = int(texelFetch(u_shape, ivec2(bk, 2), 0).r + 0.5);
  if (g == 0) {
    if (solid && vq > 0.0) put(u_firstInk, mt, pc, 0.3 * tq);
    else put(0, mt, vec3(0.0), 0.0);
    return;
  }
  // 顏色、亮度：字的墨水落在哪幾個取樣點就用那幾個的；東西（光暈的顏色）是墨水最多、最亮的那個取樣點的
  vec4 D0 = texelFetch(u_shape, ivec2(bk, 0), 0);
  vec4 D1 = texelFetch(u_shape, ivec2(bk, 1), 0);
  float D[8] = float[8](D0.x, D0.y, D0.z, D0.w, D1.x, D1.y, D1.z, D1.w);
  float ws = 0.0;
  float vs = 0.0;
  float ts = 0.0;
  vec3 col = vec3(0.0);
  int bs = 0;
  float bw = -1.0;
  for (int s = 0; s < 8; s++) {
    float w = D[s] + 1e-3;
    ws += w;
    vs += w * sv[s];
    ts += w * (u_look == 2 ? 1.0 : st[s]);
    col += w * u_pal[sm[s]];
    if (w * sv[s] > bw) {
      bw = w * sv[s];
      bs = s;
    }
  }
  put(g, sm[bs], col / ws, edgeTone(vs / ws) * ts / ws);
}`

// ── blur：光暈 ─────────────────────────────────────────────────────
export const BLUR_FRAG = HEAD + `
uniform sampler2D u_src;
uniform ivec2 u_dir;
uniform int u_r;
uniform ivec2 u_size;
uniform float u_gain; // 最後一次乘上光暈的強度（之後存成 8 位元，超過 1 的切掉）
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 s = vec3(0.0);
  for (int k = -4; k <= 4; k++) {
    if (k < -u_r || k > u_r) continue;
    ivec2 q = p + u_dir * k;
    if (q.x < 0 || q.y < 0 || q.x >= u_size.x || q.y >= u_size.y) continue;
    s += texelFetch(u_src, q, 0).rgb;
  }
  o = vec4(s / float(2 * u_r + 1) * u_gain, 1.0);
}`

/** 每格的取樣點數（core/hifi.ts 的 SN；shader 裡寫死 8 個） */
export const SAMPLES = SN
