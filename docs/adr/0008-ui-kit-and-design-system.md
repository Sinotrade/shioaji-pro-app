# ADR 0008 — 介面元件改用 Base UI，並建立介面規範與自動檢查

日期：2026-11-01
狀態：本次候選版（PR feat/ui-design-spec）

規則寫在 [docs/design/](../design/README.md)；本文件只記錄決定、理由、實測與後果。
待做事項寫在 [known-exceptions.md](../design/known-exceptions.md)〈待做與遷移順序〉。

## 背景

- 前提：不影響下單、效率優先。
- 原專案沒有用任何 UI 元件套件：開關有 4 種寫法；有對話框的檔案 11 個、開關 5 個、選單 4 個、分頁 4 組。
- 「雙擊 Esc 全部刪單」（`src/hooks/use-hotkeys.ts`）用 `defaultPrevented` 判斷那一下 Esc 是否已被介面用掉，
  所以關視窗的那一下 Esc 要呼叫 `preventDefault`，才不會被算進刪單。
- 樣式各自寫死顏色、字級、圓角。2026-11 用文字比對數 main（`0a3f78e`；計數的程式沒有放進 repo）：寫死的色碼 160 處、沒用 `vars.fontSize` 的 `fontSize` 759 處
  （其中 263 處的值等於八級字級之一）、寫死的圓角 90 處、自訂的按鈕／分頁樣式 148 個、自己標的元件角色 45 處（20 個檔案）。
  共 81 個檔案（61 個樣式檔、20 個畫面檔）。

## 決策

1. **UI 元件套件用 Base UI**（`@base-ui/react`，版本鎖定 `1.9.0`），只在 `src/ui` 引用，頁面從 `src/ui` 取用。
2. **`src/ui` 的元件取消套件自己的 Esc 關閉，改由 `useEscClose` 處理。** Base UI 的 Esc 監聽在 document、不看
   `defaultPrevented`（`floating-ui-react/hooks/useDismiss.js`），和手寫的視窗疊在一起時，一下 Esc 會關兩層。
   `src/ui` 在 `onOpenChange` 呼叫 `details.cancel()`，取消後套件不關視窗（`dialog/store/DialogStore.js`）。
3. **既有元件按 Esc 的結果和改動前的 main 相同**：
   比的是有沒有關、關幾層、會不會算進雙擊 Esc 全部刪單、有沒有跳提示。寫法可以改（例如改成 `src/ui` 或
   `useEscClose`），但要在 main 與分支上各做一次 ux-guidelines.md〈Esc 對照驗收〉，結果相同才可以。
   加入規範時沒有改 ux-guidelines.md〈和一般做法不同的既有元件〉列的元件的 Esc。例：版面庫（`layout-library.tsx`）與面板標題列的
   連動方式選單（`panel-chrome.tsx`）自己監聽 Esc、不呼叫 `preventDefault`，焦點不在輸入框時，關閉時的那一下 Esc 會算成
   雙擊 Esc 全部刪單的第一下，和 main 相同。其他元件與各自的條件見該表。
   新寫的元件用 `src/ui` 或 `useEscClose`。規則：README〈介面規範〉的 UX-KEY-1。
4. **分頁**：和下單無關的分頁可以設 `activateOnFocus`（方向鍵直接換頁）；下單相關的分頁維持按 Enter 才換頁，
   方向鍵按錯不會切到別的委託條件。
5. **設計變數與自動檢查**：顏色、字級、間距、圓角、陰影集中在 `src/theme.css.ts`；`src/design-rules.test.ts`
   只檢查下單相關的寫法、Base UI 的引用與版本等判斷不會錯的規則。寫死的顏色、字級、圓角、間距只檢查新的樣式檔，不數既有檔案的次數。

## 比較與實測

### 實測一：在設定視窗實際操作（2026-10-29）

三套都接進設定視窗，用瀏覽器實際操作。

| 項目 | Base UI | Radix | React Aria |
| --- | --- | --- | --- |
| 外觀 | 和原本一樣 | 和原本一樣 | 和原本一樣（左側分頁間距略大） |
| 連按 Tab 30 次 | 留在視窗內（前景） | 留在視窗內 | 留在視窗內 |
| 關視窗的 Esc 是否被算進刪單 | 否 | 否 | 否 |
| 關閉後焦點 | 回到開啟它的按鈕 | 回到頁面本身（要自己補） | 回到開啟它的按鈕 |
| 滑過去出現、點一下固定 | 套件內建 | 自己補 39 行 | 自己補 39 行 |
| 浮出內容開著時點視窗外 | 兩層一起關 | 兩層一起關 | 先只關浮出內容 |
| 瀏覽器背景分頁時 | 有兩次焦點跑出、Esc 沒反應；前景正常（原因見〈後果〉最後一點） | 正常 | 正常 |

### 實測二：大小與速度（同一輪、同條件）

