"""產生測試用的對照資料：直接跑原本的 Python 版（終端機版），把結果存成 JSON，給 tests/ 裡的 TS 測試比對。

用法（在專案根目錄）：
    pnpm fixtures
    # 或指定 Python 版的位置（預設是旁邊的 ../ASCII_animation）
    ASCII_ANIMATION_PY=/path/to/ASCII_animation python3 scripts/make_fixtures.py

只有改了 Python 版、或改了這個檔案才需要重新產生；產生出來的 tests/fixtures/*.json 要一起 commit。
"""
import json
import math
import os
import pathlib
import random
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
PY_SRC = pathlib.Path(os.environ.get("ASCII_ANIMATION_PY", ROOT.parent / "ASCII_animation")).resolve()
OUT = ROOT / "tests" / "fixtures"
sys.path.insert(0, str(PY_SRC))

from bowling import balls, demo, game, physics, render, replay, world  # noqa: E402
from bowling.balls import BALL_TYPES  # noqa: E402
from bowling.physics import ALL_PINS, approach, lane_oil, play  # noqa: E402
from bowling.render import Frame, View  # noqa: E402

TONE_BASE = 231


def tone_text(rows):
    """灰階色碼壓成一個字一格：231~255 → 'A'~'Y'，None（預設顏色）→ '.'。"""
    return ["".join("." if c is None else chr(c - TONE_BASE + 65) for c in trow) for trow in rows.tone]


def dump(name, data):
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{name}.json"
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    print(f"{path.relative_to(ROOT)}  {path.stat().st_size // 1024} KB")


# ── 亂數 ─────────────────────────────────────────────────────────
def make_random():
    cases = []
    for seed in (0, 1, 42, 123456789, 2 ** 64 + 7):
        rng = random.Random(seed)
        ops = []
        for _ in range(3):
            ops.append(["random", rng.random()])
            ops.append(["gauss", rng.gauss(0.0, 1.0)])
            ops.append(["uniform", rng.uniform(-3, 5)])
            ops.append(["choice", rng.choices(["HOOK", "UFO"], [0.65, 0.35])[0]])
            ops.append(["gauss2", rng.gauss(2.0, 0.5)])
        ops += [["random", rng.random()] for _ in range(400)]   # 超過 624 個字，會重新產生一次狀態
        cases.append({"seed": str(seed), "ops": ops})
    dump("random", cases)


# ── 球道、球瓶 ───────────────────────────────────────────────────
def make_world():
    dump("world", {
        "PIN_RAD": world.PIN_RAD, "PIN_SLOPE": world.PIN_SLOPE, "PIN_RMAX": world.PIN_RMAX,
        "SPOTS": world.SPOTS, "L_BALL": world.L_BALL, "L_PIN": world.L_PIN,
        "hash01": [[n, world.hash01(n)] for n in (0, 1, 2, 39, 7919 * 39 + 139, 123456, 2 ** 31, 2 ** 32 + 5)],
        "board_of": [[x, world.board_of(x)] for x in (-0.6, -0.527, -0.3, 0.0, 0.0135, 0.027, 0.2, 0.527)],
        "board_x": [[b, world.board_x(b)] for b in (1, 5, 20, 35, 39)],
        "holes": [list(h) for h in balls.FINGER_HOLES],
    })


# ── 物理 ─────────────────────────────────────────────────────────
PHYSICS_CASES = [  # (球種, 站位, 方向, 力道, 種子, 擺了哪些瓶)
    (0, 20, 0.7, 0.62, 1, ALL_PINS),
    (1, 18, 0.0, 0.5, 2, ALL_PINS),
    (2, 11, 1.2, 0.7, 3, ALL_PINS),
    (3, 11, 2.2, 0.8, 4, ALL_PINS),
    (4, 28, -1.8, 0.66, 5, ALL_PINS),
    (0, 20, 0.7, 0.95, 6, ALL_PINS),
    (1, 30, -2.5, 0.3, 7, ALL_PINS),
    (2, 6, 3.0, 1.0, 8, ALL_PINS),
    (1, 3, 0.0, 0.5, 9, ALL_PINS),           # 一出手就掉溝
    (0, 20, 0.6, 0.6, 10, (6, 9)),           # 只擺 7、10 號瓶
    (2, 12, 1.4, 0.0, 11, (1, 2, 4, 7, 8)),
    (4, 27, -1.6, 0.4, 12, ALL_PINS),
]


def ball_state(b):
    return [b.x, b.y, b.z, b.vx, b.vy, b.vz, b.wx, b.wy, b.wz, list(b.q), b.gutter, b.gutter_z]


def simulate(case):
    kind, board, aim, power, seed, standing = case
    rng = random.Random(seed)
    bt = BALL_TYPES[kind]
    th = bt.throw(power, rng)
    oil = lane_oil(rng)
    start = approach(th.ball(world.board_x(board), math.radians(aim)), oil)
    rec = play(start, oil, rng, standing)
    return bt, th, oil, start, rec


