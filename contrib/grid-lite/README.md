# 簡易蛛網（grid-lite）

Shioaji Pro 網頁的網格交易面板：填上下界、格數、每格張（口）數就能跑。股票只做多（現股整張），期貨可以做多或做空；可以保留基本部位、期貨到期自動換月或轉倉、停損可以開關。主畫面只留必要的欄位，其餘收在「進階」並給預設值。

> 程式下單有風險：請先在模擬環境試。正式環境要先在畫面按「確認連正式環境」才會連，第一次開始網格也會再問一次。

## 架構

```
瀏覽器（Shioaji Pro 網頁）
 ├─ 簡易蛛網面板 src/components/grid-lite.tsx ── iframe ──> /gridlite/ ─────────┐
 └─ 其他面板 ──────────────────────────────── /api ──> shioaji server（21322）   │
                                                                                  ▼
          簡易蛛網主機 contrib/grid-lite/webhost.py（127.0.0.1:21346，只用 Python 標準函式庫）
            ├─ 畫面 ui/ 與 POST /api/<方法>（要帶權杖 X-GL-Token）
            └─ 引擎 glite/engine.py（單一執行緒）── 經網頁的 /api 轉送 ──> shioaji server
```

- 主機用網頁目前的登入下單：不保存、也不需要任何 API 金鑰或憑證密碼；帳號在畫面上只顯示遮碼，日誌也會再遮一次身分證字號與帳號。
- 引擎在主機裡跑：面板或分頁關掉照樣在跑，關掉主機才停（掛著的委託不刪）。
- 網格只出自己的部位：帳本記自己的成交，帳上部位只當上限；同一檔出現不是自己送的委託或成交、期貨同月份出現反方向部位，就先暫停問人。
- 帳務查詢（部位、保證金、餘額、委託狀態 refresh）有事件才查、只查用得到的帳戶，本模組一天最多 300 次；整台到 2,000 次就停掉自動查詢。
- 委託標記 `LG`＋網格編號 4 位（`LG0001`）。
- 主機的安全：只聽 127.0.0.1；/api 一定要帶權杖（每次啟動隨機產生，只寫在給畫面的那一頁）；Host、Origin 只收本機的；本文最多 4MB；只能呼叫 WebApi 公開的方法。
- 細節見 [DESIGN.md](DESIGN.md)；給使用者看的說明見 [USER_GUIDE.md](USER_GUIDE.md)。

## 開發模式怎麼跑

1. `pnpm dev`（網頁在 http://127.0.0.1:5173，/api 照常轉到 shioaji server）。
2. 另開一個終端機，在 repo 根目錄執行：

   ```
   python contrib/grid-lite/webhost.py
   ```

   預設聽 127.0.0.1:21346、經 http://127.0.0.1:5173/api 連 shioaji server、只收 Host 是 127.0.0.1:5173／localhost:5173 的請求。網頁不是開在 5173 時加上
   `--sidecar http://127.0.0.1:<埠> --allow-host 127.0.0.1:<埠>,localhost:<埠>`。
3. 網頁「＋ 新增面板」→ 交易 →「簡易蛛網」。vite.config.ts 會把 /gridlite 轉到 127.0.0.1:21346（環境變數 `VITE_GRIDLITE_TARGET` 可以改）。

其他參數：

| 參數 | 說明 |
| --- | --- |
| `--port`（或環境變數 `GRIDLITE_PORT`） | 主機的埠，預設 21346 |
| `--data <資料夾>` | 網格設定、狀態、每天的委託紀錄；預設 `%LOCALAPPDATA%\shioaji-pro-web\custom\gridlite` |
| `--parent-pid <PID>` | 那個程序不在了，主機就自己結束 |
| `--quiet` | 不在終端機印紀錄 |
| 環境變數 `GRIDLITE_TOKEN` | 權杖；沒給就每次啟動隨機產生 |

## 正式建置、桌面版要怎麼帶起主機

這個 PR 只有開發模式的轉送；正式建置與桌面版沒有 /gridlite，面板會寫出原因，不影響其他面板。我們自己的網頁版是用一層 Node 啟動器做下面這幾件事，桌面版要內建時可以照這一套：

- 帶起 `webhost.py`（帶 `--port --data --sidecar --allow-host --parent-pid`），權杖用環境變數 `GRIDLITE_TOKEN` 交給主機。
- `/gridlite/*` 整個轉到主機（跟網頁同一個網址，iframe 不跨網站）。
- 啟動前用 `GET /health`（回 `{app: 'gridlite-web', pid}`）認出上一次留下的主機，先把它關掉。
- 主機掛了 5／15／60 秒後重開；穩定跑滿 10 分鐘以後再掛掉，從 5 秒重來；結束代碼 3（同一個資料夾已經有一個在跑）不重開。
- 關閉時先 `POST /api/__shutdown`（帶 `X-GL-Token`），讓引擎把網格狀態寫完再結束，不要強制關。

## 測試

- 主機：在 `contrib/grid-lite/` 執行 `python -m pytest -q -p no:cacheprovider tests`。conftest 擋網路與本機的正式埠，不會連到真的伺服器；畫面的 node 測試（`tests/ui_app_node.mjs`、`tests/ui_engine_node.mjs`）也由 pytest 帶起，沒有 node 就跳過。
- 面板：`pnpm exec vitest run src/components/grid-lite.test.ts`。
- `tools/sim_check.py`：在模擬環境核對 API 欄位與串流。只在模擬環境跑；不帶 `--orders` 時一筆委託、一次帳務查詢都不送。

## 現況

- 已經做成我們自己網頁版的擴充模組；完整的模擬環境實測還沒做完，DESIGN.md §17 列了要在模擬環境確認的事。
- 這個 PR 不動既有面板；沒開主機時，面板只寫怎麼開主機。
