// src/lib/futures-gap.ts — 期貨、選擇權收盤後不收單的時段
//
// 日盤收盤到夜盤開始收單之間（臺股指數 13:45–14:50），以及夜盤收盤後的第一分鐘
// （05:00–05:01），送出的單會先顯示已送出，之後才被退（99SP 非該商品可下單時間），
// 不會留到下一盤。所以送出前就擋下；停損停利在這段時間不觸發，繼續盯價。
// 開盤前十分鐘（14:50–15:00、17:15–17:25）收限價與市價，不收範圍市價；
// 觸價單仍等開盤後的行情。
// 「現在」是交易所時間（lib/exchange-clock.ts），不受電腦時鐘快慢影響。
// 時間依期交所：盤後交易說明（taifex.com.tw/cht/4/aHIntroduction 與問答集）、
// 各契約規格頁與 cht/2/stockLists（2026-12-22 核對）。05:01 是依實際委託結果。
//
// 只擋清楚知道時間的商品，不認得的照送。非交易日送的是預約單，不擋。

import { taipeiParts } from './conditional/session';
import { exchangeNow } from './exchange-clock';
import { getMarketSnapshot } from './market-snapshot-store';
import { getQuote } from './stream';
import type { ContractBase } from './types/contract';

/** 分鐘（台北） */
const T1345 = 13 * 60 + 45, T1615 = 16 * 60 + 15;
interface Hours { close: number; night: { accepts: number; opens: number } | null }
const NIGHT_1500 = { accepts: 14 * 60 + 50, opens: 15 * 60 };
const NIGHT_1725 = { accepts: 17 * 60 + 15, opens: 17 * 60 + 25 };
/** 沒有夜盤的商品擋到這時候（之後送出的結果還不知道，照送） */
const NO_NIGHT_UNTIL = NIGHT_1725.accepts;
/** 夜盤 05:00 收盤，05:01 起收預約單 */
const NIGHT_CLOSE = 5 * 60, NIGHT_CLOSE_END = NIGHT_CLOSE + 1;
/** 交易所時間是量出來的，可能差幾秒：前後各讓 5 秒，寧可照送也不擋錯 */
export const CLOCK_SLACK_MS = 5_000;

export type GapContract = Partial<Pick<ContractBase, 'code' | 'security_type'>> & {
    root?: string; category?: string; underlying_kind?: string; underlying_code?: string; last_trading_date?: string;
};

// 15:00 開夜盤：臺股、小型臺指（含週）、微型、電子、金融、半導體 30、中型 100、臺指選擇權（含週）
const TAIWAN_INDEX = /^(TX[FO1-9U-Z]|MX[F1-9U-Z]|TMF|EXF|ZEF|FXF|ZFF|SOF|M1F)$/;
// 15:00 開夜盤，到期契約最後一天也有夜盤：道瓊、標普、那斯達克、費半、富時、布蘭特原油
const FOREIGN_INDEX = /^(UDF|SPF|UNF|SXF|F1F|BRF)$/;
// 16:15 收盤、17:25 開夜盤：東證、匯率、黃金、元大美債 20 年
const LONG_NIGHT = /^(TJF|RTF|RHF|XEF|XJF|XBF|XAF|GDF|TGF|TGO|RZF)$/;
// 13:45 收盤、17:25 開夜盤：台積電、小型台積電、聯電、台灣 50、小型台灣 50
const STOCK_NIGHT = /^(CD|QF|CC|NY|SR)F$/;
// 13:45 收盤、沒有夜盤的國內 ETF 期貨
const ETF_DAY = /^(VH|PF|SS|RI|SM|RY|SN|SU|VW|VX|VY)F$/;
// 16:15 收盤、沒有夜盤：國外 ETF 期貨、人民幣選擇權
const LONG_DAY = /^((OA|OB|OJ|OK|OO|RX|SG|SI|SQ|UJ|UK|UR|US)F|RHO|RTO)$/;

