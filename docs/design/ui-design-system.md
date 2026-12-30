# 視覺守則（Design System）

最後修改：2026-12-23（`EditorTabs` 加 `onRename`、`onTabContextMenu`、`closeOnDelete`、`renaming`、`renameFinalFocus`，#269）；2026-12-22（`notify()` 加 `ttlMs`：停留時間與關閉鈕，選擇權提醒 #518）；2026-12-20（自選清單改版 #558：窄面板的排法、`src/ui` 加 `Tooltip`、`ContextMenu`、`ConfirmDialog`，`Menu` 加勾選項目；自選清單列高 40／46／28／50／62px、標題列改成工具列、「自選清單閃動」設定已做）；2026-12-18（`Tabs` 加 `actions`、`headerClassName`，`Segmented` 加 `size`，`tab` 加 `size`；底部面板改用 `Tabs`／`Segmented`，狀態說明改成摘要列的提示，#505）；2026-12-17（加 `src/ui` 的 `EditorTabs`、`Menu`；`@base-ui` 引用檢查涵蓋私有 `modules/`）；2026-12-12（數字千分位改由設定「數字千分位」控制，共用格式函式路徑改 `src/lib/utils/format.ts`）；2026-12-11（加 `src/ui` 的 `Slider` 與原生滑桿的自動檢查）；2026-12-10（字級、間距、列高、圓角、圖示、層級、陰影、動態、狀態、元件選用、提示框、危險動作確認、通知、數字格式、漲跌寫法、價格閃動、面板標題列、連動群組色，使用者 2026-12-10 決定；色彩是 2026-12-09 的 v3）。
英文摘要：[README-en.md](README-en.md)。畫面用字：[terminology.md](terminology.md)。

本文件是介面框架的參考：用哪個元件、有哪些設計變數、怎麼新增。規則在 [README.md](README.md)〈介面規範〉；操作方式、交易安全、Esc 與快捷鍵見
[ux-guidelines.md](ux-guidelines.md)。

Shioaji Pro 是交易終端，App 使用者同時看大量跳動的數字。密度維持在桌面 App 的水準（字級見〈字級與字體〉），
外觀用卡片與中性灰，不用網站式的大留白。

