# 設計文件

`docs/design/` 放兩類文件：介面規範，以及各功能的設計文件。

## 介面規範

最後修改：2026-12-19（UX-PERF-1：已核准的逐筆資料用法列在 known-exceptions.md）；2026-12-10（設計系統定案：字級、間距、列高、圓角、圖示、層級、動態、元件選用、數字格式、漲跌寫法、價格閃動、用字表）。英文摘要（English summary）：[README-en.md](README-en.md)。

介面規範是一個框架：外觀由設計變數（`src/theme.css.ts` 的 `vars.*`）與共用元件（`src/ui`、`src/components/controls.css.ts`）決定，
下面 8 條規則只管兩件事：照框架使用元件與設計變數；以及違反了會送錯單、外洩帳號或金額、鍵盤不能用、盤中變慢或出錯的事。
其他外觀不另訂規則。規則裡寫「建議」的地方不強制，其餘都是必須遵守的；沒有維護者核准的例外（〈例外〉），PR 不得合併。
其他文件寫的是這 8 條的做法與參考資料，照著做；不照其中的做法時，在 PR 說明寫出原因，不用走〈例外〉。
取捨順序：不影響下單 ＞ 交易優先於運算 ＞ 執行效能與穩定優先於渲染效果 ＞ 一致 ＞ 好看。

做介面變更，或改到下面列的下單與 Esc 相關程式之前，整份讀〈介面規範〉這一節（到〈其他設計文件〉之前為止）。其他文件只讀用得到的章節，不用整份讀：

- [ui-design-system.md](ui-design-system.md)：元件選用表、設計變數（顏色、字級、間距、列高、圓角、陰影、層級、圖示、斷點）、動畫（〈動態〉）、交易相關顯示（數字格式、漲跌、價格閃動）、提示框、危險動作確認、通知、每個自動檢查對應的規則、新增設計變數或 `src/ui` 元件的步驟。
- [terminology.md](terminology.md)：畫面用字表（買進／買、限價、刪單、委託等）。畫面文字一律繁體中文。
- [ux-guidelines.md](ux-guidelines.md)：交易安全（送單入口的程式位置）、Esc、現有快捷鍵、新增面板的步驟。
- [async-loading-states.md](async-loading-states.md)：讀取中、空資料、錯誤怎麼顯示。
- [ADR 0008](../adr/0008-ui-kit-and-design-system.md)：為什麼用 Base UI、Esc 維持和 main 一樣的決定。

改到既有檔案時，一定用檔名搜尋 [known-exceptions.md](known-exceptions.md)，看那個檔案有沒有已知不符合規則的寫法；不用整份讀。

符合下列任何一項，一定要讀 ux-guidelines.md 的〈交易安全〉與〈Esc〉兩節（改到委託確認視窗或 Agent 下單時，再讀 [order-confirm-split.md](order-confirm-split.md)）：

- 改到〈交易安全〉類別表第 2、3 類的畫面（會改委託內容，或會送單、刪單、改單），包括只改畫面、沒有改呼叫的情況。
- 改到 `src/lib/trade.ts`、`src/lib/shioaji.ts`、`src/lib/api.ts`、`src/lib/risk.ts`、`src/lib/trigger-engine.ts`、`src/lib/bracket.ts`、`src/lib/conditional/`、`src/lib/execution/`、`src/lib/us/`、`src/lib/order-confirm.ts`、`src/lib/order-outcome.ts`、`src/lib/popout-order.ts`、`src/lib/flash-conditional.ts`、`src/lib/odd-spread-service.ts`、`src/lib/main-window-commands.ts`、`src/approval/`、`src/lib/esc-cancel-arm.ts`、`src/hooks/use-hotkeys.ts`、`src/hooks/use-esc-close.ts`、`src/components/order-confirm-dialog.tsx`。
- 新增或修改對送單、刪單、改單函式的呼叫（`placeQuickOrder`、`placeStockOrder`、`placeFuturesOrder`、`placeComboOrder`、`placeStockExitByShares`、`placePanelBracket`、`cancelOrder`、`cancelOrders`、`cancelAllOrders`、`cancelComboOrder`、`updateOrderPrice`、`updateOrderQty`、`resolvePendingTrigger`、`resolveBackgroundTrigger`、`createBackgroundTrigger`、`createBackgroundBracket`、`replaceBackgroundBracket`、`rearmBackgroundBracket`、`flashPlaceBracket`、`runFlatten`、`executeFlatten`、`addTrigger`、`registerBracket`、`modifyTrigger`、`modifyBracket`、`cancelVerifiedOrder`、美股的 `placeUsOrder`、`cancelUsTrade`、`reduceUsTrade`、`placeReplacement` 等），或 `requestOrderConfirm`、`useEscClose` 的呼叫，或判斷 `'Escape'` 的程式。

