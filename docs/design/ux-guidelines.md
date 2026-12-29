# 操作守則（UX Guidelines）

本文件是交易安全、Esc、快捷鍵與面板的參考。規則在 [README.md](README.md)〈介面規範〉；元件與設計變數見 [ui-design-system.md](ui-design-system.md)。

## 優先順序

做設計決定遇到取捨時，依序：

1. **不影響下單**：不誤送、不誤刪、不改到別筆；結果不明不自動重送。
2. **交易優先於運算**：送單、刪單、改單、觸價判斷、行情與委託資料的寫入，優先於指標、熱力圖、排行、統計等運算。
   兩者搶同一段時間時，延後、合併或暫停運算，交易不等運算（UX-PERF-1）。
3. **執行效能與穩定優先於渲染效果**：盤中不卡、開一整天不當掉，優先於動畫、陰影、模糊、連續曲率圓角等外觀效果（UX-PERF-1）。
4. **一致**：同一件事全 App 用同一種做法。
5. **好看**。

第 2、3 項的背景：主視窗的觸價單、條件單判斷（`src/lib/trigger-engine.ts`）是前端程式，
和畫面在同一個執行緒上執行；畫面或運算佔住執行緒時，觸價判斷也會延後。

---

## 交易安全

### 類別

| 類別 | 例子 | 適用規則 |
| --- | --- | --- |
| 1. 看盤（只顯示） | 報價、K 線、排行、帳務 | 本節以外的規則 |
| 2. 會改委託內容，但不送出 | 下單面板的價格與數量、B／S 切換買賣 | UX-TRADE-6 |
| 3. 會送單、刪單、改單 | 閃電下單、下單鈕、刪單、改量改價、全部刪單 | README〈介面規範〉「下單」那一組的全部規則 |

### 程式位置

- 下單函式：[`src/lib/trade.ts`](../../src/lib/trade.ts)（`placeQuickOrder`、`cancelAllOrders`）與 [`src/lib/shioaji.ts`](../../src/lib/shioaji.ts)（`placeStockOrder`、`placeFuturesOrder`、`placeComboOrder`、`cancelOrder`、`updateOrderPrice`、`updateOrderQty` 等）。
- 閃電下單的點價刪單、「全刪」、合計列的「買全刪／賣全刪」呼叫 `src/lib/shioaji.ts` 的 `cancelOrders`；委託分頁的批次刪單、網格（`grid-ticket.tsx`）、`cancelAllOrders` 也用它。
- 按刪單時前一筆改價／改量還沒有結果：單筆刪單（委託分頁、圖表）與 `cancelOrders` 等到結果出來再送一次，最多 5 秒（`src/lib/trade-mutations.ts` 的 `CANCEL_WAIT_MS`）；開始等的時候通知「刪單等待中」，批次刪單整批只通知一次，並提醒不要關閉視窗（關掉就不會送出刪單）。改價／改量和下單、刪單一樣，3 秒沒有回覆就當成結果未確認（`src/lib/api.ts` 的 `timedMutation`），之後可以直接刪單。委託已結束、伺服器或模式改變就不送。前一筆是刪單時不等、不重送。自動化的刪單不等，直接回報沒有送出。
- 閃電下單的「平倉」（`src/components/flash-order.tsx` 的 `flatten`）：要先啟用閃電，按一下就執行。先取消這個面板的停損停利（`src/lib/flash-conditional.ts` 的 `flashStopProtections`），有擋下或取消未確認的就不送出平倉；期貨用 `placeQuickOrder` 送市價平倉單，股票用 `placeStockExitByShares`（整張市價、零股以漲跌停價限價，可能拆成兩筆）。美股閃電下單沒有平倉。
- `placeQuickOrder` 送出前檢查：行情是否 LIVE、主視窗交易狀態是否連線（`assertTradingLive`，任一不成立就擋下）；風控（傳 `bypassRisk` 時不檢查）；
  「手動下單確認」（只在 `source` 是預設的 `manual`、而且設定開啟時）。
  權證另外檢查 `src/lib/warrant-rules.ts` 的 `warrantOrderProblem`（`placeQuickOrder` 與 `placeStockOrder` 都會呼叫）。
