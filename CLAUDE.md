# CLAUDE.md

ASCII 保齡球的網頁版：把 `../ASCII_animation`（Python 終端機版）移植成 TypeScript＋Canvas 2D，部署到 GitHub Pages。說明、操作、結構、之後的計畫都在 [README.md](README.md)。

## 指令

- 套件管理用 **pnpm**（不要用 npm，不要產生 `package-lock.json`）
- `pnpm dev`／`pnpm test`／`pnpm run build`（含 `tsc --noEmit`）／`pnpm typecheck`
- `pnpm fixtures`：跑 Python 版重新產生 `tests/fixtures/*.json`（需要 `../ASCII_animation`，或設 `ASCII_ANIMATION_PY`）
- `pnpm carry [pins|balls]`：全倒率量測（瓶區跟 USBC 實測比、各球種多容易全倒），改物理前後各跑一次比較；`pnpm carry pins E_PIN=0.6` 可以不改程式試 `DECK` 的別的值，`N=` 改每格球數

## 規則

### `src/core/` 大部分是 Python 版的一對一移植

- 改了 `src/core/` 一定要跑 `pnpm test`；測試是跟 Python 版逐格比對，**不要為了讓測試過而放寬容許誤差**，要找出哪裡跟 Python 不一樣
- Python 的寫法要用 `src/core/py.ts` 的對應函式，不能直接換成 JS 的：
  - `round(x)` → `pyRound(x)`（銀行家捨入），`round(x, 2)` → `round2(x)`
  - `a % b` → `pyMod(a, b)`（負數的結果不一樣）
  - `int(x)` → `Math.trunc(x)`（不是 `Math.floor`）
  - `sum(...)` → `pySum(...)`（Python 3.12 起是補償求和）
  - `x ** 2` → `x * x`；`math.radians(d)` → `radians(d)`（乘法順序會影響最後一位）
  - `random` → `PyRandom`（同種子同亂數）；**亂數的取用順序要跟 Python 一模一樣**，多取或少取一次後面全部都會不同
- 例外：`src/core/match.ts`（一般比賽的十格制計分）是網頁版才有的，沒有 Python 對照，測試在 `tests/match.test.ts`；它只透過 `Rules` 介面接到 `Game`，不要為了它去改 `game.ts`
- 例外：網頁版自己改的物理沒有 Python 對照，測試在 `tests/physics.test.ts`：`physics.ts` 的球瓶區（`PinBody`、`PinDeck`、接觸點和碰撞、`floorDepth`，參數在 `DECK`）、外側比較短的油（`muAt` 的 `taper`）、`balls.ts` 的轉速跟著力道變（`revScale()`）。改之前、之後各跑一次 `pnpm carry`（瓶區看 `pins`，球路、球種看 `balls`）比較。`taper`、`revSpeed` 傳 0 就跟 Python 版一樣，跟 Python 比對的測試要傳 0。球在球道上的部分（`Ball`、`Throw`、`approach`）還是一對一移植
- Python 版（`../ASCII_animation`）已經不再維護，不要去改它；`scripts/make_fixtures.py` 只產生還是一對一移植的部分
- `src/core/` 不能碰 DOM、`window`、`performance` 以外的瀏覽器 API（測試在 Node 跑）
- 網頁版刻意跟 Python 版不同的地方（`Frame` 的 `fitAspect`、HUD 改用 HTML）要在 README 的「跟 Python 版的關係」記下來

### 畫面和輸入

- 每一格的迴圈（`main.ts` → `scene.frame()` → `core` → `screen.draw()`）不要用框架、不要每格建立大量物件；HTML 文字層用 `setText()`，內容有變才改
- 一球的物理要算十幾到幾十毫秒（自動示範找一球全倒常要上百毫秒）：畫面還在動的時候要算的，用 `playSteps()`／`searchShot()` 分段，每格只算幾毫秒（見 `demo-scene.ts` 的 `think()`）；遊戲出手是一次算完（球晚一兩格才開始滾，看不出來）
- 新的操作要同時想鍵盤和觸控：觸控按鈕用 `bindButton()`（碰到就觸發），出手時間用事件的 `timeStamp`（`eventTime()`）
- 觸控的遊戲畫面是「拖曳調整、點一下確定」（`bindDrag()`），畫面上只留「返回」、「換球」兩個按鈕，不常用的功能放進右上角「選單」的彈窗；不要再加常駐的按鈕把畫面擠小
- 版面有兩種（`data-layout`：`overlay`／`portrait`），再乘上鍵盤／觸控（`<html data-input>`），改 CSS 時四種組合都要看；手機測試用 `pnpm dev --host`

### 其他

- 註解、文件、介面文字用繁體中文，口吻跟現有的一樣（白話、說明為什麼）
- 部署：推到 `main` 由 `.github/workflows/deploy.yml` 自動發佈；`vite.config.ts` 的 `base: './'` 不要改成絕對路徑
- 之後的計畫（顏色／光暈、CRT shader、Three.js）寫在 README 的「之後的計畫」，做之前先看那裡