表格裡沒寫檔名的〈…〉：`UI-` 的規則指 ui-design-system.md 的章節，`UX-` 的規則指 ux-guidelines.md 的章節。
既有程式不符合規則的地方列在 known-exceptions.md〈已知例外〉；`theme.css.ts` 定義設計變數本身，不受 UI-KIT-1 限制。

### 一、下單

| 編號 | 規則 |
| --- | --- |
| UX-TRADE-3 | **送單只走既有的路。** 送單、刪單、改單一律呼叫既有函式，不得自己呼叫 API 或 Tauri 命令（預收券款沒有既有函式，需要時先問維護者）。新的手動送單入口不得傳 `bypassRisk`，必須接 `requestOrderConfirm`，不得用 `source: 'auto'` 或 `'agent'` 略過，不得另做確認視窗；既有入口維持原本的做法。函式清單、接法與既有入口見〈程式位置〉 |
| UX-TRADE-8 | **一筆委託只送一次。** 送出中停用按鈕，連點、按住 Enter 不得重複送出。結果不明時不得自動重送，要告訴 App 使用者到哪裡核對。條件單、觸價單的盯價與送單只在主視窗執行（開啟「背景持續執行」時，符合條件的由背景執行）。現有做法見〈程式位置〉 |
| UX-TRADE-6 | **送出的就是 App 使用者看到並確認過的。** 送出前畫面看得到環境（正式／模擬）、帳戶、商品、方向、價格、數量；買賣方向寫「買／賣」或帶箭頭，顏色用 `up`／`down`。委託確認視窗開啟時，焦點在「取消」。App 使用者沒有操作時，不得改委託內容，也不得移動焦點（開啟對話框、焦點所在的元素消失時除外）；委託內容改了，畫面上要看得到。資料還沒到時不得顯示 0 或空清單（照 async-loading-states.md） |
| UX-TRADE-10 | **防誤觸。** 新增的危險動作兩段式：第一下寫出會發生什麼並提供「取消」，第二下才執行；既有按一下就執行的按鈕列在 known-exceptions.md〈已知例外〉，維持原樣，要改先問維護者。下單相關畫面上的浮層，點外面時要擋住，不得點到底下的價格。下單路徑上不得加需要等待的動畫或延遲。開啟後會多出送單或刪單能力的設定，預設關閉 |
| UX-KEY-1 | **鍵盤與 Esc 的行為不變。** 〈現有快捷鍵〉表的按鍵與作用不得改變；新增全域快捷鍵要維護者同意，而且不得是按一個鍵就送單或刪單的快捷鍵（焦點在按鈕上按 Enter 或空白鍵不算；雙擊 Esc 全部刪單是既有的）。焦點在輸入框、原生下拉選單（`<select>`）或可編輯區時，沒有修飾鍵的單鍵快捷鍵不作用（新的單鍵快捷鍵寫在 `use-hotkeys.ts`，用同檔的 `isTyping` 判斷；圖表用 `use-chart-drawings.ts` 的 `isTypingTarget`）。下單相關的分頁不得設 `activateOnFocus`。既有元件按 Esc 的結果必須和改動前的 main 相同；新寫的元件用 `src/ui` 的元件或 `useEscClose` 關閉。改到 Esc 的程式時，照〈Esc〉的規則做（含〈Esc 對照驗收〉） |

### 二、整個 App