- 傳 `bypassRisk` 的地方：
  - `src/lib/trigger-engine.ts`：自動觸發的停損停利（不是進場單的觸價單）；App 使用者送出待確認的括號單停損停利。
  - `src/lib/conditional/flatten.ts`：「全平並取消」送出的平倉單。條件單面板的「全平並取消」「再平倉」、結果畫面的「再平倉剩餘部位」，
    以及在主視窗執行的「收盤前平倉」由這裡送出；由背景執行處理的「收盤前平倉」不經過這裡（見下面「背景持續執行」一條）。
- 用 `source: 'auto'`（不經過「手動下單確認」）的地方：自動觸發的觸價單與時間單（停損停利、觸價進場、指定時間送單；
  條件單在按「建立」時核可）、待確認的括號單停損停利、上一條的平倉單、`src/lib/odd-spread-service.ts`、`placeStockExitByShares` 裡的各筆、
  `src/components/odd-spread.tsx` 的點價零股單（拆成多筆時用 `auto`，送出前整批確認一次）。
  觸價單觸發時帶建立時的信用條件送出（`src/lib/trigger-engine.ts` 的 `creditOpts`）。
- 不屬於括號單的待確認觸價單（包括從圖表掛的停損停利），App 使用者在本視窗送出時照一般手動單檢查風控與「手動下單確認」。
- 開啟「背景持續執行」（桌面版，預設關閉）後新建立的觸價單與括號單，符合條件的由背景執行盯價與送出，包括時間到的「收盤前平倉」；
  不符合的照樣由主視窗執行。是否符合在建立時決定，條件見 `src/lib/execution/background-view.ts` 的 `backgroundEligible`、`backgroundGroupEligible`
  與 `src/lib/conditional/panel-bracket.ts`。App 使用者送出背景執行的待確認單走 `resolveBackgroundTrigger`，
  建立走 `src/lib/execution/background.ts` 的 `createBackgroundTrigger`、`createBackgroundBracket`，修改還沒觸發的括號單走 `replaceBackgroundBracket`，「在新盤別重新啟用」走 `rearmBackgroundBracket`；
  這些函式用 `BRACKET_COMMAND`（`bracket-contract.ts`）與 `PENDING_CONFIRM_COMMAND`（`pending-confirm-contract.ts`）裡的名稱呼叫 Tauri 命令，
  不經過 `placeQuickOrder` 與「手動下單確認」（判斷：背景執行是否檢查風控，程式不在本 repo，沒有核對）。
- 「手動下單確認」預設關閉（`src/lib/risk.ts` 的預設值 `confirmManualOrders: false`），所以經 `placeQuickOrder` 接上確認的入口預設不跳確認視窗。`requestOrderConfirm` 本身不看這個設定，自己呼叫時要先判斷 `getRiskSettings().confirmManualOrders`（例：`order-ticket.tsx`）。這個設定在設定視窗叫「手動下單確認」，在條件單設定裡的名稱是「下單確認（含平倉）」（`src/components/conditional-dialogs.tsx`），兩處名稱不同。
- 結果不明（UX-TRADE-8）：手動單由 `src/lib/order-outcome.ts` 的 `reportOrderError` 跳錯誤通知，內容是 `OUTCOME_UNKNOWN_GUIDANCE`
  （請到「委託」分頁確認，確認前請勿重新下單），並自動更新委託一次；本視窗的觸價單改成結果未知狀態並跳通知
  （`src/lib/trigger-engine.ts` 的 `exitUnknown`，通知寫「系統不會自動重送」）；「委託待確認」（`src/lib/execution/pending-confirm.ts`）只接背景執行的單。
