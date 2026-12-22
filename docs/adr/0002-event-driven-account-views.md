# ADR 0002 — 帳戶畫面以回報與行情更新，查詢只做初始化與人工校正

狀態：本次候選版；保護單追蹤 #102 另以 Shioaji 1.7.6 event_id／Trade cache 實作（見下方「#102 保護單」），原生驗收未完成。

## 原因與證據

#75 的舊版行為讓主視窗、小視窗與回報 handler 各自呼叫整份帳務查詢，容易形成尖峰。1.7.5 monitoring 的 backend 是上游呼叫觀測，incoming 是 HTTP 請求觀測；不可相加。一次 snapshot 批次含多商品也不等於多次 HTTP。

本機唯讀 monitoring 樣本確認存在持續的 update_status、positions、snapshots 與 scanner 呼叫。樣本未覆蓋完整要求期間，不能從彙總資料反推精確限流峰值，也未證明每日 bytes 額度接近耗盡。原始數字留在本機，不公開貼入 issue。

#57 的 App＋Python SDK 約 20 分鐘斷線與 token refresh 503 是相關症狀。目前沒有證據可把它判定為同一根因；App public/private 未找到固定 20 分鐘重登入，sidecar token 機制不在這兩個 repo 的實作中。

## 決策

- 主視窗持有共享 positions、trades、餘額及保證金快照。已簽署帳戶逐一初始化；小視窗與 Tray 以同 origin BroadcastChannel 鏡像，不各自啟動主頁或帳務輪詢。
- `/order/trades` 執行 `update_status` 是正常校正行為：首次查詢建立委託清單；委託分頁右側更新圖示才再查。持倉分頁只查持倉；帳務分頁更新餘額、保證金及帳務明細，不連帶查委託或持倉。各分頁保留自己的查詢時間、錯誤與待對帳狀態。操作有 loading/disabled、共用 single-flight、各分頁完成後短暫 cooldown。#401 review 修訂：同 scope 共用進行中的讀取；不同 scope 的請求合併至目前批次之後，不得被持倉 recovery 吞掉。僅涵蓋部分帳戶的 recovery 不算完整的持倉分頁更新。cooldown 分別判斷，不因一個分頁冷卻就略過其他分頁。
- 一般 order/deal 回報只作本機投影。#401 修訂：無法安全投影的成交，只標記該帳戶／商品／信用條件，合併一次 250ms debounce 的該帳戶持倉查詢；不查委託、餘額或保證金，不輪詢、不自動重試失敗。一般委託由帳戶＋委託身分匹配；成交以 exchange sequence 去重（1.7.6 起另以完整 event_id 去重，見 ADR 0003），支援部分成交及成交先於委託。
- position_unit 股票以 Share 為單位；Common/Fixing/BlockTrade 轉股，Odd/IntradayOdd 保留股數。Cash、MarginTrading、ShortSelling 分開投影。Cash 賣單使用與閃電合計相同的送單紀錄判斷當沖先賣：明確先賣另開空頭、後續現股買進優先回補；未知旗標不猜是否沖銷原庫存。融資賣／融券買只沖銷對應信用庫存。Netting、借券、組合成交、DayTrade 倉別、缺乘數、無法判斷的 hedged Auto 不猜測部位，走一次持倉對帳。
- 現價使用非試撮成交 tick；未實現 P&L 在券商基準上加上價差×數量×乘數×方向，報酬率由持倉現價/成本更新。這是估算，不推算權威現金、手續費、稅、保證金或已實現損益。期貨乘數不足不假定為 1。
- 查詢失敗保留相同帳戶既有資料。餘額/保證金標記其來源帳戶，切帳戶時不把另一帳戶的舊值當成新帳戶資料。
- 查詢期間事件、斷線或 journal overflow 不可被晚快照抹掉。委託快照重播已接收的有效事件。#401 修訂：持倉一律採用新快照；只有可交易母帳戶自身的成交會形成競爭，委託回報、另一帳戶、未知／不可交易帳戶及子帳戶成交不使它失效。快照無 watermark，不能安全判斷是否已含競爭成交，因此標記受影響部位並補查一次，不把競爭成交再加到快照上。補查再次競爭時保留待對帳，不形成查詢迴圈。基準邊界使用本機成交到達序號與查詢開始序號，不比較本機時鐘與交易所成交時間；交易所時間只用於基準之後 journal 的成交排序，每帳戶最多 1000 筆，超限走一次對帳。期貨同方向同秒不同價開倉不需猜順序；以同秒價格正反序重播，只有後續 FIFO 沖銷使剩餘成本不同才標示未知成交。獨立的 New/New、Cover/Cover 兩方向操作可交換；其他同秒相反方向仍保守標記。不可投影的成交不留在有效 journal 中阻擋後續正常成交，其待對帳原因仍保留。
- 等待委託／合約／先賣旗標的成交，不得因早到的快照就標記 seen 或刪除 pending。metadata 補齊後，若已有較新的基準或補齊發生在查詢期間，保留可見待對帳並在分類之後再查一次；若尚無跨越基準，重播即可解除對應原因。seen 識別最多 10000 筆，最近回報 1000 筆、pending 與部位問題各最多 500 筆；逐筆問題及其 reason cause 一併淘汰，溢位保留彙總告警，成功人工更新可解除彙總告警。
- 分帳戶、分商品及信用條件保留待對帳原因；既有列顯示「待對帳」並拒絕一鍵平倉，查無既有列的原因仍保存在共享狀態。此阻擋發生在送單之前，標示未送出，批次分別計算未成立與結果未知，不因純阻擋觸發未知結果對帳。現有 position API 型別沒有子帳戶 selector，非空 subaccount 回報不可套到母帳戶，也不觸發無效的母帳戶查詢，母帳戶快照不可宣稱解除子帳戶問題。未知／不可交易帳戶亦不觸發其他帳戶查詢；完整成功的人工持倉更新可清除開始前收到的這類問題。
- 上游目前沒有 position snapshot watermark。本機到達序號消除跨時鐘比較，但不能證明 broker accounting 已包含查詢前收到的成交，也不能判定查詢後才送達的回報是否已含於快照。後者若快照較本地投影出現同方向增加／反方向減少，先保留快照與待對帳、合併一次查詢；初次基準、淨變動互抵、僅成本變動或超出 bounded ledger 的延遲重送仍無法可靠識別，可能重複計入或漏計。本機增量是估算，不能當作無漏報或可交易保證。精確邊界需求追蹤 [Shioaji #232](https://github.com/Sinotrade/Shioaji/issues/232)；cache-only Trade HTTP API 不是本次前提（1.7.6 起的使用邊界見 [ADR 0003](0003-trade-report-identity-and-cache-health.md)）。
- 其他報表用依 scope 共用的 session query，首次與手動查詢；資料範圍變更另取快照，純顯示/篩選變更只在本機重算。
- 行情列表先快照再用 SSE Tick/BidAsk/Quote；一般行情訂閱按消費者保留/釋放，由主視窗統一對 sidecar 操作。合約 metadata lookup 不再永久訂閱。既有保護單所依賴的已啟動 Tick 保留至其移除，保護單執行不在本 ADR 更動範圍。
- 歷史圖表只有 fetchKbars 內有限的 transient retry，4xx 停止；外層不得無限重試錯誤或空歷史。顯示重建共用成功/失敗的 history promise，手動更新或交易時段/日期切換才取得新 revision。#398 修訂：因券商連線尚未接上（SessionNotEstablished／NotReady）而失敗的 K 線與走勢歷史，由本機 `/health` 確認恢復後，仍在畫面上的圖各重抓一次；同一份歷史共用一次查詢並錯開送出，重抓又失敗則等下一次斷線恢復，其他原因的失敗照舊手動更新。

## 保留與限制

Grid follow、使用者啟用的組合到價策略、native production 執行前/核准後的權威檢查、Agent 明確要求的 read-only 查核不改為 UI 快取。健康、info、monitor 診斷輪詢是本機觀測，不當成券商會計查詢刪除。

#102 保護單原先另案；其 4 秒 pending 查詢已由下節的回報驅動追蹤取代，但原生驗收完成前不可宣稱整個 App 所有帳務背景來源已歸零。多 origin、主視窗崩潰與 WebView 非正常結束無 ACK 的鏡像/訂閱清理仍需 native 驗收；不能把 browser fixture 當原生實測。

## #102 保護單（Shioaji 1.7.6 起）

- 括號單待成交不再每 4 秒查 S/F trades。進場成交來自 order/deal 回報：重複送達已由共用 report ledger（ADR 0003，stream.ts）以完整 `event_id` 剔除，保護單再以每筆計畫自己的 `<委託 id>:<exchange_seq>` 成交集合累積部分成交；帳戶、商品與買賣別須與登記時固定的帳戶一致，缺欄位不計入並標示。
- 只在登記、App 重新載入、串流恢復時各做一次 `/order/trades` `refresh:false`（server Trade cache，無上游呼叫）與 `trade_cache_health`；訂閱由 boot.ts 在所有模式對每個帳戶處理。1.7.7 起先讀 health，僅 `NotSubscribed` 或 health 無法讀取時依序訂閱（見 ADR 0003 的修訂）。cache-only 結果只有在 trading-state 具權威且連續的基準時才可信，否則標示未確認；快取查無委託絕不視為成交或取消。`refresh:true`（update_status）只在使用者按「對帳」時執行。
- 串流中斷、共用 ledger 偵測的序號跳號、無可追蹤 event_id、無連續基準、快取 Degraded/NotSubscribed、重新載入或查無委託，均標示「保護未確認完整」；只有串流連線中、使用者對帳後快取為 Healthy 才清除。跳號只代表可能漏回報。
- 觸價單只由持有 Web Lock 的主視窗執行；小視窗、閃電與 Tray 以具 ACK 與指令 id 去重的 BroadcastChannel 指令新增／移除，並顯示主視窗鏡像。OCO 同 tick 原子處理，已觸發群組持久化且不再重掛或重送。停損／停利固定建立時的環境（API base＋模擬／正式模式）、帳戶與可交易代碼；模式未確認時不建立也不執行，舊資料缺帳戶者暫停。期貨出場用 Cover；股票括號單僅限現股整張。試撮 tick 不觸發；觸價商品行情訂閱失敗會重試並明示。
- 出場依「環境／帳戶／商品／方向」保留數量。股票括號單出場以已確認現股持倉扣除保留量為上限，持倉未確認且另有未完成出場時拒送；期貨出場為 Cover，由券商檢核平倉量，不因可能落後的持倉快照縮量。送單結果未知保留數量、明示需使用者確認，永不自動重送；進場於出場觸發後的成交與未完成出場列為未保護量。
- 證據界線：synthetic／mock 與 1.7.6 模擬環境 browser 單次端到端；原生 App、正式環境、多視窗異常退出與實際保護單 QA 未完成。