const isTaifex = (c: GapContract) => c.security_type === 'FUT' || c.security_type === 'OPT';
const rootOf = (c: GapContract) => (c.root || c.category || c.code?.slice(0, 3) || '').toUpperCase();

/** null：不認得這個商品的交易時間 */
function hoursOf(c: GapContract): Hours | null {
    if (!isTaifex(c)) return null;
    const root = rootOf(c);
    if (TAIWAN_INDEX.test(root) || FOREIGN_INDEX.test(root)) return { close: T1345, night: NIGHT_1500 };
    if (LONG_NIGHT.test(root)) return { close: T1615, night: NIGHT_1725 };
    if (STOCK_NIGHT.test(root)) return { close: T1345, night: NIGHT_1725 };
    if (ETF_DAY.test(root)) return { close: T1345, night: null };
    if (LONG_DAY.test(root)) return { close: T1615, night: null };
    // 個股期貨：確定標的是股票才算；契約調整後的代碼（CD1）不判斷
    return c.security_type === 'FUT' && c.underlying_kind?.toUpperCase() === 'S' && /^[A-Z]{2}F$/.test(root)
        && /^[1-9]\d{3}$/.test(c.underlying_code ?? '') ? { close: T1345, night: null } : null;
}

const hhmm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
const within = (ms: number, from: number, to: number, slackMs: number) => ms >= from * 60_000 + slackMs && ms < to * 60_000 - slackMs;

/** 每筆行情都會問，大多數時候在這裡就結束。null：現在沒有任何商品在這種時段。 */
function clock(now: number) {
    const p = taipeiParts(now);
    const m = p.h * 60 + p.mi;
    if (m >= T1345 && m < NIGHT_1725.opens) return p.dow === 0 || p.dow === 6 ? null : { p, ms: m * 60_000 + now % 60_000, morning: false };
    // 05:00 收盤的是前一個平日的夜盤：週日、週一早上沒有
    return m === NIGHT_CLOSE && p.dow !== 0 && p.dow !== 1 ? { p, ms: m * 60_000 + now % 60_000, morning: true } : null;
}

/** `now` 是這個商品收盤後不收單的時段 → 原因；可以送單或不認得 → null。
 * `rangeMarket`：這筆是範圍市價。只看平日與時間；國定假日見 [`futuresGapProblem`]。 */
export function futuresGap(c: GapContract | null | undefined, now = exchangeNow(), slackMs = CLOCK_SLACK_MS, rangeMarket = false): string | null {
    const at = c && clock(now);
    const hours = at ? hoursOf(c) : null;
    if (!at || !hours) return null;
    if (at.morning) return hours.night && within(at.ms, NIGHT_CLOSE, NIGHT_CLOSE_END, slackMs) ? '夜盤剛收盤，請一分鐘後再送' : null;
    if (!within(at.ms, hours.close, hours.night?.accepts ?? NO_NIGHT_UNTIL, slackMs)) {
        return rangeMarket && hours.night && at.ms >= hours.night.accepts * 60_000 - slackMs && at.ms < hours.night.opens * 60_000 - slackMs
            ? `開盤前不收範圍市價，夜盤 ${hhmm(hours.night.opens)} 開盤後再送` : null;
    }
    const last = /^(\d{4})[-/]?(\d{2})[-/]?(\d{2})/.exec(c.last_trading_date ?? '');
    if (last && !FOREIGN_INDEX.test(rootOf(c)) && Number(last[1]) === at.p.y && Number(last[2]) === at.p.mo && Number(last[3]) === at.p.d) {
        return '這個契約今天最後交易，已經收盤';
    }
    return hours.night ? `夜盤 ${hhmm(hours.night.accepts)} 起可下單` : '今天已經收盤，這個商品沒有夜盤，請等下一個交易日';
}

