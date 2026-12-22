# 已知例外與待做

需要時才查這個檔：改到某個檔案時，在〈已知例外〉用檔名搜尋。規則與例外流程在 [README.md](README.md)〈介面規範〉。
沒寫檔名的〈…〉，本檔沒有的章節在 [ui-design-system.md](ui-design-system.md)。

## 已知例外

下表列出目前查到、還不符合規則的既有程式，以及規則本身的豁免。新程式不得照這些寫法；改到這些地方時，
能順便改成合規的就改。「規則」欄在 UI-KIT-1 後面寫的是那一條裡的哪一段；寫「設計變數」的列是既有的樣式檔與 `.tsx`，屬於建議的部分，不是違規。
這張表不保證列出全部既有違規；改到既有程式時照規則改，或照 README〈例外〉處理。

| 位置 | 規則 | 內容 | 說明 |
| --- | --- | --- | --- |
| `src/theme.css.ts`、`src/lib/theme-palette.ts` | UI-KIT-1 設計變數 | 定義色票與尺度本身 | 豁免 |
| `src/components/watchlist.tsx`、`watchlist.css.ts`（自選清單標題列與列高） | UI-KIT-1 設計變數（面板標題列、列高） | 標題列整條是工具列：13px 粗體清單名稱＋檔數，不是 `panelTitle` 的大寫小標題；列高 40／46／28／50／62px，不是 `rowHeight.base`（ui-design-system.md〈列高〉） | 使用者 2026-12-19 核准的自選清單改版（#558）。面板內容崩潰時，`App.tsx` 改由 `PanelErrorBoundary` 的 `chrome` 畫一般標題列，面板照樣能拖曳、關閉 |
| `src/components/controls.css.ts` | UI-KIT-1 元件 | 共用控制元件樣式本身 | 豁免 |
| `.tsx` 行內樣式寫死的字級：`chips-card.tsx`、`feature-gate.tsx`、`event-toasts.tsx`（`` `${scale}rem` ``）；SVG 的 `fontSize` 屬性 | UI-KIT-1 設計變數 | 沒用 `vars.fontSize[n]`；寫成 px 的不跟字級設定縮放 | px 的清單與次數在 `src/design-rules.test.ts` 的 `PX_FONT_SIZE_ALLOWED`；逐面板套用時處理 |
| 既有的面板、對話框與工具列 | UI-KIT-1 設計變數（角落對齊） | 角落元件離兩條邊的間距不是 `space[3]` 加 1px，上方和側邊間距不同，同一列的分段切換與按鈕高度、圓角不同；對話框底部的按鈕靠右，沒有用 `actions`。例：`notice-center.css.ts` 的工具列上方 `4px`、側邊 `space.sm` | 逐面板套用時處理；沒有自動檢查 |
| `apply-guide.css.ts`（申請引導，`assistant-fab.css.ts` 也用它的色票 `g`） | UI-KIT-1 | 自己的色票：Shioaji logo 藏青（2026-11-25 owner 選定），40 處寫死的色碼與陰影；浮鈕滑過用 `filter: brightness(1.08)`（色票沒有滑過色） | 申請流程在登入前、獨立於 App 主題；清單與次數在 `src/design-rules.test.ts` 的 `RAW_COLOR_ALLOWED` |
| 熱力圖、市場脈動的磚塊滑過（`sector-heatmap.css.ts`、`market-pulse-panel.css.ts`） | UI-KIT-1 | 用 `filter: brightness()`：磚塊顏色隨資料連續變化，沒有對應的 `*Hover` token | 不是按鈕，維持原樣 |
| 淺色警示 `warning`（amber-700 `#b45309`）疊在滑過底 `muted` 上 | UI-KIT-1 顏色（對比） | 4.24:1，不到 4.5:1；只發生在警示字所在的列被滑過時。警示標籤用 `warningBg`＋`warningForeground`（6.37:1），不受影響 | 使用者 2026-12-09 指定 amber-700 |
| 深色錯誤 `danger`（red-400 `#f87171`）和台式「漲」（`#f23645`）同色系 | UI-KIT-1 顏色 | 兩色對比 1.41:1；對齊 Tailwind red 的取捨（main 原本用朱紅避開） | 錯誤一律搭 `CircleX` 圖示或文字說明，不單靠顏色 |
| 選自訂主題「藍」預設組時，淺色選中的 `accent` 字在 `accentDim` 上 | UI-KIT-1 顏色（對比） | 4.27:1（淡底疊在面板）／3.88:1（疊在凹陷底） | 使用者 2026-12-09 決定沿用：字加粗、靠外框分辨；標準主題（中性強調色）沒有這個問題 |
| 淺色台式的綠（`down`）當文字 | UI-KIT-1 顏色（對比） | 對 `panel` 4.34:1、對 `panelRaised` 4.08:1；實心賣鈕已用加深的 `downSolid` | 使用者挑的漲跌色，不在這次範圍 |
| `src/ui/tab-group/tab-group.css.ts` 的分隔線（`TabGroupSplitLayout`） | UI-KIT-1 觸控 | 觸控時抓取區照 Orca 約 8px（線 1px＋往一側 7px），不到 44px | 放大會蓋到兩邊格子的內容與分頁列；照 Orca 維持。使用者 2026-12-18 核准 |
| `controls.css.ts` 的 `button`；`src/ui` 的 `Switch`、`Tabs`、`RadioGroup`、`Collapsible`、`linkTrigger` | UI-KIT-1 觸控 | 觸控時不到 44×44px：`button` 只加了高度，`size: 'sm'` 的單字按鈕約 34px 寬；`Switch` 是 main 的樣式，30×16px；`Tabs` 的分頁、`RadioGroup` 的選項、`Collapsible` 的展開鈕樣式由呼叫的地方給（`tabClassName`、`itemClassName`、`triggerClassName`），`linkTrigger` 是文字鈕，這幾個都沒有觸控尺寸 | 逐元件補上；沒有自動檢查 |
| 既有的 `*.css.ts` 與 `.tsx` | UI-KIT-1 元件、設計變數 | 寫死的色碼、字級、圓角（寫死數值的樣式檔列在 `src/design-rules.test.ts` 的 `STYLE_HARDCODED_ALLOWED`），自己寫的按鈕樣式與自己標的元件角色，沒有逐一列出。寫死的圓角除了 22 處膠囊寫成 `'999px'` 或 `999`（標籤改用 `sm`，使用者 2026-12-10 決定），多數是 1–9px 的固定值（例：`'2px'`、`3`）；`apply-guide.css.ts`、`assistant-fab.css.ts` 另有 10、12、14px 與 `'0.9em'` | 逐面板套用時處理；沒有自動檢查 |
| `.tsx` 裡寫死的色碼 | UI-KIT-1 設計變數 | 9 個檔案：`candle-chart.tsx`、`chain-ui.tsx`、`custom-indicator-editor.tsx`、`feature-gate.tsx`、`intraday-chart.tsx`、`intraday-wall.tsx`、`layout-library.tsx`、`sparkline.tsx`、`watchlist.tsx`。`chain-river.tsx` 用文字比對也會命中，但那是檔案裡自己的函式 `rgb()`、`rgba()`，顏色來自 `vars.color`；`combo-ticket.tsx` 命中的是註解裡的 issue 編號（例：`#139`） | 自動檢查不看 `.tsx` |
| `.ts` 裡寫死的色碼：`src/hooks/use-chart-drawings.ts`，`src/lib/` 的 `chart-drawing-fib.ts`、`chart-drawing-layer.ts`、`chart-drawings.ts`、`chart-indicators.ts`、`custom-indicators.ts`、`heat-scale.ts`、`indicator-defs.ts`、`theme-palette.ts` | UI-KIT-1 設計變數 | 圖表、畫線、指標、熱力圖、自訂配色用的色碼 | 自動檢查不看 `.ts`。`src/lib/theme-palette.ts` 是色票本身（豁免）；其他逐面板套用時處理 |
| canvas 取色：`sparkline.tsx`、`chain-river.tsx`（用 `cssColor()` 讀 `vars.color`）、`src/lib/heatmap-export.ts`（顏色來自 `src/lib/heat-scale.ts` 的 `heatPalette()`） | UI-KIT-1 顏色 | 沒用 `getChartColors()` | 逐面板套用時處理 |
| canvas 圖表文字：`candle-chart.tsx`、`intraday-chart.tsx`、`intraday-wall.tsx`、`opt-payoff.tsx`、`replay-panel.tsx`、`src/lib/chart-highlow.ts`、`src/lib/heatmap-export.ts` | UI-KIT-1 設計變數 | 寫死 JetBrains Mono 與 px 字級 | 圖表字體還沒改成共用設定（〈待做與遷移順序〉） |
| canvas 圖表的圓角：`chain-river.tsx` 的 `ctx.roundRect`、`src/lib/chart-highlow.ts` 的 `roundRect` | UI-KIT-1 設計變數 | 用 px 數字畫圓角 | canvas 的繪圖 API 只收數字 |
| `chart-drawing-tools.css.ts` 的 `slider`、`intraday-chart.css.ts` 的 `slider`、`command-palette.css.ts` 的 `input`、`panel-library.css.ts` 的 `searchInput`、`derivative-explorer.css.ts` 的 `select`、`opt-payoff.css.ts` 的 `monthSelect`、`watchlist.css.ts` 的 `typeSelect`（沒有程式使用） | UI-KIT-1 輸入與鍵盤 | 寫了 `outline: 'none'`，沒有替代的焦點樣式 | 〈待做與遷移順序〉。`src/design-rules.test.ts` 記錄所有 `outline` 設成 none 或 0 的檔案與次數（含有替代樣式的） |
| `custom-indicator-editor.tsx`（2 處）、`indicator-dialog.tsx`、`replay-panel.tsx` | UI-KIT-1 輸入與鍵盤 | 用 `type="number"`；都不是委託內容（指標參數、回放練習的數量） | 〈待做與遷移順序〉 |
| `server-settings-dialog.tsx` | UI-KIT-1 元件 | 自己做焦點鎖定（監聽 Tab） | 換到 `src/ui` 時，Esc 照 UX-KEY-1 做 ux-guidelines.md〈Esc 對照驗收〉 |
| `src/hooks/use-poll.ts` 的 `usePoll`（`debug-panel.tsx`、`server-manager.tsx` 使用） | UX-PERF-1 | 視窗隱藏時照樣輪詢 | 逐面板套用時處理 |
| `watchlist.tsx` 非自訂排序時每 10 秒重新排序的計時器、`debug-panel.tsx` 每秒更新的計時器 | UX-PERF-1 | 視窗隱藏時照樣執行 | 逐面板套用時處理 |
| `tick-tape.tsx`、`vol-profile.tsx` | UX-PERF-1 | 用 `src/lib/stream.ts` 的 `onAnyTick` 逐筆更新畫面 | 逐面板套用時處理 |
| `candle-chart.tsx` 的台股即時 K 棒 | UX-PERF-1 | 用 `onAnyTick` 收每一筆成交（#555：行情 store 一批只看得到最後一筆，開盤價與量會漏） | 核准的逐筆用法，條件：逐筆只併進記憶體裡的 K 棒，畫面（`series.update`、K 棒讀值、指標）仍跟著行情 store 每 50ms 的通知一批畫；缺口補抓那一筆例外（120 秒節流）。效能測試在 `candle-chart-live-perf.test.tsx`（commit 次數不隨成交筆數變多）。維護者 2026-12-19 核准 |
| `intraday-chart.tsx` 的台股即時走勢 | UX-PERF-1 | 用 `onAnyTick` 收每一筆成交（#557：行情 store 一批只看得到最後一筆，每分鐘的開高低與量會漏） | 做法與條件同上一列（K 線）：逐筆只併進記憶體，畫面（`series.update`、參考價、讀值）跟著行情 store 每 50ms 的通知一批畫；測試在 `intraday-chart-session.test.tsx`（畫圖次數不隨成交筆數變多）。維護者 2026-12-22 核准 |
| 只放圖示、沒有 `aria-label` 的按鈕（清單與數量在 `src/design-rules.test.ts` 的 `ICON_ONLY_ALLOWED`） | UI-KIT-1 輸入與鍵盤 | 只有 `title` 或沒有名稱，螢幕閱讀器與語音控制叫不出來 | 補上 `aria-label` 時把清單數字改小 |
| 閃電下單合計列（`flash-totals-bar.tsx`）的「買全刪／賣全刪」 | UX-TRADE-10 | 閃電下單啟用時按一下就刪除這個商品、這一邊（買或賣）的委託，沒有第二下確認，不取消停損停利（`flash-order.tsx` 的 `cancelSide`） | 既有行為，維持原樣；要改成兩段式先問維護者 |
| 閃電下單（`flash-order.tsx`）的「全刪」 | UX-TRADE-10 | 按一下就刪除這個商品的委託，並取消這個面板的停損停利，沒有第二下確認 | 既有行為，維持原樣；要改成兩段式先問維護者 |
| 閃電下單（`flash-order.tsx`、美股的 `flash-order-us.tsx`）點委託量刪單 | UX-TRADE-10 | 不必先啟用閃電，點一下就刪除這個價位、這一邊的委託，沒有第二下確認 | 既有行為，維持原樣；要改成先啟用或兩段式先問維護者 |
| 閃電下單（`flash-order.tsx`）的「平倉」 | UX-TRADE-10 | 閃電啟用時按一下就取消這個面板的停損停利並送出平倉單，面板自己沒有第二下確認；「手動下單確認」開啟時才會跳確認視窗 | 既有行為，維持原樣；要改成兩段式先問維護者 |
| `conditional-dialogs.tsx`「全平並取消」結果畫面的「再平倉剩餘部位」 | UX-TRADE-10 | 按一下就重新查詢委託與持倉，並送出剩餘部位的平倉 | 既有行為，維持原樣；要改成兩段式先問維護者 |
| 「自動拆單」設定（`src/lib/order-split.ts` 的 `getAutoSplit`；下單面板與閃電下單的 `order-split-row.tsx`） | UX-TRADE-10 | 開啟時一張超過期交所每筆口數上限的委託會拆成幾筆送出，預設開啟（規則是預設關閉） | 不改總口數、價別、價格，前一筆被接受才送下一筆；停損與平倉也需要它才送得出去。維護者 2026-12-22 核准 |
| 超過口數上限的反手（`src/lib/reverse-split.ts`） | UX-TRADE-3 | 先用 `requestOrderConfirm` 確認一次整張單，之後平倉、開倉兩段用 `source: 'auto'` 送出，不再各問一次 | 確認視窗依序列出實際會送的每一筆（與送出的是同一份），並寫明平倉沒有全部完成就不會開倉；關閉下單確認也一律先問。維護者 2026-12-22 核准 |
| `src/lib/custom-indicators.ts` 的 `compute` | UX-PERF-1 | 圖表上的自訂指標在主執行緒同步計算（`runCustom`），沒有量過是否超過 50ms | 量過單次執行時間再處理 |
| `sector-heatmap.tsx` 側欄排行的 2 處 `motion.button layout`（清單在 `src/design-rules.test.ts` 的 `LAYOUT_ALLOWED`） | UX-PERF-1 | 沒有 `layoutDependency`，每次重繪都重新量版面；跟著行情重排時也播動畫 | 補上 `layoutDependency` 時把清單數字改小 |
| 既有樣式檔的位移動畫（例：`hud-header.css.ts` 的 `switchTrack` 圓點與 `progressGlider`） | UI-KIT-1 動態 | 減少動態效果時照樣位移（`src/ui` 的 `Switch` 用自己的樣式，圓點不滑） | 逐面板套用時處理；自動檢查只看框架的樣式檔 |
| 既有樣式檔寫死的曲線（`chain-map`、`odometer`、`orb`、`portfolio-bubbles`、`portfolio-lanes`、`portfolio-sector`、`sector-heatmap` 的 `.css.ts`） | UI-KIT-1 動態 | 寫死 `cubic-bezier()` | 逐面板套用時處理；自動檢查只看框架的樣式檔 |
| `hud-header.css.ts` 的 `opt`（`custom-theme-editor.tsx`、`settings-dialog.tsx`、`server-manager.tsx` 使用） | UI-KIT-1 元件 | 自己的分段切換樣式（`optBase`），沒用 `controls.css.ts` 的 `segment` | 逐面板套用時處理 |
| `settings-dialog.tsx`、`background-execution-setting.tsx`、`server-manager.tsx` | UI-KIT-1 元件 | 直接用 `hud.switchTrack` 做開關，沒用 `src/ui` 的 `Switch` | 設定視窗改版時換 |
| `settings-dialog.tsx` 的「↺ 重設為預設版面」 | UX-TRADE-10 | 按一下就換成預設版面並關閉視窗 | 設定視窗改版時處理 |
| 既有程式裡的 emoji 與符號字元（通知標題的 ⚡🎯🧩🗑✏️📈🟢🔴🔗🔒🚀♻️🚨、提示文字前的 ⚠、當狀態的 ✓✕✗、當漲跌或排序箭頭的 ▲▼、↺）；清單與次數在 `src/design-rules.test.ts` 的 `EMOJI_ALLOWED` | UI-KIT-1 圖示 | 圖示只用 lucide；▲▼ 只允許在主報價大字旁 | 逐面板換成 lucide 圖示（`TriangleAlert`、`Check`、`X`、`RotateCcw`、`ArrowUp`／`ArrowDown`）或正負號時把清單數字改小；通知的圖示改由 `kind` 決定 |
| 寫死的 z-index（37 種值，例：`src/ui` 的 `Dialog` 209–210、浮層 300、通知 1000、指令面板 2000、委託確認 2200）；清單與次數在 `src/design-rules.test.ts` 的 `RAW_Z_INDEX_ALLOWED` | UI-KIT-1 設計變數（層級） | 沒用 `vars.z.*`；指令面板與指標設定（2000）比 `src/ui` 浮層（300）高，裡面放 `Select` 會被蓋住 | 逐面板換成 `vars.z.*`（ui-design-system.md〈層級〉） |
| lucide 圖示寫死 `size` 數字（17 種，6–34px）或改 `strokeWidth`（10 種）；清單與次數在 `src/design-rules.test.ts` 的 `LUCIDE_ALLOWED`（`src/ui/base.tsx` 與 `design-gallery` 也在清單上） | UI-KIT-1 圖示 | 不跟字級設定縮放 | 逐面板換成 `icon.sm`／`icon.md`／`icon.inline` |
| 面板標題列（`panel.css.ts` 的 `panelTitle`：0.68rem、字距 0.08em、大寫、上下 7px） | UI-KIT-1 設計變數 | 不在八級字級上，字距與大寫和〈字重、行高、字距〉不同 | 使用者 2026-12-10 決定維持現況（保留強調色短條） |
| 主報價（`quote-board.css.ts` 的主價 1.9rem） | UI-KIT-1 設計變數 | 不在八級字級上 | 照〈字級〉改成跟面板寬度縮放（24–40px）時處理；▲▼ 在報價板允許 |
| 價格閃動（`watchlist` 的 `flash-up`／`flash-down`） | UI-KIT-1 動態 | 減少動態效果時照樣閃；報價表、T 字報價不閃；沒有節流 | 照〈價格閃動〉做（含「自選清單閃動」設定，待做） |
| 列高：五檔（`depth-ladder`）寫死 22px，其他表格用 padding 撐高 | UI-KIT-1 設計變數 | 沒用 `vars.rowHeight.*`，字級調大時文字會被切 | 逐面板套用時處理 |
| 停用的外觀：`opacity` 0.3–0.6、`cursor: not-allowed` 27 處 | UI-KIT-1 元件 | 規則是 `opacity: 0.5`＋`cursor: default` | 逐面板套用時處理 |
| `:focus` 69 處（滑鼠點也出現焦點外框） | UI-KIT-1 輸入與鍵盤 | 規則是 `:focus-visible` | 逐面板套用時處理 |
| 數字格式：約 45 個各自的格式函式 | UI-KIT-1 | 千分位、萬／億、K／M、空值各面板不同 | 逐面板換成 `src/lib/utils/format.ts`（〈數字格式〉）。直接呼叫 `toLocaleString`／`Intl.NumberFormat` 的已全部換掉，`src/design-rules.test.ts` 只允許 format.ts；剩下的是各自用 `toFixed` 的小函式（本來就不分組，不跟設定「數字千分位」） |
| 畫面用字：「買進／賣出」與「買／賣」、`LMT`／`MKT` 與「限價／市價」混用 | UX-TRADE-6 | 沒照 terminology.md | 逐面板改 |

