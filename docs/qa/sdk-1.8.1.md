# 內建 SDK 1.8.1 升級驗證

驗證日期：2026-12-10（週四）01:40–02:10（台北），台股收盤、期貨夜盤與美股一般盤時段。
此分支是未發布的 dev build；App 版本仍由正式 tag 注入，沒有修改 package／Tauri 的占位版本，也沒有打 tag。

## 變更

- `SHIOAJI_VERSION` 改為 `v1.8.1`。Vite 注入的版本握手、release／desktop CI
  下載 URL、`scripts/dev-api.sh` 與 `scripts/build_and_run.sh` 均沿用此單一來源，
  同版本測試 fixture 讀 `EXPECTED_SERVER_VERSION`，不需改測試。
- **CI 會先失敗**：release／desktop CI 依 tag 從 GitHub release 下載 sidecar，
  `v1.8.1` 的 GitHub release 資產尚未發布（SDK 已在 GitLab 建 tag 與 release）。
  資產上架後重跑即可，不需改程式。
- `/health` 503 的健康報告改為照讀（見下方第 5 項）。
- 沒有委託序號的被拒單在委託表各自一列（見下方第 7 項）。

## SDK 比對（v1.8.0..v1.8.1）

SDK tag `v1.8.1`，commit `39d1ba3a6256ae43aa17a425ec93555828fc51a9`。

| # | SDK 變更 | 對 Pro 的影響 | 結果 |
| --- | --- | --- | --- |
| 1 | 美股行情移除 SDK 計算的 freshness／stale | Pro 沒有讀這兩個欄位（`us-quotes.ts` 只留註解）。 | PASS（靜態） |
| 2 | `IntlOrderDetail`／`IntlDealEvent`／美股 `StockOrder` 帶 `currency`（USD／TWD／null，即時回報為 null） | Pro 目前不顯示也不讀 `order.currency`，即時回報的 null 不會蓋掉任何顯示值。顯示交割幣別是選配，本 PR 不做。 | PASS（靜態） |
| 3 | 預約單占位委託書號 `00000` 視為未取得 | 見下方實測。 | PASS |
| 4 | 模擬環境帳務查詢改查 paper | 見下方實測。 | PASS（另有 paper 問題回報 SDK PM） |
| 5 | 401 斷線後 `/health` 回 503 unhealthy | Pro 原本把 503 當成連不上、丟掉報告；已修正。 | 已修正（單元測試；401 情境無法在模擬實測） |
| 6 | 美股指數（US/IND，!534） | 見下方實測。 | PASS |
| 7 | 沒有委託序號的被拒單不再併成一筆（!527） | Pro 的 cache-only 對帳與委託表 key 會把它們併成一列；已修正。 | 已修正（單元測試；模擬環境無法產生這種被拒單） |
| — | vpn 回報串流不再每 30 秒斷線 | Pro 走本機 sidecar，不經 vpn。 | 不適用 |

## 實際 sidecar 測試（模擬）

SDK CI（GitLab job 80727，`cli:macos:aarch64`）產出的
`shioaji-v1.8.1-macOS-aarch64.tar.gz`（SHA-256
`b651e9dceebe52e40ddb1419a5145a25a370976b0bf883b31d0f1de286a915cf`，與 SDK PM 提供的值相同）在
scratchpad 新的空資料夾解壓，`--version` 為 `shioaji 1.8.1`。以隔離埠 `127.0.0.1:21336` 啟動
`server start --no-open`，`SJ_PRODUCTION=false`；`HOME`、`SJ_HOME_PATH`、`SJ_LOG_DIR`、
`SJ_DATASTORE_DIR` 都指到隔離目錄。金鑰只以路徑載入既有設定檔，未讀出內容。
Vite 以 `VITE_API_TARGET=http://127.0.0.1:21336` 起在 5199，截圖開隱私模式與遮金額。
沒有探測或操作 21322、21323、8080、21391；只停止本次自己啟動並記下的 PID。

注意：`HOME` 路徑太長時 sidecar 會因 UDS 路徑超過 `SUN_LEN` 起不來
（`path must be shorter than SUN_LEN`），隔離目錄要放短路徑。