- 證券下單回應 `PendingSubmit`／`"0"`／書號 `00000`：預約單與被風控擋下的單欄位相同，只看 `msg`。`src/lib/order-status-label.ts` 的 `unbookedKind` 只認得預約單的固定文字；其他文字一律當結果不明，顯示原文，由回報或更新委託決定；在那之前委託可能還在，照樣計入未成交、佔可賣數量、可以刪單。更新完仍沒有結果時，由使用者按「我已核對，釋放股數」（`trading-state.ts` 的 `releaseUnconfirmedOrder`）放開，不會自動賣出；委託的交易日結束後也不再計入。
- 手動下單確認：[`requestOrderConfirm`](../../src/lib/order-confirm.ts)，一次只處理一筆。上面用 `source: 'auto'` 的單、背景執行送出的單、
  Agent 下單（[order-confirm-split.md](order-confirm-split.md)）不經過它：Agent 的下單、刪單、改單在獨立的核可視窗（`src/approval/main.tsx`）同意或拒絕，按鈕呼叫 Tauri 命令 `agent_approval_respond`。另外：
  - 組合單（`src/components/combo-ticket.tsx`）手動送出用自己的兩段式按鈕，到價監控自動送出，都不經過它。
  - 網格（`grid-ticket.tsx`）、整零價差（`odd-spread.tsx`）、股票股數平倉（`placeStockExitByShares`）在送出前整批確認一次，之後各筆不再確認。
  - 「全平並取消」在條件單面板按下時有自己的兩段式確認；「收盤前平倉」到時間直接執行，另一個平倉還在執行就排隊，等到收盤仍沒輪到就不送出並警告；「再平倉剩餘部位」按一次就送出。
- 改量（減量）結果不明後，同一筆委託先不能再改量（`src/lib/qty-change-guard.ts`，台股與美股共用、每個視窗都有效），到收到這筆的減量或刪單回報，或更新委託有結果為止（看到已取消量改變，或查詢在結果不明 5 秒後才開始）；刪單隨時可以。送出的是「要減掉多少」，用舊的剩餘量再算一次會減兩次。
- 美股（複委託）：送單、刪單、改量在 `src/lib/us/us-api.ts`（`placeUsOrder`、`cancelUsOrder`、`reduceUsOrderQty`），不經過 `placeQuickOrder`；送出前的風控只檢查風控鎖（`src/lib/risk.ts` 的 `checkUsOrderAllowed`）。三個入口：
  - 下單面板（`src/components/us-ticket-body.tsx`）：按鈕要按兩下，第一下變成確認狀態，第二下才送出；「手動下單確認」開啟時，第二下之後再呼叫 `requestOrderConfirm`。
  - 閃電下單（`src/components/flash-order-us.tsx`）：點價送單要先啟用閃電；「手動下單確認」開啟時也呼叫 `requestOrderConfirm`。送出前一刻再檢查商品、帳戶、連動、環境與風控鎖有沒有變。點委託量會刪除這個價位、這一邊的委託，不必先啟用閃電，按一下就執行，沒有確認。
  - 委託列（`src/components/bottom-dock-us.tsx` 的 `UsOrderActions`，畫在 `bottom-dock-orders.tsx` 的委託列上）：「刪單」按一下就執行；「減量」輸入數量後按「確認減量」執行；處理中不能再按。刪單與減量走 `src/lib/us/us-order-actions.ts` 的 `cancelUsTrade`、`reduceUsTrade`。「改價」是自己的兩段式視窗（`UsRepriceDialog`，由 `App.tsx` 的 `UsRepriceHost` 顯示，主視窗與彈出視窗都有）：先刪原委託，再按「送出新委託」才重下（`placeReplacement`）；刪單結果不明時不重下。
- 主視窗判斷（UX-TRADE-8）：`src/lib/main-window-commands.ts` 的 `isMainWindow`、`claimExecutor`。在本視窗執行的觸價判斷與觸價送單只在主視窗執行（開啟「背景持續執行」時，交給背景執行的單見上方背景執行那條）；彈出視窗新增、刪除觸價單時把指令送給主視窗。閃電下單的彈出視窗可以自己送手動單（`src/lib/popout-order.ts`）。

---

## Esc

### 規則（UX-KEY-1）

- 既有元件：按 Esc 的結果必須和改動前的 main 相同，比的是四件事：有沒有關、關幾層、會不會算進
  雙擊 Esc 全部刪單、有沒有跳提示。寫法可以改（例如改成 `src/ui` 或 `useEscClose`）；改到既有元件的 Esc 程式時，必須在 main 與分支上
  各做一次〈Esc 對照驗收〉，結果相同才可以，並在 PR 說明附上結果。理由見 [ADR 0008](../adr/0008-ui-kit-and-design-system.md)。
