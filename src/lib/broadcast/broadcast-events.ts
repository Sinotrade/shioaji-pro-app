// src/lib/broadcast/broadcast-events.ts — 成交／委託與通知的語音文案（純函式）。
//
// 為什麼另外寫一套、不直接用 order-report.ts 的 describeOrderReport()：
// 那份是「畫面用」的文案（`@ 1900.00`、`改價 → 1900.00`），念出來不自然。
// 這裡是「念出來」的文案：沒有 @ 與箭頭、數字不帶千分位。
//
// 這個模組刻意不 import 任何有副作用的模組（trade / stream / api），
// 只吃「已經整理好的資料」→ 純函式、可單獨測試。

import type { Action } from '../types/order';
import { isFuturesReservation, orderFailureTitle, type OrderEventReport, type OrderMarket } from '../order-report';
import { hasOrderNo } from '../order-status-label';

/** 通知事件（與 lib/trade.ts 的 AppNotice 同形，這裡只宣告需要的欄位） */
export interface BroadcastNotice {
    kind: 'ok' | 'err' | 'warn' | 'info';
    title: string;
    body: string;
}

/** 語音用的數字：不帶千分位、小數最多兩位 */
function speakNumber(n: number): string {
    if (!Number.isFinite(n)) return '';
    return String(Math.round(n * 100) / 100);
}

function actionText(action?: Action): string {
    if (action === 'Buy') return '買進';
    if (action === 'Sell') return '賣出';
    return '';
}

function unitText(r: { market: OrderMarket; orderLot?: string }): string {
    if (r.market === 'futures') return '口';
    // 美股（OrderMarket 的 'us'）：一股就是一股，沒有「張」的概念
    if (r.market === 'us') return '股';
    return r.orderLot === 'Odd' || r.orderLot === 'IntradayOdd' ? '股' : '張';
}

/**
 * 語音不吃 emoji 與裝飾符號。
 *
 * 通知文案是給畫面用的（例如「⚡ 賣出已送出」「⏹ 平倉單已送出」），
 * 直接念出來會變成「閃電 賣出已送出」，或讓 TTS 在符號處停頓 —— 聽起來像雜訊。
 * 只處理「要念出去的字串」，畫面顯示不受影響。
 */
const SPEECH_SYMBOLS =
    /[\u2190-\u21FF\u2300-\u23FF\u2600-\u26FF\u2700-\u27BF\u2B00-\u2BFF\uFE0F\u200D]|[\u{1F000}-\u{1FAFF}]/gu;

/**
 * 通知裡的「（送出中 #0C805B）」是給畫面看的單號：念出來要兩秒，而且沒有人記得起來。
 * 實測 2026-12-05 01:25:10 «賣出已送出，MXFR1 1 @ 市價（送出中 #0C805B）» 念了 4.2 秒，
 * 其中一半是單號。同理「1 @ 市價」的 @ 也去掉。
 */
const CASE_ID_PARENS = /[（(][^）)]*#[0-9A-Za-z]{4,}[^）)]*[）)]/g;