def make_physics():
    out = []
    for case in PHYSICS_CASES:
        bt, th, oil, start, rec = simulate(case)
        n = len(rec.balls)
        picks = sorted({0, n // 8, n // 4, n // 2, 3 * n // 4, n - 1})
        out.append({
            "case": list(case[:5]) + [list(case[5])],
            "throw": [th.speed, th.rev, th.axis, th.tilt, th.loft, th.dx, th.dangle],
            "oil": oil,
            "approach": {"ball": ball_state(start.ball), "t": start.t, "step": start.step, "n": len(start.balls)},
            "rec": {"n": n, "t_hit": rec.t_hit, "down": rec.down, "t_down": rec.t_down, "t_end": rec.t_end,
                    "gutter": rec.gutter, "track_n": len(rec.track)},
            "frames": [{"i": i, "ball": list(rec.balls[i][:3]) + [list(rec.balls[i][3])],
                        "poses": [None if p is None else [list(p[0]), list(p[1])] for p in rec.poses[i]]}
                       for i in picks],
        })
    dump("physics", out)


# ── 畫面 ─────────────────────────────────────────────────────────
def view_json(v):
    return {"cam": list(v.cam), "ball": list(v.ball), "rots": [list(m) for m in v.rots],
            "poses": [None if p is None else [list(p[0]), list(p[1])] for p in v.poses],
            "holes": [[list(h[0]), h[1]] for h in v.holes],
            "oil": None if v.oil is None else [v.oil[0], list(v.oil[1])],
            "guide": None if v.guide is None else list(v.guide)}


def make_render():
    views = []
    # 瞄準時的畫面
    for kind, board, aim, W, H in ((0, 20, 0.0, 120, 36), (2, 11, 1.2, 160, 48), (4, 30, -2.0, 80, 24)):
        x0 = world.board_x(board)
        guide = (x0, world.BALL_Z0, math.tan(math.radians(aim)), game.GUIDE_LEN)
        v = View(replay.aim_camera(x0), (x0, world.BALL_R, world.BALL_Z0), [render.IDENTITY],
                 physics.rack_poses(ALL_PINS), BALL_TYPES[kind].holes, guide=guide)
        views.append((f"aim-{kind}-{board}", v, W, H))
    # 球滾動、撞瓶的畫面
    for ci, fracs in ((0, (0.05, 0.3, 0.55, 0.62, 0.7, 0.85, 0.99)), (3, (0.5, 0.66, 0.8)), (8, (0.4, 0.9)),
                      (9, (0.6, 0.75))):
        bt, th, oil, start, rec = simulate(PHYSICS_CASES[ci])
        rp = replay.Replay(rec, bt)
        for f in fracs:
            views.append((f"roll-{ci}-{f}", rp.view(rp.length * f), 120, 36))
    out = []
    for k, (name, v, W, H) in enumerate(views):
        for tone in (True, False) if k % 3 == 0 else (True,):
            rows = render.render(Frame(W, H), v, tone)
            item = {"name": name, "W": W, "H": H, "tone": tone, "view": view_json(v),
                    "lines": ["".join(r) for r in rows]}
            if tone:
                item["tones"] = tone_text(rows)
            out.append(item)
    dump("render", out)


# ── 遊戲流程 ─────────────────────────────────────────────────────
class Clock:
    def __init__(self):
        self.t = 100.0

    def __call__(self):
        return self.t


GAME_SCRIPT = [  # 每一球：(按鍵, 時間差) …；"wait" = 等到這一球播完
    [("left", 0.1), ("left", 0.1), ("tab", 0.1), ("space", 0.1), ("right", 0.1), ("right", 0.1),
     ("right", 0.1), ("space", 0.2), ("space", 0.1), ("space", 0.73), ("wait", 0), ("space", 0.1)],
    [("tab", 0.1), ("tab", 0.1), ("right", 0.1)] + [("right", 0.05)] * 8 + [("space", 0.1)]
    + [("right", 0.05)] * 12 + [("space", 0.1), ("backspace", 0.3), ("left", 0.1), ("enter", 0.2), ("enter", 1.9),
                               ("space", 0.3), ("space", 0.6), ("wait", 0), ("enter", 0.1)],
    [("c", 0.1), ("tab", 0.1), ("tab", 0.1), ("left", 0.1)] + [("left", 0.05)] * 9
    + [("space", 0.1)] + [("left", 0.05)] * 20 + [("esc", 0.1), ("space", 0.1), ("space", 0.1), ("space", 2.4),
                                                ("wait", 0), ("q", 0.1)],
]


def make_game():
    clock = Clock()
    g = game.Game(random.Random(2024), clock=clock)
    events, states = [], []
    for shot in GAME_SCRIPT:
        for key, dt in shot:
            clock.t += dt
            if key == "wait":
                clock.t = g.t0 + g.replay.length + game.RESULT_DELAY + 0.01
                g.update(clock.t)
            else:
                g.handle(key, clock.t)
            events.append([key, clock.t])
            states.append({"phase": g.phase, "board": g.board, "aim": g.aim, "type": g.ball_type.key,
                           "power": g.power, "tone": g.tone, "done": g.done, "n": len(g.history)})
    shots = [{"type": r.ball_type.key, "board": r.board, "aim": r.aim, "power": r.power, "knocked": r.knocked,
              "left": r.left, "strike": r.strike, "gutter": r.gutter,
              "speed": r.throw.speed, "rev": r.throw.rev} for r in g.history]
    meter = [[t, game.power_meter(t)] for t in [k * 0.013 for k in range(400)]]
    dump("game", {"seed": 2024, "t0": 100.0, "events": events, "states": states, "shots": shots, "meter": meter})


def make_demo():
    out = []
    for seed in range(4):
        rng = random.Random(seed)
        shots = []
        for _ in range(2):
            s = demo.DemoShot(rng)
            shots.append({"type": s.ball_type.key, "speed": s.throw.speed, "rev": s.throw.rev, "length": s.length,
                          "t_strike": s.t_strike, "n": len(s.replay.rec.balls)})
        out.append({"seed": seed, "shots": shots})
    dump("demo", out)


if __name__ == "__main__":
    print(f"Python 版：{PY_SRC}")
    make_random()
    make_world()
    make_physics()
    make_render()
    make_game()
    make_demo()
