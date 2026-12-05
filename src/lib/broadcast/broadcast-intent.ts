// src/lib/broadcast/broadcast-intent.ts — 下單端的「語意意圖」登記簿（純資料，無副作用）。
//
// 為什麼需要它：
//   有些播報語意**只有下單的地方知道**，回報本身看不出來。
//     - 反手（bottom-dock）：ocType 用 'Auto'，與一般新倉在回報裡完全一樣
//     - 股票平倉：StockOrder 沒有 oc_type 欄位（order-report.ts:201）
//   沒有這一層，語音只會念「買進 MXFL6 2 口」，聽不出是反手還是平倉。
//
// 為什麼獨立成一個檔案、而不是放在 broadcast-hub：
//   broadcast-hub 在 module load 時就會 ensureBroadcastSources()（接上語音來源）。
//   若下單面板直接 import hub，等於一開 App 就啟動播報管線 —— 那是行為改變。
//   這裡只有一個 Map 與幾個函式，import 完全沒有副作用。
//
// 生命週期（重要）：**由「送單結果」決定，不由時鐘決定。**
//   反手／平倉都是真實的下單動作，屬於最高優先播報；回報慢到（例如券商延遲 12 秒）
//   也必須念出「反手」，不能用時間把它判斷成「過期、不標了」。
//   所以：
//     1. 取用時**不看時間**（只有下面那個很寬的安全上限）
//     2. 確定「這筆單沒送出」時由呼叫端主動 dropIntent() 清掉，避免標記套到下一筆單
//     3. SAFETY_MS 只防「送出後永遠沒有回報」的殘留（連線斷、App 被關），不是語意時效

interface PendingIntent {
    label: string;
    at: number;
}

/**
 * 安全上限（10 分鐘）：**不是**語意時效。
 *
 * 反手是市價單，正常回報在 20–40ms 內到（三份 trace 一致）；10 分鐘僅用來
 * 避免「送出後完全沒有回報」時標記永久留在記憶體、日後誤標無關的單。
 */
export const INTENT_SAFETY_MS = 10 * 60_000;

/**
 * 同時最多記住幾個商品（超過丟最舊的）。
 *
 * 注意：這**不是**語音佇列的長度、也與播報延遲無關。pending 以商品代碼為 key，
 * 而且每筆單的第一次回報就會取用掉，正常情況同時存在的商品數是 0～1。
 * 這裡只是防「送出後完全沒有回報」的殘留。
 */
const MAX_PENDING = 20;

/**
 * 每個商品可以累積幾筆待取用的標記（FIFO）。
 *
 * 為什麼不是「一商品一筆」：股票平倉在股數不是 1000 整數倍時會拆成
 * 「整張市價＋零股限價」兩筆委託（trade.ts 的 placeStockExitByShares），
 * 兩腳各自標記。只留一筆的話第二腳會覆蓋第一腳 → 只有一腳有語意（審查發現）。
 */
const MAX_PER_CODE = 4;

const pending = new Map<string, PendingIntent[]>();

/** 送出委託**之前**呼叫：告訴播報層「接下來這個商品的那一筆單是反手／平倉」 */
export function tagNextReport(intent: { code: string; label: string }): void {
    if (!intent.code || !intent.label) return;
    const now = Date.now();
    for (const [k, queue] of pending) {
        if (queue.every((p) => now - p.at > INTENT_SAFETY_MS)) pending.delete(k);
    }
    const queue = pending.get(intent.code) ?? [];
    queue.push({ label: intent.label, at: now });
    while (queue.length > MAX_PER_CODE) queue.shift();
    pending.set(intent.code, queue);
    while (pending.size > MAX_PENDING) {
        const oldest = pending.keys().next().value;
        if (oldest === undefined) break;
        pending.delete(oldest);
    }
}

/**
 * 回報進來時取用（一次性，先進先出）。**不因時間而失效** —— 交易語意不能輸給時鐘。
 *
 * `aliases` 讓「面板用 MXFR1、回報用 MXFL6」這種情況也配得到（呼叫端傳 getAliasFor 的結果）。
 */
export function takeIntent(code: string, aliases: readonly string[] = []): string | undefined {
    const now = Date.now();
    for (const key of [code, ...aliases]) {
        const queue = pending.get(key);
        if (!queue || queue.length === 0) continue;
        const hit = queue.shift();
        if (queue.length === 0) pending.delete(key);
        if (!hit) continue;
        // 安全上限只處理「永遠沒有回報」的殘留；正常延遲（含數秒、數十秒）一律保留語意
        return now - hit.at > INTENT_SAFETY_MS ? undefined : hit.label;
    }
    return undefined;
}

/**
 * 明確放棄標記：呼叫端**確定這筆單沒有送出**時使用
 * （例如下單前的風控阻擋、`mutationNotStarted === true`）。
 *
 * 丢掉的是**最近一次**標記 —— 呼叫端都是在失敗的那一筆送出之前才標記的。
 *
 * 為什麼要由呼叫端決定、而不是時間到就作廢：送單「結果未知」時回報可能晚點才到，
 * 那時候更需要「反手」這個語意。只有確定沒送出才該清。
 */
export function dropIntent(intent: { code: string }): void {
    if (!intent.code) return;
    const queue = pending.get(intent.code);
    if (!queue || queue.length === 0) return;
    queue.pop();
    if (queue.length === 0) pending.delete(intent.code);
}

/** 測試用：清空登記簿 */
export function clearIntents(): void {
    pending.clear();
}