- 新寫的元件：要用 Esc 關閉時，必須用 `src/ui` 的元件或
  [`useEscClose`](../../src/hooks/use-esc-close.ts)。`useEscClose` 一次只關最上層，並對那一下 Esc 呼叫
  `preventDefault`。`src/hooks/use-hotkeys.ts` 看到 `defaultPrevented` 就不把這一下算進「雙擊 Esc 全部刪單」。
- 一直掛著、用 `open` 控制顯示的元件，呼叫 `useEscClose(onClose, open)`；關著時不得登記，否則會攔下每一下 Esc，
  雙擊 Esc 全部刪單就失效。

Esc 在本 App 的作用是取消目前的動作或關掉最上層，和作業系統的慣例相同。

### Esc 對照驗收（UX-KEY-1 的 Esc 檢查方式）

改到任何既有元件的 Esc 程式時，在改動前的 main 與自己的分支上，模擬環境、開啟「雙擊 Esc 全部刪單」，各做一次下面三項，
結果必須相同，並把兩邊的結果寫進 PR 說明：

1. 開啟改到的元件，按一次 Esc：元件有沒有關、有沒有跳「再按一次 Esc 全部刪單」提示。
2. 接著在 0.6 秒內再按一次 Esc：有沒有刪單。
3. 改到的元件上再疊開一層時，按一次 Esc：關了幾層。

### 和一般做法不同的既有元件

下表的元件自己監聽 Esc，沒有走 `useEscClose`。它們沒有違反 UX-KEY-1：用 `useEscClose` 的要求只管新寫的元件，而它們的行為和 main 相同。
寫在這裡是因為它們關閉或解除時的那一下 Esc 的結果，和 `src/ui`、`useEscClose` 不同。
把這些元件改成 `useEscClose`，那一下 Esc 會被 `preventDefault`，不再算進雙擊 Esc 全部刪單，結果就和 main 不同；照 UX-KEY-1 不能直接改，要改先問維護者。

| 位置 | 寫法 | 關閉或解除時那一下 Esc 的結果 |
| --- | --- | --- |
| `src/components/layout-library.tsx`（版面庫） | 在 `window` 監聽 Esc，沒有呼叫 `preventDefault` | 焦點不在輸入框時，會算成雙擊 Esc 全部刪單的第一下（`use-hotkeys.ts` 先判斷焦點是不是在輸入框；判斷：沒有實測），和 main 相同 |
| `src/components/panel-chrome.tsx`（面板標題列的連動方式選單） | 在 `window` 監聽 Esc，沒有呼叫 `preventDefault` | 焦點不在輸入框時，會算成雙擊 Esc 全部刪單的第一下，和 main 相同 |
| `src/components/market-pulse-panel.tsx`（訊號篩選浮層） | 在 `document` 監聽 Esc，沒有呼叫 `preventDefault` | 會算成雙擊 Esc 全部刪單的第一下，和 main 相同。焦點在浮層裡的勾選框時算不算，要看浮層卸載和 `isTyping` 判斷的先後（判斷：沒有實測） |
| `src/components/flash-order.tsx`（解除閃電） | 在 `window` 監聽 Esc，沒有呼叫 `preventDefault`；這一下 Esc 已被別的元件用掉（`defaultPrevented`）時不解除 | 焦點不在輸入框時，解除閃電的那一下 Esc 會算成雙擊 Esc 全部刪單的第一下，和 main 相同（判斷：讀程式推得，沒有實測） |
| `src/components/odd-spread.tsx`（解除點價） | 在 `window` 監聽 Esc，沒有呼叫 `preventDefault`，也不看 `defaultPrevented` | 焦點不在輸入框時，解除點價的那一下 Esc 會算成雙擊 Esc 全部刪單的第一下，和 main 相同。別的元件用掉這一下 Esc 時（例：關掉對話框），也會同時解除點價（判斷：讀程式推得，沒有實測） |
| `src/components/flash-order-us.tsx`（解除美股閃電） | 在 `window` 監聽 Esc，沒有呼叫 `preventDefault`；這一下 Esc 已被別的元件用掉（`defaultPrevented`）時不解除 | 寫法和 `flash-order.tsx` 相同（判斷：沒有實測） |
| `src/components/bottom-dock-us.tsx`（美股改價視窗） | 在 `window` 監聽 Esc，沒有呼叫 `preventDefault`，也不看 `defaultPrevented`；執行中不關 | 寫法和版面庫相同：焦點不在輸入框時，會算成雙擊 Esc 全部刪單的第一下（判斷：沒有實測） |
| `src/components/assistant-fab.tsx`（首次設定的 AI 助理面板） | 在 `window` 監聽 Esc，沒有呼叫 `preventDefault`，也不看 `defaultPrevented` | 只在首次設定畫面出現，這時主畫面與 `use-hotkeys.ts` 沒有掛上，不會算進雙擊 Esc 全部刪單（判斷：讀程式推得，沒有實測） |
| `src/components/bottom-dock-orders.tsx`（委託列改價、改量的輸入框）、`src/components/watchlist.tsx`（新增、改名自選清單的輸入框；搜尋列、編輯模式、移除確認見表下說明） | 在輸入框的 `onKeyDown` 處理 Esc，沒有呼叫 `preventDefault`；按 Esc 後輸入框移除 | 和 main 相同。判斷：讀程式推得，沒有實測：輸入框在 `use-hotkeys.ts` 判斷 `isTyping` 之前就移除時，會算成雙擊 Esc 全部刪單的第一下 |

