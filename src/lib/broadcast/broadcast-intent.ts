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
//     2. 標記在「確認、風控都過了、真正送出前」才登記（voiceIntentSend），
//        確定「這筆單沒送出」時只撤回自己那一筆
//     3. SAFETY_MS 只防「送出後永遠沒有回報」的殘留（連線斷、App 被關），不是語意時效
//   標記以「帳戶＋商品」為 key：同商品在兩個帳戶各有一筆單時，語意不能互相搶走。

interface PendingIntent {
    id: number;
    label: string;
    at: number;
}

/** 標記所屬的帳戶（回報帶的 broker_id／account_id） */
export interface IntentAccount {
    broker_id: string;
    account_id: string;
}

export interface VoiceIntent {
    code: string;
    label: string;
    account?: IntentAccount | null;
}

/**
 * 安全上限（10 分鐘）：**不是**語意時效。
 *
 * 反手是市價單，正常回報在 20–40ms 內到（三份 trace 一致）；10 分鐘僅用來
 * 避免「送出後完全沒有回報」時標記永久留在記憶體、日後誤標無關的單。
 */
export const INTENT_SAFETY_MS = 10 * 60_000;

/**
 * 同時最多記住幾組（帳戶＋商品）（超過丟最舊的）。
 *
 * 注意：這**不是**語音佇列的長度、也與播報延遲無關。每筆單的第一次回報
 * 就會取用掉，正常情況同時存在的只有 0～1 組。這裡只是防「送出後完全沒有回報」的殘留。
 */
const MAX_PENDING = 20;

/**
 * 每組（帳戶＋商品）可以累積幾筆待取用的標記（FIFO）。
 *
 * 為什麼不是「一商品一筆」：股票平倉在股數不是 1000 整數倍時會拆成
 * 「整張市價＋零股限價」兩筆委託（trade.ts 的 placeStockExitByShares），
 * 兩腳各自標記。只留一筆的話第二腳會覆蓋第一腳 → 只有一腳有語意（審查發現）。
 */
const MAX_PER_CODE = 4;

const pending = new Map<string, PendingIntent[]>();
let nextId = 1;

/** 帳戶＋商品的 key。沒有帳戶時只配得到同樣沒有帳戶的回報 */
function intentKey(code: string, account?: IntentAccount | null): string {
    const acct =
        account?.broker_id && account.account_id
            ? `${account.broker_id}:${account.account_id}`
            : '-';
    return `${acct}|${code}`;
}

/**
 * 登記一筆語意標記。一般呼叫端請用 `voiceIntentSend`（會在送出前一刻才登記）。
 *
 * 回傳「撤回這一筆」的函式：只撤回自己這一筆，不會動到同商品其他還在等回報的標記。
 */
export function tagNextReport(intent: VoiceIntent): () => void {
    if (!intent.code || !intent.label) return () => undefined;
    const now = Date.now();
    for (const [k, queue] of pending) {
        if (queue.every((p) => now - p.at > INTENT_SAFETY_MS)) pending.delete(k);
    }
    const key = intentKey(intent.code, intent.account);
    const queue = pending.get(key) ?? [];
    const id = nextId++;
    queue.push({ id, label: intent.label, at: now });
    while (queue.length > MAX_PER_CODE) queue.shift();
    pending.set(key, queue);
    while (pending.size > MAX_PENDING) {
        const oldest = pending.keys().next().value;
        if (oldest === undefined) break;
        pending.delete(oldest);
    }
    return () => {
        const q = pending.get(key);
        if (!q) return;
        const i = q.findIndex((p) => p.id === id);
        if (i >= 0) q.splice(i, 1);
        if (q.length === 0) pending.delete(key);
    };
}

/**
 * 回報進來時取用（一次性，先進先出）。**不因時間而失效** —— 交易語意不能輸給時鐘。
 *
 * `aliases` 讓「面板用 MXFR1、回報用 MXFL6」這種情況也配得到（呼叫端傳 getAliasFor 的結果）。
 * `account` 是回報帶的帳戶：只取用同一帳戶的標記。
 */
export function takeIntent(
    code: string,
    aliases: readonly string[] = [],
    account?: IntentAccount | null,
): string | undefined {
    const now = Date.now();
    for (const c of [code, ...aliases]) {
        const key = intentKey(c, account);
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
 * 把語意標記接到下單函式既有的 `beforeSend`（placeQuickOrder 在確認視窗與風控之後、
 * 真正送出前呼叫）。
 *
 * 為什麼不在呼叫下單函式之前就標：確認視窗可能開很久，期間同帳戶同商品的另一筆單
 * （例如閃電下單）的回報會把標記拿走 → 那筆被念成「反手」，真正的反手反而沒有語意；
 * 確認視窗按取消時也不該留下標記。
 *
 * - `beforeSend`：先跑呼叫端原本的檢查（丟例外＝不送，也不標），通過才標記
 * - `settle(e)`：下單失敗時呼叫；只有「確定沒送出」（mutationNotStarted）才撤回，
 *   結果未知時回報可能晚點才到，那時更需要語意
 */
export function voiceIntentSend(
    intent: VoiceIntent | null | undefined,
    beforeSend?: () => void,
): { beforeSend: () => void; settle: (e: unknown) => void } {
    let release: (() => void) | null = null;
    return {
        beforeSend: () => {
            beforeSend?.();
            // 同一筆單再走到送出前：換掉自己先前那筆，不會多標
            release?.();
            release = intent?.label ? tagNextReport(intent) : null;
        },
        settle: (e: unknown) => {
            const notSent =
                (e as { mutationNotStarted?: boolean } | null)?.mutationNotStarted === true;
            if (notSent) release?.();
            release = null;
        },
    };
}

/** 測試用：清空登記簿 */
export function clearIntents(): void {
    pending.clear();
}
