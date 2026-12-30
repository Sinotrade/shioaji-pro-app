# 手動確認與 Agent 核可

本次 1.7.5 candidate 更新 #51：維護者明確選擇正式環境也提供 Auto。
前提是使用者授權，不從既有模擬或持久設定恢復正式交易權限。

## 人工交易

`RiskSettings.confirmManualOrders` 保持獨立。手動票券、點價、平倉使用
既有可視化確認；系統停損／停利與 bracket 不增加互動視窗。
人工 HTTP body 仍由 native proxy 簽送，不授予 Agent capability。

## Agent 語意交易

- 模擬 confirm／auto 保留既有流程與風控。
- 正式 native runtime 必須驗證 App-owned sidecar generation、enabled
  Harness 與 `bootstrap=one_shot_ipc`，不可降級為 environment secret。
- 正式 `place_order`／`cancel_order` 綁定原生保存的工具呼叫、runtime、
  operation 與參數。合約由 native 查詢，連續月轉實際 target；帳戶由
  sidecar 重新確認。一次 call ID 僅消耗一次，保留原 body bytes 簽送。
- confirm 每筆開獨立 `agent-approval` 視窗，內容由 Rust retained state
  提供；主 WebView 不能呼叫 pending/respond。核可來源由 window label
  與 native-created marker 驗證。
- Auto 首筆顯示原生授權視窗，明確說明會送出該筆與允許後續同一 runtime、
  generation、帳戶的風控通過交易。帳戶、環境、runtime、renderer lifecycle
  改變即失效。風控是可信 App 的 TypeScript policy，並非 native 完整風控引擎。
- 送出前再確認 call、runtime、generation、帳戶／委託與撤權 epoch。
  拒絕、關窗、重新載入與到期在送出前回 `mutationNotStarted`。
- 送出後中斷或無法保存結果屬於 unknown outcome，走既有 durable
  idempotency／reconciliation；不自動重送。

## 視窗

第一級呈現環境、操作、商品、方向、價格、數量、遮罩帳戶、runtime
與剩餘時間。Auto 額外顯示此次授權範圍。exact payload 留在技術詳情。
倒數使用 Rust 回傳的剩餘 TTL；到期停用核准，最終有效性仍由 native 判斷。

`approval.html` 是獨立 Vite entry，不載入主 App bundle。重新載入核可
頁會拒絕待處理請求；不存在沿用舊頁面授權的路徑。

核可頁在 `vite.config.ts` 的 `approval` environment 單獨打包成一顆 JS，
不和主 App 共用 chunk（#515：共用的 vendor／agent chunk 互相循環
import，正式版核可頁初始化失敗而全白）；`scripts/approval-bundle-isolation.test.ts`
檢查這件事。`public/approval-boot-guard.js` 先於頁面執行：頁面載入失敗、
渲染崩潰或 8 秒內沒掛載時，顯示原因並立即拒絕待核可請求（只拒絕、不核准），
3 秒後重新載入頁面讓下一筆恢復，連續失敗最多重載 3 次。目前 Rust 端把這種
拒絕記成使用者拒絕；要讓 Agent 分辨「核可頁故障」需另加 native 結果類型。

### Agent Station 的單（尚未開放）

- 來源是 Agent Station 的單排隊核可，一次顯示一筆；頁面多顯示發起的對話，以及「後面還有 N 筆」
  （最後一筆顯示「最後一筆」，只有一筆時不顯示）。最多排 200 筆，滿了直接拒絕。
  舊 AI Agent 面板不進佇列，內容、15 秒與行為都不變。
- 頁面畫出內容後以 `agent_approval_shown({stageToken})` 回報，倒數從這時開始；回覆用
  `agent_approval_respond({stageToken, decision})`，`stageToken` 每筆不同、只能用一次。
- 核准的內容要能完整顯示：缺漏、不認得的值或欄位、組合單、預收與美股都停用核准並說明原因
  （`src/approval/station-order.ts`），拒絕照常可按。
- 省略的選填欄位寫明會用的值（「未指定（自動）」「未指定（整股）」「未指定（現股）」），不代填進送出的內容。
  價格顯示完整數值，不四捨五入。單裡的帳戶要和核可的帳戶相同。
- 只支援上市、上櫃與期交所商品；刪單降低風險，興櫃與沒帶倉別的期貨也能核准刪單。
- 換一筆後焦點移到卡片標題，不放在核准鈕。
- 核准鈕和舊面板一樣，畫出後 700 ms 內停用；另外要等 Rust 收到顯示回報滿 600 ms。換一筆就重新掛載按鈕，
  連點與按住 Enter 不會核准到下一筆。
- 關閉視窗＝顯示中與排隊中的全部拒絕；重新載入只作廢顯示中的那一筆。
- 每筆的核可時間在設定 → Agent〈下單核可時間〉選（15／30／45／60 秒，預設 15），Agent Station 開放前不顯示。

原生 CLI grant/exchange 仍拒絕正式環境。本版不提供 raw shell/CLI 的
正式 Auto，也不讓 provider 取得 broker signing secret 或可重用 token。