自選清單的搜尋列、編輯模式、移除確認（#558）是面板裡常駐的狀態，不是蓋在最上層的視窗：Esc 只在焦點在自選清單裡時處理（`watchlist.tsx` 外框的 `onKeyDown`，順序是移除確認 → 搜尋結果與搜尋列 → 編輯模式；只開著搜尋列、焦點在清單的列上時不收，這下 Esc 照常算進雙擊 Esc），處理了就 `preventDefault`，不算進雙擊 Esc 全部刪單；
沒有登記 `useEscClose`，因為登記了會讓整個 App 的 Esc 先被它吃掉（雙擊 Esc 全部刪單要多按一下、閃電下單的 Esc 解除與 K 線圖的 Esc 畫圖操作失效）。焦點在別的面板時按 Esc，和沒開這些狀態時相同。
`src/ui` 的 `Tooltip` 收起時也不吃掉 Esc（ui-design-system.md〈提示框〉）。
進入或離開編輯模式、關掉移除確認時，原本有焦點的按鈕會卸載；`watchlist.tsx` 把掉到 `<body>` 的焦點補回面板（編輯工具列、原本那一列或搜尋框；確認逾時收起時，使用者已離開面板就不補），下一下 Esc 才不會算成雙擊 Esc 全部刪單的第一下。
編輯模式或移除確認開著、焦點仍掉到 `<body>` 時（按鈕停用、卸載，或 macOS 的 WKWebView 點按鈕不給焦點），最後一次操作（點選、按鍵、滾輪；程式還原的焦點不算）還在自選清單（含它的選單、對話框）就照樣由面板處理這下 Esc；最後一次操作在別處就不處理，照常解除閃電、算進雙擊 Esc。
〈Esc 對照驗收〉結果（模擬，開啟雙擊 Esc 全部刪單，headless Chromium）：滑鼠停在自選清單按鈕上、提示框開著，連按兩下 Esc：提示框收起、照常刪單（main 用原生 `title`，結果相同）；搜尋列開著但焦點在別處，連按兩下 Esc：照常刪單、搜尋列不關；焦點在搜尋框按 Esc：搜尋列關閉、焦點回「加入商品」、不跳提示。編輯清單按「移除」後連按兩下 Esc：先取消移除確認、再離開編輯模式，都不跳提示、不刪單。

