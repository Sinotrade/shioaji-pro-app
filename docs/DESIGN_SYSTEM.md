# DESIGN_SYSTEM.md — Shioaji Pro 設計系統

Shioaji Pro 的 UI 規範：token、共用元件與遷移方式。做任何 UI 工作（新增面板、改樣式、
加控制項）前先讀完本文件。

- 風格參考 [shadcn/ui](https://ui.shadcn.com/)：乾淨、簡潔、低飽和、細邊框、克制用色、
  清楚的 focus ring。
- 技術：樣式用 **vanilla-extract**（`*.css.ts`，variant 用 `@vanilla-extract/recipes`），
  互動行為用 **Radix Primitives**（無樣式、處理鍵盤與無障礙）。不用 Tailwind。
- 共用元件放 `src/components/ui/`，像 shadcn 一樣原始碼歸專案所有，直接改，不包外部 UI 套件。
- 密度是交易終端：字小、控制項矮、間距緊，**不照 shadcn 預設尺寸**。

## 1. 設計原則

| 原則 | 具體規則 |
| --- | --- |
| 中性底 | 面板、背景、邊框都是灰階（`background`／`panel`／`panelRaised`／`inset`／`border`）。顏色只留給「意義」。 |
| 單一強調色 | 互動與選取一律用 `accent`（藍）。不另外發明第二個品牌色；`amber` 只用在警告提示。 |
| 1px border 分層 | 層次靠 1px `border` 與底色深淺（`panel` → `panelRaised`），不靠陰影。 |
| 少用陰影 | 只有浮在內容之上的東西有陰影：下拉／popover／tooltip 用 `shadow.md`，對話框用 `shadow.lg`，按鈕、thumb 最多 `shadow.sm`。面板本身沒有陰影。 |
| 狀態色有語意 | `up`／`down` 只給價格與買賣方向；錯誤、斷線、破壞性動作用 `danger`；成功用 `success`。見 §3。 |
| 交易密度 | 控制項高度 `controlHeight.sm`（20px）為預設、`md`（24px）給對話框主要輸入；字級用 `fontSize` 五階。 |
| icon | 一律 `lucide-react`，不用 emoji。尺寸跟字級：清單 12、工具列 14。 |

### 互動狀態（所有控制項一致）

| 狀態 | 規則 |
| --- | --- |
| 預設 | 文字 `foreground` 或 `mutedForeground`；框線 `border`；底色透明或 `inset`（輸入框）。 |
| hover | 底色換 `muted`，或文字從 `mutedForeground` 變 `foreground`。框線可換 `borderBright`。不換色相。 |
| active／選取 | `accentDim` 底＋`accent` 框線或文字（「目前選中的那一個」）。按下時可 `transform: scale(0.98)`。 |
| focus | **只在鍵盤焦點**（`:focus-visible`）顯示：`box-shadow: 0 0 0 3px ${vars.color.ring}`（輸入框可再把 border 換 `accent`）。不要用 `outline: none` 後什麼都不給。 |
| disabled | `opacity: 0.5`＋`cursor: not-allowed`；不改顏色、不再回應 hover。 |
| 動畫 | hover／focus／按下用 `motion.fast`，展開與淡入用 `motion.normal`，曲線 `motion.easing`。價格閃爍沿用 `flash-up`／`flash-down` keyframes。 |

## 2. Token 一覽

全部定義在 `src/theme.css.ts`，以 `vars` 取用：

```ts
import { vars } from '../theme.css';            // ui/ 內是 '../../theme.css'
style({ color: vars.color.mutedForeground, fontSize: vars.fontSize.sm });
```

主題有四組：`dark-tw`、`dark-intl`、`light-tw`、`light-intl`（深／淺 × 漲跌色慣例），
另有使用者「自訂」主題（`src/lib/custom-theme.ts` 以六色推算全部 `color` token，
蓋在深／淺基底上）。新增 **color** token 時，`customTokens()` 也要補上對應推算，
`custom-theme.test.ts` 會檢查兩邊鍵名一致。

### 2.1 color

| token | 用途 | shadcn 對照 |
| --- | --- | --- |
| `background` | App 最底層背景 | `background` |
| `panel` | 面板、卡片底色 | `card` |
| `panelRaised` | 面板上再浮起的一層：下拉、popover、選單、表頭 | `popover` |
| `inset` | 凹進去的區塊：輸入框、程式碼區、軌道 | `input`（shadcn 的 input 是框線色，我們是底色） |
| `foreground` | 主要文字 | `foreground` |
| `muted` | hover 底色、次要區塊底色 | `muted`／shadcn 的 `accent` |
| `mutedForeground` | 次要文字、標籤、未選中的 icon | `muted-foreground` |
| `border` | 一般 1px 框線、分隔線 | `border` |
| `borderBright` | 較明顯的框線：hover 中的框、輸入框 | `input`（框線） |
| `accent` | 強調色：主要按鈕、選取、連結、滑桿填滿段 | **`primary`** |
| `accentDim` | 強調色淡底：選取中的列、active 的 chip | `primary/10` |
| `ring` | 鍵盤焦點外框（強調色半透明） | `ring` |
| `up`／`upDim`／`upFlash` | 上漲（tw 紅、intl 綠）：價格、漲幅、買進方向 | 無 |
| `down`／`downDim`／`downFlash` | 下跌（tw 綠、intl 紅）：價格、跌幅、賣出方向 | 無 |
| `flat` | 平盤 | 無 |
| `wickUp`／`wickDown` | 日內區間軌的引線 | 無 |
| `success`／`successDim` | 成功、連線正常（固定綠，不隨漲跌慣例翻轉） | 無 |
| `danger`／`dangerDim` | 錯誤、斷線、破壞性動作的文字／框線／淡底（朱紅） | `destructive` |
| `dangerSolid` | 白字實心底（刪除按鈕、錯誤徽章） | `destructive`（實心） |
| `amber` | 警告提示文字 | 無 |
| `magenta` | 舊名，等於 `mutedForeground`，新程式不要用 | — |

> **注意名稱差異**：shadcn 的 `accent` 是「hover 時的淡底色」，對應我們的 `muted`；
> 我們的 `accent` 是強調色，對應 shadcn 的 `primary`。照 shadcn 範例移植時要換名稱，
> 不要把 shadcn 的 `bg-accent` 翻成 `vars.color.accent`。名稱維持現有，不改名。

### 2.2 尺寸與排版

| 群組 | token | 值 | 用途 |
| --- | --- | --- | --- |
| `space` | `xs` `sm` `md` `lg` `xl` | 0.25／0.5／1／1.5／2rem | 間距 |
| `radius` | `sm` `md` `lg` | 0.25／0.375／0.5rem | 控制項用 `sm`，卡片／popover 用 `md`，對話框用 `lg` |
| `fontSize` | `xs` | 0.6rem | 角標、徽章、圖例 |
| | `sm` | 0.66rem | 表格、清單、次要說明（全站最常用） |
| | `md` | 0.72rem | 控制項文字、一般內文 |
| | `lg` | 0.8rem | 面板標題、對話框內文 |
| | `xl` | 1rem | 對話框標題、強調數字 |
| `controlHeight` | `sm` | 20px | 預設：工具列、面板內的按鈕、輸入框、滑桿點擊區 |
| | `md` | 24px | 對話框、設定頁的主要輸入 |
| `font` | `display` `body` | Inter | 介面文字 |
| | `mono` | JetBrains Mono | 價格、數量、代碼、時間（搭配 `fontVariantNumeric: 'tabular-nums'`） |

字級五階是從現有程式最常見的值收斂來的（0.6／0.66／0.72／0.8／1rem）。既有的
0.56～0.84rem 十幾種寫法，遷移時就近對到這五階；真的需要第六階先在文件討論再加。

### 2.3 陰影、疊層、動態

| 群組 | token | 用途 |
| --- | --- | --- |
| `shadow` | `sm` | 浮起的按鈕、滑桿 thumb |
| | `md` | 下拉、popover、tooltip、toast |
| | `lg` | 對話框 |
| `zIndex` | `raised`（1） | 同一區塊內蓋在旁邊元素上 |
| | `sticky`（10） | sticky 表頭、浮動工具列 |
| | `dropdown`（1000） | 下拉、popover、右鍵選單 |
| | `overlay`（2000） | 對話框背後的遮罩 |
| | `modal`（2100） | 對話框 |
| | `toast`（2200） | 通知 |
| `motion` | `fast`（120ms） | hover、focus、按下 |
| | `normal`（200ms） | 展開、淡入 |
| | `easing` | 標準曲線 |

陰影深淺依主題不同（深色底需要更重的陰影），所以放在 theme 裡而不是寫死。
既有程式的 `zIndex` 寫死值（1～2200 散落）先不動，改到該元件時換成 token。

## 3. 色彩語意（必守）

- `up`／`down` **只用在價格與買賣方向**（漲跌、損益、買進／賣出按鈕與標籤）。
  台股慣例紅漲綠跌、國際慣例相反，由主題切換；元件裡不可寫死紅綠。
- 錯誤、斷線、破壞性動作一律 `danger`（朱紅），**不可**用 `up`／`down` 代替：台股配色下
  紅色是「漲」，錯誤和漲同色會誤導。白字實心底用 `dangerSolid`。
- 成功、正常連線用 `success`；它固定是綠，不隨漲跌慣例翻轉。
- 正式環境、下單等需要提醒的狀態用 `amber` 或 `danger`，不要另外找顏色。

## 4. 元件規則

1. **UI 控制項一律用 `src/components/ui/`**。需要的 primitive 還沒有，先在 `ui/` 新增
   （Radix 行為＋vanilla-extract 外觀＋測試），再在功能元件裡使用；不要在功能元件裡
   直接寫一個一次性的控制項。
2. **元件樣式禁止寫死色碼**（`#hex`、`rgb()`、`hsl()`），只能用 `vars.color.*`；
   需要半透明就用現有 `*Dim` token 或 `color-mix(in srgb, ${vars.color.x} 20%, transparent)`。
3. 字級、控制項高度、陰影、z-index、動畫時間優先用 token。
4. icon 一律 `lucide-react`，不用 emoji。
5. 呼叫端傳給 `ui/` 元件的 `className` **只管版面**（寬度、flex、margin），不覆寫顏色、
   高度、圓角等外觀；外觀要改就改 `ui/` 本身或加 variant。
6. 每個 `ui/` 元件要支援：鍵盤操作、`:focus-visible` ring、`disabled`、無可見標籤時的
   `aria-label`；四組主題（含自訂主題）都要好看。
7. 新增或改動 `ui/` 元件的 props，先對齊 Radix／shadcn 的命名（`value`、`onValueChange`、
   `disabled`、`size`、`variant`），PR 說明裡寫出介面。

### 4.1 已有元件

#### Slider（`src/components/ui/slider.tsx`）

Radix Slider 行為；細軌道（4px）、`accent` 填滿段、`panel` 底圓 thumb＋`accent` 邊框、
hover 與鍵盤焦點顯示 `ring`。

```tsx
import { Slider } from './ui/slider';

<Slider
    className={styles.slider}      // 只放寬度／flex
    min={0.5}
    max={4}
    step={0.5}
    value={width}
    onValueChange={setWidth}        // (value: number) => void，拖動／點軌道／按鍵每次改值都呼叫
    onValueCommit={save}            // 選用：放開或鍵盤調整結束時呼叫一次
    disabled={locked}
    aria-label='線寬'
    size='sm'                       // 'sm'（預設，20px 點擊區）| 'md'（24px）
/>
```

- 只收單一數值（不是 Radix 的陣列），與原生 range 的 `onChange` 同時機。
- 鍵盤：←→↑↓ 一個 step、PageUp／PageDown 與 Shift+方向鍵十個 step、Home／End 到兩端。
- 值超出 `min`–`max` 會夾回範圍；`max <= min`（例如回放還沒資料）自動停用、thumb 在最左。
- 寬度由呼叫端 `className` 決定。

取代所有原生 `<input type='range'>`；CI 會擋（見 §6）。

#### RefreshButton（`src/components/refresh-button.tsx`）

面板手動重新整理。早於 `ui/` 目錄，之後併入 Button 時搬到 `ui/`。

### 4.2 規劃中的 primitives

依序新增；每個都是 Radix（或原生元素）＋vanilla-extract recipe，附測試與四主題截圖。

| 元件 | 行為層 | variant／size | 取代的現況 |
| --- | --- | --- | --- |
| Button | 原生 `<button>`（`asChild` 用 `@radix-ui/react-slot`） | `default`（accent 實心）、`secondary`（muted）、`outline`、`ghost`、`destructive`（dangerSolid）；`sm`／`md`／`icon` | 各面板自寫的 `*Btn` 樣式、`scaleBtn`、`chip` |
| Input | 原生 `<input>` | `sm`／`md`；`mono`（數字） | `hexInput`、各處 `input` 樣式 |
| Select | `@radix-ui/react-select` | `sm`／`md` | 原生 `<select>`（Linux／Windows 下拉選單樣式不受控） |
| Switch | `@radix-ui/react-switch` | `sm` | 設定頁的 checkbox 開關 |
| Dialog | `@radix-ui/react-dialog` | — | 各對話框自寫的遮罩、Esc、焦點管理 |
| Popover | `@radix-ui/react-popover` | — | `chart-drawing-tools` 的 `Popover`、各種浮層 |
| Tooltip | `@radix-ui/react-tooltip` | — | `title` 屬性與自寫 tips |

### 4.3 遷移策略

- **改到哪換到哪**：不開大規模重寫 PR。動到某個面板時，順手把該面板用到、且 `ui/` 已有的
  控制項換成共用元件，把該檔案的寫死色碼換成 `vars`、字級對到五階。
- 新 primitive 的第一張 PR 同時把現有同類用法全部換掉（像 Slider 換掉 6 處 range），
  再把它加進 §6 的自動檢查，之後就不會退回去。
- 換完要刪掉不再使用的舊樣式（例如舊的 `--sj-fill` 漸層滑桿）。
- 寫死色碼目前約 200 處，只報告不擋；數字只能往下。等降到可以清零的程度，把檢查改成失敗。

## 5. 給 AI agent 的檢查清單

開始 UI 工作前讀完本文件，送 PR 前逐項確認：

- [ ] 需要的控制項在 `src/components/ui/` 有沒有？有就用；沒有先在 `ui/` 新增（含測試），不要在功能元件裡自寫。
- [ ] 沒有新增 `<input type='range'>`、原生 `<select>` 等已有或規劃中 primitive 的寫法。
- [ ] `*.css.ts` 沒有新增 `#hex`／`rgb()`／`hsl()`，顏色全用 `vars.color.*`。
- [ ] 漲跌色 `up`／`down` 只用在價格與買賣方向；錯誤用 `danger`。
- [ ] 字級、控制項高度、陰影、z-index、動畫時間用了 token。
- [ ] hover／active／focus-visible／disabled 照 §1 的規則；鍵盤可操作、有 `aria-label`。
- [ ] icon 用 `lucide-react`，沒有 emoji。
- [ ] 在 `dark-tw` 與 `light-tw`（必要時加 intl 與自訂主題）實際看過，截圖開隱私模式。
- [ ] `node scripts/check-design-system.mjs`、`npx tsc -b`、`npx vitest run` 都通過。
- [ ] 換掉舊寫法後，刪掉不再使用的舊樣式。

## 6. 自動檢查

`scripts/check-design-system.mjs`（CI 的 `Design system lint` 步驟，本機
`node scripts/check-design-system.mjs [--verbose]`）：

| 檢查 | 結果 |
| --- | --- |
| `src/components` 下（`ui/` 以外）出現 `type='range'`／`type="range"`／`type: 'range'` | **失敗** |
| `src/components/ui/` 的 `*.css.ts` 寫死色碼 | **失敗** |
| 其他 `src/components/**/*.css.ts` 寫死色碼 | 只報告數量（`--verbose` 列出每支檔案） |

註解與測試檔不算。新增 primitive 後把對應的舊寫法加進失敗清單。
