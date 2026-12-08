# CLAUDE.md

ASCII 保齡球的網頁版：把 `../ASCII_animation`（Python 終端機版）移植成 TypeScript＋Canvas 2D，部署到 GitHub Pages。說明、操作、結構、之後的計畫都在 [README.md](README.md)。

## 指令

- 套件管理用 **pnpm**（不要用 npm，不要產生 `package-lock.json`）
- `pnpm dev`／`pnpm test`／`pnpm run build`（含 `tsc --noEmit`）／`pnpm typecheck`
- `pnpm sound`：撞瓶的聲音跟真的錄音比（照遊戲播幾球全倒、離線算出碰撞聲和迴響，量八度頻譜、大小聲、純音感、尾巴、2～5 kHz、進壓縮器以前的峰值；`N=` 改球數，`WAV=檔名` 寫出第一球的聲音），改碰撞聲前後各跑一次
- `pnpm fixtures`：跑 Python 版重新產生 `tests/fixtures/*.json`（需要 `../ASCII_animation`，或設 `ASCII_ANIMATION_PY`）
- `pnpm carry [pins|balls|spares|pit|split|hand|bowlscore|backend|motion]`：全倒率量測（瓶區跟 USBC 實測比、各球種多容易全倒、技術球跟職業選手的解掉率比、瓶從球坑彈回來的比例跟 USBC 的置瓶機認證比；`split` 同一排的 split 解不解得掉、`hand` 左右手同一組站位比全倒率、`bowlscore` 瓶區跟 USBC 的 Bowlscore（另一份實測，條件寫得最清楚）比、`backend` 瓶撞到地板／擋板／溝槽的比例、`motion` 球路（球速、轉速、進瓶角度、轉折點）跟實測比，這五個要指名才跑），改物理前後各跑一次比較；`pnpm carry pins E_PIN=0.6` 可以不改程式試 `DECK` 的別的值，`N=` 改每格球數，`HAND=L` 用左手丟，`SEED=` 讓瓶區換一批種子（改了 `*_JITTER` 等於重抽，要兩批都變好才算）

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
- 例外：`src/core/match.ts`（一般比賽的十格制計分、split、技術球加分）、`src/core/spares.ts`（技術球的模板和規則）是網頁版才有的，沒有 Python 對照，測試在 `tests/match.test.ts`、`tests/spares.test.ts`；它們只透過 `Rules` 介面接到 `Game`，不要為了它們去改 `game.ts`；唯一的例外是 `Rules.limits`（站位、方向能調的範圍，技術球比較寬，見 `SPARE_LIMITS`），沒寫就是 `AIM_LIMITS`，跟 Python 版的 `BOARD_RANGE`、`AIM_LIMIT` 一樣。技術球加分不能改到正式的分數（`progress()`、`scoreSheet()` 的 `total`）。`src/core/aim.ts`（瞄準時寫的文字：第幾支箭頭、照慣用手數的木板）也是網頁版才有的，只給畫面用，測試在 `tests/aim.test.ts`；`src/core/lens.ts`（望遠小窗放在哪裡）、`src/core/slowmo.ts`（球瓶區的慢動作重播，同一份 `Recording` 換鏡頭，不要為了它改 `replay.ts`）也一樣，測試在 `tests/screen.test.ts`
- 例外：網頁版自己改的物理沒有 Python 對照，測試在 `tests/physics.test.ts`：`physics.ts` 的球瓶區（`PinBody`、`PinDeck`、接觸點和碰撞、`floorDepth`、球坑：掉進坑的瓶回不來才拿掉的 `outOfPlay()`、後面的緩衝墊，參數在 `DECK`；碰撞的記錄 `Recording.knocks` 是給音效用的，`PinDeck.probe` 是給 `pnpm carry backend` 數瓶撞到哪裡的，都只能讀、不能影響結果和亂數）、外側比較短的油（`muAt` 的 `taper`）、`balls.ts` 的轉速跟著力道變（`revScale()`）和左手（`throw()` 的 `hand`，`Game.hand`；左手要在亂數取完之後才鏡像，取用順序不能變）。改之前、之後各跑一次 `pnpm carry`（瓶區看 `pins`、`bowlscore`、`backend`，球路、球種看 `balls`、`motion`，技術球看 `spares`，球坑、緩衝墊看 `pit`：USBC 規定每 100 次彈回來不超過 4 次，「彈回來」是瓶身伸回球瓶區 2 公分以上，不是只看重心；同一排的 split 看 `split`，左右手看 `hand`）比較；只為了某一種情況（例如讓 7-10 解得掉）改物理時，其他情況（`pins`、`balls`）的結果不能跟著變。`taper`、`revSpeed` 傳 0 就跟 Python 版一樣，跟 Python 比對的測試要傳 0。改了球瓶區的物理或球，技術球的提示（`spares.ts` 的 `BEST_R`、`BEST_L`）和 README 的難度表要用 `pnpm carry spares`、`HAND=L pnpm carry spares` 重量。球在球道上的部分（`Ball`、`Throw`、`approach`）還是一對一移植
- 例外：畫質「ASCII 70 階」沒有 Python 對照：`src/core/hifi.ts`（70 階的亮度表、形狀比對，測試在 `tests/hifi.test.ts`）、`src/core/picture.ts`（一格畫面要畫什麼：`paintGrid()` 是原本的畫質，跟以前遊戲自己疊的一模一樣；`buildOverlay()` 是 ASCII 70 階疊上去的字，每一格要跟 `paintGrid()` 疊的一樣，測試在 `tests/picture.test.ts`）。新的疊字要兩邊都加。`platform/gpu-glsl.ts` 的 `FIELD_FRAG` 是 `render.ts` 光線追蹤的照搬：改了 `render.ts` 的算法（背景、地板、油、球、球瓶、倒影、影子）要一起改，再用 `pnpm dev` 開 `?debug` 按 K 逐格比（自動示範、瞄準的畫面要 100%）。大字的 `scale`（`banner()`、`putBanner()`）不傳就是 1，跟 Python 版一樣
- 例外：`render.ts` 的 `Grid.mat`（`MAT`，每一格是什麼東西，上色和光暈用）是網頁版才有的輸出，測試在 `tests/screen.test.ts`；它不能影響 `chars`、`tone`（那兩個還是跟 Python 逐格比對）。`putArrows()`（瞄準時箭頭上的 `^`）、`putInset()`（望遠小窗）、`putAimMark()`（小窗裡的綠色瞄準箭頭）跟 `putBanner()` 一樣是 `render()` 之後才疊上去的，不能改到 `render()` 本身的輸出。`Frame` 的 `lens`（望遠小窗用的焦距、中心偏移；直拿的主畫面往下移、平板拉遠也是用它，`lens.ts` 的 `liftFrame()`、`portraitFit()`）不傳就要跟 Python 版一模一樣，畫面的中心用 `fr.cx`、`fr.cy`，不要再寫 `W / 2`、`H / 2`。球瓶區後緣（球坑從哪裡開始）網頁版照正式規格（`world.ts` 的 `PIT_Z`），Python 版長 18 公分（`PY_PIT_Z`）：物理、音效都用 `PIT_Z`；畫面由 `View` 的 `pit` 決定，不傳就是 `PY_PIT_Z`（跟 Python 比對的測試不傳），遊戲的 `view()`（`Game`、`Replay`、`SlowMo`）都要傳 `PIT_Z`，新的畫面也一樣。球瓶的形狀也是：`View` 的 `exactPins` 不傳是 Python 版的近似（`pinHitter()`），遊戲的 `view()` 都傳 `true`（照真的旋轉體畫，`pinHitterExact()`）。新的東西要上色就加一種 `MAT`，再到 `platform/screen.ts` 的 `PALETTE` 加顏色
- Python 版（`../ASCII_animation`）已經不再維護，不要去改它；`scripts/make_fixtures.py` 只產生還是一對一移植的部分
- `src/core/` 不能碰 DOM、`window`、`performance` 以外的瀏覽器 API（測試在 Node 跑）
- 網頁版刻意跟 Python 版不同的地方（`Frame` 的 `fitAspect`、HUD 改用 HTML）要在 README 的「跟 Python 版的關係」記下來