下單面板亮起的確認鈕（台股的一般與分倉、美股）也是面板裡常駐的狀態，不會自己逾時收起：Esc 只在這一下是給下單面板時取消確認（[`usePanelEsc`](../../src/hooks/use-panel-esc.ts)：焦點在下單面板裡；或焦點掉到 `<body>`，而且最後一次操作（點選、取得焦點、滾輪）在下單面板裡），處理了就 `preventDefault`，不算進雙擊 Esc 全部刪單；
沒有登記 `useEscClose`，理由和自選清單相同。最後一次操作在別的面板時按 Esc，和確認鈕沒亮時相同（照常解除閃電、算進雙擊 Esc），確認鈕維持亮著。帳戶選單開著時，一下 Esc 只關選單（`useEscClose`），再一下才取消確認。

當日走勢的顯示設定與時段選單也用 `usePanelEsc`（面板是走勢圖的外層）：它們點別的面板不會關（背景層只蓋住走勢圖那一格），留在畫面上時就是常駐的狀態。最後一次操作在走勢圖時，Esc 關閉浮層，處理了就 `preventDefault`，不算進雙擊 Esc 全部刪單；
最後一次操作在別的面板時按 Esc，和浮層沒開時相同（照常解除閃電、算進雙擊 Esc），浮層維持開著。沒有登記 `useEscClose`，所以浮層開著時有 ＊ 的快捷鍵照常作用，和 main 相同。下單面板的確認鈕也亮著時，一下 Esc 只處理最後一次操作的那個面板。

---

## 鍵盤與快捷鍵

### 現有快捷鍵（UX-KEY-1）

| 按鍵 | 作用 | 範圍 |
| --- | --- | --- |
| Esc 連按兩下（0.6 秒內） | 台股證券與期貨帳戶的未成交委託全部刪單（不刪美股複委託；第一下先跳提示；設定開啟才有，預設關閉） | 主視窗，焦點不在輸入框時 |
| B／S | 主視窗的台股下單面板與組合單切成買／賣（美股下單面板不切換；按著 Ctrl、⌘ 或 Alt 時不切換，例：Ctrl／⌘＋S 不會切成賣；按著 Shift 時照樣切換） | 主視窗，焦點不在輸入框時 |
| Esc | 關掉最上層、取消拖曳、取消下單面板亮起的確認、關掉當日走勢的顯示設定與時段選單、解除點價或閃電；圖表上取消畫圖工具、清除量測、取消選取的畫圖物件 | 依當下開著的東西 |
| Ctrl／⌘＋K ＊ | 開指令面板（找商品、新增面板） | 主視窗，打字時也可以 |
| Ctrl／⌘＋/ ＊ | 開、關快捷鍵一覽 | 任何視窗，打字時也可以 |
| Ctrl／⌘＋, ＊ | 開設定 | 主視窗，打字時也可以 |
| 未設定 ＊ | 開版面庫 | 主視窗，打字時也可以 |
| Ctrl／⌘＋1–6 ＊ | 切到自選清單、K 線圖、下單面板、閃電下單、持倉、委託；有好幾個時再按一次換下一個。帳務、五檔、成交明細、條件單管理、AI Agent 預設未設定 | 主視窗，打字時也可以 |
| Ctrl／⌘＋Shift＋[、] ＊ | 目前面板的上一個、下一個分頁 | 主視窗，打字時也可以 |
| Alt＋1–9 ＊ | 第 1–9 個常用週期 | 焦點在圖表 |
| Alt＋Shift＋H ＊ | 隱藏／顯示全部畫圖（只影響這張圖） | 焦點在圖表 |
| Ctrl／⌘＋L | 鎖定／解鎖委託線（所有圖表一起） | 焦點在圖表 |
| Alt＋T／H／V／P／R／F／N／M ＊（射線、延伸線預設未設定） | 切換畫圖工具 | 焦點在圖表 |
| Ctrl／⌘＋Z、Ctrl／⌘＋Shift＋Z、Ctrl／⌘＋Y | 畫圖復原、重做 | 焦點在圖表 |
| Delete／Backspace | 刪除選取的畫圖物件（不會刪委託線） | 焦點在圖表 |

有 ＊ 的可以在 設定 → 快捷鍵 改鍵、清除、還原（#406），改過的存在這台電腦的 `sj-pro-shortcuts`。登錄表是 `src/lib/shortcuts/registry.ts`，設定頁、一覽、比對都讀這一份：改了固定鍵也要改這裡，改鍵時的衝突檢查才會對。有 ＊ 的動作：

