# 視覺守則（Design System）

本文件是介面框架的參考：用哪個元件、有哪些設計變數、怎麼新增。規則在 [README.md](README.md)〈介面規範〉；操作方式、交易安全、Esc 與快捷鍵見
[ux-guidelines.md](ux-guidelines.md)。

Shioaji Pro 是交易終端，App 使用者同時看大量跳動的數字。密度維持在桌面 App 的水準（字級見〈字級與字體〉），
外觀用卡片、膠囊與中性灰，不用網站式的大留白。

元件的外觀照 [shadcn/ui](https://ui.shadcn.com)（new-york）的視覺語言：中性底、1px 外框、同一套控制項高度、鍵盤焦點用 3px 的 ring；
色票沿用 App 原本的值（純黑深色、淺色），所以和既有畫面放在一起不突兀。交易終端要高密度，控制項預設高 28px（shadcn 是 36px），
工具列與表格內 24px（〈控制項高度〉）。

所有元件的樣子在開發頁 `/design.html` 看（`pnpm dev` 後開啟；網址參數 `theme=dark|light`、`conv=tw|intl`、`scale=1|1.15|1.3`，
`view=order` 是既有下單面板與新元件重組的對照）。這頁不在 `vite build` 的 input 裡，不會打包進 App。

數值來源：淺色色票沿用 `src/theme.css.ts` 原本的值，不是取自 Radix Colors（新增的淺色陰影以 Radix 的 slate12 `#1c2024` 為陰影色）。

## 現在必須用什麼（UI-KIT-1）

| 要做的東西 | 現在必須用 | 待做 |
| --- | --- | --- |
| 對話框 | `src/ui` 的 `Dialog`：給 `title`（寫出要做什麼事）就有標題列與右上 ✕、置中的預設外觀與遮罩；底部的按鈕給 `actions`（〈角落對齊〉）。要自己排版時才給 `className`，並自己放 `DialogTitle` 與右上 ✕（`aria-label` 寫「關閉」）。既有的下單相關對話框（例：委託確認）維持現有寫法；新的下單相關對話框，或要把既有的換到 `Dialog`，先問維護者（原因見 ADR 0008） | — |
| 分頁 | `src/ui` 的 `Tabs`；外觀用 `controls.css.ts` 的 `tabList`（`listClassName`）、`tab({ on })`（`tabClassName`）、`tabIndicator`（`indicatorClassName`） | — |
| 開關 | `src/ui` 的 `Switch`（外觀由元件處理，頁面不得直接用 `hud.switchTrack`） | — |
| 核取方塊 | 原生 `<input type="checkbox">`＋`controls.css.ts` 的 `checkbox`，外層包 `<label>` | `src/ui` 的 `Checkbox`（待確認是否要加） |
| 設定的選項 | 二選一用 `Switch`；三到四個短選項用 `Segmented`；更多選項或每項需要說明時用下拉選單 | — |
| 分段切換 | `src/ui` 的 `Segmented`（外觀是 `controls.css.ts` 的 `segment`；既有程式用的 `hud-header.css.ts` 的 `opt` 是另一份自己的樣式） | — |
| 單選清單 | `src/ui` 的 `RadioGroup`；外觀用 `controls.css.ts` 的 `radioItem`（`itemClassName`）、`radio`（`dotClassName`） | — |
| 浮出內容（滑過出現、點一下固定） | `src/ui` 的 `HoverPopover` | — |
| 展開收合 | `src/ui` 的 `Collapsible` | — |
| 下拉選單（選項只有文字） | 原生 `<select>`＋`controls.css.ts` 的 `select` | — |
| 下拉選單（選項有色塊等內容） | `src/ui` 的 `Select` | — |
| 選單（`role="menu"`） | `src/ui` 沒有；先照〈新增 src/ui 元件或參數〉加 | — |
| 按鈕 | `controls.css.ts` 的 `button`（`tone`：主要動作 `primary`（實心）、一般 `neutral`（淡底，shadcn 的 secondary）、次要 `outline`（外框）、工具列 `ghost`、危險動作 `danger`（實心）、買賣方向 `up`／`down`（實心）；`size`：`sm` 24px／`md` 28px／`lg` 32px）。處理中與完成的寫法見〈動態〉。既有畫面用的 `panel.css.ts` 的 `btn` 是舊樣式，新程式不用 | — |
| 圖示按鈕 | `controls.css.ts` 的 `iconButton`（`size`：`sm`／`md`／`lg`，正方形；`outline`：有外框，例：下單面板的 −／＋）；一定要有 `aria-label`，開啟狀態寫 `aria-pressed`（外觀跟著變） | — |
| 面板 | `PanelChrome`＋`panel.css.ts` 的 `panel`、`panelTitle`、`panelBody` | — |
| 頂欄項目 | `hud-header.css.ts` 的 `chip` 等 | — |
| 輸入框、數字輸入框 | `controls.css.ts` 的 `input`（`size`：`sm`／`md`／`lg`）；欄位名稱用 `fieldLabel`；數字（價格、數量、金額）加 `numeric`，不寫 `type="number"`，用 `inputMode`；錯誤的寫法見〈動態〉 | — |
| 標籤、徽章 | `controls.css.ts` 的 `tag`（`tone`：`neutral`／`outline`／`accent`／`success`／`danger`／`warning`，價格方向 `up`／`down`）；不能點，一定要有文字 | — |
| 表格 | `controls.css.ts` 的 `table`、`th`、`td`、`tr`（滑過 `muted`，選中寫 `aria-selected="true"`）、`numCell`（數字欄） | 既有面板的表格逐面板改用 |
| 讀取、空資料、錯誤 | `AsyncStatus`（`src/components/async-status.tsx`） | — |
| 短暫的結果通知 | `notify()`（`src/lib/trade.ts`，`kind`：`ok`／`err`／`info`） | — |

`controls.css.ts` 的 `button`、`iconButton`、`input`、`tag`、`segment`、`tab` 要呼叫才會得到 class（例：`iconButton()`、`button({ tone: 'primary' })`）；其他樣式直接用。

### `src/ui` 元件的預設行為

| 元件 | 預設行為 | 注意 |
| --- | --- | --- |
| `Dialog` | 焦點移進視窗、Tab 不跑出、關閉後焦點回到開啟它的元素；Esc 走 `useEscClose`；點外面呼叫 `onClose` | 給 `title` 時由元件畫標題列與右上 ✕，內容有內距、太長會自己捲；給 `actions` 時底部的按鈕不跟著捲，靠右排、依文字寬度（主要動作放最右邊），離下緣和兩側 `space[6]`；預設外觀置中、最寬 28rem、層級 209–210。不給 `title` 時版面由頁面的 `className`、`backdropClassName` 決定。開啟時焦點在第一個可以聚焦的元素（給 `title` 時是右上 ✕；用觸控開啟時在視窗本身）；內容裡有 `autoFocus` 的元素時在那個元素。沒有指定初始焦點、點外面不關閉的參數（下單畫面要用時先在 `src/ui` 加參數）；點外面的那一下由遮罩接住，不會傳到底下。有進出場動畫：`<Dialog>` 要一直掛著，用 `open` 開關；頁面自己的 `className` 要用 `left: 50%`＋`translateX(-50%)`（或 `translate(-50%, -50%)`）置中，不然縮放會從左上角開始 |
| `Tabs` | 預設直排（`orientation` 為 `'vertical'`，用上下鍵）；預設方向鍵只移動焦點，按 Enter、空白鍵或點擊才換頁；換頁時內容重新掛上（裡面的 state 會歸零），從新分頁那一邊淡入 | 橫排的分頁列要傳 `orientation="horizontal"`；`activateOnFocus` 見 UX-KEY-1。給 `indicatorClassName` 就有滑動的指示線；每次 render 都會量一次分頁的位置，不要放在跟著報價重畫的元件裡 |
| `Switch` | 外觀 `ui.css.ts` 的 `switchRoot`、`switchThumb`（shadcn 的 Switch）：28×16px（字級 115% 時），關閉是 `input` 色軌道加 `thumb` 色圓點，開啟是 `primary` 軌道加白圓點；可點範圍也是 28×16px；減少動態效果時圓點不滑動，只換顏色 | `label` 給輔助技術讀，畫面文字由外層顯示 |
| `Segmented` | 外觀 `controls.css.ts` 的 `segmentGroup`、`segment`（`pill`）、`segmentPill`：軌道是 `controlFill` 淡底、沒有外框；每段等寬、至少 3.5em（觸控時至少 44px），寬度不夠時整組超出容器、不會互相重疊（照〈寬度不夠時〉換行）；選中那一段底下的選取塊（`segmentSelected` 加 `shadow.segment`，和那一段一樣大）會滑過去，選中那一段的字用 `foreground` 並加粗；高對比模式（`forced-colors`）時選取塊改畫系統色 `Highlight` 的外框。放在 `panel`、`panelRaised` 上（〈色彩〉） | `label` 必填；選項太長時字會換行、那一排變高（不能斷行的英數字會超出那一段） |
| `RadioGroup` | 方向鍵只移動焦點，按空白鍵或點擊才選（和原生 radio 不同） | 選項的值會寫進隱藏欄位，不得放帳號號碼 |
| `Select` | 選單開著時，第一下 Esc 只關選單；選單離按鈕 `space[2]`；選項高 24px，選中的選項右邊有勾號（shadcn 的 SelectItem）；觸控時每個選項至少 44px 高；焦點在選單按鈕上時，沒有修飾鍵的字元鍵只用來找選項，不傳到 B／S 等全域快捷鍵（和原生 `<select>` 一樣） | z-index 300，z-index 更高的層裡不要用 |
| `HoverPopover` | 滑過 200ms 後出現、離開 150ms 後收起；點一下固定；點外面或 Esc 關閉；離觸發文字 `space[4]`、離視窗邊緣至少 `space[6]`；寬度固定 36rem（視窗比較窄時是視窗寬度減 `space[8]`） | z-index 300，z-index 更高的層裡不要用。點外面時不擋住，那一下點擊會傳到底下的內容；下單相關畫面要用時，先在 `src/ui` 加阻擋的參數（UX-TRADE-10） |
| `Collapsible` | 預設收起；高度用動畫展開收合 | 展開鈕上寫出目前的值；`panelClassName` 套在直接包住內容的那一層。外層是 `overflow: hidden`，`panelClassName` 要留內距，貼邊的焦點外框才不會被切掉 |

### 角色、名稱與狀態

螢幕閱讀器與用無障礙樹操作畫面的 AI agent 讀的是無障礙樹：每個元件的角色、名稱、狀態，讀不到顏色與 class。下表是 `src/ui` 元件與共用樣式在無障礙樹裡的樣子（2026-11-26 在樣本頁用 Edge 的無障礙樹核對），以及頁面要自己寫的部分。

| 元件或樣式 | 角色 | 名稱來自 | 讀得到的狀態 | 頁面要寫 |
| --- | --- | --- | --- | --- |
| `Dialog` | `dialog`（有 `aria-modal`） | `title`（自己排版時是 `DialogTitle`） | 開著時，視窗外的內容不在無障礙樹裡 | `title` 或 `DialogTitle` |
| `Tabs` | `tablist`、`tab`、`tabpanel` | 分頁列是 `label`，每個分頁是 `items` 的 `label` | 每個分頁的 `selected` | `label` |
| `Switch` | `switch` | `label` | `checked`、`disabled` | `label` |
| `Segmented` | `group`，每段是 `button` | 整組是 `label`，每段是 `options` 的 `label` | 每段的 `pressed` | `label` |
| `RadioGroup` | `radiogroup`、`radio` | 整組是 `label`，每列是 `content` 裡的文字 | `checked`、`disabled` | `label`；`content` 要有文字 |
| `Select` | `combobox`（選單是 `listbox`、`option`） | `label` | `expanded`、目前的值（選中那一項的文字） | `label`；選項的 `content` 要有文字 |
| `HoverPopover` | `button`（浮出內容是 `dialog`） | `label` | `expanded` | `label` |
| `Collapsible` | `button` | `label` 裡的文字 | `expanded` | `label` 要有文字 |
| `button` 樣式 | `button` | 按鈕上的文字 | `disabled`、`busy`（`aria-busy`）。完成（`data-done`）不在無障礙樹裡，靠按鈕上的文字 | 處理中寫 `aria-busy="true"`；完成時把文字換掉（例：「已儲存」） |
| `iconButton` 樣式 | `button` | `aria-label` | `pressed`（`aria-pressed`） | `aria-label`；開啟狀態寫 `aria-pressed`，外觀會跟著變 |
| `input` 樣式 | `textbox` | `<label>` 或 `aria-label` | 值、`invalid`（`aria-invalid`）、說明（`aria-describedby` 指到的錯誤文字） | 名稱；錯誤時寫 `aria-invalid="true"`，並用 `aria-describedby` 指到 `fieldError` |
| 原生 `<select>`＋`select` 樣式 | `combobox` | `<label>` 或 `aria-label` | 目前的值 | 名稱 |
| `tag` 樣式 | 沒有角色，是一段文字 | — | 文字本身 | 狀態寫成文字，不只靠顏色 |

每個元件的用法範例寫在 `src/ui/types.ts` 各介面上方的註解。
`src/ui` 的位置偏移（`sideOffset`、`collisionPadding`）在執行時依根字級換算成間距階梯的值，跟字級設定一起縮放。
頁面測試要用 `src/ui` 時，改用 `src/ui/test-double.tsx`（〈新增 `src/ui` 元件或參數〉）。

狀態要跟著實際發生的事：

- `aria-busy` 寫在正在處理的那個按鈕上。同一處有兩個動作時（例：網格下單的「全撤」與「鋪單」），各自記處理中，不共用一個狀態。
- `aria-invalid` 與錯誤文字只描述欄位目前的值：輸入改變時清掉前一次的錯誤；查詢（例：查代碼）的結果回來時欄位已經改了，就丟掉這次結果。查無資料和查詢失敗寫不同的錯誤文字，錯誤文字用 `aria-describedby` 連到輸入框。
- 用替身（`test-double.tsx`）的測試只驗得到邏輯；滑動、焦點、觸控、無障礙樹裡的狀態，要在開發頁用真的元件看（〈改面板時的人工驗收〉）。

### 焦點

`controls.css.ts` 與 `src/ui` 的控制項用 shadcn 的 ring：`:focus-visible` 時畫 3px 的 `ring` 色外框（`box-shadow`），
輸入框、下拉選單、核取方塊的外框同時換成 `accent`；`outline` 換成 2px 透明（不是拿掉：高對比模式會拿掉 `box-shadow`，透明的 `outline` 會用系統色畫出來）。
既有畫面用瀏覽器預設的焦點外框。要拿掉（`outline` 設成 `'none'` 或 `0`）時，同一個元件補 `:focus-visible` 的外框或底色，深淺色都看得到。例：指令面板的輸入框拿掉了外框、沒有補，用鍵盤時看不到焦點在哪。`design-rules.test.ts` 記錄 main 上已有的檔案與次數，新的會擋。

---

## 色彩

色彩依用途命名，不依色相命名。淺色主題是原本的色票（`src/theme.css.ts` 的 `light`）；深色主題是純黑色票（`src/theme.css.ts` 的 `dark`）。

| 設計變數 | 用途 | 淺色值 |
| --- | --- | --- |
| `background` | 頁面底色（面板之間的縫隙） | `#eef0f3` |
| `panel` | 面板、卡片底色 | `#ffffff` |
| `panelRaised` | 面板內的次層區塊、浮層 | `#f7f8fa` |
| `inset` | 輸入框、單獨用的 `segment`、原生下拉選單的底色；表格斑馬紋 | `#f1f3f6` |
| `muted` | 滑過的底色（比 `inset` 深一階，放在 `inset` 上也看得出來）；既有的 `panel.css.ts` 的 `btn` 的底色 | `#e9ecf1` |
| `controlFill` | 控制項的淡底：`Segmented` 的軌道、一般按鈕（`controls.css.ts` 的 `button` 的 `neutral`，沒有外框）。半透明 | `foreground` 6%（深色：白 5.5%） |
| `segmentSelected` | `Segmented` 的選取塊，陰影用 `vars.shadow.segment` | `#ffffff`（深色：白 12%） |
| `foreground` | 主要文字、數字 | `#1c2433` |
| `mutedForeground` | 次要文字、表頭、說明 | `#5f6b80` |
| `flat` | 平盤（漲跌為 0）的文字與色塊 | 等於 `mutedForeground` |
| `border` | 面板邊框、分隔線 | `#dde2e9` |
| `borderBright` | 滑過時的邊框；浮層邊框 | `#c3ccd9` |
| `accent`／`accentDim` | 強調：選中（`Segmented` 的選取塊除外，用 `segmentSelected`）、連結、焦點時輸入框的外框；`Dim` 是選中時的淡底 | `#2962ff`／同色 10% |
| `primary`／`primaryForeground` | 主要動作的實心底與上面的字（`button` 的 `primary`、開關開啟、核取方塊勾選、單選圓點）。深色的 `accent` 太亮，白字只有 3.31:1，所以深色另用較深的藍 | `#2962ff`（深色 `#2b6be0`，白字 4.90:1）／白 |
| `input` | 輸入框、下拉選單、核取方塊、`outline` 按鈕的外框；開關關閉時的軌道 | `#c3ccd9`（深色 `#2a3140`，等於 `borderBright`） |
| `ring` | 鍵盤焦點的 3px 外框（〈焦點〉） | `accent` 40%（深色 50%） |
| `thumb` | 開關關閉時的圓點 | 白（深色：`foreground`） |
| `up`／`upDim`／`upFlash` | 漲、買方向（台式為紅，國際為綠）；`Flash` 只用在價格閃動 | 台式：紅 `#d6213a`／紅 10%／紅 16% |
| `down`／`downDim`／`downFlash` | 跌、賣方向（台式為綠，國際為紅） | 台式：綠 `#0a8a66`／綠 10%／綠 14% |
| `wickUp`／`wickDown` | 日內區間軌的引線 | `up`／`down` 80% 混白 |
| `success`／`successDim` | 狀態：成功（固定綠，不隨漲跌配色翻轉） | 綠 `#0a8a66`／綠 10% |
| `danger`／`dangerDim` | 狀態：錯誤、斷線、破壞性動作、正式環境警示（朱紅，和漲跌的紅分開，不隨漲跌配色翻轉） | `#c5341a`／同色 10% |
| `dangerSolid` | 白字的實心底（按鈕、徽章）；文字、邊框、點、淡底仍用 `danger` | `#c5341a`（深色 `#d03a24`） |
| `amber` | 提醒：模擬環境、版本警示 | `#b97f14` |
| `overlay` | 對話框後方的遮罩（自訂配色沿用基底主題） | 黑 45% |
| `magenta` | 舊名稱，值等於 `mutedForeground`，目前沒有程式使用；新程式不用 | — |

`src/lib/custom-theme.ts` 的 `CUSTOM_BASES`、`CUSTOM_DANGER`，`src/lib/theme-store.ts` 的圖表紅綠（`RG`）與 `CHROME`，寫的是和 `src/theme.css.ts` 同樣的值：改 `theme.css.ts` 的對應顏色時一起改。

文字和底色的對比至少 4.5:1（停用的除外），選中的狀態也算，深淺色都要算。淺色時 `accent` 的字放在 `accentDim` 上只有 4.27:1，所以選中的字用 `foreground`，靠外框、底色與字重分辨選中（`segment` 已寫好）。對比用元件實際放的底色算：對話框與浮層的底是 `panelRaised`，比 `panel` 低。有顏色的 `button`、`tag` 有幾種組合不到 4.5:1，例：淺色對話框裡的 `danger` 按鈕 4.39:1（known-exceptions.md）。`Segmented` 未選的字（`mutedForeground`）在 `controlFill` 上：放在 `panel`、`panelRaised` 上是 4.51:1 以上，淺色時放在 `inset` 上只有 4.33:1，所以不放在 `inset` 上。

---

## 字級與字體

### 字級

字級設定改的是根字級：`html` 的 `font-size` 是 16px × 字級設定（`src/lib/theme-store.ts`）。預設字級 115%，根字級 18.4px。
八級字級都用 rem，跟著根字級縮放。

字級共八級（使用者 2026-12-08 決定）：預設字級（115%）時是 11、12、13、14、16、18、20、24px。寫成 `calc(Npx 換算的 rem)`
（`src/theme.css.ts` 的 `px()`：N ÷ 18.4 rem），跟著字級設定縮放；字級 100% 時是表上的 0.87 倍，130% 時是 1.13 倍。

| 字級（`vars.fontSize[n]`） | px（預設 18.4px） | px（字級 100%） | 用在哪裡 |
| --- | --- | --- | --- |
| `[1]` | 11 | 9.6 | 角標、徽章（`tag`）、圖例、選單分組標題 |
| `[2]` | 12 | 10.4 | 表格（`table`）、清單、欄位名稱（`fieldLabel`）、說明與錯誤文字、`sm` 的按鈕與輸入框 |
| `[3]` | 13 | 11.3 | 預設：控制項（`md` 的按鈕、輸入框、下拉選單、分段切換、分頁）、內文 |
| `[4]` | 14 | 12.2 | 面板內的強調數字、`lg` 的按鈕與輸入框（下單面板的買賣、價格、送出） |
| `[5]` | 16 | 13.9 | 對話框標題（`src/ui` 的 `Dialog`） |
| `[6]` | 18 | 15.7 | 區塊大標 |
| `[7]` | 20 | 17.4 | 卡片主要數字 |
| `[8]` | 24 | 20.9 | 面板主報價大字、頁面標題 |

既有畫面的字級多半寫死在 0.56–0.92rem 之間（預設字級時 10.3–16.9px，最常見的是 0.6／0.62／0.66／0.7／0.72rem），逐面板改用時取最接近的一級。

### 控制項高度

`vars.controlHeight`：按鈕、輸入框、下拉選單、分段切換、圖示按鈕共用，同一列的控制項同高。

| 高度 | px（預設 18.4px） | 用在哪裡 |
| --- | --- | --- |
| `sm` | 24 | 工具列、表格列、面板標題列裡的控制項；圖示按鈕的預設 |
| `md` | 28 | 預設：表單、對話框、設定 |
| `lg` | 32 | 下單面板的買賣切換、價格與數量、送出 |

觸控（`TOUCH`）時一律至少 44px（〈觸控〉）。

### 字體

- `vars.font.display`、`body` 是 Inter，`mono` 是 JetBrains Mono（`src/theme.css.ts`），由 `index.html` 從 Google Fonts 載入；
  載入不到時用字體清單後面列的系統字體。
  `index.html` 載入的 Inter 有 400、500、600、700，JetBrains Mono 只有 400、500、700：`vars.font.mono` 的文字寫 600 時，瀏覽器用 700 顯示。

---

## 間距

### 間距階梯

`space[1]`–`[8]` 和字級一樣以預設字級的 px 訂（N ÷ 18.4 rem），跟著字級設定縮放。`xs`–`xl` 是既有畫面用的舊名稱，
值不變（例：`sm` 是 0.5rem，預設字級時 9.2px），和新的階梯不完全相等，新樣式檔不用。

| 變數 | px（預設 18.4px） | px（字級 100%） | 常見用途 |
| --- | --- | --- | --- |
| `vars.space[1]` | 2 | 1.7 | 分段切換的軌道內距與各段之間、圖示與文字的間隔 |
| `vars.space[2]` | 4 | 3.5 | 同一組元件之間、選單內距 |
| `vars.space[3]` | 6 | 5.2 | 按鈕裡圖示與文字、表格儲存格左右內距、`sm` 輸入框的左右內距 |
| `vars.space[4]` | 8 | 7.0 | 表單欄位之間、`md` 輸入框的左右內距、對話框底部按鈕之間 |
| `vars.space[5]` | 12 | 10.4 | `md` 按鈕的左右內距、浮出內容的內距、下單面板內距 |
| `vars.space[6]` | 16 | 13.9 | 對話框的內距、`lg` 按鈕的左右內距、卡片內距 |
| `vars.space[7]` | 24 | 20.9 | 區段之間 |
| `vars.space[8]` | 32 | 27.8 | 大型空狀態 |

--- | --- | --- | --- | --- | --- |
| `vars.space[1]` | 0.125 | 2 | 2.3 | — | 分段切換之間、圖示與文字的間隔 |
| `vars.space[2]` | 0.25 | 4 | 4.6 | `xs` | 同一組元件之間 |
| `vars.space[3]` | 0.375 | 6 | 6.9 | — | 工具列按鈕之間、表格儲存格左右內距 |
| `vars.space[4]` | 0.5 | 8 | 9.2 | `sm` | 面板內區塊之間 |
| `vars.space[5]` | 0.75 | 12 | 13.8 | — | 既有畫面沒有使用；`controls.css.ts` 的 `button`（`md`）與 `src/ui` 的 `Dialog` 有用 |
| `vars.space[6]` | 1 | 16 | 18.4 | `md` | 面板標題列左右內距（`panel.css.ts` 的 `panelTitle`）、既有對話框的內距（`src/ui` 的 `Dialog` 用 `space[5]`）；面板內容的左右內距（`panelBody` 沒有內距，由各面板自己設） |
| `vars.space[7]` | 1.5 | 24 | 27.6 | `lg` | 對話框區段之間 |
| `vars.space[8]` | 2 | 32 | 36.8 | `xl` | 大型空狀態 |

---

## 圓角

### 圓角等級

圓角有四個等級，預設是微圓。每個等級只換 `src/theme.css.ts` 的 `radius` 四個值（括號裡是字級 115% 時的 px）：

| 等級 | `sm`（控制項） | `md`（面板）、`lg`（對話框） | `pill`（標籤、開關軌道） |
| --- | --- | --- | --- |
| 方形 | `0px` | `0px` | `0px` |
| 一般 | 0.125rem（2.3） | `calc(0.5rem + 1px)`（10.2） | 999px |
| 微圓（預設） | 0.375rem（6.9） | `calc(0.75rem + 1px)`（14.8） | 999px |
| 圓潤 | 1rem（18.4） | `calc(1.375rem + 1px)`（26.3） | 999px |

- `md`、`lg` ＝ `sm` ＋ `space[3]`（0.375rem）＋ 1px 邊框。角落元件離容器外緣這個距離時，兩個角同心（〈角落對齊〉）。
- 圓潤的 `sm` 是 1rem：高度 2rem 以內的控制項（桌面版的按鈕、輸入框、分段切換）兩端是半圓，就是膠囊；比 2rem 高的（觸控時 44px）是圓角 1rem 的矩形。
- 方形寫 `0px`，不寫 `0`：`calc()` 裡沒有單位的 `0` 不能和長度相加，整條宣告會失效。
- 只用一般圓弧，不用 CSS `corner-shape`（連續曲率）：連續曲率往內縮時，兩條線在轉角處不等距（45° 處的間距是直邊的 1.19 倍），Mac 版的 WebKit 也不支援。
- main 的值（`sm` 0.25rem、`md` 0.375rem、`lg` 0.5rem）不在表上，加入圓角設定時換成這張表（known-exceptions.md）。

### 每個元件用哪一個

| 元件 | 圓角 |
| --- | --- |
| 按鈕、圖示按鈕、輸入框、下拉選單、分段切換的外框 | `sm` |
| 分段切換的選取塊 | `sm` 減外框內距與 1px 外框（`segmentPill` 已寫好；圓潤時也是膠囊） |
| 面板 | `md` |
| 對話框 | `lg` |
| 浮出選單、浮出內容 | `concentric(內距)`（`src/lib/radius.ts`：`sm` ＋ 內距；方形時是 0） |
| 標籤、開關軌道 | `pill` |
| 表格列、清單列 | 0（貼齊容器邊緣） |

表上沒有的元件，先問維護者，不寫死數字。

膠囊裡不放圓球：分段切換每段至少 3.5em 寬（`segment` 已寫好，約是高度的 1.7 倍），選取塊和那一段一樣寬，不另外畫一顆比那一段小的滑塊。

### 角落對齊

容器（面板、對話框、浮出選單、工具列）的角落有帶外框或底色的元件時，兩個角要同心。照這幾步排：

1. 容器內距寫 `space[3]`：角落元件離容器外緣上方（或下方）和側邊都是 `space[3]` 加 1px 邊框。
2. 角落元件用 `sm`，容器用 `md`（面板）或 `lg`（對話框）。兩者差 `space[3]` 加 1px，等於第 1 步的距離（〈圓角等級〉的表已經算好）。
3. 同一列的控制項同高（`align-items: stretch`），上方間距才會和側邊一樣。外框都用 `sm`，分段切換的外框也是。
4. 對話框底部的按鈕給 `Dialog` 的 `actions`：照 shadcn 靠右排、依文字寬度，離下緣和側邊 `space[6]`。按鈕離角落比 `lg` 與 `sm` 的差距遠，不算角落元件，不用同心。
5. 量：容器外緣到元件外緣的上方距離、側邊距離、兩者的圓角差（`getComputedStyle(…).borderRadius`），三個數字相同。

圓潤時膠囊的半徑是高度的一半：比 2rem 矮的元件放在角落，半徑比 `sm` 小，轉角處的間距比直邊窄。放在角落的元件和那一列最高的元件同高。

不用對齊：角落是純文字、平常沒有底色的圖示按鈕（例：面板標題列、對話框右上的 ✕）、貼齊容器邊緣的表格列。

---

## 陰影

輸入框、`outline` 按鈕、核取方塊、開關的圓點用 `vars.shadow.xs`（shadcn 的 shadow-xs；深色時是 none）。浮層（下拉選單、提示框、浮出設定）用 `vars.shadow.popover`；對話框用 `vars.shadow.dialog`，後方遮罩用 `vars.color.overlay`。分段切換的選取塊用 `vars.shadow.segment`（下方一點陰影加 0.5px 細邊）。

---

## 動態

動畫只用來說明畫面怎麼變（打開、換到哪裡、出錯、完成）。下單路徑上不得加需要等待的動畫（UX-TRADE-10）。

- CSS 不寫死 `cubic-bezier()`、`linear()`：曲線用 `src/theme.css.ts` 的 `ease.out`（進場、展開）、`ease.spring`（選取塊、指示線；不支援 `linear()` 的 WebView 用 `cubic-bezier`），或 CSS 的關鍵字（退場用 `ease-in`）。時間寫在各自的樣式旁邊。
- 減少動態效果（`REDUCED_MOTION`）時關掉位移、縮放、改變大小；淡入淡出與顏色變化留著，狀態照樣看得到。
- `src/ui` 的進出場用 Base UI 加的 `data-starting-style`、`data-ending-style`：元件要一直掛著、用 `open` 開關，開著才掛上的不會播進場。

| 效果 | 寫法 | 數值 | 減少動態效果時 |
| --- | --- | --- | --- |
| 分段切換 | `Segmented` 自己處理 | 選取塊滑過去 0.32 秒（`ease.spring`） | 直接跳到選中的那一段 |
| 開關 | `Switch` 自己處理 | 圓點 0.15 秒（`ease.out`）滑到另一邊，顏色同時變 | 圓點直接跳過去，只換顏色 |
| 分頁 | `Tabs` 自己處理；要指示線時給 `indicatorClassName`；下單相關的分頁傳 `slide={false}`，內容只淡入、不移動 | 指示線 0.3 秒（`ease.spring`）；內容 0.24 秒從新分頁那一邊移 10px 淡入 | 指示線直接跳；內容只淡入 0.12 秒 |
| 展開收合 | `Collapsible` 自己處理 | 高度 0.3 秒（`ease.out`），內容淡入 0.22 秒；箭頭轉 0.3 秒 | 高度直接變、箭頭直接轉，內容照樣淡入 |
| 對話框 | `Dialog` 自己處理 | 進場 0.28 秒（`ease.out`），從下方 6px、小 4% 開始；退場 0.14 秒淡出並縮到 0.98（`ease-in`）；遮罩 0.22 秒進、0.14 秒退 | 只淡入 0.12 秒，退場直接關 |
| 下拉選單、浮出內容 | `Select`、`HoverPopover` 自己處理 | 進場 0.18 秒（`ease.out`），從按鈕那一邊移 4px、從 0.96 放大淡入；退場 0.1 秒淡出 | 只淡入 0.12 秒，退場直接關 |
| 按下按鈕 | `button` 自己處理 | 縮到 0.97，0.14 秒 | 不縮，變淡 |
| 處理中、完成 | `button` 加 `aria-busy="true"`（處理中。一般按鈕另加 `aria-disabled`，它不擋點擊，處理中時 onClick 直接 return；送單按鈕要真的 `disabled`）、`data-done`（完成，成功色）。內容：處理中放 `Orb` 加文字，完成放 lucide 的 `Check`（`className={drawnCheck}`）加文字；包內容的 span 用 `swapIn`，每個狀態給不同的 `key` | 內容 0.18 秒往上移 3px 淡入；勾號 0.26 秒畫出；完成狀態約 1.4 秒後換回，期間不擋下一次點擊 | 內容只淡入；勾號直接出現 |
| 輸入錯誤 | `input` 加 `aria-invalid="true"`；使用者送出或離開欄位時加 `inputShake`，`onAnimationEnd` 拿掉；錯誤文字放 `fieldError`（一直掛著、`aria-live="polite"`、用 `aria-describedby` 連到輸入框；沒錯時內容是空字串，出錯時同一次放文字並加 `data-on`） | 晃 0.42 秒、越晃越小；錯誤文字 0.2 秒淡入、0.24 秒往下移 3px | 不晃；錯誤文字只淡入 |
| 清單增減與重排 | 見下方 | 移動 0.32 秒；新的列 0.28 秒；移除的列 0.14 秒 | 位置直接變，淡入淡出照樣 |

### 清單增減與重排

用 `motion/react`（`package.json` 已有）。外層包 `MotionConfig reducedMotion="user"` 與 `LayoutGroup`；增刪用 `AnimatePresence initial={false}`，`key` 給清單或帳戶的 id，換清單時整個重新掛上、不播動畫。
每一列是 `motion.div layout="position" layoutDependency={orderKey}`：`orderKey` 是列的 id 依序串起來，只在順序真的改變時才變，載入中不變（載入中新出現的列給 `initial={false}`，不播進場）；沒有 `layoutDependency` 時每次重繪都會重新量版面。
motion 的 `duration` 單位是秒：移動 0.32 秒、曲線 `[0.16, 1, 0.3, 1]`（等於 `ease.out`）；新的列從 `opacity: 0, y: 8, scale: 0.98` 開始，0.28 秒；移除的列在原位淡出到 `opacity: 0, scale: 0.98`，0.14 秒、`'easeIn'`，之後其他列才補位。移除中的列用 `useIsPresent()` 設 `inert`。

- 只在使用者操作（新增、移除、改排序方式）與已經節流的重排（例：自選清單每 10 秒依漲跌重排）時播；跟著每筆報價重排的清單不播（UX-PERF-1）。
- 會送單、刪單、平倉的列（例：委託、持倉）不做位移與淡出，列不能在游標底下移動（UX-TRADE-6、UX-TRADE-10）。
- 列上已經用原生拖曳（`onDragStart`、`onDragEnd`）的，外面另包一層 `motion.div`，不要把列本身改成 `motion.div`。
- 要用 `LazyMotion` 時，`features` 用 `domMax`（`domAnimation` 沒有 layout），元素寫成 `m.div`，不是 `motion.div`。

---

## 響應式

### 斷點

`src/lib/breakpoints.ts`：

| 常數 | 值 | 意思 |
| --- | --- | --- |
| `TOUCH` | `(pointer: coarse)` | 觸控 |
| `REDUCED_MOTION` | `(prefers-reduced-motion: reduce)` | 作業系統設定了減少動態效果 |

media query 的字串建議從這裡取用。`breakpoints.ts` 加入時（2026-11-01），既有樣式檔的斷點都直接寫數字（例：`layout-library.css.ts` 的 `screen and (max-width: 1255px)`）。需要其他斷點時，照〈新增設計變數〉加進 `breakpoints.ts`。

### 觸控

`TOUCH` 時，可點的元件本身至少 44×44px：加大元件的 `minWidth`、`minHeight`。已寫好的：`segment`（`Segmented` 每格也是）、`tab`、`iconButton`、`select`、`selectButton`、`input`、`radioItem`、`Select` 的選項、`Dialog` 底部的按鈕；`button` 只有高度。`checkbox` 與 `Switch` 本身不放大，可點範圍是外層的 `<label>`（整列）。其他的列在 known-exceptions.md。

- 不用 `::before`、`::after` 往外擴大可點範圍：擴出去的範圍會蓋到相鄰的元件，點邊緣時點到隔壁。例：自選清單工具列的圖示按鈕間距 4–5px，點「建立新清單」的右緣會點到「刪除清單」。
- 相鄰元件的可點範圍不重疊。
- 量：在最窄的寬度，對每個可點的元件，用 `document.elementFromPoint` 取左緣往內 1px、中央、右緣往內 1px 三個點，三次拿到的都是它自己。

### 寬度不夠時

工具列放不下時，整個控制項換到下一列（`flex-wrap`），不把按鈕或分段切換的文字擠成兩行。例：通知中心的工具列在 190px 寬時，「清除」換到篩選的下一列。

---

## 自動檢查

`pnpm test` 會跑 `src/design-rules.test.ts` 與幾個固定現有行為的測試，違反時測試失敗。
文字比對的範圍是 `src` 下的 `.ts`、`.tsx`（測試檔除外；私有的 `modules/`，例：AI Agent，不在範圍內），先去掉註解再比對（`src/lib/strip-comments.ts`）。
UX-TRADE-3、`type="number"`、拿掉焦點外框（`outline` 設成 none 或 0）、只有圖示的按鈕與往外擴的 `::before`／`::after`（後四項屬 UI-KIT-1）、沒有 `layoutDependency` 的 `motion` 動畫（UX-PERF-1）各有清單，記錄可以出現的檔案與次數：新的檔案出現、或清單裡的檔案次數變多，測試就失敗；次數變少不會失敗。
寫死顏色、字級、圓角、間距的檢查（UI-KIT-1）只看不在 `STYLE_HARDCODED_ALLOWED` 裡的 `*.css.ts`：清單是 main（`3ef4de0`，2026-11-27）上已經寫死數值的樣式檔，只能拿掉、不能加。
符合規則的新寫法（例：接了 `requestOrderConfirm` 的新送單入口）也會讓測試失敗：維護者同意後改清單，不算例外。

| 規則 | 檢查 |
| --- | --- |
| UX-TRADE-3 | 自動：`design-rules.test.ts` 記送單、刪單、改單、預收券款的 API 路徑、Tauri 命令（背景執行、彈出視窗下單、Agent 核可的 `agent_approval_respond`、Agent 送出的 `agent_harness_post`，以及命令常數 `BRACKET_COMMAND`、`PENDING_CONFIRM_COMMAND`）、`bypassRisk`、送單函式（含平倉的 `runFlatten`、`executeFlatten`，背景執行的建立、修改、重新啟用，閃電的 `flashPlaceBracket`，待確認單的 `resolvePendingTrigger`）、刪單與改單函式（含美股的 `cancelUsTrade`、`reduceUsTrade`）、觸價單與括號單的建立和修改函式（`addTrigger`、`registerBracket`、`modifyTrigger`、`modifyBracket` 等）、`source` 設成 `'auto'`／`'agent'` 出現的檔案與次數；人工：新入口有沒有接上確認 |
| UX-TRADE-8 | 自動（部分）：`pending-triggers.test.tsx`、`flash-order-side-cancel.test.tsx`（連點不重送）、`candle-chart-order.test.tsx`（拖曳放開只送一次改價、結果不明不重送）、`order-outcome.test.ts`、`popout-order.test.ts`、`bracket.test.ts`（結果不明不重送）、`main-window-commands.test.ts`（主視窗判斷）；人工：新的送單入口 |
| UX-TRADE-6 | 自動（部分）：`order-confirm.test.ts`、`order-ticket-account.test.tsx`（環境與帳戶傳進確認視窗）、`order-confirm-dialog-focus.test.tsx`（確認視窗只有「取消」設 `autoFocus`）、`price-sync.test.ts`、`flash-order-qty-memory.test.tsx`（不自動改價、改了有通知）、`query-display-state.test.ts`、`option-chain-loading.test.tsx`（資料沒到不顯示 0）；人工：截圖、其他元件、焦點 |
| UX-TRADE-10 | 自動（部分）：`pending-triggers.test.tsx`、`conditional-panel.test.tsx`（要按兩下）、`risk-defaults.test.ts`（「雙擊 Esc 全部刪單」預設關閉）、`candle-chart-order.test.tsx`（K 線圖上關掉選單或對話框的那一下點擊不會下單）；人工：其他危險動作、其他畫面的浮層、新增的設定、等待的動畫 |
| UX-KEY-1 | 自動（部分）：`use-hotkeys.test.tsx`（B／S、Ctrl／⌘＋K、`isTyping` 的四種焦點）、`use-chart-drawings.test.ts`（Esc 連按兩下、畫圖快捷鍵）、`candle-chart-order.test.tsx`（Ctrl／⌘＋L）、`use-esc-close.test.ts`、`flash-order-settings.test.tsx`、`product-search-progressive.test.tsx`（Esc）；人工：新增的快捷鍵、單一按鍵送單或刪單、下單相關分頁的 `activateOnFocus`、〈Esc 對照驗收〉（PR 說明附結果）、新寫的元件有沒有用 `useEscClose` |
| UX-PERF-1 | 自動（部分）：`design-rules.test.ts` 檢查 `src/App.tsx` 至少有 2 處 `PanelErrorBoundary`（主視窗與彈出視窗的面板各一處）、`motion.*` 的 `layout` 動畫有 `layoutDependency`；`server-monitor.test.tsx`（視窗隱藏時暫停）；人工：其他（含計時器與監聽的清除、清單筆數上限） |
| UX-DATA-4 | 自動（部分）：`flash-order-privacy.test.tsx`、`settings-dialog-accounts.test.tsx`、`notice-center-privacy.test.tsx`；人工：新畫面 |
| UI-KIT-1 | 自動（部分）：`design-rules.test.ts` 檢查新的 `*.css.ts` 有沒有寫死顏色（hex，含 `'1px solid #444'` 這種寫在字串中間的；`rgb()`、`hsl()`）、字級（含 `font` 簡寫）、圓角、間距，`src/ui` 以外有沒有引用 `@base-ui/`、`package.json` 的版本是不是 `1.9.0`、`type="number"` 與拿掉焦點外框出現的檔案與次數、`corner-shape`（一處都不能有）、樣式檔裡往外擴的 `::before`／`::after`（負的位置，含數字與 `calc(-…)`；置中的 44px 寬高；寫在 `globalStyle` 的也算。〈觸控〉）、只放 `lucide-react` 圖示又沒有 `aria-label` 的 `<button>`（用 TypeScript 語法樹判斷；條件運算式兩邊都是圖示也算）、框架的樣式檔（`src/ui/*.css.ts`、`controls.css.ts`）裡有位移的動畫（`transition` 的屬性有 `transform`、位置、`width`／`height` 含 `max-`、`min-`、`all`，或任何 `animation`）在同一條宣告裡有沒有 `REDUCED_MOTION`、有沒有寫死 `cubic-bezier()`、`linear()`；`chart-colors-convention.test.ts`（圖表的台式與國際配色只互換漲跌色，含成交量）、`custom-theme.test.ts`（自訂配色）；人工：有沒有用表上的元件與樣式、自己標的 `role`、焦點鎖定、元件用的是哪一組顏色、鍵盤操作、焦點樣式、名稱與狀態有沒有寫在屬性上（〈角色、名稱與狀態〉）、不只靠顏色、陰影、滑過與停用的外觀、對話框的標題與 ✕、角落對齊（〈角落對齊〉）、文字對比（〈色彩〉）、觸控的尺寸與命中（〈觸控〉）、減少動態效果時有沒有真的關掉位移、縮放、改變大小（自動檢查只看框架樣式檔的同一條宣告裡有沒有 `REDUCED_MOTION`） |

表裡寫「人工」的部分，靠看 diff，畫面照下一節。

### 改面板時的人工驗收

自動檢查只比對文字，看不到觸控命中、無障礙樹裡的狀態與畫面。改面板時照這幾步做，PR 說明附截圖與結果：

1. 先重新啟動 Vite 開發伺服器再截圖：熱更新時，新的 `.tsx` 可能配到舊的樣式，畫面不準。
2. 每個圓角等級（含方形）× 深淺色 × 字級 100% 與 115% 各一張。方形時每個圓角都是 0，用 `getComputedStyle` 量。
3. 角落對齊：照〈角落對齊〉第 5 步量。
4. 觸控：照〈觸控〉量尺寸與三個點的命中。
5. 文字對比：照〈色彩〉算，選中的狀態也算。
6. 無障礙樹：操作前後，名稱與狀態（`pressed`、`busy`、`invalid`、`expanded`）跟著變（〈角色、名稱與狀態〉）。

---

## 擴充流程

### 新增設計變數

加進 `src/theme.css.ts`：顏色加進 `Palette` 介面、`dark` 與 `light` 兩組值與 `makeTokens`；陰影加進 `Palette` 的 `shadow*`、兩組值與 `makeTokens` 的 `shadow`；字級、控制項高度、圓角加進 `makeTokens` 的 `fontSize`、`controlHeight`、`radius`（px 用 `px()` 換算）；`space` 加進 `SPACE_PX`；斷點加進 `src/lib/breakpoints.ts`；動畫曲線加進 `theme.css.ts` 的 `ease`。
自訂配色的 `customTokens`（`src/lib/custom-theme.ts`）要產生同名的顏色；刻意沿用基底主題的，加進 `custom-theme.test.ts` 的排除清單。
加完更新本文件的表格，並重新啟動 Vite 開發伺服器（熱更新只重編 `theme.css.ts`，畫面會出現間距或顏色消失）。PR 說明列出新變數、值與理由。

### 新增 `src/ui` 元件或參數

`src/ui/types.ts` 加介面或參數與 `@example`，`src/ui/base.tsx` 用 Base UI 實作，`src/ui/index.tsx` 匯出，`src/ui/test-double.tsx` 加替身。
頁面測試需要 UI 元件時，用 `vi.mock('../ui', () => import('../ui/test-double'))`（路徑依測試檔位置調整）。
會開關的元件，Esc 用 `useEscClose(close, open)`，並在 `onOpenChange` 遇到 `details.reason === 'escape-key'` 時呼叫 `details.cancel()`，照 `base.tsx` 的 `Dialog`（理由見 ADR 0008）。
最後在〈現在必須用什麼〉、〈`src/ui` 元件的預設行為〉、〈角色、名稱與狀態〉各加一列；有動畫時在〈動態〉的表加一列；`src/ui/index.tsx` 檔頭的元件清單一起改。
