// src/lib/futures-hours.ts — 期交所期貨、選擇權的交易時間。圖表、報價板都查這一張表。
// 條件單的有效期、收盤前平倉（conditional/session）與鋪單跟隨（limit-state 的 sessionStart、nextSessionChange）
// 還沒有接上，仍照 08:45–13:45、15:00–05:00（#703）。
// 依期交所各契約規格頁（taifex.com.tw/cht/2/<契約>）與 taifex.com.tw/cht/2/stockLists（2026-12-23 核對）。
// SDK 的商品資料沒有交易時間欄位，只能用標的類別（underlying_kind：E 匯率、C 商品）與商品代碼判斷。

/** 時段種類。FUT：國內外指數、股票、國內成分 ETF、布蘭特原油；FUT_LATE：有夜盤的股票與國內 ETF 期貨；
 * FUT_LONG：匯率、黃金、國外成分 ETF；FUT_TOPIX：東證 */
export type FuturesKind = 'FUT' | 'FUT_LATE' | 'FUT_LONG' | 'FUT_TOPIX';

/** 台北時間，當日第幾分鐘 */
export interface FuturesHours {
    dayOpen: number;
    dayClose: number;
    nightOpen: number;
}

/** 夜盤一律到隔天 05:00 */
export const NIGHT_CLOSE = 5 * 60;

// 沒有夜盤的商品（多數股票與 ETF、櫃買、非金電、永續、半導體等指數）沒有另外列：不會有夜盤的 K 棒，夜盤開盤時間用不到
export const FUTURES_HOURS: Record<FuturesKind, FuturesHours> = {
    FUT: { dayOpen: 8 * 60 + 45, dayClose: 13 * 60 + 45, nightOpen: 15 * 60 },
    FUT_LATE: { dayOpen: 8 * 60 + 45, dayClose: 13 * 60 + 45, nightOpen: 17 * 60 + 25 },
    FUT_LONG: { dayOpen: 8 * 60 + 45, dayClose: 16 * 60 + 15, nightOpen: 17 * 60 + 25 },
    FUT_TOPIX: { dayOpen: 8 * 60, dayClose: 16 * 60 + 15, nightOpen: 17 * 60 + 25 },
};

export interface FuturesLike {
    code?: string;
    root?: string;
    category?: string;
    underlying_kind?: string;
}

const LONG_DAY_ROOTS = new Set([
    'RHF', 'RTF', 'XJF', 'XEF', 'XAF', 'XBF', // 匯率期貨
    'RHO', 'RTO', // 匯率選擇權
    'GDF', 'TGF', 'TGO', // 黃金期貨、選擇權
]);
// 標的是國外成分股、債券 ETF 的期貨與選擇權（元大美債 20 年 RZ 等）
const LONG_DAY_ETF = /^(OA|OB|OJ|OK|OO|RX|RZ|SG|SI|SQ|UJ|UK|UR|US)[FO]$/;

// 有夜盤的股票與國內 ETF 期貨：聯電、台積電、小型台積電、元大台灣50、小型元大台灣50（RZ 也有，日盤到 16:15）。選擇權沒有夜盤
const LATE_NIGHT_ROOTS = new Set(['CCF', 'CDF', 'QFF', 'NYF', 'SRF']);

const rootOf = (c: FuturesLike) => (c.root || c.category || c.code?.slice(0, 3) || '').toUpperCase();

/** 認不出來的商品照 08:45–13:45 */
export function futuresKind(c: FuturesLike): FuturesKind {
    const root = rootOf(c);
    if (root === 'TJF') return 'FUT_TOPIX';
    if (root === 'BRF') return 'FUT'; // 布蘭特原油：商品類，但 13:45 收盤
    if (LATE_NIGHT_ROOTS.has(root)) return 'FUT_LATE';
    const kind = c.underlying_kind?.toUpperCase();
    return kind === 'E' || kind === 'C' || LONG_DAY_ROOTS.has(root) || LONG_DAY_ETF.test(root) ? 'FUT_LONG' : 'FUT';
}

export const futuresHours = (c: FuturesLike): FuturesHours => FUTURES_HOURS[futuresKind(c)];

/** `08:45` */
export const minuteText = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