| 項目 | 結果 | 說明 |
| --- | --- | --- |
| 啟動／健康檢查 | PASS | `/api/v1/info` 回 `version 1.8.1`、`simulation true`；`/health` healthy。F、S、H 三個帳戶都已簽署。 |
| 3 預約單下單 | PASS | 收盤後從下單面板送 2890 買 1 張 33.65 ROD。place 回應 `ordno` 仍是 `00000`、PendingSubmit；sidecar 快取轉為 PreSubmitted、`ordno` 空白。 |
| 3 預約單刪單 | PASS | 委託書號尚未取得時從委託表按 CANCEL，sidecar 回 `預約單取消成功`、Cancelled、`cancel_quantity` 1。另以 HTTP 對一筆盤中零股預約單刪單，結果相同。 |
| 4 帳務面板 | PASS | 證券交割餘額、期貨權益／保證金、交割行事曆（T+0 0、T+1 +82,417、T+2 −1,659）、交易額度（現股 4,713,600／5,000,000）、美股帳務都顯示 paper 的實際數字，與 HTTP 原始回應一致；沒有 NaN，單位正確；今日已實現損益空狀態顯示「今日無已實現損益」。 |
| 4 已實現損益（paper） | 回報 SDK PM | 模擬環境期貨帳戶的 `profitloss_sum` 與 `profit_loss` 回的是**證券帳戶**的股票損益（12/08、12/09 兩天 S、F 結果完全相同）。Pro「全部帳戶」的今日已實現損益會把同一筆股票損益算兩次。這是 paper／路由問題，Pro 不加防呆。 |
| 6 美股搜尋 COMP | PASS | 搜尋框打 `COMP` 只出現 `COMP Compass · 美股 · NYSE`（股票），沒有 NASDAQ 綜合指數；打 `NDX` 沒有美股結果。 |
| 6 美股合約／快照 | PASS | Pro 一律以 `security_type=STK&region=US` 取清單（12,620 檔，全是 STK）；`/contracts/COMP/info?region=US` 回 NYSE 的 Compass；快照列多了 `security_type`，AAPL 報價板、五檔、逐筆正常。 |
| 7 被拒單 | 未能實測 | 模擬環境夜間的期貨與預約單都被接受；超過漲跌幅的單是送出後才 Failed，已有委託序號。沒有序號的被拒（如 74009）在模擬環境產生不出來，以單元測試覆蓋。 |
| 收尾 | PASS | 本次所有模擬單都已刪除或為 Failed，三個帳戶沒有有效委託；沒有成交、沒有改變持倉。 |

### Pro 觀察（非 1.8.1 新問題，本 PR 不改）

- 收盤後的預約單送出後，委託表停在「送出中」，要按「更新委託」才變「預約中」（模擬環境預約單沒有即時回報）。
- 刪單成功後，委託表的訊息欄仍顯示送出時的「委託處理中, 請於交易時間確認委託狀態!」，不是 sidecar 的「預約單取消成功」。

## Pro 修正

### 第 5 項：`/health` 503

SDK 1.7.0 起 session 自癒中 `/health` 就回 503，1.8.1 起 401 斷線（token 被撤銷／封鎖）後也回 503
（`status: unhealthy`、`session_recovering: false`），而且不會自己恢復。Pro 的 `fetchHealth` 經
`apiGet` 把 503 當錯誤丟掉報告，所以：

- 伺服器面板的「行情恢復中…」實際上從未出現（health 永遠是 null）。
- 401 斷線後面板停在「連線中… 已啟動，等待行情連線」，或顯示「正式環境需要憑證…」的泛用提示，沒有說要重啟。

修正：

- `api.ts` 新增 `apiGetWithStatus`：指定的非 2xx 狀態若帶預期的回應就照讀，否則與 `apiGet` 一樣丟錯。
- `fetchHealth` 接受 503 的健康報告；`serverHealthReady` 仍判定為未就緒，重載／接手流程不變。
- `server-health.ts` 新增 `serverHealthIssue`：`recovering`（自癒中）與 `disconnected`（unhealthy 且未自癒）。
- 伺服器面板新增「連線中斷」狀態（紅燈），說明要重啟伺服器重新登入，並不再疊加泛用的憑證提示。
- 啟動時遇到 503 的 session 會提示原因（恢復中／連線中斷），仍持續等待、恢復後自動載入。

### 第 7 項：沒有委託序號的被拒單

1.8.1 的 `list_trades` 會把每筆沒有序號就被拒的單各自列出，`order.id` 都是空字串。

- `trading-state.ts` cache-only 對帳（`refresh: false`）以 `order.id` 建 Map，多筆空序號會被併成最後一筆。
  改為：空序號列以內容（商品、買賣、價格、數量、時間、拒絕代碼）一對一就地比對替換，維持時間順序；
  快取裡沒有的本地列保留，新的空序號列加在後面。（Codex review 指出整組替換會刪掉快取缺少的列、並打亂順序，已改。）
- 委託表以 `order.id` 當 React key，多筆空序號共用同一個 key。改用 `twOrderRowKey`，空序號以列表位置區分。

## 本機驗證

| 檢查 | 結果 |
| --- | --- |
| `pnpm tsc -b` | 通過。 |
| `TZ=UTC pnpm exec vitest run` | 430 files 通過、2 略過；6643 tests 通過、22 略過。 |
| `TZ=Asia/Taipei pnpm exec vitest run` | 430 files 通過、2 略過；6643 tests 通過、22 略過（第一次與另一個工作同時跑時，既有的 R9 效能測試超過 500 ms 門檻一次，重跑通過）。 |

新增／修改的測試：`api.test.ts`（503 報告）、`server-health.test.ts`、`server-manager.test.tsx`（連線中斷）、
`trading-state.test.ts`（空序號被拒單 cache-only 對帳）、`bottom-dock-orders-row-key.test.tsx`。
沒有啟動原生 dev App。