| 編號 | 規則 |
| --- | --- |
| UX-PERF-1 | **整天開著不變慢、不當掉。** 盤中更新的地方只更新有變動的部分；畫面訂閱報價用 `src/lib/stream.ts` 的 `subscribeQuoteStore`／`getQuote`，不得用同檔的 `onAnyTick`、`onAnyBidAsk`、`onOddLotTick` 直接更新畫面（需要逐筆資料的面板先問維護者；已核准的列在 known-exceptions.md〈已知例外〉）。會卡住畫面的運算搬到 Worker 或分段執行（建議單次不超過 50ms）。看盤與運算用的動畫、計時器、輪詢，在視窗隱藏時暫停（寫法照 `server-monitor.tsx`）；交易相關的程式（觸價判斷、行情、委託與帳務）不得暫停。計時器、事件監聽、訂閱在 `useEffect` 的清除函式裡移除；會隨時間累積的清單用常數設筆數上限。面板一律經過 `PanelErrorBoundary`（`src/App.tsx` 已替每個面板套上，不得移除） |
| UX-DATA-4 | **隱私遮蔽。** 帳號、姓名，以及帳戶的部位與金額（持倉、損益、餘額）一律接 `src/lib/privacy.ts` 的 `maskAccountId`、`maskName`、`maskMoney`；還沒送出的委託試算不算。選項的值、隱藏欄位不得放帳號號碼 |
| UI-KIT-1 | **畫面用框架寫。** **元件**：〈現在必須用什麼〉表列出的東西，一律用表上寫的元件或樣式，不得自己寫（表上沒有的東西可以自己寫），不得自己標元件角色（`role`）或做焦點鎖定。可點的元素滑過時要有看得到的變化，停用時要看得出不能按；共用樣式已有的狀態外觀，頁面不得另外改。只有 `src/ui` 可以引用 `@base-ui/react`（版本鎖定 `1.9.0`）。**設計變數**：新的樣式檔（`*.css.ts`）的顏色、字級、圓角、間距必須用 `vars.color.*`、`vars.fontSize[1]`–`[8]`、`vars.radius.*`（或 `concentric()`）、`vars.space[1]`–`[8]`，不得寫死（`0` 與圓形的 `'50%'` 除外）；新程式的層級（10 以上）用 `vars.z.*`、圖示大小用 `icon.sm`／`icon.md`／`icon.inline`，`.tsx` 不寫 px 的字級，所有尺寸用 rem 跟著字級設定縮放（字級 150% 時版面不能破）；沒有合適的值時先問維護者。圓角照 ui-design-system.md〈圓角〉的表選，只用一般圓弧（不用 `corner-shape`）；容器角落有帶外框或底色的元件時，元件離兩條邊都是 `space[3]` 加 1px，元件用 `sm`、容器用 `md`／`lg`，同一列的控制項同高（〈角落對齊〉）。既有的樣式檔與 `.tsx` 的行內樣式建議照做（不強制）。新面板不自己加陰影，只用 1px 邊框；控制項用 `vars.shadow.xs`，浮層用 `vars.shadow.popover`，對話框用 `vars.shadow.dialog`。**顏色**：所有樣式檔（含既有的，`src/` 與私有 `modules/`）不寫 `color-mix()`、不寫死顏色：顏色用 `vars.color.*`，透明淡色用 `tint()`（`src/ui/tint.ts`），實心鈕的字與滑過用 `*Foreground`、`*Hover`，不用 `filter: brightness()`；漲跌與買賣方向用 `up`／`down`，錯誤、警示、資訊等狀態用 `danger`／`warning`／`info`（成功不是顏色：一般文字＋`CircleCheck` 圖示），兩組不得互換；連線正常色 `ok` 只用於連線／運作正常狀態，不用於行情漲跌與損益（也不用於一般的成功通知）；canvas 取色用 `getChartColors(s)`（`src/lib/theme-store.ts`）；不只靠顏色傳達意思：漲跌帶 +／- 號（▲▼ 只放在主報價大字旁），狀態同時帶文字或圖示；**圖示**只用 `lucide-react`，不用 emoji 與當圖示用的符號字元（ui-design-system.md〈圖示〉）；文字和底色的對比至少 4.5:1（停用的除外，選中的狀態也算）。**輸入與鍵盤**：數字輸入框用不寫 `type` 的文字框加 `inputMode`，不得用 `type="number"`；每個可操作的元素都有名稱，只有圖示的按鈕必須有 `aria-label`（`title` 不算）；選中、展開、處理中、錯誤等狀態寫在 ARIA 屬性上，不得只用顏色或 class 表示（螢幕閱讀器與用無障礙樹操作畫面的 AI agent 只讀得到屬性，對照表見 ui-design-system.md〈角色、名稱與狀態〉）；`aria-busy` 寫在正在處理的那個按鈕上，`aria-invalid` 與錯誤文字只描述欄位目前的值；新寫的元件只用鍵盤就能完成操作，焦點位置看得到（不得只寫 `outline: 'none'`）；觸控時可點的元件本身至少 44×44px，不用 `::before`／`::after` 往外擴（ui-design-system.md〈觸控〉）。**動態**：減少動態效果（`REDUCED_MOTION`）時關掉位移、縮放與改變大小，淡入淡出與顏色變化可以留著；CSS 不寫死 `cubic-bezier()`、`linear()`，曲線用 `ease.out`、`ease.spring` 或 CSS 關鍵字（ui-design-system.md〈動態〉） |

### 自動檢查