- 一律不送單。
- 委託確認、任何對話框、選單或浮層開著時不作用（`src/lib/shortcuts/guards.ts` 的 `layerOpen`）；輸入法組字中、按住重複、正在錄製新按鍵時也不作用。新的對話框不走 `useEscClose` 時要有 `role="dialog"`，沒有的加 `data-blocks-shortcuts`。
- 切到面板時，焦點放在面板本身，不放在按鈕或輸入框（`src/lib/shortcuts/panels.ts`）：切過去後按 Enter、空白鍵不會送單。
- 不能設成單獨一個字母或數字（要搭配 Ctrl／⌘ 或 Alt；打字時也可以用的動作只能搭配 Ctrl／⌘ 或用 F 鍵）；作業系統與瀏覽器用掉的鍵不能設。

自選清單選到「庫存」時是唯讀的：焦點在自選清單內的加入（/）、移除（Delete／Backspace）、調整順序（Alt＋↑／↓）都不作用；庫存不寫入伺服器的自選清單，只有使用者按「加到其他清單…」才寫入指定的那一份。

Esc 連按兩下的設定有兩個開關，名稱不同：設定視窗是「雙擊 Esc 全部刪單」（`settings-dialog.tsx`），條件單設定是「Esc 連按兩下取消全部委託」（`conditional-dialogs.tsx`）；兩個都改 `src/lib/risk.ts` 的 `escCancelAll`。

程式位置：`src/hooks/use-hotkeys.ts`（Esc 連按兩下、B／S、Ctrl／⌘＋K）、`src/hooks/use-shortcut-keys.ts`（其他隨時可用的動作）、`src/hooks/use-panel-shortcuts.ts`（切面板與分頁）、`src/hooks/use-chart-shortcuts.ts`（週期、隱藏畫圖）、`src/hooks/use-chart-drawings.ts`（畫圖快捷鍵）、`src/components/candle-chart.tsx`（Ctrl／⌘＋L、取消拖曳委託線）、`src/hooks/use-esc-close.ts`（關掉最上層）、`src/hooks/use-panel-esc.ts`（取消下單面板亮起的確認、關掉當日走勢的顯示設定與時段選單），以及各元件自己登記的 `keydown` 監聽（多半在 `window`；`market-pulse-panel.tsx`、`quote-board-settings.tsx` 在 `document`，`server-settings-dialog.tsx` 在對話框元素上）。

---

## 面板

新增面板的步驟：

1. 在 [`src/lib/workspace.ts`](../../src/lib/workspace.ts) 的 `BlockType` 加上新面板的類型，並在同檔的 `BLOCK_META` 登記：名稱（`label`）、一句說明（`description`）、
   分類（`category`：`market`／`trading`／`account`／`derivatives`／`tools`）、預設與最小尺寸（`defaultSize` 的 `w`、`h`
   與 `minW`、`minH`）、能否釘選商品（`pinnable`）、是否只能有一個（`singleton`）。
2. 在 [`src/App.tsx`](../../src/App.tsx) 的 `BlockBody` 加一個 `case`，畫出面板內容。可以彈出成獨立視窗的面板，還要加進同檔的 `POPOUT_TYPES`，並在 `PopoutView` 的 `switch` 加一個 `case`。跟著商品走、但不支援美股的面板，加進 `src/lib/us-block-route.ts` 的 `US_UNSUPPORTED`（主視窗與彈出視窗都會檢查）。
3. `src/App.tsx` 會替面板加上（主視窗與彈出視窗各一處）：`panel.css.ts` 的 `panel`、`PanelChrome`
   （[`panel-chrome.tsx`](../../src/components/panel-chrome.tsx)：標題列、拖曳、連動與釘選、彈出、移除）與 `PanelErrorBoundary`（UX-PERF-1）。
   面板不得自己做標題列。
4. 內容用 `panel.css.ts` 的 `panelBody`。
5. 資料狀態用 `AsyncStatus`，讀取、空、錯誤分開。
6. 縮到最小尺寸仍要能用：內容自己捲動，工具列不被擠出。
7. 商品來源用連動群組或釘選。
8. 會送單的面板，照〈交易安全〉。

---