/** `now` 起、`until` 前，這個商品第一次不收單的時間（交易所時間，精確到分）；沒有就是 `until`。
 * 先算好，畫面在收盤時睡著、醒來已經又收單，也知道中間收過盤。 */
export function nextFuturesGap(c: GapContract, until: number, now = exchangeNow()): number {
    if (futuresGap(c, now, 0)) return now;
    for (let t = (Math.floor(now / 60_000) + 1) * 60_000; t < until; t += 60_000) if (futuresGap(c, t, 0)) return t;
    return until;
}

/** 觸價單在收盤到夜盤開盤之間不觸發，也不用掉：開盤後第一筆行情再判斷。
 * 有行情時 `now` 用那筆行情自己的時間、`slackMs` 用 0。 */
export function triggerHeld(c: GapContract, now = exchangeNow(), slackMs = CLOCK_SLACK_MS): boolean {
    const at = clock(now);
    if (!at) return false;
    if (futuresGap(c, now, slackMs)) return true;
    const night = at.morning ? null : hoursOf(c)?.night;
    return !!night && at.ms >= night.accepts * 60_000 - slackMs && at.ms < night.opens * 60_000 - slackMs;
}

/** ETF 期貨不知道 13:45 還是 16:15 收盤：不擋，只提醒。 */
export function futuresGapHint(c: GapContract, now = exchangeNow()): string | null {
    const at = clock(now);
    return at && !at.morning && at.ms < NO_NIGHT_UNTIL * 60_000 && c.security_type === 'FUT' && !hoursOf(c) && c.underlying_code?.startsWith('0')
        ? '這個商品現在可能已經收盤，送出後可能被退，請留意委託回報' : null;
}

/** 剛結束的那一盤沒有成交：今天可能是國定假日，送的是預約單。
 * （App 沒有休市日曆。冷門契約也可能如此，那就照送，由券商回覆。） */
function noTradeInSession(c: ContractBase, now: number): boolean {
    const tick = getQuote(c.code)?.tick;
    const latest = [tick ? `${tick.date} ${tick.time}` : '', getMarketSnapshot(c)?.datetime ?? '']
        .filter(Boolean).map(t => t.replaceAll('/', '-').replace('T', ' ')).sort().at(-1);
    // 早上 05:00 看前一天 14:50 起的夜盤，下午看今天 08:00 起的日盤（東證 08:00 開盤）
    const morning = taipeiParts(now).h < 12;
    const p = taipeiParts(morning ? now - 86_400_000 : now);
    const pad = (n: number) => String(n).padStart(2, '0');
    return !!latest && latest < `${p.y}-${pad(p.mo)}-${pad(p.d)} ${morning ? '14:50' : '08:00'}`;
}

/** 因為 [`futuresGapProblem`] 沒有送出。觸價單遇到這個錯誤要繼續盯價，不能當成用掉。 */
export class FuturesGapError extends Error {
    readonly mutationNotStarted = true as const;
}

/** 手動送單前：現在送會被退 → 給使用者看的原因；否則 null。 */
export function futuresGapProblem(c: ContractBase, o: { rangeMarket?: boolean } = {}, now = exchangeNow()): string | null {
    const why = futuresGap(c, now, CLOCK_SLACK_MS, o.rangeMarket);
    return why && !noTradeInSession(c, now) ? `這筆沒有送出，${why}` : null;
}

/** 下單畫面數量旁的提醒。`blocks`：現在按下去會被擋；否則只是提醒。隨時間改變，畫面要自己定時重算。 */
export function futuresGapNotice(c: ContractBase, o: { rangeMarket?: boolean } = {}, now = exchangeNow()): { text: string; blocks: boolean } | null {
    const why = futuresGap(c, now, CLOCK_SLACK_MS, o.rangeMarket);
    if (why) return noTradeInSession(c, now) ? null : { text: why, blocks: true };
    const hint = futuresGapHint(c, now);
    return hint ? { text: hint, blocks: false } : null;
}