### 畫面和輸入

- 每一格的迴圈（`main.ts` → `scene.frame()` → `core` → `stage.draw()`）不要用框架、不要每格建立大量物件；HTML 文字層用 `setText()`，內容有變才改
- 保齡球的畫面（遊戲、自動示範）用 `stage.show(picture, still)` 交一格的描述（`core/picture.ts` 的 `Picture`），由它照畫質決定用 GPU（ASCII 70 階，`platform/gpu-scene.ts`）還是 CPU（原本）畫；畫面靜止時 `still` 給一樣的字串才會沿用。格數用 `ui/scene.ts` 的 `bowlingFit()`（照密度放大），不要直接用 `BOWLING_FIT`
- 畫一格用 `stage.draw(grid)`，不要直接呼叫 `screen.draw()`：能用 WebGL2 的話整個畫面是 `platform/webgl.ts` 用 shader 畫的（上色、光暈、CRT 都在裡面），`screen.draw()`（Canvas 2D，每格一次 `drawImage`，手機上很慢）只是沒有 WebGL2 時的備用。改畫法時兩邊要畫得一樣
- 畫面和聲音的設定（畫質、密度、彩色／灰階／單色、光暈、CRT、音效）在 `platform/settings.ts`，所有畫面共用；A、D、C、G、V、M 由 `main.ts` 處理，scene 的 `key()` 不要用掉這六個鍵（`?debug` 時 K 也是）。實際的畫質、密度用 `quality()`、`density()`（不能用 GPU 的話只有原本的畫質；密度沒選過照裝置和畫質決定），不要直接讀 `display.quality`、`display.density`。整個網頁共用一個 WebGL context（`getWebGL()`），不要每個畫面各開一個
- 音效用 WebAudio 現場合成（`platform/audio.ts`，不加音檔：試過放錄音，很刺耳，見開發記錄的「音效」）；一球什麼時候放哪個聲音由 `ui/shot-sound.ts` 照播放的時間決定，測試在 `tests/shot-sound.test.ts`（換成假的 `SoundOut`）。新的聲音加在 `audio.ts`；碰撞放什麼在 `KNOCKS`（`knockLayers()` 把它換成實際要放的幾層聲音，碰撞聲共用的 high-shelf 是 `FAR_FREQ`、`FAR_GAIN`，迴響是 `roomImpulse()`，`scripts/sound.ts` 也用它們），改之前、之後各跑一次 `pnpm sound` 跟錄音比：頻譜、大小聲之外，「純音感」（同一個音一直響就刺耳）、2～5 kHz 不要比錄音多；scene 離開時要呼叫 `ShotSound.stop()`，不然滾球聲會一直響
- 一球的物理要算十幾到幾十毫秒（自動示範找一球全倒常要上百毫秒）：畫面還在動的時候要算的，用 `playSteps()`／`searchShot()` 分段，每格只算幾毫秒（見 `demo-scene.ts` 的 `think()`）；遊戲出手也一樣：球道上的部分先算完就開始播，球瓶區由 `game-scene.ts` 每格呼叫 `Game.think()` 分段算，算完之前 `Game.result` 是 `null`，要用結果的地方（例如 `TenPin.settle()`）要等它算完
- 新的操作要同時想鍵盤和觸控：觸控按鈕用 `bindButton()`（碰到就觸發），出手時間用事件的 `timeStamp`（`eventTime()`）
- 觸控的遊戲畫面是「拖曳調整、點一下確定」（`bindDrag()`），畫面上只留「返回」、「換球」兩個按鈕（看結果時左下角換成「重播」；直拿時右上角多一個打開全部資訊的「⋮⋮⋮」），不常用的功能放進右上角「選單」的彈窗；不要再加常駐的按鈕把畫面擠小。選單照用途分段（`game-scene.ts` 的 `buildPopup()`），新功能加進對的那一段，不要排在最後面；選單會捲動，裡面的按鈕用 `bindTap()`（放開才觸發），不用 `bindButton()`
- 手機直拿的畫面很擠：平常只留瞄準要看的字（`game-scene.ts` 的 `brief`，見 README 的「手機直拿的版面」），新的資訊預設放進「全部資訊」，不要直接加在畫面上
- 版面有兩種（`data-layout`：`overlay`／`portrait`），再乘上鍵盤／觸控（`<html data-input>`），改 CSS 時四種組合都要看；手機測試用 `pnpm dev --host`

### 其他

- 註解、文件、介面文字用繁體中文，口吻跟現有的一樣（白話、說明為什麼）
- 部署：推到 `main` 由 `.github/workflows/deploy.yml` 自動發佈；`vite.config.ts` 的 `base: './'` 不要改成絕對路徑。打開的網頁照 `index.html` 裡的程式檔名（`assets/index-XXXX.js`）判斷有沒有新版本（`platform/update.ts`），打包的檔名不要拿掉雜湊、也不要改名；會讓玩家失去進度的畫面（現在是 `GameScene`）不能自動重新載入，新的畫面也一樣要加進 `main.ts` 的 `watchUpdates()` 判斷
- 之後的計畫寫在 README 的「之後的計畫」，做之前先看那裡（Three.js 已經決定不做）；顏色、光暈、字型校正、CRT 濾鏡的做法在 README 的「畫面效果」
- README 只寫現在的樣子（怎麼做、為什麼、現在量到多少）；改了以後，改之前的數字、試過但沒採用的做法、研究的過程寫進 `docs/history.md`（開發記錄，照 README 的段落排），不要堆在 README。做完一項計畫，從 README 的「之後的計畫」拿掉，加到開發記錄的「做過的事」