export function stripSpeechSymbols(text: string): string {
    return text
        .replace(CASE_ID_PARENS, '')
        .replace(SPEECH_SYMBOLS, '')
        .replace(/ @ /g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
}

export interface OrderVoiceOptions {
    /** 平倉語意：委託回報通常自帶 ocType；成交回報要靠 ordno 回查後傳進來 */
    ocType?: string;
    /** 回報本身看不出來的語意（反手／股票平倉），由下單端用 tagNextReport 標記 */
    label?: string;
    /**
     * 商品要念的文字（預設 `ev.code`）。
     *
     * 為什麼需要：股票回報的 `name` 是空的（sidecar 的 StockOrder payload 沒帶
     * `contract.name`，實測 2026-12-07 10:02／10:15），所以播報只能念代號
     * 「2330」。合約快取裡卻有名字（實測 `cache=台積電`／`cache=長榮`），
     * 由 hub 解析好之後從這裡傳進來；期貨仍傳代號（快取常缺、名稱含年月太長）。
     */
    codeText?: string;
}

/**
 * 期貨「平倉（ocType=Cover）」要念出來。
 *
 * 為什麼：平倉與新倉的回報長得一模一樣（都是「買進 MXFL6 1 口 成交價 40900」），
 * 使用者按下平倉只聽到「買進」會誤以為又開了新倉（實測 2026-12-05 01:02:34）。
 * 委託回報本身帶 ocType（order-report.ts 的 OrderReport.ocType，Cover = 平倉），
 * **成交回報沒有這個欄位** → 呼叫端要用同一個 ordno 回查後從 options 傳進來。
 */
function coverLabel(ocType?: string): string {
    return ocType === 'Cover' ? '平倉' : '';
}

/**
 * 句子前面要加的語意（「平倉」「反手」）。
 * 下單端標記優先：反手用 ocType=Auto、股票沒有 oc_type，都只能靠標記。
 */
function intentTag(
    options: OrderVoiceOptions,
    ev: OrderEventReport,
): string {
    const label = options.label?.trim();
    if (label) return label;
    return coverLabel(options.ocType ?? ('ocType' in ev ? ev.ocType : undefined));
}

/**
 * 成交／委託事件的語音文案。
 *
 * - 成交：買進 2330 1000 張 1900（不念「成交價」三字，省音節）
 * - 委託：委託 買進 2330 1000 張 1900（市價單念「市價」）
 * - 撤單：取消買進 2330 1000 張
 * - 改價：改價買進 2330 1000 張 1900
 * - 失敗：委託失敗 2330 請檢查
 *
 * 回傳 null 代表這樁事件不值得念（例如沒有代號）。
 */
export function describeOrderVoice(
    ev: OrderEventReport,
    options: OrderVoiceOptions = {},
): string | null {
    const act = actionText(ev.action);
    const rawCode = ev.code;
    if (!rawCode) return null;
    // 商品文字：股票由 hub 解析成合約名稱（「長榮」），沒解析到就退回代號。
    const code = options.codeText?.trim() || rawCode;

    const cover = intentTag(options, ev);
    const unit = unitText(ev);
    const qty = speakNumber(ev.quantity);
    const price = speakNumber(ev.price);

    if (ev.kind === 'deal') {
        const parts = [`${cover}${act}`, code];
        if (qty) parts.push(`${qty} ${unit}`);
        // 價格直接接在數量後面，不念「成交價」三個字：
        // «賣出 MXFL6 1 口 40828» 與 «… 成交價 40828» 意思一樣，
        // 但少了三個音節（2.1 倍語速下約 0.5 秒／句）。
        // 價格拿不到（0）時就只到數量為止，不留孤零零的「成交價」。
        if (price) parts.push(price);
        return parts.join(' ');
    }

    // 委託類
    if (ev.failed || ev.opType === 'Reject') {
        return `${orderFailureTitle(ev)} ${code}${act ? ` ${act}` : ''}，請檢查`;
    }

    switch (ev.opType) {
        case 'Cancel': {
            const cut = ev.cancelQuantity > 0 ? ev.cancelQuantity : ev.quantity;
            return `取消${cover}${act} ${code} ${speakNumber(cut)} ${unit}`.trim();
        }
        case 'UpdatePrice': {
            const to = ev.modifiedPrice > 0 ? ev.modifiedPrice : ev.price;
            // 口數要用「當下有效量」：改量之後 order.quantity 仍是原始委託量
            // （實測 2026-12-10 回報 24E3B0：5 口 → 改量 3 口，改價回報 order.quantity=5、
            //  status.order_quantity=3、cancel_quantity=2），念 quantity 會說出已不存在的數量。
            //
            // 沒有 order_quantity 時**不念口數**，只念價格 —— 不退回 quantity。
            // 理由：退回 quantity 正是這個修正要消掉的錯誤數字；而 `cancelQuantity` 在
            // UpdatePrice 回報裡沒有意義（那是取消量），`dealQuantity` 也不在
            // OrderEventReport 裡，算不出可信的剩餘量。實測 21 筆 UpdatePrice／UpdateQty
            // （2026-12 實測）全部帶 work>0，這個後備沒有樣本可驗證，
            // 寧可少講一個數字，也不要講一個可能是舊值的數字。
            // 正式期貨的改價回報一律帶原委託口數，不扣成交與減量：和 quantity 相同時不念。
            const qtyPart =
                ev.orderQuantity > 0 && !(ev.market === 'futures' && ev.orderQuantity === ev.quantity) ? ` ${speakNumber(ev.orderQuantity)} ${unit}` : '';
            return `改價${cover}${act} ${code}${qtyPart} ${speakNumber(to)}`.trim();
        }
        case 'UpdateQty': {
            // 念「改完剩多少」，與改價句同一個數字（改價也是念有效口數）。
            // 實測：5 口 → 改量 3 口，回報帶
            // quantity=5、order_quantity=3、cancel_quantity=2。舊版念「減量 2 口」
            // （差額），同一筆單先後出現 5／2／3／3 四種數字，聽的人要自己換算。
            // Shioaji 的改量只能減少（API 沒有增量），所以用「剩多少」表達最清楚。
            //
            // 沒有 order_quantity 時退回既有的中性句「數量已更新」，**不自己算**：
            // 回報裡的 cancel_quantity 是「這一次減了多少」（order-projection.ts:55-62
            // 記的是 Native 1.7.5／1.7.6 的行為，且「成交後」的語意尚未 wire 驗證），
            // 拿去當累計取消量做 `quantity − cancelQuantity`，第二次減量就會算錯；
            // 而成交後的剩餘量需要 deal_quantity，OrderEventReport 沒有這個欄位。
            // 正式期貨三個數量都是這次減的口數（模擬的 quantity 是原委託口數），不知道剩多少。
            if (ev.market === 'futures' && ev.cancelQuantity > 0 && ev.quantity === ev.cancelQuantity)
                return `減量${cover}${act} ${code} ${speakNumber(ev.cancelQuantity)} ${unit}`.trim();
            const remain = ev.orderQuantity > 0 ? ev.orderQuantity : 0;
            return remain > 0
                ? `改量${cover}${act} ${code} ${speakNumber(remain)} ${unit}`.trim()
                : `數量已更新 ${act} ${code}`.trim();
        }
        default: {
            // 語序：語意放在「委託」前面 —— «反手委託 買進 MXFL6 2 口 市價»
            // （放在動作前面會變成「委託 反手買進」，聽起來不像人話）
            const parts = [cover + (isFuturesReservation(ev) && !hasOrderNo(ev.ordno, ev.id) ? '委託預約中' : '委託'), act, code];
            if (qty) parts.push(`${qty} ${unit}`);
            // 市價單的 price 是 0（或未提供）→ 念「市價」。
            // 實測：市價賣出被念成「委託 買進 MXFL6 1 口 0」，聽起來像價格為零。
            if (ev.price > 0) parts.push(price);
            else parts.push('市價');
            return parts.join(' ').trim();
        }
    }
}

/**
 * 市價「新委託」回報：這一筆不值得單獨念。
 *
 * 為什麼：市價單就是為了搶成交，成交回報幾乎立刻到（實測 2026-12-10：
 * 09:20:08 只差 17ms、09:16:31 差 313ms）。委託句在成交句插播前不是被砍成
 * 半句（316ms）就是根本沒發聲（18ms），使用者聽到的反而是殘句。
 * 只念成交那一句＝「一次操作一句」。
 *
 * 判定同時看 `priceType` 與 `price`：payload 的 `order.price_type` 是 MKT／MKP，
 * 但舊版 server／部分商品只給 `price = 0`（`describeOrderVoice` 也是用 price 判市價，
 * 兩邊必須一致，否則會出現「念了市價但系統不認為是市價」的鬼故事）。
 *
 * 失敗／拒絕、改價、改量、取消一律**不算**在內：那些是動作的「結果」，必須念。
 * 註：成交句仍會沿用同一筆 ordno 的語意（平倉／反手），資訊不會掉。
 */
export function isMarketNewOrder(ev: OrderEventReport): boolean {
    if (ev.kind !== 'order') return false;
    if (ev.opType !== 'New') return false;
    if (ev.failed || isFuturesReservation(ev)) return false;
    if (ev.priceType === 'MKT' || ev.priceType === 'MKP') return true;
    return !(ev.price > 0);
}

/** 通知／條件單事件的語音文案。 */
export function describeNoticeVoice(n: BroadcastNotice): string | null {
    const title = n.title?.trim();
    if (!title) return null;
    // 錯誤類一律只念標題。原因通常是一整句說明，念出來又長、又會把後面的
    // 行情／成交擋住：實測 2026-12-05 00:38:38「平倉未送出」帶 40 字說明
    // （剛好等於下面的 40 字上限）→ 念了 7.1 秒。詳細原因留給畫面的通知與 trace。
    if (n.kind === 'err') return title;
    const body = n.body?.trim() ?? '';
    // ok／warn／info 只念短說明；太長的同樣只念標題（念起來會太吵）
    if (body && body.length <= 40) return `${title}，${body}`;
    return title;
}