元件的外觀照 [shadcn/ui](https://ui.shadcn.com)（new-york）的視覺語言：中性底、1px 外框、同一套控制項高度、鍵盤焦點用 3px 的 ring；
底色層級沿用 App 原本的值（純黑深色、淺色）；強調色照 shadcn 預設的中性色（深色近白、淺色近黑），選中、開關、主要按鈕等狀態照 App 既有的慣例（選中＝強調色外框＋`accentDim` 淡底＋強調色字；沒選中＝`border` 色外框＋透明底；一般按鈕＝`muted` 底＋外框；主要按鈕＝強調色實心＋`accentForeground` 字）（使用者 2026-12-09 決定）。交易終端要高密度，控制項預設高 28px（shadcn 是 36px），
工具列與表格內 24px（〈控制項高度〉）。

所有元件的樣子在開發頁 `/design.html` 看（`pnpm dev` 後開啟；網址參數 `theme=dark|light`、`conv=tw|intl`、`scale=1|1.15|1.3|1.5`，
`view=order` 是既有下單面板與新元件重組的對照）。這頁不在 `vite build` 的 input 裡，不會打包進 App。

數值來源：底色層級沿用 App 原本的值；強調色取自 shadcn v4 neutral；狀態色取自 Tailwind v3.4 的 amber、red、blue、green；淺色陰影以 Radix 的 slate12 `#1c2024` 為陰影色。所有值都在 `src/lib/theme-palette.ts`（〈色彩〉）。

## 現在必須用什麼（Required components，UI-KIT-1）

| 要做的東西 | 現在必須用 | 待做 |
| --- | --- | --- |
| 對話框 | `src/ui` 的 `Dialog`：給 `title`（寫出要做什麼事）就有標題列與右上 ✕、置中的預設外觀與遮罩；底部的按鈕給 `actions`（〈角落對齊〉）。要自己排版時才給 `className`，並自己放 `DialogTitle` 與右上 ✕（`aria-label` 寫「關閉」）。既有的下單相關對話框（例：委託確認）維持現有寫法；新的下單相關對話框，或要把既有的換到 `Dialog`，先問維護者（原因見 ADR 0008） | — |
| 分頁 | `src/ui` 的 `Tabs`；外觀用 `controls.css.ts` 的 `tabList`（`listClassName`）、`tab({ on })`（`tabClassName`；工具列、面板標題列裡用 `tab({ on, size: 'sm' })`）、`tabIndicator`（`indicatorClassName`）。分頁列同一列還有別的控制項（例：底部面板的狀態、篩選）時放在 `actions` | — |
| 可關閉、可新增的分頁（編輯器式，例：Agent Station 的對話分頁） | `src/ui` 的 `EditorTabs`（外觀由元件處理） | — |
| 分頁群組分割（一個面板裡左右、上下分成多格，每格一組分頁，分頁可以拖到別格或拖到邊緣開新的一格） | `src/ui` 的 `TabGroupSplitLayout`＋`TabGroupPanel`＋`EditorTabs`（給 `groupId`）；重的內容（例：對話）用 `RetainedPaneHost` 疊上去；版面樹用 `src/ui` 匯出的函式改（`replaceLeaf`、`buildSplitNode`、`updateSplitRatio`、`collapseGroupLayout` 等）。分頁拖曳的 `@dnd-kit/core`（6.3.1）、`@dnd-kit/sortable`（10.0.0）只在 `src/ui` 引用 | 還沒有頁面使用 |
| 開關 | `src/ui` 的 `Switch`（外觀由元件處理，頁面不得直接用 `hud.switchTrack`） | — |
| 滑桿 | `src/ui` 的 `Slider`（外觀照 shadcn 的 Slider，由元件處理）；不用原生 `<input type="range">`。目前的值由頁面在旁邊顯示 | 既有 6 處原生滑桿（`RANGE_INPUT_ALLOWED`）逐面板換 |
| 核取方塊 | 原生 `<input type="checkbox">`＋`controls.css.ts` 的 `checkbox`，外層包 `<label>`；不加 `src/ui` 的 `Checkbox`（需要半選狀態時再加） | — |
| 設定的選項 | 二選一用 `Switch`；三到四個短選項用 `Segmented`；更多選項或每項需要說明時用下拉選單 | — |
| 分段切換 | `src/ui` 的 `Segmented`（外觀是 `controls.css.ts` 的 `segment`；既有程式用的 `hud-header.css.ts` 的 `opt` 是另一份自己的樣式） | — |
| 單選清單 | `src/ui` 的 `RadioGroup`；外觀用 `controls.css.ts` 的 `radioItem`（`itemClassName`）、`radio`（`dotClassName`） | — |
| 浮出內容（滑過出現、點一下固定） | `src/ui` 的 `HoverPopover` | — |
| 展開收合 | `src/ui` 的 `Collapsible` | — |
| 下拉選單（選項只有文字） | 原生 `<select>`＋`controls.css.ts` 的 `select` | — |
| 下拉選單（選項有色塊等內容） | `src/ui` 的 `Select` | — |
| 選單（`role="menu"`、右鍵選單） | `src/ui` 的 `Menu`（＝shadcn DropdownMenu，外觀由元件處理）、`ContextMenu`（〈選單〉） | 既有自己標 `role="menu"` 的選單逐面板換 |
| 提示框（滑過顯示的說明） | `src/ui` 的 `Tooltip`（〈提示框〉）；原生 `title` 只用來顯示被截斷文字的全文 | 既有只有圖示的按鈕寫 `aria-label`＋`title` 的，逐面板換成 `Tooltip` |
| 危險動作的確認 | 面板內、看得到對象的：按鈕兩段式；跨面板或不能復原的：確認對話框（`src/ui` 的 `ConfirmDialog`，〈危險動作的確認〉） | 按鈕兩段式還沒做成共用元件（自選清單的移除確認列是面板自己的寫法） |
| 數字輸入＋步進鈕（−／＋） | 共用元件（Base UI NumberField，〈數字輸入〉）；先只給新畫面用，下單面板最後換 | 元件還沒做 |
| 圖示 | `lucide-react`，大小用 `controls.css.ts` 的 `icon.sm`／`icon.md`／`icon.inline`（〈圖示〉）；不用 emoji 與符號字元 | — |
| 按鈕 | `controls.css.ts` 的 `button`（`tone`：主要動作 `primary`（強調色實心）、一般 `neutral`（`muted` 底＋外框，同既有的 `btn`）、次要 `outline`（透明底＋外框）、工具列 `ghost`、危險動作 `danger`（實心）、買賣方向 `up`／`down`（實心）；`size`：`sm` 24px／`md` 28px／`lg` 32px）。處理中與完成的寫法見〈動態〉。既有畫面用的 `panel.css.ts` 的 `btn` 是舊樣式，新程式不用 | — |
| 圖示按鈕 | `controls.css.ts` 的 `iconButton`（`size`：`sm`／`md`／`lg`，正方形；`outline`：有外框，例：下單面板的 −／＋）；一定要有 `aria-label`，開啟狀態寫 `aria-pressed`（外觀跟著變） | — |
| 面板 | `PanelChrome`＋`panel.css.ts` 的 `panel`、`panelTitle`、`panelBody` | — |
| 頂欄項目 | `hud-header.css.ts` 的 `chip` 等 | — |
| 輸入框、數字輸入框 | `controls.css.ts` 的 `input`（`size`：`sm`／`md`／`lg`）；欄位名稱用 `fieldLabel`；數字（價格、數量、金額）加 `numeric`，不寫 `type="number"`，用 `inputMode`；錯誤的寫法見〈動態〉 | — |
| 標籤、徽章 | `controls.css.ts` 的 `tag`（`tone`：`neutral`／`outline`／`accent`／`danger`／`warning`／`info`，價格方向 `up`／`down`）；圓角 `sm`（不用膠囊）；不能點，一定要有文字 | 既有畫面 22 處膠囊（`999px`）逐面板改 |
| 表格 | `controls.css.ts` 的 `table`、`th`、`td`、`tr`（滑過 `muted`，選中寫 `aria-selected="true"`）、`numCell`（數字欄）；細節見〈表格〉 | 既有面板的表格逐面板改用 |
| 讀取、空資料、錯誤 | `AsyncStatus`（`src/components/async-status.tsx`） | — |
| 短暫的結果通知 | `notify()`（`src/lib/trade.ts`，`kind`：`ok`／`err`／`info`）；標題不放 emoji，圖示由 `kind` 決定（〈通知〉） | — |
| 數字、價格、金額的顯示 | 共用格式函式 `src/lib/utils/format.ts`（〈數字格式〉） | 千分位由設定「數字千分位」控制；不直接呼叫 `toLocaleString`／`new Intl.NumberFormat` |

`controls.css.ts` 的 `button`、`iconButton`、`input`、`tag`、`segment`、`tab` 要呼叫才會得到 class（例：`iconButton()`、`button({ tone: 'primary' })`）；其他樣式直接用。

### 元件選用（When to use which）

同一件事有兩個以上的元件可選時，照這張表。表上沒有的情況先問維護者。

| 情況 | 用 | 不用 |
| --- | --- | --- |
| 會執行動作、有文字 | `button`：主要動作（一個畫面最多一個）`primary`；一般 `neutral`；次要 `outline`；工具列 `ghost`；危險 `danger`；買賣 `up`／`down` | 用連結樣式做動作 |
| 只有圖示的動作 | `iconButton`＋`aria-label`＋`Tooltip`（文字同 `aria-label`） | 沒有名稱的圖示 |
| 開／關一個設定 | `Switch`（立即生效）；表單裡和其他欄位一起送出的用核取方塊 | 兩段的 `Segmented` |
| 在一個範圍內調整數值（語速、秒數） | `Slider`；目前的值顯示在旁邊 | 原生 `<input type="range">` |
| 三到四個短選項、互斥 | `Segmented`（工具列、設定）；切換的是整塊內容時用 `Tabs` | 下拉選單 |
| 分頁由使用者開、關（數量不固定，例：對話、文件） | `EditorTabs` | `Tabs` 加自己做的關閉鈕 |
| 同時看兩組以上的分頁、可以自己分割與拖曳（例：並排兩個對話） | `TabGroupSplitLayout` | 自己排兩個 `EditorTabs`、自己做分隔線或拖放 |
| 五個以上選項，或每項要說明 | 選項只有文字：原生 `<select>`＋`select`；選項有色塊、圖示：`src/ui` 的 `Select`；每項有一段說明：`RadioGroup` | 很長的 `Segmented` |
| 對某個東西的一組動作（更多…、右鍵） | `Menu`、`ContextMenu` | 自己寫 `role="menu"` |
| 浮層裡選一個互斥的模式，每項要說明（例：權限模式） | `Menu` 的互斥選項（`radios`） | 很長的 `Segmented` |
| 滑過才需要的一句說明 | `Tooltip` | 原生 `title`（只給截斷文字的全文） |
| 滑過看詳細內容、可以點一下固定 | `HoverPopover` | `Tooltip`（提示框裡不放互動內容） |
| 要使用者做決定或填資料才能繼續 | `Dialog`（寬度見〈對話框〉） | 浮層 |
| 動作的結果（成功、失敗） | `notify()` | 對話框 |
| 危險動作 | 〈危險動作的確認〉的兩種 | `window.confirm()` |
| 狀態、分類的小標記（不能點） | `tag` | 按鈕樣式 |
| 讀取中、空資料、錯誤 | `AsyncStatus`（空狀態版型見〈空狀態〉） | 顯示 0 或空表格（UX-TRADE-6） |

### `src/ui` 元件的預設行為

| 元件 | 預設行為 | 注意 |
| --- | --- | --- |
| `Dialog` | 焦點移進視窗、Tab 不跑出、關閉後焦點回到開啟它的元素；Esc 走 `useEscClose`；點外面呼叫 `onClose` | 給 `title` 時由元件畫標題列與右上 ✕，內容有內距、太長會自己捲；給 `actions` 時底部的按鈕不跟著捲，靠右排、依文字寬度（主要動作放最右邊），離下緣和兩側 `space[6]`；預設外觀置中、最寬 28rem、層級 209–210。不給 `title` 時版面由頁面的 `className`、`backdropClassName` 決定。開啟時焦點在第一個可以聚焦的元素（給 `title` 時是右上 ✕；用觸控開啟時在視窗本身）；內容裡有 `autoFocus` 的元素時在那個元素。沒有指定初始焦點、點外面不關閉的參數（下單畫面要用時先在 `src/ui` 加參數）；點外面的那一下由遮罩接住，不會傳到底下。有進出場動畫：`<Dialog>` 要一直掛著，用 `open` 開關；頁面自己的 `className` 要用 `left: 50%`＋`translateX(-50%)`（或 `translate(-50%, -50%)`）置中，不然縮放會從左上角開始 |
| `Tabs` | 預設直排（`orientation` 為 `'vertical'`，用上下鍵）；預設方向鍵只移動焦點，按 Enter、空白鍵或點擊才換頁；換頁時內容重新掛上（裡面的 state 會歸零），從新分頁那一邊淡入 | 橫排的分頁列要傳 `orientation="horizontal"`；`activateOnFocus` 見 UX-KEY-1。給 `indicatorClassName` 就有滑動的指示線；每次 render 都會量一次分頁的位置，不要放在跟著報價重畫的元件裡。`actions` 和分頁列包在同一列（`headerClassName` 給內距、框線），不在 `tablist` 裡，Tab 鍵順序在分頁之後；寬度不夠時換行 |
| `EditorTabs` | 橫排；分頁列 `controlHeight.lg` 高、`inset` 底；選中的分頁是 `panel` 底＋主要文字（600）＋下緣 2px 強調色。方向鍵只移動焦點，按 Enter、空白鍵或點擊才換頁；換頁時內容不重新掛上、不播動畫。有 `onClose` 時每個分頁有關閉鈕：選中的分頁一直顯示，其他分頁滑過或焦點在分頁上時顯示；有 `status` 的分頁平常顯示狀態（例：執行中、等你回應），滑過時換成關閉鈕；觸控時關閉鈕一直顯示。焦點在分頁上按 Delete（或 Backspace）、中鍵點分頁也會關閉。關閉後由頁面換頁；關閉前焦點在分頁列裡時，關的是選中的分頁就移到新的選中分頁，關的是別的分頁就移到原位置的分頁（連按 Delete 可以一路關下去），沒有分頁時移到「+」。分頁太多時分頁列橫向捲動，選中的分頁會捲到看得到的地方；「+」與 `actions` 不跟著捲。分頁最寬 13rem，標題太長時截斷、滑過看全文。給 `onRename` 時雙擊分頁就地改名（照 Orca）：標題位置換成輸入框並全選，寬度不變（最少 10rem，不超過分頁列）；Enter、失焦或分頁被拿掉時送出，Esc 取消；沒改不送，清空送 `null`（頁面回到自動標題）；用鍵盤結束時焦點回到分頁（`renameFinalFocus` 可以指定別處，例：對話輸入框），頁面在 `onRename` 裡把焦點移到別處就不搶。頁面要自己開始改名（例：快捷鍵）時給 `renaming` 與 `onRenamingChange`，雙擊與選單也走同一個值。給 `onTabContextMenu` 時分頁上按右鍵、`Shift+F10`、選單鍵（觸控長按）開選單，外觀同 `Menu`，不換頁。`closeOnDelete={false}` 時 Delete、Backspace 不關分頁，選中分頁的關閉鈕改成可以用 Tab 鍵走到 | 關閉鈕不在 Tab 鍵的順序裡（tabIndex -1），鍵盤用 Delete；頁面先問要不要關時（例：還在執行），在 `onClose` 裡開確認，不要拿掉分頁，元件不會搶焦點。下單相關的分頁不要用（它沒有 `slide={false}` 以外的保護，`Tabs` 才是）。`children` 不給時只畫分頁列；給 `groupId` 並放在 `TabGroupSplitLayout` 裡時分頁可以拖（見下一列） |
| `TabGroupSplitLayout`、`TabGroupPanel`、`RetainedPaneHost` | 照 Orca 的 tab group。依 `layout` 遞迴分割，比例缺省 0.5、畫的時候不夾；兩格之間是 1px `border` 色的線，抓取區往右（直線）或往上（橫線）多 7px，直線扣掉伸進來的分頁列；滑過停 200ms、拖拉中或鍵盤焦點時亮出 10px 淡色帶，線變 2px 次要文字色；鍵盤焦點另有 3px `ring`。拖拉分隔線時只改畫面，放開才呼叫一次 `onSplitRatioChange`；範圍 0.15–0.85（`MIN_SPLIT_RATIO`、`MAX_SPLIT_RATIO`），還原的比例在範圍外時只能往內調；拖拉中按 Esc 取消並還原（擋下這一下 Esc，不算進雙擊 Esc 全部刪單，也不往下傳到焦點所在的元件）。拖分隔線與拖分頁時鍵盤隔離：Esc 以外的按鍵誰都收不到（B／S 不改下單方向、Delete 不關分頁、K 線的 Ctrl／⌘＋L 等其他面板的快捷鍵也不作用），沒有按 ⌘ 時也擋下預設動作（Enter、空白鍵、Tab）；放開被漏接（被別的元素攔下、在視窗外放開）、同一根指標又按下、視窗失焦或隱藏時拖曳結束，鍵盤不會一直被攔；只有 code 是 Escape 的按鍵也算 Esc，Esc 疊在 `useEscClose` 的最上層，第一下只取消拖曳、不關已開著的對話框；比拖曳更早註冊、自己在 window capture 收 Esc 的浮層（例：K 線下單浮層）開著時，第一下 Esc 先關浮層。鍵盤：方向鍵 2%、Shift＋方向鍵 10%、Home／End 到最小／最大，每按一次呼叫一次；有修飾鍵時不處理。分頁（`EditorTabs` 給 `groupId`）移動 12px 才開始拖：跟著指標的是圖示＋名稱的小卡，分頁本身不位移；在分頁列上畫 2px `info` 色的插入線；拖到某一格的左右 20% 或 body 上下 20% 時，用 `tint('info', 0.2)` 底＋2px `tint('info', 0.5)` 框蓋住半格，標「新分割」；body 中央＝放到那一格最後，滑到別格 body 時先預覽那一格的內容（`onPreviewDragActiveTab`）；縫上 6px 內算最近的格子，超出所有格子（含 6px）放開時不搬；落點照放開的位置判定（分頁列上一律是插入，不分割）；拖曳中目標格或來源分頁被外部拿掉時放開不提交；只認按下的那根指標；從關閉鈕按下不拖曳。拖曳中按 Esc 取消、還原按下之前的選中與焦點（已不存在的格子與分頁略過）。版面卸載時進行中的拖曳立即結束、不呼叫回呼。拖曳中分頁列不會自己捲動（Orca 靠分頁列兩端的捲動鈕，Pro 的分頁列沒有），要放到捲出去的位置時先放進那一格、再排序或用頁面的鍵盤選單。有分割時，不是焦點的格子分頁列疊 4% 前景色變暗、選中分頁的底線改成次要色。`RetainedPaneHost` 用 CSS anchor positioning 疊在格子的 body 上（不支援的 WebView 量位置），分割、收起、搬到別格時不重新掛上；看不見時 `display: none`＋`inert`；`onShown` 在每次從看不見變成看得見、這一次量到位置（不用隱藏前的舊位置）且內容掛上之後呼叫一次。格子裡的控制項展開 `keepFocusPressProps`（照 Orca）時，用滑鼠按下不搶焦點、也不把那一格設成焦點格子（例：「關閉分割」；`RetainedPaneHost` 的內容裡也一樣）；`isFocusKeepingPress(target)` 判斷一下按下是不是落在這類控制項上。`EditorTabs` 的關閉鈕已經是這樣 | 版面、分頁歸屬、選中與焦點都由頁面保存（受控），元件只呼叫回呼；拖空的格子由頁面在 `onDropTab` 裡用 `collapseGroupLayout` 收起。`RetainedPaneHost` 和 `TabGroupSplitLayout` 放在同一個 `position: relative` 的容器裡、排在它後面。CSS anchor 名稱以 group id 為準，同一個畫面有兩個分割版面時 group id 不能重複。分割、收起、改比例都沒有動畫。觸控時分隔線的抓取區照樣約 8px（known-exceptions.md） |
| `Menu` | 點按鈕打開；開啟後焦點在選單上，方向鍵移動、Enter 或點擊選；選了一項就關閉（互斥選項也是），焦點回到按鈕；Esc 走 `useEscClose`，第一下只關選單；選單開著時字元鍵用來找項目，不傳到 B／S 等全域快捷鍵。外觀照 shadcn 的 DropdownMenu：`panelRaised` 底、`border` 外框、`shadow.popover`、圓角 `concentric(space[2])`；項目至少 24px 高（觸控 44px），左右 `space[3]`，圖示 `icon.sm`，說明 `fontSize[1]` 次要文字色；滑過或方向鍵移到的是 `muted` 底，互斥選項選中的是強調色字＋`accentDim` 淡底＋右邊打勾（說明字改 `foreground`；方向鍵移到它時多一圈強調色內框）；停用的項目 `opacity: 0.5`，方向鍵照樣移得到；危險動作是 `danger` 字；組與組之間是分隔線。離按鈕 `space[2]`，放不下時自動換邊；最寬 24rem | z-index 300（選單外面擋點擊的透明底層也在這層，開在對話框裡也擋得住），z-index 更高的層裡不要用。開著時被停用（`disabled`）會馬上關閉。停用的原因寫在 `description`。`shortcut` 只是顯示，按鍵由頁面自己處理。點外面時選單關閉並擋住那一下點擊（Base UI 的 modal 選單）。危險動作的確認另外做（〈危險動作的確認〉） |
| `Switch` | 外觀 `ui.css.ts` 的 `switchRoot`、`switchThumb`，照既有的 `switchTrack`：28×16px（字級 115% 時），關閉是 `inset` 底＋`border` 外框＋次要文字色圓點，開啟是 `accentDim` 底＋強調色外框＋強調色圓點；可點範圍也是 28×16px；減少動態效果時圓點不滑動，只換顏色 | `label` 給輔助技術讀，畫面文字由外層顯示 |
| `Slider` | 外觀 `ui.css.ts` 的 `sliderRoot`、`sliderControl`、`sliderTrack`、`sliderIndicator`、`sliderThumb`（照 shadcn 的 Slider）：整條高 `controlHeight.md`（和同一列的輸入框同高，觸控時至少 44px），軌道 `space[2]` 高、`borderBright` 色、膠囊圓角；已選範圍 `accent`；把手 `space[6]` 的圓、`panel` 底＋`accent` 外框＋`shadow.xs`，滑過、拖曳、鍵盤焦點時加 3px `ring`；停用時整條 `opacity: 0.5`。最小、最大值時把手的邊緣貼齊軌道兩端（`thumbAlignment='edge'`），不超出那一欄；寬度跟著外層（100%）。方向鍵一次一個 `step`，Page Up／Down 一次 10 個 | `label` 必填（輔助技術讀），畫面上的名稱與目前的值由頁面另外顯示；值要帶單位時給 `valueText`。把手只換顏色與光暈，沒有位移動畫 |
| `Segmented` | 外觀 `controls.css.ts` 的 `segmentGroup`、`segment`（`pill`）、`segmentPill`：每段 `border` 色外框、透明底、次要文字色，段與段之間 `space[1]`；每段等寬、至少 3.5em（觸控時至少 44px），寬度不夠時整組超出容器、不會互相重疊（照〈寬度不夠時〉換行）；選中那一段底下的選取塊（強調色外框＋`accentDim` 淡底，和那一段一樣大）會滑過去，選中那一段的字用強調色並加粗；高度預設 `md`，工具列、面板標題列裡傳 `size="sm"`；不另做灰色的分段樣式；高對比模式（`forced-colors`）時選取塊改畫系統色 `Highlight` 的外框 | `label` 必填；選項太長時字會換行、那一排變高（不能斷行的英數字會超出那一段） |
| `RadioGroup` | 方向鍵只移動焦點，按空白鍵或點擊才選（和原生 radio 不同） | 選項的值會寫進隱藏欄位，不得放帳號號碼 |
| `Select` | 選單開著時，第一下 Esc 只關選單；選單離按鈕 `space[2]`；選項高 24px，選中的選項是強調色字＋`accentDim` 淡底，右邊有勾號；觸控時每個選項至少 44px 高；焦點在選單按鈕上時，沒有修飾鍵的字元鍵只用來找選項，不傳到 B／S 等全域快捷鍵（和原生 `<select>` 一樣） | z-index 300，z-index 更高的層裡不要用 |
| `HoverPopover` | 滑過 200ms 後出現、離開 150ms 後收起；點一下固定；點外面或 Esc 關閉；離觸發文字 `space[4]`、離視窗邊緣至少 `space[6]`；寬度固定 36rem（視窗比較窄時是視窗寬度減 `space[8]`） | z-index 300，z-index 更高的層裡不要用。點外面時不擋住，那一下點擊會傳到底下的內容；下單相關畫面要用時，先在 `src/ui` 加阻擋的參數（UX-TRADE-10） |
| `Collapsible` | 預設收起；高度用動畫展開收合 | 展開鈕上寫出目前的值；`panelClassName` 套在直接包住內容的那一層。外層是 `overflow: hidden`，`panelClassName` 要留內距，貼邊的焦點外框才不會被切掉 |

### 角色、名稱與狀態

螢幕閱讀器與用無障礙樹操作畫面的 AI agent 讀的是無障礙樹：每個元件的角色、名稱、狀態，讀不到顏色與 class。下表是 `src/ui` 元件與共用樣式在無障礙樹裡的樣子（2026-11-26 在樣本頁用 Edge 的無障礙樹核對），以及頁面要自己寫的部分。

| 元件或樣式 | 角色 | 名稱來自 | 讀得到的狀態 | 頁面要寫 |
| --- | --- | --- | --- | --- |
| `Dialog` | `dialog`（有 `aria-modal`） | `title`（自己排版時是 `DialogTitle`） | 開著時，視窗外的內容不在無障礙樹裡 | `title` 或 `DialogTitle` |
| `Tabs` | `tablist`、`tab`、`tabpanel` | 分頁列是 `label`，每個分頁是 `items` 的 `label` | 每個分頁的 `selected` | `label` |
| `EditorTabs` | `tablist`、`tab`、`tabpanel`；關閉鈕是 `button`（和分頁並排），「+」是 `button` | 分頁列是 `label`；每個分頁是 `items` 的 `label`，有 `status` 時後面接狀態文字（例：「TXF 夜盤策略（執行中）」）；關閉鈕是「關閉「分頁名稱」」；「+」是 `add.label` | 每個分頁的 `selected`；可以關閉的分頁有 `keyshortcuts`（Delete；`closeOnDelete={false}` 時沒有）；有右鍵選單的分頁有 `haspopup=menu`，選單的名稱是分頁的 `label`；改名的輸入框是 `textbox`「改名「分頁名稱」」 | `label`、每個分頁的 `label`；有狀態時給 `status.label` |
| `TabGroupSplitLayout` 的分隔線 | `separator`（`aria-orientation`：左右並排是 `vertical`，上下是 `horizontal`；在 Tab 鍵的順序裡） | 「調整分割大小」 | 值（`aria-valuenow`，`aria-valuetext` 是「60%」，範圍 15–85） | — |
| `RetainedPaneHost` | 看得見時是 `tabpanel`；看不見時不在無障礙樹裡（`inert`、`aria-hidden`） | 所屬格子選中的分頁（`aria-labelledby`） | — | 每個分頁一個，`groupId` 給它現在所在的格子 |
| 可拖的分頁（`EditorTabs` 給 `groupId`） | 和 `EditorTabs` 相同（拖曳不加角色、不多一個 Tab 停點） | 同 `EditorTabs` | 同 `EditorTabs`；拿起、放下、取消時螢幕閱讀器念「拿起分頁「名稱」」等 | 只能用指標拖；頁面必須另外提供鍵盤的排序、搬到別格、開新的一格（例：每一格分頁列 `actions` 放一個綁在那一格的選單，開發頁 `/design.html` 的「移動分頁」選單是範例；UI-KIT-1 的鍵盤操作） |
| `Menu` | 按鈕是 `button`（`haspopup=menu`）；選單是 `menu`，組是 `group`，項目是 `menuitem`，互斥選項是 `menuitemradio` | 按鈕是 `triggerLabel`（沒給時是按鈕上的文字）；選單是 `label`；組是組的 `label`；項目是 `label`（說明不算在名稱裡） | 按鈕的 `expanded`；互斥選項的 `checked`；`disabled` | `label`；按鈕上只有圖示，或文字說不清楚時給 `triggerLabel` |
| `Switch` | `switch` | `label` | `checked`、`disabled` | `label` |
| `Slider` | `slider`（把手裡的隱藏 `input`） | `label` | 值（`aria-valuenow`，有 `valueText` 時讀它）、`disabled` | `label`；帶單位時 `valueText` |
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

## 色彩（Color）

色彩依用途命名，不依色相命名。所有值的單一來源是 `src/lib/theme-palette.ts`：標準深色／淺色的值只寫在那張表（`STANDARD`、`FIXED`），
`src/theme.css.ts`、自訂配色（`custom-theme.ts`）、canvas 圖表（`theme-store.ts` 的 `getChartColors()`）都由同一個 `themeColors()` 推出，不再手抄。
衍生色（淡底、滑過、上面的字、實心買賣底、引線）一律用 JS 算成固定色碼，**不用 CSS `color-mix()`**：建置目標含 Safari 13–15 的 WKWebView，canvas 也要讀實際色碼。

**樣式檔只用 token（UI-KIT-1，`src/design-rules.test.ts` 自動檢查 `src/` 與私有 `modules/`）**

- 不寫 `color-mix()`，也不寫死色碼、`rgb()`／`rgba()`／`hsl()`、`'white'`、`'black'`；唯一例外是申請引導自己的色票（known-exceptions.md）。
- 透明淡色用 `src/ui/tint.ts` 的 `tint('up', 0.12)`：每個可淡化的 token（`foreground`、`mutedForeground`、`panel`、`panelRaised`、`border`、`accent`、`up`、`down`、`warning`、`danger`、`info`、`ok`）另有一個 `…Rgb` 變數（`'r, g, b'`，JS 算好），組成 `rgba(var(--x), a)`，舊版 WebView 也看得懂。透明度可以是 CSS 變數（`tint('up', 'var(--heat)')`）。
- 要蓋住底下內容的不透明淡底用 `upBg`／`downBg`；其他不透明的混色加到 `theme-palette.ts` 的 `themeColors()`，不要在樣式檔裡混。
- 實心鈕上的字用對應的 `*Foreground`（`accentForeground`、`upForeground`、`dangerSolidForeground`、`warningSolidForeground`），不寫 `'#fff'`；滑過用 `*Hover`（`accentHover`、`upSolidHover`、`downSolidHover`、`dangerSolidHover`），不用 `filter: brightness()`。
- 陰影用 `vars.shadow.xs`／`sm`／`popover`／`dialog`，對話框後方用 `vars.color.overlay`。

**三組顏色分開，不共用來源**

- 強調色（互動）：只負責選中、鍵盤焦點、主要按鈕、開關與勾選、連結（一律加底線）。十字線、停利、資訊、圖表系列都不用強調色。
- 交易色（漲跌、買賣）：只跟使用者的「紅」「綠」與台式／國際配色走。**紅綠只給漲跌**。
- 狀態色（警示、錯誤、資訊、連線正常）：固定，不跟使用者挑的任何顏色。**成功不是顏色**（照 shadcn／Sonner）：成功訊息是一般文字＋lucide `CircleCheck`。
- **連線正常色 `ok`：只用於連線／運作正常狀態，不用於行情漲跌與損益**，也不用於一般的成功通知、完成按鈕、已儲存等結果。目前只用在頂欄「伺服器」按鈕的指示點（伺服器運行中且行情即時）與浮層裡兩層狀態的點（使用者 2026-12-10 決定：中性灰點看不清楚）。值取 Tailwind green（色相 142°），刻意避開和跌的綠（`#16b389`／`#0a8a66`，色相約 164°）相近的 emerald（158°）。

**和 shadcn/ui 的名稱對照**：本專案的 `accent` ＝ shadcn 的 `primary`（`accentForeground` ＝ `primary-foreground`）；shadcn 的 `accent`（選單滑過的淡底）在本專案是 `muted`；
shadcn 的 `destructive` 是 `danger`（字）／`dangerSolid`（白字實心）；shadcn「新增顏色」的 `warning`／`warning-foreground` 是 `warningBg`／`warningForeground`（本專案的 `warning` 保留給文字、圖示、外框）。

下表的值是標準深色／淺色；台式配色（國際配色時漲跌對調）。

| 中文名 / 設計變數 | 用途 | 深色 | 淺色 |
| --- | --- | --- | --- |
| 頁面底色 / `background` | 面板之間的縫隙 | `#000000` | `#eef0f3` |
| 面板 / `panel` | 面板、卡片、圖表底 | `#0a0c10` | `#ffffff` |
| 浮起層 / `panelRaised` | 浮層、選單、對話框、面板內次層區塊；圖表價格標籤底 | `#10131a` | `#f7f8fa` |
| 凹陷底 / `inset` | 輸入框、原生下拉選單、表格斑馬紋 | `#040508` | `#f1f3f6` |
| 滑過底 / `muted` | 滑過的底色、一般按鈕（`neutral`）的底；shadcn 的 `accent`／`secondary` | `#14181f` | `#e9ecf1` |
| 主要文字 / `foreground` | 文字與數字 | `#d5dbe8` | `#1c2433` |
| 次要文字 / `mutedForeground` | 表頭、說明、單位；十字線 | `#7e8798` | `#5f6b80` |
| 平盤 / `flat` | 漲跌為 0 | ＝`mutedForeground` | ＝`mutedForeground` |
| 邊框 / `border` | 面板邊框、分隔線 | `#1a1f29` | `#dde2e9` |
| 亮邊框 / `borderBright` | 滑過時的外框、浮層外框 | `#2a3140` | `#c3ccd9` |
| 輸入框外框 / `input` | 輸入框、下拉、核取、單選的外框（滑過換 `borderBright`，焦點換 `accent`） | ＝`border` | ＝`border` |
| 強調色 / `accent` | 選中的外框與字、焦點外框、連結、開關開啟、勾選、主要按鈕的底 | `#e5e5e5` | `#171717` |
| 強調淡底 / `accentDim` | 選中時的淡底 | `accent` 12% | `accent` 10% |
| 強調前景 / `accentForeground` | 主要按鈕的字、勾號；依對比在 `#fafafa`／`#171717` 中自動選 | `#171717` | `#fafafa` |
| 強調滑過 / `accentHover` | 主要按鈕滑過（＝shadcn `bg-primary/90`） | `#cfcfd0` | `#2e2e2e` |
| 焦點光暈 / `ring` | 鍵盤焦點的 3px 光暈（搭配外框換 `accent`，〈焦點〉） | `accent` 25% | `accent` 20% |
| 漲／買 / `up`、跌／賣 / `down` | 價格、買賣文字與外框、停利標記（`up`） | 紅 `#f23645`／綠 `#16b389` | 紅 `#d6213a`／綠 `#0a8a66` |
| `upDim`／`downDim` | 買賣淡底、停利標記底（透明） | 13% | 10% |
| `upBg`／`downBg` | 不透明的漲跌淡底（＝`upDim` 疊在面板上）：整列底色、固定欄 | `#281117`／`#0c2220` | `#fbe9eb`／`#e7f3f0` |
| `upMuted`／`downMuted` | 次要的漲跌字與圖形（圖例、氣泡圖標籤）；往 `mutedForeground` 混 20% | `#db4656`／`#2baa8c` | `#be3048`／`#1b846b` |
| `upFlash`／`downFlash` | 只用在價格閃動 | 紅 20%、綠 18% | 紅 16%、綠 14% |
| 買實心底 / `upSolid`、賣實心底 / `downSolid` | 買進、賣出的實心按鈕；底色自動加深到白字 ≥ 4.5:1 | `#df323f`／`#118667` | `#d6213a`／`#0a8764` |
| `upForeground`／`downForeground` | 實心買賣鈕上的字 | 白 | 白 |
| `upSolidHover`／`downSolidHover` | 實心買賣鈕滑過（同 `accentHover` 的算法，白字仍 ≥ 4.5） | `#ca2e3a`／`#107a5e` | `#da374e`／`#097a5a` |
| 漲引線 / `wickUp`、跌引線 / `wickDown` | 日內區間軌的引線 | 往 `mutedForeground` 混 50% | 往 `panel` 混 20% |
| 警示 / `warning` | 警示文字與圖示、停損、重新連線中的點、作用中的工具鈕 | amber-400 `#fbbf24` | amber-700 `#b45309` |
| 警示實心底上的字 / `warningSolidForeground` | 底色是 `warning` 時的字（照 `accentForeground` 的算法挑） | `#171717` | `#fafafa` |
| 警示底 / `warningBg`、警示底上的字 / `warningForeground` | 模擬環境、停損標記、警示標籤與橫幅 | `#451a03`／`#fde68a` | `#fef3c7`／`#92400e` |
| 錯誤 / `danger` | 錯誤文字與圖示、斷線的點、刪單外框 | red-400 `#f87171` | red-700 `#b91c1c` |
| 錯誤底 / `dangerBg`（舊名 `dangerDim`）、`dangerForeground` | 錯誤標籤與橫幅 | `#450a0a`／`#fecaca` | `#fee2e2`／`#991b1b` |
| 錯誤實心底 / `dangerSolid` | 白字的危險按鈕、正式環境徽章（shadcn `destructive`） | red-600 `#dc2626` | red-600 `#dc2626` |
| `dangerSolidForeground`／`dangerSolidHover` | 危險實心鈕的字（白字 ≥ 4.5 時用白）與滑過 | 白／`#c72324` | 白／`#c62222` |
| 資訊 / `info` | 資訊通知的圖示、資訊文字 | blue-400 `#60a5fa` | blue-700 `#1d4ed8` |
| 資訊底 / `infoBg`、`infoForeground` | 資訊標籤與橫幅 | `#172554`／`#bfdbfe` | `#dbeafe`／`#1e40af` |
| 連線正常 / `ok` | **只用於連線／運作正常狀態，不用於行情漲跌與損益**：頂欄「伺服器」按鈕的點（伺服器運行中且行情即時）、伺服器浮層的「運行中」與「行情串流 即時」的點 | green-400 `#4ade80`（跌 `#16b389`） | green-700 `#15803d`（跌 `#0a8a66`） |
| 連線正常底 / `okBg`、`okForeground` | 預留給連線正常的標籤與橫幅（同 `infoBg` 的一組底＋字；目前沒有畫面使用） | `#052e16`／`#bbf7d0` | `#dcfce7`／`#166534` |
| 圖表系列 / `chart1`–`chart6` | 資料系列與分類色（藍、金、青、紫、橘、灰）；不放紅綠 | `#3d8bff` `#e0a43c` `#19b6c9` `#b06fff` `#ff8a3d` `#8b94a7` | `#2962ff` `#9a6a0c` `#0b7d8c` `#8b3dff` `#c45508` `#6b7385` |
| 程式碼 / `codeKeyword`、`codeNumber`、`codeString` | Agent 程式碼區塊的關鍵字、數字、字串；由 `chart1`、`chart2` 與中性米色加深到在 `inset` 上 ≥ 4.5（不放紅綠） | `#3d8bff` `#e0a43c` `#c4b598`（6.15／9.26／10.10） | `#2860fa` `#94660c` `#51607a`（4.56／4.54／5.72） |
| 遮罩 / `overlay` | 對話框後方 | 黑 45% | 黑 45% |
| 透明淡色用 / `…Rgb` | `tint()` 用的 `'r, g, b'`，不直接當顏色用 | — | — |

已移除：`primary`／`primaryForeground`（和 `accent` 重複）、`success`／`successDim`（成功不是顏色）、舊名 `amber`（改叫 `warning`）、`controlFill`、`segmentSelected`、`shadow.segment`、`thumb`、`magenta`；
`theme-store.ts` 的 `CHROME`、`RG` 與 `custom-theme.ts` 的 `CUSTOM_DANGER`（改讀單一來源表）。也沒有美股市場徽章：代碼是字母就看得出美股；真的要標示時用 `muted` 底＋`foreground` 字的中性標籤。

**圖表（canvas）**：`getChartColors()` 的漲跌＝`up`／`down`；成交量紅 45%／綠 40%（淺色 40%／35%）；十字線與座標文字＝`mutedForeground`；格線＝`border` 70%（淺色 90%）；價格標籤底＝`panelRaised`。

**自訂主題**：使用者挑 6 色（背景、面板、文字、強調色、紅（台式漲／國際跌）、綠（台式跌／國際漲）），每個色票下方寫「會影響：…」；其他 token 由 `customRow()` 推出底色層級，再走同一個 `themeColors()`。
狀態色、圖表系列色、遮罩與陰影只跟起始底色，不跟使用者挑的顏色。預設組：藍（＝v0.1.62 以前的標準強調色，深 `#3d8bff`／淺 `#2962ff`，依目前起始底色）、深海藍、墨綠、暖灰（強調色改赤陶 `#d9825b`，避開警示色）、黑紫。
編輯器只提示、不擋儲存：文字對面板 < 4.5:1、強調色對面板 < 3:1（或 < 4.5:1）、紅綠色相差 < 30°、有彩度的強調色和警示／錯誤／紅／綠太接近。已存的自訂主題（含原本選的藍）照原樣載入。

**對比**：文字和底色至少 4.5:1（停用的除外），選中的狀態也算，深淺色都要算；圖形元素與焦點指示 3:1。對比用元件實際放的底色算：對話框與浮層的底是 `panelRaised`。
標準主題的選中字對淡底：深 12.03、淺 14.63；焦點外框（`accent`）對面板：深 15.54、淺 17.93。未達標的組合列在 known-exceptions.md。

---

## 字級與字體（Typography）

### 字級設定與 rem（Font scale）

字級設定改的是根字級：`html` 的 `font-size` 是 16px × 字級設定（`src/lib/theme-store.ts`）。所有尺寸（字級、間距、控制項高度、列高、圖示、圓角）都寫成 rem，
跟著字級設定一起縮放；新程式不寫固定 px 的尺寸（1px 邊框與焦點外框除外）。

| 字級設定 | 根字級 | 說明 |
| --- | --- | --- |
| 100% | 16px | |
| 115% | 18.4px | 預設。本文件的 px 都是這個字級下的值 |
| 130% | 20.8px | |
| 150%（特大） | 24px | 大字（長輩版，使用者 2026-12-10 決定）：版面不能破（文字不被切、控制項不重疊、表格不撐出面板） |

設計變數以預設字級的 px 訂，寫成 `calc(Npx 換算的 rem)`（`src/theme.css.ts` 的 `px()`：N ÷ 18.4 rem）。字級 100% 時是表上的 0.87 倍，130% 是 1.13 倍，150% 是 1.30 倍。
「特大」還沒加進設定（known-exceptions.md〈待做〉）；做好之前，在開發者工具把 `html` 的 `font-size` 設成 `24px` 看，`/design.html` 用 `scale=1.5`。

### 字級（Type scale）

字級共八級（使用者 2026-12-08 決定）。

| 字級（`vars.fontSize[n]`） | 100% | 115%（預設） | 130% | 150% | 用在哪裡 |
| --- | --- | --- | --- | --- | --- |
| `[1]` | 9.6 | 11 | 12.4 | 14.3 | 角標、徽章（`tag`）、圖例、選單分組標題 |
| `[2]` | 10.4 | 12 | 13.6 | 15.7 | 表格（`table`）、清單、欄位名稱（`fieldLabel`）、說明與錯誤文字、提示框、`sm` 的按鈕與輸入框 |
| `[3]` | 11.3 | 13 | 14.7 | 17.0 | 預設：控制項（`md` 的按鈕、輸入框、下拉選單、分段切換、分頁）、內文、空狀態的標題 |
| `[4]` | 12.2 | 14 | 15.8 | 18.3 | 面板內的強調數字、`lg` 的按鈕與輸入框（下單面板的買賣、價格、送出） |
| `[5]` | 13.9 | 16 | 18.1 | 20.9 | 對話框標題 |
| `[6]` | 15.7 | 18 | 20.3 | 23.5 | 區塊大標 |
| `[7]` | 17.4 | 20 | 22.6 | 26.1 | 卡片主要數字 |
| `[8]` | 20.9 | 24 | 27.1 | 31.3 | 頁面標題；主報價的最小值 |

**主報價大字**不進字級表：報價板的主價與商品標題跟著面板寬度縮放（container query），最小 `fontSize[8]`（24px）、最大 40px（都是預設字級的值，寫成 rem）。
只有報價板與商品標題可以用，其他地方的大數字用 `[7]` 或 `[8]`。

**遷移對照**：既有畫面的字級多半寫死在 0.56–0.92rem 之間，逐面板改用時照這張表取一級：

| 既有寫法（rem） | 改成 |
| --- | --- |
| ≤ 0.6 | `[1]` 11 |
| 0.62–0.66 | `[2]` 12 |
| 0.68–0.72 | `[3]` 13 |
| 0.74–0.8 | `[4]` 14 |
| 0.82–0.92 | `[5]` 16 |

### 字體（Font families）

| 用途 | 字體 | 寫法 |
| --- | --- | --- |
| 介面文字（標籤、按鈕、說明、標題） | Inter；中文 `PingFang TC`（macOS）、`Microsoft JhengHei`（Windows） | `vars.font.body` |
| 數字：價格、數量、金額、時間、百分比 | JetBrains Mono＋`font-variant-numeric: tabular-nums` | `vars.font.mono`＋`tabular-nums`（`panel.css.ts` 的 `mono`、`controls.css.ts` 的 `numCell`、`input({ numeric: true })` 已寫好） |

- 交易的理由：小數點、正負號、0 和 O、1 和 l 要好認，跳動時欄寬不變。卡片的大數字也用 mono，不分兩種規則。
- 新程式用 `vars.font.body`；`vars.font.display` 和 `body` 是同一個字體，之後併成一個 `sans`（待做）。
- 字體清單加中文字體、Inter 與 JetBrains Mono 改成隨 App 打包（離線與公司網路擋外連時也一樣、不對外連線）、JetBrains Mono 補載 600，都是待做（known-exceptions.md）。目前由 `index.html` 從 Google Fonts 載入：Inter 400／500／600／700，JetBrains Mono 400／500／700（mono 寫 600 時瀏覽器用 700 顯示）。
- canvas 圖表的文字還是寫死字體與 px（known-exceptions.md）。

### 字重、行高、字距（Weight, line height, letter spacing）

| 項目 | 規則 |
| --- | --- |
| 字重 | 只用 400（內文）、500（按鈕、表頭、標籤、空狀態標題）、600（標題、選中、強調數字）；700 只給主報價數字。650、750、560 改成 600 |
| 行高 | 控制項 1.2；內文 1.45（全域 `body` 的值）；多行說明 1.5；大數字 1。不寫固定 px 的行高 |
| 字距 | 0，不加 `letterSpacing`（中文字拉開不好讀） |
| 大小寫 | 不用 `textTransform: 'uppercase'` |

面板標題列是例外，維持現況（〈面板標題列〉）。

---

## 間距與尺寸（Spacing and sizing）

### 間距階梯（Spacing scale）

`space[1]`–`[8]` 和字級一樣以預設字級的 px 訂（N ÷ 18.4 rem），跟著字級設定縮放。`xs`–`xl` 是既有畫面用的舊名稱，
值不變（例：`sm` 是 0.5rem，預設字級時 9.2px），和新的階梯不完全相等，新樣式檔不用。

| 變數 | 100% | 115%（預設） | 150% | 用途 |
| --- | --- | --- | --- | --- |
| `vars.space[1]` | 1.7 | 2 | 2.6 | 分段切換的軌道內距與各段之間、圖示與文字的間隔 |
| `vars.space[2]` | 3.5 | 4 | 5.2 | 同一組元件之間、選單內距、浮層離按鈕的距離 |
| `vars.space[3]` | 5.2 | 6 | 7.8 | 資料面板的內距（＝角落對齊）、按鈕裡圖示與文字、表格儲存格與選單項目左右內距、`sm` 輸入框的左右內距、工具列按鈕之間 |
| `vars.space[4]` | 7.0 | 8 | 10.4 | 表單欄位之間、面板內區塊之間、`md` 輸入框的左右內距、對話框底部按鈕之間 |
| `vars.space[5]` | 10.4 | 12 | 15.7 | 表單類面板（下單面板、設定）的內距、`md` 按鈕的左右內距、浮出內容的內距 |
| `vars.space[6]` | 13.9 | 16 | 20.9 | 對話框的內距、`lg` 按鈕的左右內距 |
| `vars.space[7]` | 20.9 | 24 | 31.3 | 區段之間 |
| `vars.space[8]` | 27.8 | 32 | 41.7 | 大型空狀態 |

**面板內距**：`panelBody` 沒有內距，由面板自己設：資料面板（表格、清單、報價）`space[3]`，表單類 `space[5]`，對話框 `space[6]`（`Dialog` 已寫好）。

**遷移對照**（既有的 px，1px 邊框不算）：

| 既有 px | 1–2 | 3–5 | 6–7 | 8–10 | 11–14 | 15–20 | 21–28 | ≥ 29 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 改成 | `[1]` | `[2]` | `[3]` | `[4]` | `[5]` | `[6]` | `[7]` | `[8]` |

### 控制項高度（Control height）

`vars.controlHeight`：按鈕、輸入框、下拉選單、分段切換、圖示按鈕共用，同一列的控制項同高。

| 高度 | px（預設） | 用在哪裡 |
| --- | --- | --- |
| `sm` | 24 | 工具列、表格列、面板標題列裡的控制項；圖示按鈕的預設 |
| `md` | 28 | 預設：表單、對話框、設定 |
| `lg` | 32 | 下單面板的買賣切換、價格與數量、送出 |

觸控（`TOUCH`）時一律至少 44px（〈觸控〉）。

### 列高（Row height）

| 變數 | px（預設） | 用在哪裡 |
| --- | --- | --- |
| `vars.rowHeight.base` | 24（＝`controlHeight.sm`） | 一般表格與清單（委託、成交、持倉、自選清單、選單項目） |
| `vars.rowHeight.dense` | 22 | 五檔、閃電價梯、成交明細 |

自選清單的列有自己的高度（使用者 2026-12-19 核准的改版，#558；寫在 `watchlist.css.ts`，用 rem 跟著字級縮放）：

| 呈現方式 | px（預設） | 說明 |
| --- | --- | --- |
| 標準條列 `list` | 40 | 兩行：名稱 13px 粗體、代碼 12px 次要字色（美股相反） |
| 標準條列的美股列 | 46 | 盤前盤後價放在成交、漲跌、漲跌幅的第二行，有沒有盤前盤後價列高都一樣；有第二行時其他數字對齊第一行的基線，沒有時全部置中 |
| 緊湊條列 `compact` | 28（＝`controlHeight.md`） | 名稱與代碼同一行 |
| 雙行列 `expanded` | 50 | 第二行放買賣、高低與量 |
| 大字條列 `big` | 62 | 成交 20px、漲跌幅 18px |

商品標誌（使用者 2026-12-22 核准；`src/components/symbol-logo.tsx`，圖來自 shioaji-data-logos）是正圓，外圈 1px 細框：

| 呈現方式 | 直徑 px（預設） | 說明 |
| --- | --- | --- |
| 標準條列 | 28 | 呈現設定的「標誌大小」可改小 20、大 36；選「大」時台股、美股列高都是 48 |
| 緊湊條列 | 20 | 預設關閉 |
| 大字條列 | 40 | |

列寬不到 300px 時不顯示。托盤的自選清單用 20，跟著同一份清單的「商品標誌」開關。個股、指數、期貨與選擇權都有標誌；期權各月份共用商品的標誌，個股期權用標的的標誌。沒有標誌的商品（ETF、權證等）或圖讀不到時，同樣大小的圓裡放名稱的第一個字（美股放代碼）。

表頭與分區標題仍是 `rowHeight.base`。觸控時一律至少 44px。

面板窄到放不下時（例：清單裡有 38,437.38 這種長的指數價格），整份清單一起換排法，列高不變、漲跌幅不裁切（`src/lib/watchlist-layout.ts` 的 `steps`；
只在清單內容、呈現設定或寬度變動時重選，不跟著報價變）。約 200px 以下才左右捲：

- 標準條列：字級縮到 12px，再窄就把漲跌幅疊到成交下面（這時美股的盤前盤後價改放滑過的提示）。
- 緊湊條列：字級縮到 12px，再收起代碼（滑過名稱看得到），最後縮左右內距。雙行列相同，沒有代碼要收。
- 大字條列：漲跌與漲跌幅疊到成交下面，讓名稱至少看得到四個字；再窄字級由 20px 縮到 16px，最後不放漲跌。

- 列高寫成 `height` 或 `minHeight`，不用上下 padding 撐出高度；跟著字級縮放，字級 150% 時文字不被切。
- 放進 22px 列裡的控制項（例：刪單鈕）用 `iconButton` 並把高度設成列高，不撐高列。

---

## 圓角（Radius）

圓角固定用 `src/theme.css.ts` 的 `radius`，**沒有圓角設定**（使用者 2026-12-10 決定：維持 main 的值）。

| 變數 | 值 | 100% | 115%（預設） | 150% | 用在哪裡 |
| --- | --- | --- | --- | --- | --- |
| `vars.radius.sm` | 0.25rem | 4 | 4.6 | 6 | 按鈕、圖示按鈕、輸入框、下拉選單、分段切換的外框、標籤與徽章、提示框、選單項目 |
| `vars.radius.md` | 0.375rem | 6 | 6.9 | 9 | 面板 |
| `vars.radius.lg` | 0.5rem | 8 | 9.2 | 12 | 對話框 |
| `vars.radius.pill` | 999px | — | — | — | 只給開關軌道（`Switch`） |
| — | `'50%'` | — | — | — | 圓點、頭像 |

| 元件 | 圓角 |
| --- | --- |
| 分段切換的選取塊 | `sm` 減外框內距與 1px 外框（`segmentPill` 已寫好） |
| 浮出選單、浮出內容 | `concentric(內距)`（`src/lib/radius.ts`：`sm` ＋ 內距） |
| 表格列、清單列 | 0（貼齊容器邊緣） |

- 標籤與徽章用 `sm`，不用膠囊（使用者 2026-12-10 決定，照 shadcn Badge）。既有的 22 處膠囊逐面板改。
- 只用一般圓弧，不用 CSS `corner-shape`（連續曲率）：連續曲率往內縮時，兩條線在轉角處不等距，Mac 版的 WebKit 也不支援。
- 表上沒有的元件，先問維護者，不寫死數字。

### 角落對齊（Corner alignment）

容器（面板、對話框、浮出選單、工具列）的角落有帶外框或底色的元件時：

1. 容器內距寫 `space[3]`：角落元件離容器外緣上方（或下方）和側邊都是 `space[3]` 加 1px 邊框。
2. 角落元件用 `sm`，容器用 `md`（面板）或 `lg`（對話框）。圓角固定是 main 的值，`md`、`lg` 不等於 `sm`＋`space[3]`＋1px，兩個角不完全同心；只要求第 1 步的距離。
3. 同一列的控制項同高（`align-items: stretch`），上方間距才會和側邊一樣。
4. 對話框底部的按鈕給 `Dialog` 的 `actions`：照 shadcn 靠右排、依文字寬度，離下緣和側邊 `space[6]`。
5. 量：容器外緣到元件外緣的上方距離與側邊距離相同。

不用對齊：角落是純文字、平常沒有底色的圖示按鈕（例：面板標題列、對話框右上的 ✕）、貼齊容器邊緣的表格列。

---

## 邊框與陰影（Borders and shadows）

- 邊框一律 1px：`border`（面板、分隔線）、`borderBright`（滑過、浮層）、`input`（輸入類）。選中用 `accent`。新程式不用 `box-shadow` 畫左側色條或內框。
- 陰影只用 `vars.shadow.*`：輸入框、`outline` 按鈕、核取方塊、單選圓點用 `vars.shadow.xs`（深色時是 none）；浮層（下拉選單、選單、提示框、浮出設定）用 `vars.shadow.popover`；對話框用 `vars.shadow.dialog`，後方遮罩用 `vars.color.overlay`。
- 新面板不加陰影，只用 1px 邊框。既有約 49 處寫死的陰影逐面板換（known-exceptions.md）。

---

## 層級（z-index）

10 以上的層級一律用 `vars.z.*`；面板內元素的堆疊（例：表頭蓋過捲動的列）直接寫 1–9。後開的浮層要在前面的上面時，靠掛載順序，不另加數字。

| 變數 | 值 | 用在哪裡 |
| --- | --- | --- |
| （直接寫） | 1–9 | 面板內的堆疊（例：`RetainedPaneHost` 1、分割的分隔線 2、分頁的插入線 1） |
| `vars.z.panelOverlay` | 40 | 面板內的浮層（面板選單、圖表上的浮出工具、`TabGroupSplitLayout` 拖曳中的小卡與分割色塊） |
| `vars.z.header` | 100 | 頂欄 |
| `vars.z.dialog` | 200 | 對話框（含指令面板、指標設定、自訂指標編輯器、版面庫） |
| `vars.z.popover` | 300 | 浮層：`Select`、`Menu`、`Tooltip`、`HoverPopover`；在對話框上面，對話框裡也能用 |
| `vars.z.toast` | 400 | 通知 |
| `vars.z.confirm` | 500 | 委託確認、Agent 下單核可（最上層） |

既有程式還有 37 種寫死的值（例：`src/ui` 的 `Dialog` 209–210、指令面板 2000、委託確認 2200），清單在 `src/design-rules.test.ts` 的 `RAW_Z_INDEX_ALLOWED`，逐面板換。

---

## 圖示（Icons）

- 圖示只用 [lucide](https://lucide.dev)（`lucide-react`）。**不用 emoji，也不用當圖示的符號字元**（✓ ✕ ✗ ⚠ ↺ 等）。唯一例外：主報價大字旁的 ▲▼（〈漲跌的寫法〉）。
- 大小跟著控制項高度，兩級加一種內嵌，都是 rem、跟著字級設定縮放（使用者 2026-12-10 決定）：

| 樣式 | 大小（預設） | 用在哪裡 |
| --- | --- | --- |
| `icon.sm`（`vars.iconSize.sm`） | 14px | `sm`（24px）的控制項、表格列、選單項目、工具列 |
| `icon.md`（`vars.iconSize.md`） | 16px | `md`、`lg` 的控制項、對話框、通知 |
| `icon.inline` | 1em | 夾在文字中間 |
| — | 24px（`fontSize[8]` 的大小） | 空狀態的圖示 |

- 寫法：`<X className={icon.sm} aria-hidden />`（`controls.css.ts` 的 `icon`）。lucide 的 `size` 屬性收不到 CSS 變數，**不寫 `size={12}` 這種數字**；線寬用 lucide 預設的 2，**不寫 `strokeWidth`**。
- 常用的對應：成功 `CircleCheck`、警示 `TriangleAlert`、錯誤 `CircleX`、資訊 `Info`、關閉 `X`、勾 `Check`、重設 `RotateCcw`、排序 `ArrowUp`／`ArrowDown`、下拉箭頭 `ChevronDown`。
- 只有圖示的按鈕一定要有 `aria-label`，並配 `Tooltip`（〈提示框〉）；裝飾用的圖示加 `aria-hidden`。

---

## 互動狀態（States）

| 狀態 | 外觀 | 寫法 |
| --- | --- | --- |
| 滑過 | 可點的元素要有看得到的變化：底 `muted`，有外框的換 `borderBright` | 共用樣式已寫好 |
| 按下 | 按鈕縮到 0.97（減少動態效果時變淡） | `button` 已寫好 |
| 焦點 | `:focus-visible` 時外框換 `accent`＋3px `ring`；`outline` 換成 2px 透明 | `controls.css.ts` 的焦點樣式（〈焦點〉）；不用 `:focus`（滑鼠點也會出現）；不只寫 `outline: 'none'` |
| 選中 | 強調色外框＋`accentDim` 淡底＋強調色字（600） | 寫 `aria-selected`／`aria-pressed`／`aria-checked` |
| 停用 | `opacity: 0.5`＋`cursor: default`（不用 `not-allowed`） | `disabled` 或 `aria-disabled` |
| 處理中、完成、錯誤 | 〈動態〉的表 | `aria-busy`、`data-done`、`aria-invalid` |

實心鈕（`primary`、`danger`、`up`、`down`）滑過用算好的色碼（`accentHover`、`dangerSolidHover`、`upSolidHover`、`downSolidHover`），不用 `filter: brightness()`（〈色彩〉）。

---

## 動態（Motion）

動畫只用來說明畫面怎麼變（打開、換到哪裡、出錯、完成）。下單路徑上不得加需要等待的動畫（UX-TRADE-10）。

- CSS 不寫死 `cubic-bezier()`、`linear()`：曲線用 `src/theme.css.ts` 的 `ease.out`（進場、展開）、`ease.spring`（選取塊、指示線；不支援 `linear()` 的 WebView 用 `cubic-bezier`），或 CSS 的關鍵字（退場用 `ease-in`）；不用會超過終點的曲線（彈跳）。
- 時間用 `vars.duration`：`fast` 120ms（顏色、外框）、`base` 180ms（浮層進場）、`slow` 300ms（展開、選取塊、指示線）。除了讀取動畫與價格閃動（0.5 秒），不超過 400ms。下表 `src/ui` 既有元件的時間是加入 token 前訂的，維持原樣。
- 減少動態效果（`REDUCED_MOTION`）時關掉位移、縮放、改變大小；淡入淡出與顏色變化留著，狀態照樣看得到。
- `src/ui` 的進出場用 Base UI 加的 `data-starting-style`、`data-ending-style`：元件要一直掛著、用 `open` 開關，開著才掛上的不會播進場。

| 效果 | 寫法 | 數值 | 減少動態效果時 |
| --- | --- | --- | --- |
| 分段切換 | `Segmented` 自己處理 | 選取塊滑過去 0.32 秒（`ease.spring`） | 直接跳到選中的那一段 |
| 開關 | `Switch` 自己處理 | 圓點 0.15 秒（`ease.out`）滑到另一邊，顏色同時變 | 圓點直接跳過去，只換顏色 |
| 分頁 | `Tabs` 自己處理；要指示線時給 `indicatorClassName`；下單相關的分頁傳 `slide={false}`，內容只淡入、不移動 | 指示線 0.3 秒（`ease.spring`）；內容 0.24 秒從新分頁那一邊移 10px 淡入 | 指示線直接跳；內容只淡入 0.12 秒 |
| 展開收合 | `Collapsible` 自己處理 | 高度 0.3 秒（`ease.out`），內容淡入 0.22 秒；箭頭轉 0.3 秒 | 高度直接變、箭頭直接轉，內容照樣淡入 |
| 對話框 | `Dialog` 自己處理 | 進場 0.28 秒（`ease.out`），從下方 6px、小 4% 開始；退場 0.14 秒淡出並縮到 0.98（`ease-in`）；遮罩 0.22 秒進、0.14 秒退 | 只淡入 0.12 秒，退場直接關 |
| 下拉選單、浮出內容、選單 | `Select`、`HoverPopover`、`Menu` 自己處理 | 進場 0.18 秒（`ease.out`），從按鈕那一邊移 4px、從 0.96 放大淡入；退場 0.1 秒淡出 | 只淡入 0.12 秒，退場直接關 |
| 按下按鈕 | `button` 自己處理 | 縮到 0.97，0.14 秒 | 不縮，變淡 |
| 處理中、完成 | `button` 加 `aria-busy="true"`（處理中。一般按鈕另加 `aria-disabled`，它不擋點擊，處理中時 onClick 直接 return；送單按鈕要真的 `disabled`）、`data-done`（完成，成功色）。內容：處理中放 `Orb` 加文字，完成放 lucide 的 `Check`（`className={drawnCheck}`）加文字；包內容的 span 用 `swapIn`，每個狀態給不同的 `key` | 內容 0.18 秒往上移 3px 淡入；勾號 0.26 秒畫出；完成狀態約 1.4 秒後換回，期間不擋下一次點擊 | 內容只淡入；勾號直接出現 |
| 輸入錯誤 | `input` 加 `aria-invalid="true"`；使用者送出或離開欄位時加 `inputShake`，`onAnimationEnd` 拿掉；錯誤文字放 `fieldError`（一直掛著、`aria-live="polite"`、用 `aria-describedby` 連到輸入框；沒錯時內容是空字串，出錯時同一次放文字並加 `data-on`） | 晃 0.42 秒、越晃越小；錯誤文字 0.2 秒淡入、0.24 秒往下移 3px | 不晃；錯誤文字只淡入 |
| 分頁群組分割的分隔線 | `TabGroupSplitLayout` 自己處理；分割、收起、改比例、拖曳放下都沒有動畫 | 淡色帶與線的顏色 `duration.fast`（120ms）；滑過要停 200ms 才亮，拖拉中與鍵盤焦點立即亮；線 1px 變 2px 也是 120ms | 線寬直接變，只留顏色變化 |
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

## 交易相關顯示（Trading display）

### 數字格式（Number formatting）

共用格式函式放 `src/lib/utils/format.ts`（`fmtPrice`、`fmtInt`、`fmtSigned`、`fmtMoney`、`fmtCompactInt`、`fmtStockLots`、`fmtNum`），新程式不自己寫格式函式（使用者 2026-12-10 決定）。千分位由設定「數字千分位」（設定 → 外觀，預設開）決定，只有 format.ts 讀這個設定（`src/lib/number-format-prefs.ts`）；新程式不得直接呼叫 `toLocaleString`／`new Intl.NumberFormat`（`src/design-rules.test.ts` 會擋）。

| 項目 | 規則 | 例 |
| --- | --- | --- |
| 價格 | 小數位依商品的跳動單位（tick）；1,000 以上的千分位**依設定「數字千分位」（預設開）** | `582.00`、`23,456`、`1,234.5` |
| 數量、金額 | 千分位依設定「數字千分位」（預設開） | `12,000`、`1,234,567` |
| 卡片上放不下的大數字 | 縮寫：台股「萬」「億」，美股 `K`／`M`／`B`；表格裡不縮寫 | `1.23億`、`4.5M` |
| 百分比 | 兩位小數 | `1.25%` |
| 負號 | ASCII 的 `-`（不用 `−`），等寬字型才對齊 | `-0.80` |
| 沒有資料 | `—`（不用 `-`、`--`、`0`）；資料還沒到時照 async-loading-states.md | `—` |

數字一律用 `vars.font.mono`＋`tabular-nums`，表格裡靠右（〈表格〉）。千分位會讓價格跨過 1,000 時欄寬變寬，欄寬要留到最寬的情況（設定開啟時）。

不加千分位（不受設定影響）：輸入框、圖表價格軸與畫線圖層的軸標籤、語音播報；這些地方用明確不分組的寫法（`fmtNum(v, { grouping: false })`、`formatToTick(…, { grouping: false })`）。

### 漲跌的寫法（Up / down）

- 漲跌、漲跌幅一律帶正負號：`+1.25`、`-0.80%`；平盤不帶號，顏色用 `flat`。顏色用 `up`／`down`（UI-KIT-1：不只靠顏色）。
- ▲▼ 只放在主報價大字旁（報價板），當成字元，不算 emoji；其他地方不用 ▲▼，也不和正負號並用（不寫 `▲ +1.25`）。
- 表格的排序箭頭用 lucide `ArrowUp`／`ArrowDown`，不用 ▲▼。

### 價格閃動（Price flash）

價格跳動時用 `upFlash`／`downFlash` 的背景閃一下（0.5 秒淡出，`theme.css.ts` 的 `flash-up`／`flash-down`）。使用者 2026-12-10 決定：

| 位置 | 閃法 | 可以設定 |
| --- | --- | --- |
| 報價表、T 字報價等表格類報價 | 只閃變動的最新價那一格 | 不能設定 |
| 自選清單 | 設定〈顯示〉的「自選清單閃動」：**整列閃（預設，和目前的 App 一樣）**／只閃價格格／不閃 | 可以 |
| 五檔、閃電價梯 | 不閃（避免游標底下的格子一直閃） | 不能設定 |

- 節流：同一列或同一格 0.5 秒內最多閃一次。
- 減少動態效果（`REDUCED_MOTION`）時不閃，只換字色。
- 閃動只在已經節流的表格裡做，不另開計時器（UX-PERF-1）。
- 「自選清單閃動」在設定〈外觀〉，存在 `sj-pro-watchlist-flash`（`row`／`price`／`none`）；自選清單已照 0.5 秒節流、減少動態效果時不閃。報價表、T 字報價還沒改（known-exceptions.md〈待做〉）。

### 買賣與用字（Buy / sell wording）

- 按鈕與確認視窗寫「買進」「賣出」，表格欄與標籤寫「買」「賣」；價格型別寫中文（限價、市價、範圍市價），委託條件保留 `ROD`／`IOC`／`FOK`。完整的表在 [terminology.md](terminology.md)。
- 買賣兩個按鈕並排時，**買在左、賣在右**。
- 實心買賣鈕用 `button({ tone: 'up' })`／`'down'`（`upSolid`／`downSolid`＋`*Foreground`）。

### 面板標題列（Panel title bar）

維持現況（使用者 2026-12-10 決定：保留左邊的強調色短條）：`panel.css.ts` 的 `panelTitle`（字級 0.68rem、600、字距 0.08em、大寫、上下 7px、左右 `space.md`）與 `panelTitleDeco`（3×12px 強調色短條）。
新面板一律用 `PanelChrome`＋`panelTitle`，不自己做標題列。自選清單是例外（#558）：標題列整條換成工具列（`PanelChrome` 的 `toolbar`），左邊是 13px 粗體的清單名稱＋檔數，不是大寫小標題（known-exceptions.md）。〈字重、行高、字距〉的字距與大小寫規則不套用在標題列。

### 連動群組的顏色（Link group colors）

面板連動群組 A／B／C 用圖表系列色：A `chart4` 紫、B `chart5` 橘、C `chart3` 青（`panel-chrome.css.ts` 的 `GROUP_COLORS`）。面板頂端的 2px 色條與群組按鈕用這三色；淡底用 `tint()`。不另加顏色。

### 表格（Tables）

- 用 `controls.css.ts` 的 `table`、`th`、`td`、`tr`、`numCell`；列高見〈列高〉。
- 表頭固定在上方（`position: sticky`）、`mutedForeground`、500。
- 數字欄靠右、`vars.font.mono`＋`tabular-nums`；文字欄靠左。
- 排序用 lucide `ArrowUp`／`ArrowDown`（`icon.sm`）。
- 不用斑馬紋；滑過 `muted`，選中 `aria-selected="true"`（`accentDim`）。

---

## 回饋與確認（Feedback and confirmation）

### 提示框（Tooltip）

`src/ui` 的 `Tooltip`：

- 外觀：反色小卡：`foreground` 底、`background` 字，字級 `[2]`，圓角 `sm`，內距 `space[2]` `space[3]`，`vars.z.popover`。
- 時間：滑過 400ms 後出現；在相鄰元件間移動時立即換（交易畫面滑鼠一直在動，不要到處跳）。
- 只有圖示的按鈕一律配 `Tooltip`，文字和 `aria-label` 相同。提示框裡只放一句文字，不放可以點的東西（要放的用 `HoverPopover`）。
- 原生 `title` 只用來顯示被截斷文字的全文。
- Esc：收起提示框，但這一下 Esc 不登記到 Esc 堆疊、不 `preventDefault`，仍算進雙擊 Esc 全部刪單、也照常解除閃電。提示框是滑鼠停著就出現的，不算使用者打開的一層（UX-KEY-1）。

### 危險動作的確認（Dangerous-action confirmation）

UX-TRADE-10 的兩段式，依範圍分兩種（使用者 2026-12-10 決定；確認對話框是 `src/ui` 的 `ConfirmDialog`，按鈕兩段式還沒做成共用元件）：

| 種類 | 什麼時候用 | 外觀與行為 |
| --- | --- | --- |
| 按鈕兩段式 | 面板內、看得到對象的（刪這一筆、清除這張清單） | 第一下：按鈕變 `danger` 實心，文字寫出會發生什麼（例：「確認刪除 3 筆」），旁邊出現「取消」；5 秒沒按第二下自動還原 |
| 確認對話框（shadcn AlertDialog） | 跨面板或不能復原的（全部刪單、全平並取消、重設版面） | 標題寫要做的事，內文寫會發生什麼；焦點在「取消」；點外面不關；確認鈕用 `danger` |

既有按一下就執行的按鈕（known-exceptions.md）維持原樣，要改先問維護者。不用 `window.confirm()`。

### 通知（Toast）

`notify()`（`src/components/event-toasts.tsx`）。使用者 2026-12-10 決定維持位置與時間，只換樣式：

- 位置：右上（頂欄下方），從右滑入；同時最多 5 則；一般 6 秒、錯誤 9 秒後消失。`vars.z.toast`。
- `notify()` 給了 `ttlMs` 的通知照它的時間收（0＝不會自己消失），右上角有關閉鈕（`iconButton`＋`Tooltip`「關閉通知」）；超過 5 則時先收會自己消失的。目前只有選擇權提醒用（停留時間由使用者在面板設定）。
- 樣式照色彩 v3：`panelRaised` 底＋1px 外框＋`shadow.popover`；只有圖示帶顏色（成功 `CircleCheck` 中性色、錯誤 `CircleX` `danger`、資訊 `Info` `info`、警示 `TriangleAlert` `warning`），不加左側色條、不加彩色外光。
- 標題不放 emoji：圖示由 `kind` 決定。

### 對話框（Dialog）

- 寬度三級：`sm` 24rem（確認對話框）、`md` 28rem（預設）、`lg` 40rem（設定、版面庫）。
- 標題字級 `[5]`、600；內距 `space[6]`；底部按鈕給 `actions`。

### 選單（Menu）

`src/ui` 的 `Menu`（＝shadcn DropdownMenu）與 `ContextMenu`（右鍵、`Shift+F10`、`ContextMenu` 鍵開啟，項目寫法同 `Menu`）：項目高 `rowHeight.base`（24px）、左右 `space[3]`、圖示 `icon.sm`、分隔線 `border`、右側快捷鍵字 `mutedForeground`、滑過 `muted`、圓角 `concentric()`、`vars.z.popover`。
一組動作給 `items`；開關項目（例：依類別分區）給 `checked`，畫成 `menuitemcheckbox`；一組互斥的選項（例：權限模式、模型）給 `value`、`onChange`、`radios`，選中的那一項打勾。不能選的選項照樣列出、設 `disabled`，原因寫在 `description`，不要藏起來。
選單裡不放輸入框；輸入時跳出的候選清單（例：輸入 `/` 的指令清單）焦點要留在輸入框，不是 `Menu`。

### 數字輸入（Number field）

數字輸入＋步進鈕做成共用元件（Base UI NumberField，還沒做）：按住連續增減、方向鍵一次一個 tick；不寫 `type="number"`。先只給新畫面用，下單面板最後換，換時不改 Enter、不合法值與自動帶價的行為（UX-TRADE-6）。

### 空狀態（Empty state）

放進 `AsyncStatus`：lucide 圖示（24px、`mutedForeground`）＋標題（字級 `[3]`、500）＋說明（字級 `[2]`、`mutedForeground`）＋選用的按鈕。資料還沒到時不顯示空狀態（UX-TRADE-6）。

---

## 響應式（Responsive）

### 斷點

`src/lib/breakpoints.ts`：

| 常數 | 值 | 意思 |
| --- | --- | --- |
| `TOUCH` | `(pointer: coarse)` | 觸控 |
| `REDUCED_MOTION` | `(prefers-reduced-motion: reduce)` | 作業系統設定了減少動態效果 |

media query 的字串建議從這裡取用。`breakpoints.ts` 加入時（2026-11-01），既有樣式檔的斷點都直接寫數字（例：`layout-library.css.ts` 的 `screen and (max-width: 1255px)`）。需要其他斷點時，照〈新增設計變數〉加進 `breakpoints.ts`。

### 觸控

`TOUCH` 時，可點的元件本身至少 44×44px：加大元件的 `minWidth`、`minHeight`。已寫好的：`segment`（`Segmented` 每格也是）、`Slider`（整條至少 44px 高）、`tab`、`iconButton`、`select`、`selectButton`、`input`、`radioItem`、`Select` 的選項、`Dialog` 底部的按鈕；`button` 只有高度。`checkbox` 與 `Switch` 本身不放大，可點範圍是外層的 `<label>`（整列）。其他的列在 known-exceptions.md。

- 不用 `::before`、`::after` 往外擴大可點範圍：擴出去的範圍會蓋到相鄰的元件，點邊緣時點到隔壁。例：自選清單工具列的圖示按鈕間距 4–5px，點「建立新清單」的右緣會點到「刪除清單」。
- 相鄰元件的可點範圍不重疊。
- 量：在最窄的寬度，對每個可點的元件，用 `document.elementFromPoint` 取左緣往內 1px、中央、右緣往內 1px 三個點，三次拿到的都是它自己。

### 寬度不夠時

工具列放不下時，整個控制項換到下一列（`flex-wrap`），不把按鈕或分段切換的文字擠成兩行。例：通知中心的工具列在 190px 寬時，「清除」換到篩選的下一列。

---

## 自動檢查（Automated checks）

`pnpm test` 會跑 `src/design-rules.test.ts` 與幾個固定現有行為的測試，違反時測試失敗。
文字比對的範圍是 `src` 下的 `.ts`、`.tsx`（測試檔除外；私有的 `modules/`，例：AI Agent，只有顏色的兩項檢查與 `@base-ui` 引用的檢查涵蓋，合成建置時才有），先去掉註解再比對（`src/lib/strip-comments.ts`）。
UX-TRADE-3、`type="number"`、拿掉焦點外框（`outline` 設成 none 或 0）、只有圖示的按鈕、往外擴的 `::before`／`::after`、emoji 與符號字元（`EMOJI_ALLOWED`）、`.tsx` 寫死 px 的字級（`PX_FONT_SIZE_ALLOWED`）、寫死 10 以上的 z-index（`RAW_Z_INDEX_ALLOWED`）、lucide 圖示寫死 `size` 數字或改 `strokeWidth`（`LUCIDE_ALLOWED`）、沒有用 `controls.css.ts` 的 `checkbox` 的核取方塊（`CHECKBOX_ALLOWED`）、自己標 `role="switch"` 的開關（`ROLE_SWITCH_ALLOWED`）、原生滑桿 `<input type="range">`（`RANGE_INPUT_ALLOWED`）（`type="number"` 之後都屬 UI-KIT-1）、沒有 `layoutDependency` 的 `motion` 動畫（UX-PERF-1）各有清單，記錄可以出現的檔案與次數：新的檔案出現、或清單裡的檔案次數變多，測試就失敗；次數變少不會失敗。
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
| UI-KIT-1 | 自動（部分）：`design-rules.test.ts` 檢查新的 `*.css.ts` 有沒有寫死顏色（hex，含 `'1px solid #444'` 這種寫在字串中間的；`rgb()`、`hsl()`）、字級（含 `font` 簡寫）、圓角、間距；所有 `*.css.ts`（含既有的與私有 `modules/`）不得有 `color-mix()`（`.ts`／`.tsx` 也查）或寫死的顏色（色碼、`rgb()`／`rgba()`／`hsl()`、`'white'`、`'black'`；`tint()` 的 `rgba(var(…))` 不算；申請引導的色票例外），`src/ui` 以外（含私有 `modules/`）有沒有引用 `@base-ui/`、`package.json` 的版本是不是 `1.9.0`、`src/ui` 以外有沒有引用 `@dnd-kit/`、版本是不是 core `6.3.1`、sortable `10.0.0`、`type="number"` 與拿掉焦點外框出現的檔案與次數、`corner-shape`（一處都不能有）、樣式檔裡往外擴的 `::before`／`::after`（負的位置，含數字與 `calc(-…)`；置中的 44px 寬高；寫在 `globalStyle` 的也算。〈觸控〉）、只放 `lucide-react` 圖示又沒有 `aria-label` 的 `<button>`（用 TypeScript 語法樹判斷；條件運算式兩邊都是圖示也算）、`src` 的 `.ts`／`.tsx` 裡的 emoji 與當圖示用的符號字元（`\p{Extended_Pictographic}` 與 ✓✕✗▲▼△▽↺；報價板 `quote-board.tsx` 的 ▲▼ 不算）、`.tsx` 的 `fontSize` 寫成 px 數字（`fontSize: 11`、`'12px'`、`fontSize={10}`）、10 以上的 `zIndex` 數字、lucide 圖示的 `size` 數字與不是 2 的 `strokeWidth`（語法樹判斷）、`src/ui` 以外的 `<input type="checkbox">` 的 `className` 有沒有引用 `controls.css.ts` 的 `checkbox`（沒有 `className` 或只用自己的樣式都算；語法樹判斷）、`src/ui` 以外自己標 `role="switch"` 的元素（要用 `src/ui` 的 `Switch`；語法樹判斷）、`src/ui` 以外 JSX 的 `<input type="range">`（要用 `src/ui` 的 `Slider`；語法樹判斷）的檔案與次數、框架的樣式檔（`src/ui` 與子目錄的 `*.css.ts`、`controls.css.ts`）裡有位移的動畫（`transition` 的屬性有 `transform`、位置、`width`／`height` 含 `max-`、`min-`、`all`，或任何 `animation`）在同一條宣告裡有沒有 `REDUCED_MOTION`、有沒有寫死 `cubic-bezier()`、`linear()`；`chart-colors-convention.test.ts`（圖表的台式與國際配色只互換漲跌色，含成交量）、`custom-theme.test.ts`（自訂配色）；人工：有沒有用表上的元件與樣式、自己標的 `role`、焦點鎖定、元件用的是哪一組顏色、鍵盤操作、焦點樣式、名稱與狀態有沒有寫在屬性上（〈角色、名稱與狀態〉）、不只靠顏色、陰影、滑過與停用的外觀、對話框的標題與 ✕、角落對齊（〈角落對齊〉）、文字對比（〈色彩〉）、觸控的尺寸與命中（〈觸控〉）、減少動態效果時有沒有真的關掉位移、縮放、改變大小（自動檢查只看框架樣式檔的同一條宣告裡有沒有 `REDUCED_MOTION`） |

表裡寫「人工」的部分，靠看 diff，畫面照下一節。

### 改面板時的人工驗收（Manual review）

自動檢查只比對文字，看不到觸控命中、無障礙樹裡的狀態與畫面。改面板時照這幾步做，PR 說明附截圖與結果：

1. 先重新啟動 Vite 開發伺服器再截圖：熱更新時，新的 `.tsx` 可能配到舊的樣式，畫面不準。
2. 截圖（使用者 2026-12-10 決定，每個改到的面板 4 張）：深色（字級 115%）、淺色（字級 115%）、最窄寬度（面板能縮到的最小寬度）、字級 150%（特大）。截圖前開隱私模式，不露帳號與金額。字級 100%、130% 由維護者 review 時抽查（`/design.html` 的 `scale` 參數）。
3. 字級 150% 時：文字不被切、控制項不重疊、表格不撐出面板。
4. 角落對齊：照〈角落對齊〉第 5 步量。
5. 觸控：照〈觸控〉量尺寸與三個點的命中。
6. 文字對比：照〈色彩〉算，選中的狀態也算。
7. 無障礙樹：操作前後，名稱與狀態（`pressed`、`busy`、`invalid`、`expanded`）跟著變（〈角色、名稱與狀態〉）。

---

## 擴充流程（Extending）

### 新增設計變數

加進 `src/theme.css.ts`：顏色加進 `Palette` 介面、`dark` 與 `light` 兩組值與 `makeTokens`；陰影加進 `Palette` 的 `shadow*`、兩組值與 `makeTokens` 的 `shadow`；字級、控制項高度、列高、圖示大小、圓角、層級、動態時間加進 `makeTokens` 的 `fontSize`、`controlHeight`、`rowHeight`、`iconSize`、`radius`、`z`、`duration`（px 用 `px()` 換算）；`space` 加進 `SPACE_PX`；斷點加進 `src/lib/breakpoints.ts`；動畫曲線加進 `theme.css.ts` 的 `ease`。
自訂配色的 `customTokens`（`src/lib/custom-theme.ts`）要產生同名的顏色；刻意沿用基底主題的，加進 `custom-theme.test.ts` 的排除清單。
加完更新本文件的表格，並重新啟動 Vite 開發伺服器（熱更新只重編 `theme.css.ts`，畫面會出現間距或顏色消失）。PR 說明列出新變數、值與理由。

### 新增 `src/ui` 元件或參數

`src/ui/types.ts` 加介面或參數與 `@example`，`src/ui/base.tsx` 用 Base UI 實作，`src/ui/index.tsx` 匯出，`src/ui/test-double.tsx` 加替身。
頁面測試需要 UI 元件時，用 `vi.mock('../ui', () => import('../ui/test-double'))`（路徑依測試檔位置調整）。
會開關的元件，Esc 用 `useEscClose(close, open)`，並在 `onOpenChange` 遇到 `details.reason === 'escape-key'` 時呼叫 `details.cancel()`，照 `base.tsx` 的 `Dialog`（理由見 ADR 0008）。
最後在〈現在必須用什麼〉、〈`src/ui` 元件的預設行為〉、〈角色、名稱與狀態〉各加一列；有動畫時在〈動態〉的表加一列；`src/ui/index.tsx` 檔頭的元件清單一起改。
