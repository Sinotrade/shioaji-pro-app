# NAMING.md — 命名規範

適用範圍：Shioaji Pro 的公開前端（本 repo）與私有桌面層。兩邊共用這一份，私有 repo 只放連結。
新增或改名欄位、值、錯誤代碼、指令、事件、儲存 key、檔名等名稱之前先讀完。

## 1. 一句話

**「欄位」用駝峰，「值」用底線。** 例：`marketPhase: "continuous_trading"`。

「值」指 Pro 自訂的選項、種類、狀態、原因和錯誤代碼。事件、設定 key、檔名等其他名稱看第 2 節的表；
外部與已上線的看第 3 節。

## 2. 規則表（適用新名稱）

| 種類 | 寫法 | 對 | 錯 |
|---|---|---|---|
| 前後端傳遞的欄位 | 駝峰 | `profileId` | `profile_id`、`profileID` |
| 選項、種類、狀態、原因的值 | 底線 | `port_in_use` | `port-in-use`、`portInUse` |
| 錯誤代碼 | 底線 | `invalid_arguments` | `INVALID_ARGUMENTS` |
| Tauri 指令 | 底線，功能名開頭 | `agent_approval_respond` | `agentApprovalRespond` |
| Tauri 事件 | `功能:事件`，各段用連字號 | `agent-approval:pending` | `agent_approval:pending` |
| 資料庫的表、欄位、內部 key | 底線，表名單數 | `watchlist_item` | `watchlistItems` |
| 使用者設定 key | `功能.駝峰` | `panel.autoOpen` | `panel.auto_open` |
| 瀏覽器儲存 key | `sj-pro-` 加連字號 | `sj-pro-theme` | `sjpro.theme` |
| 視窗 label、TS／一般檔名 | 連字號 | `agent-approval`、`use-tab-rename.ts` | `UseTabRename.ts` |
| Rust 檔名 | 底線 | `apply_window.rs` | `apply-window.rs` |
| 能力名稱 | `領域.動作` | `trade.execute` | `trade_execute` |
| 稽核動作 | 底線 | `settings_update` | `settings-update` |
| 程式識別字 | 照語言慣例：TS 變數、函式、prop 駝峰；Rust 變數、函式底線；兩者型別都是大寫開頭 | `onSubmit`、`load_profile`、`ApprovalRequest` | `on_submit`（TS prop） |
| CLI flag／環境變數／HTTP header | `--連字號`／`大寫底線`／`X-連字號` | `--no-open`、`SJ_HOME_PATH`、`X-Shioaji-Instance` | `--no_open` |

補充：

- 同一個東西用同一個詞，只照各層規則換寫法：`profileId`（傳遞）／`profile_id`（Rust）。ID 以 `Id` 或 `_id` 結尾。
- 時間與數量看不出單位時寫進名字：`ttlMs`、`barSeconds`。
- `kind` 是種類、`type` 是種類底下的子類、`state` 是生命週期、`reason` 是原因、`code` 是錯誤代碼。

## 3. 例外

1. **外部的名稱原樣保留**：Shioaji SDK／HTTP 的 `order_type`、Codex 的 `read-only`、Claude 的 `acceptEdits` 都不改。
   進入 Pro 自己的資料時，在各家的轉接程式轉成上表寫法。不做整包自動轉換。
2. **已上線的不為了統一去改**：改了可能讀不到舊資料或漏掉事件。確定要改時另外提出，附資料轉換方式。
3. **Agent Station 的代稱照用途分**：設定 key 與面板 `agentstation`；功能開關、Rust 模組、公開前端 `ClosedModules`
   的入口 `agent_station`；一般檔案路徑與事件 `agent-station`；TS 其他識別字 `agentStation`；畫面文字 `Agent Station`。

已上線、保留原樣的主要幾組：

- 條件單的值多數是駝峰（`notSent`、`needsConfirm`），前端另有 `not-sent`；事件是 `execution://…`。
- 回測的錯誤代碼是大寫底線（`DATA_NO_BARS`），部分值是連字號（`out-of-session`）。
- 部分瀏覽器儲存 key 開頭不同（`sjpro.*`、`shioaji.*`、`sj-agent-*` 等）。
- Agent App 工具的參數（`panel_id`、`idempotency_key`）。

在這些舊契約裡**新增**值時，跟著該契約原本的寫法，不在同一組裡混用。