自己監聽 Esc 的既有元件，見 ux-guidelines.md〈和一般做法不同的既有元件〉。

---

## 待做與遷移順序

### 待做

- **下單相關畫面需要的參數**（換到該畫面時做）：`HoverPopover` 點外面要擋住（點擊不傳到底下）；委託確認開啟時焦點在「取消」。
  `src/ui` 目前沒有這兩個參數，要照 ui-design-system.md〈新增 src/ui 元件或參數〉加。
- **換既有畫面到 `src/ui` 會改到既有的 Esc 寫法**：依 UX-KEY-1，每換一個畫面，都要在 main 與分支上各做一次
  ux-guidelines.md〈Esc 對照驗收〉，結果相同才可以，並在 PR 說明附上結果。
- 按鈕、輸入框、標籤與徽章：共用樣式是 `controls.css.ts` 的 `button`、`input`、`tag`，既有畫面還沒換，逐面板換（待做）。
- 數字輸入框：用 `input` 的 `numeric`，逐面板換；下單相關的最後換，換的時候不改 Enter、不合法值的處理與自動帶價的行為。4 處 `type="number"` 改成文字框。
- 圖表字體：canvas 圖表的座標軸文字寫死 JetBrains Mono，改成共用設定（待做）。介面字體是 Inter 與 JetBrains Mono（`vars.font`），`index.html` 從 Google Fonts 載入這兩款。
- **設計系統定案（2026-12-10）後要做的元件與設定**（ui-design-system.md 對應章節已寫好規格）：
  - 字級設定加 150%「特大」（`src/lib/theme-store.ts` 的 `FontScale` 目前只有 1／1.15／1.3）；做好之前截圖用開發者工具把 `html` 的 `font-size` 設成 24px。
  - 報價表、T 字報價改成只閃最新價那一格；同一格 0.5 秒內最多閃一次；減少動態效果時不閃（〈價格閃動〉）。「自選清單閃動」設定已做（#558）。
  - `src/ui` 加按鈕兩段式、數字輸入＋步進鈕（照〈新增 src/ui 元件或參數〉）。`Tooltip`、`ContextMenu`、確認對話框（`ConfirmDialog`）已做（#558）。
  - 共用格式函式：已建在 `src/lib/utils/format.ts`，千分位跟著設定「數字千分位」（〈數字格式〉）；剩下逐面板換。
  - 字體：清單加 `'PingFang TC'`、`'Microsoft JhengHei'`；Inter 與 JetBrains Mono 隨 App 打包（不從 Google Fonts 載入）；JetBrains Mono 補載 600；`display` 與 `body` 併成 `sans`。
  - 通知（`event-toasts`）照色彩 v3 換樣式：拿掉色條與彩色外光，只有圖示帶色；標題拿掉 emoji。
- 陰影：各檔案原本寫死的陰影是為深色主題調的，淺色下過重。目前只新增 `vars.shadow.*`（`src/ui` 的浮層用 `shadow.popover`），既有檔案寫死的陰影都沒換（2026-12 重數約 49 處，新增的在 `assistant-fab.css.ts`、`bottom-dock-us.css.ts`、`apply-guide.css.ts`；判斷：算法和原本寫的 43 處不同，數字沒有對齊），換了深色畫面也會變。逐面板套用時換（待做）。
- 目前查到的既有程式不符 UX-PERF-1 的地方，列在〈已知例外〉（沒有逐檔查完），
  逐面板套用時處理（待做）。

---
