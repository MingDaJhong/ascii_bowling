# CLAUDE.md

ASCII 保齡球的網頁版：把 `../ASCII_animation`（Python 終端機版）移植成 TypeScript＋Canvas 2D，部署到 GitHub Pages。說明、操作、結構、之後的計畫都在 [README.md](README.md)。

## 指令

- 套件管理用 **pnpm**（不要用 npm，不要產生 `package-lock.json`）
- `pnpm dev`／`pnpm test`／`pnpm run build`（含 `tsc --noEmit`）／`pnpm typecheck`
- `pnpm fixtures`：跑 Python 版重新產生 `tests/fixtures/*.json`（需要 `../ASCII_animation`，或設 `ASCII_ANIMATION_PY`）

## 規則

### `src/core/` 是 Python 版的一對一移植

- 改了 `src/core/` 一定要跑 `pnpm test`；測試是跟 Python 版逐格比對，**不要為了讓測試過而放寬容許誤差**，要找出哪裡跟 Python 不一樣
- Python 的寫法要用 `src/core/py.ts` 的對應函式，不能直接換成 JS 的：
  - `round(x)` → `pyRound(x)`（銀行家捨入），`round(x, 2)` → `round2(x)`
  - `a % b` → `pyMod(a, b)`（負數的結果不一樣）
  - `int(x)` → `Math.trunc(x)`（不是 `Math.floor`）
  - `sum(...)` → `pySum(...)`（Python 3.12 起是補償求和）
  - `x ** 2` → `x * x`；`math.radians(d)` → `radians(d)`（乘法順序會影響最後一位）
  - `random` → `PyRandom`（同種子同亂數）；**亂數的取用順序要跟 Python 一模一樣**，多取或少取一次後面全部都會不同
- 例外：`src/core/match.ts`（一般比賽的十格制計分）是網頁版才有的，沒有 Python 對照，測試在 `tests/match.test.ts`；它只透過 `Rules` 介面接到 `Game`，不要為了它去改 `game.ts`
- `src/core/` 不能碰 DOM、`window`、`performance` 以外的瀏覽器 API（測試在 Node 跑）
- 網頁版刻意跟 Python 版不同的地方（`Frame` 的 `fitAspect`、HUD 改用 HTML）要在 README 的「跟 Python 版的關係」記下來

### 畫面和輸入

- 每一格的迴圈（`main.ts` → `scene.frame()` → `core` → `screen.draw()`）不要用框架、不要每格建立大量物件；HTML 文字層用 `setText()`，內容有變才改
- 新的操作要同時想鍵盤和觸控：觸控按鈕用 `bindButton()`（碰到就觸發），出手時間用事件的 `timeStamp`（`eventTime()`）
- 觸控的遊戲畫面是「拖曳調整、點一下確定」（`bindDrag()`），畫面上只留「返回」、「換球」兩個按鈕，不常用的功能放進右上角「選單」的彈窗；不要再加常駐的按鈕把畫面擠小
- 版面有兩種（`data-layout`：`overlay`／`portrait`），再乘上鍵盤／觸控（`<html data-input>`），改 CSS 時四種組合都要看；手機測試用 `pnpm dev --host`

### 其他

- 註解、文件、介面文字用繁體中文，口吻跟現有的一樣（白話、說明為什麼）
- 部署：推到 `main` 由 `.github/workflows/deploy.yml` 自動發佈；`vite.config.ts` 的 `base: './'` 不要改成絕對路徑
- 之後的計畫（顏色／光暈、CRT shader、Three.js）寫在 README 的「之後的計畫」，做之前先看那裡