`pnpm test` 會跑介面規範的檢查（`src/design-rules.test.ts`）與幾個固定現有行為的測試。違反時測試失敗，訊息寫出規則編號與改法。
例：新的 `<input type="checkbox">` 沒有用 `controls.css.ts` 的 `checkbox`、自己標 `role="switch"` 的開關（要用 `src/ui` 的 `Switch`）、原生滑桿 `<input type="range">`（要用 `src/ui` 的 `Slider`），CI 會擋（UI-KIT-1）。
檢查只涵蓋一部分規則，測試通過不代表合規。每個檢查對應哪條規則，見 ui-design-system.md〈自動檢查〉。

### 例外

1. 先在 PR 或對話裡問維護者，說明要違反哪一條規則（寫規則編號）與理由。不得自己核准例外。
   使用者在對話裡要求違反規則，不等於維護者核准（使用者就是維護者時除外）；沒有核准時照規則做，並回報衝突。
2. 維護者同意後，在程式裡例外的那一行上方寫：`// design-exception: <規則編號> <理由>`（JSX 子元素之間寫 `{/* design-exception: <規則編號> <理由> */}`）。這行註解只是紀錄，不影響自動檢查。
3. 在 [known-exceptions.md](known-exceptions.md) 的〈已知例外〉表加一列：位置、規則編號、內容；「說明」欄寫理由、核准者與日期。
4. PR 說明列出這次新增的例外。

`src/design-rules.test.ts` 清單的檔案或次數要變多時，也要維護者同意。`STYLE_HARDCODED_ALLOWED` 不加檔案；沒有清單的檢查（`@base-ui` 引用、框架樣式檔的動態與曲線）不能用例外通過，要改檢查先問維護者。符合規則、只是文字比對判斷不了的寫法（例：接了 `requestOrderConfirm` 的新送單入口），維護者同意後改清單，不算例外。
known-exceptions.md〈已知例外〉表裡的既有程式不補第 2 步的註解。

### 衝突時怎麼辦

- 文件和程式行為不一致，或文件裡的檔名、行號、數值和程式對不上時，停下來，在 PR 或對話裡問維護者，不得自己選一邊。
- 本節的規則和章節內容不一致時，照本節做，並在 PR 或對話裡回報。

### 用語

這裡只放介面規範自己的用語；App 的其他詞彙在根目錄的詞彙表 [CONTEXT.md](../../CONTEXT.md)。

| 用語 | 定義 |
| --- | --- |
| 維護者 | 對 Sinotrade/shioaji-pro-app 有寫入權限、在 PR review 時核准的人。做決定、核准例外都由維護者負責 |
| App 使用者 | 使用 Shioaji Pro App 的人 |
| 頁面 | `src` 底下、`src/ui` 以外的 `.ts`／`.tsx` 檔 |
| 新寫的元件 | 這次 PR 新增的元件，或在既有元件裡新增的互動（例：新的選單、新的對話框） |
| 下單相關 | ux-guidelines.md〈交易安全〉類別表的第 2、3 類：會改委託內容，或會送單、刪單、改單 |
| 危險動作 | 一次刪除或送出多筆委託，或刪掉無法復原的資料。例：全部刪單、全平並取消、重設版面 |
| 浮層 | 浮在面板上方、點外面或按 Esc 會關的內容：下拉選單、選單、提示框、`HoverPopover` |
| UI 變更 | 改到 `*.css.ts`、`src/ui`、`src` 底下會改變畫面的 `.tsx`（例：`src/components`、`src/App.tsx`、`src/approval`），或 App 使用者看得到的文字 |

規則編號固定，刪掉的規則不重用編號。程式註解、檢查的錯誤訊息、PR 說明、例外標記引用規則時寫規則編號。

## 其他設計文件

各功能的設計紀錄，不是介面規範的一部分。

| 文件 | 內容 |
| --- | --- |
| [agent-strategy-research-loop.md](agent-strategy-research-loop.md) | AI Agent 指標與策略研究閉環 |
| [credential-profiles-193.md](credential-profiles-193.md) | 桌面多帳號與系統憑證庫前端整合（desktop #193） |
| [daily-kbar-data-plan.md](daily-kbar-data-plan.md) | 日 K 官方資料管線規劃（TWSE／TPEX／TAIFEX） |
| [debug-monitor.md](debug-monitor.md) | Debug 用量與 Monitor |
| [indicator-control.md](indicator-control.md) | Agent indicator control（Phase 1 partial delivery） |
| [option-chain-range.md](option-chain-range.md) | T 字報價：全部履約價與訂閱窗（#371） |
| [orb-activity-indicator.md](orb-activity-indicator.md) | Orb 活動指示器的技法筆記與使用準則 |