元件組合：開關、三選一分段、浮出內容、對話框、分頁、單選；React 本身不算。
速度：一次畫 300 組，正式版打包，9 輪取中位數，每套跑 3 次。設定視窗一頁約 10–20 列。

| 套件 | 版本 | 打包大小（gzip） | 額外相依套件 | 300 組畫出來 | 300 組全部切換 |
| --- | --- | --- | --- | --- | --- |
| **Base UI** | 1.9.0 | 53.8 KB | 8 | 60–68 ms | 41–42 ms |
| Radix | 1.8.1 | 33.9 KB | 73 | 59–72 ms | 41–47 ms |
| React Aria | 1.22.1 | 52.6 KB | 12 | 114–133 ms | 78–94 ms |
| Ark UI | 5.39.3 | 44.5 KB | 89 | 100–104 ms | 72–92 ms |
| Headless UI | 2.2.10 | 41.0 KB | 22 | 217–242 ms | 70–83 ms |
| Ariakit | 0.4.42（未到 1.0） | 43.9 KB | 10 | 423–477 ms | 165–177 ms |

自帶外觀的套件（MUI、Mantine、Ant Design、Chakra、Blueprint、Fluent、HeroUI）會帶來自己的外觀系統，
和本專案的設計變數衝突，沒有列入實測。

### 結論

作者從交易終端 UX、效能與設計系統、互動與無障礙三個角度比較，選 Base UI：速度和 Radix 同一級、相依套件最少、
需要的設定都有（`initialFocus`／`finalFocus` 指定焦點、`modal` 擋住點外面的點擊、`disablePointerDismissal` 點外面不關閉（只有 Dialog）、`openOnHover`）。

## 後果

- 多兩個相依套件：`@base-ui/react`（鎖定 `1.9.0`，另外帶入 8 個相依套件，其中 `@babel/runtime` 原本就有，lockfile 新增 7 個）與共用樣式用的 `@vanilla-extract/recipes`。
  升級 Base UI 要改 `package.json`，並重做〈比較與實測〉。
- Base UI 官方只支援「Baseline Widely Available」的瀏覽器（套件內 `docs/react/overview/about.md`），比打包目標 `safari13` 新。已知缺的 `WeakRef`（Safari 14.1 才有，打開對話框、下拉選單、浮出內容時用到）補在 `src/lib/polyfills.ts`；其他 API 沒有逐一查過，也沒有在 Safari 13–14 實機測過。
- 頁面不直接引用 Base UI，介面元件都經過 `src/ui`；`src/ui` 沒有的元件或參數，要先加進 `src/ui`。
- 2026-12-18 加入分頁群組分割（`TabGroupSplitLayout`，照 Orca 的 tab group 改寫）：分頁拖曳用 `@dnd-kit/core`（鎖定 `6.3.1`）與 `@dnd-kit/sortable`（鎖定 `10.0.0`），和 Orca 同版本；lockfile 新增 4 個套件（另外兩個是 `@dnd-kit/accessibility`、`@dnd-kit/utilities`；它們用的 `tslib` 原本就有）。和 Base UI 一樣只在 `src/ui` 引用，`src/design-rules.test.ts` 檢查引用位置與版本。dnd-kit 的 Esc 取消改由自訂的 sensor 處理並 `preventDefault`，不算進雙擊 Esc 全部刪單。
- `src/ui` 的元件與新寫的元件，關視窗的 Esc 由 `useEscClose` 處理（UX-KEY-1）。每把一個既有畫面換到 `src/ui`，都要在 main 與分支上各做一次
  ux-guidelines.md〈Esc 對照驗收〉（UX-KEY-1）。
- 既有畫面要分多個 PR 逐一改，期間新舊寫法並存；還沒改的列在 known-exceptions.md〈已知例外〉。
- 加入規範時只加規範、`src/ui`、共用樣式、新的設計變數與自動檢查，既有畫面不變；既有畫面之後逐一改。
- Base UI 在瀏覽器背景分頁時有兩次焦點跑出、Esc 沒反應（〈實測一：在設定視窗實際操作〉）。原因（2026-11-25 重現）：Base UI 開啟後把焦點移進視窗、Tab 到視窗邊緣時繞回、關閉後移除元素，
  都等瀏覽器下一次繪製（`requestAnimationFrame`）才做；分頁隱藏時瀏覽器不繪製，這幾件事要等分頁回到前景才做。
  用無頭 Edge 對 `Dialog` 送按鍵（開啟、Tab 30 次、Esc）：前景 40 輪都正常，隱藏的分頁 20 輪都失敗；隱藏時開啟的對話框，回到前景 0.6 秒內焦點就移進去，Esc 也能關。
  用實體鍵盤打字時，收到按鍵的視窗在前景，所以只有自動化工具把按鍵送進隱藏的頁面時會遇到。
  下單相關畫面仍維持現有寫法，不換到 `src/ui`；要換的那張 PR 在桌面版用實體鍵盤重測，並把結果寫進本文件。
