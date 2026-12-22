// src/lib/taifex-order-limit.ts — 期交所每筆委託口數上限（期貨、選擇權）
//
// 規定（期交所「每筆委託口數限制」，108/5/27 起，taifex.com.tw/cht/4/oamOrderlimit）：
// - 市價單：一般交易時段（日盤）10 口、盤後交易時段（夜盤）5 口。
// - 限價與範圍市價：期貨 100 口、選擇權 200 口、股票期貨與股票選擇權 499 口。
// 範圍市價只在盤中逐筆撮合時收（盤前收單不收，正式環境 14:50–15:00 送的全部被退），效期只有 IOC／FOK，而且同一個買賣方向
// 要有限價委託，沒有就退回；所以可能只成交一部分，或整筆退回。
//
// 做法：
// - 不改使用者選的價別、價格與口數：超過上限就在確認視窗與送出之前擋下並說明（lotLimitProblem）。
// - 平倉用途（停損停利、平、反手）擋下時一定寫明部位還在、還有幾口（exitLimitProblem）。
// - 全平並取消由 App 自己選價別：盤中範圍市價、盤前市價（flattenPrice）。
// 這裡只有規則與文字，不送單。

import { exchangeNow } from './exchange-clock';
import { futuresGap } from './futures-gap';
import { secretMoney } from './privacy';
import { supportsSessionSplit } from './intraday-session';
import { taipeiParts } from './conditional/session';
import type { SecurityType } from './types/contract';
import type { FuturesPriceType } from './types/order';

export const MARKET_LIMIT = { day: 10, night: 5 } as const;
export const LOT_BOUND = { futures: 100, options: 200, stock: 499 } as const;

export interface LimitContract {
    code: string;
    security_type: SecurityType;
    underlying_kind?: string;
    root?: string;
}

const isTaifex = (c: LimitContract) => c.security_type === 'FUT' || c.security_type === 'OPT';
const rootOf = (c: LimitContract) => (c.root || c.code.slice(0, 3)).toUpperCase();

// 有夜盤的商品（taifex.com.tw/cht/4/aHIntroduction 與 cht/2/stockLists，2026-12-22 核對）。
// 不在名單裡的沒有夜盤：日盤收盤後送的單進下一個日盤。
// 15:00 開盤：臺股指數類（TX／MX 開頭含週契約）、美英指數、布蘭特原油
const NIGHT_1500 = /^(?:TX.|MX.|TMF|EXF|ZEF|FXF|ZFF|SOF|M1F|UDF|SPF|UNF|SXF|F1F|BRF)$/;
// 17:25 開盤：東證、匯率期貨、黃金，與六檔股票類期貨（台積電、聯電、台灣 50、美債 20 年）
const NIGHT_1725 = /^(?:TJF|RHF|RTF|XEF|XJF|XBF|XAF|GDF|TGF|TGO|(?:CD|QF|CC|NY|SR|RZ)[F1-9])$/;

/** 現在（或下一個）交易時段，與是否正在盤中逐筆撮合。收盤到下一盤開盤之間送的單進下一盤。
 * 國定假日這裡不知道：那天本來就不能送單。 */
export function taifexSession(c: LimitContract, now = exchangeNow()): { session: 'day' | 'night'; trading: boolean } {
    const p = taipeiParts(now);
    const m = p.h * 60 + p.mi;
    const root = rootOf(c);
    const tokyo = root === 'TJF'; // 東證期貨 08:00–16:15
    const open = tokyo ? 480 : 525;
    const close = tokyo || !supportsSessionSplit({ ...c, root }) ? 975 : 825;
    const nightOpen = NIGHT_1500.test(root) ? 900 : NIGHT_1725.test(root) ? 1045 : null;
    // 夜盤跨日到 05:00：週一凌晨沒有，週六凌晨是週五的夜盤
    if (nightOpen !== null && m < 300 && p.dow !== 0 && p.dow !== 1) return { session: 'night', trading: true };
    if (p.dow === 0 || p.dow === 6 || m < open) return { session: 'day', trading: false };
    if (m < close) return { session: 'day', trading: true };
    return nightOpen === null ? { session: 'day', trading: false } : { session: 'night', trading: m >= nightOpen };
}

/** 限價與範圍市價的每筆上限。商品類別不明時用最寬的 499：這裡只擋一定會被退的單。 */
export function lotBound(c: LimitContract): number {
    const kind = c.underlying_kind?.toUpperCase();
    if (!kind || kind === 'S') return LOT_BOUND.stock;
    return c.security_type === 'OPT' ? LOT_BOUND.options : LOT_BOUND.futures;
}

const SESSION_WORD = { day: '日盤', night: '夜盤' } as const;

/** 這筆期貨／選擇權委託超過口數上限 → 白話原因；正常回 null（股票不在此列）。 */
export function lotLimitProblem(c: LimitContract, o: { price_type: FuturesPriceType; quantity: number }, now = exchangeNow()): string | null {
    if (!isTaifex(c)) return null;
    const bound = lotBound(c);
    if (o.quantity > bound) return `期交所規定每筆最多 ${bound} 口，這筆 ${o.quantity} 口沒有送出；請減少口數分次送`;
    if (o.price_type !== 'MKT') return null;
    // 收盤後還不收單的時段照剛收的日盤算：不收單由 futures-gap 說明（停損會繼續盯價），
    // 不在這裡先用夜盤上限擋下
    const session = futuresGap(c, now, 0) ? 'day' : taifexSession(c, now).session;
    const limit = MARKET_LIMIT[session];
    return o.quantity > limit
        ? `${SESSION_WORD[session]}市價單每筆最多 ${limit} 口（期交所規定），這筆 ${o.quantity} 口沒有送出；可改選「範圍市價」（每筆最多 ${bound} 口），或減少口數`
        : null;
}

/** 這筆平倉超過上限、不能送的原因（含部位還在、還有幾口）；可以送回 null。先問再動停損停利。
 * `held`：持有的口數（反手送出的是 2 倍）。 */
export function exitLimitProblem(c: LimitContract, o: { price_type: FuturesPriceType; quantity: number; held?: number }, now = exchangeNow()): string | null {
    const why = lotLimitProblem(c, o, now);
    return why && `${why}；${stillOpenText(secretMoney(`${o.held ?? o.quantity} 口`))}`;
}

/** 全平並取消、收盤前平倉怎麼送（App 自己選的價別，不是使用者的設定）：盤中用範圍市價 IOC；
 * 盤前交易所不收範圍市價，用市價 IOC。口數上限與拆單見 futuresCloseNow。 */
export const flattenPrice = (c: LimitContract, now = exchangeNow()): 'MKT' | 'MKP' => taifexSession(c, now).trading ? 'MKP' : 'MKT';

const splitNotice = (quantity: number) =>
    `期交所市價單每筆上限：日盤 ${MARKET_LIMIT.day} 口、夜盤 ${MARKET_LIMIT.night} 口。這張 ${quantity} 口觸發時若超過，會自動拆成幾筆依序送出，每筆成交價可能不同`;

/** 掛條件單、設停損停利時先說清楚（市價、超過夜盤上限才有）。觸發時照當時的盤別再判斷一次。 */
export function exitLimitNotice(c: LimitContract, quantity: number, autoSplit = false): string | null {
    if (!isTaifex(c) || quantity <= MARKET_LIMIT.night) return null;
    if (autoSplit) return splitNotice(quantity);
    return `期交所市價單每筆上限：日盤 ${MARKET_LIMIT.day} 口、夜盤 ${MARKET_LIMIT.night} 口。這張 ${quantity} 口觸發時若超過就不會送出、部位會留著，並馬上通知你；建議分成幾張`;
}

/** 進場用途的市價條件單，夜盤超過上限時不會送出。 */
export function entryLimitNotice(c: LimitContract, quantity: number, autoSplit = false): string | null {
    if (!isTaifex(c) || quantity <= MARKET_LIMIT.night) return null;
    if (autoSplit) return splitNotice(quantity);
    return `期交所市價單每筆上限：日盤 ${MARKET_LIMIT.day} 口、夜盤 ${MARKET_LIMIT.night} 口；超過時觸發也不會送出，建議改選範圍市價`;
}

/** 條件單建立／修改時就擋：超過每筆上限，或市價進場在有效期內一定送不出去。
 * `untilMs`：有效期結束；在這一盤內結束就用這一盤的上限，否則日盤可能送得出去。
 * `atMs`：指定時間送單，用那個時間的盤別。 */
export function conditionLimitProblem(c: LimitContract, t: { entry: boolean; quantity: number; market: boolean; untilMs?: number; atMs?: number }, now = exchangeNow()): string | null {
    if (!isTaifex(c)) return null;
    const bound = lotBound(c);
    if (t.quantity > bound) return `期交所規定每筆最多 ${bound} 口，這張 ${t.quantity} 口觸發也會被退；請減少口數`;
    if (!t.entry || !t.market) return null;
    if (t.atMs !== undefined) return lotLimitProblem(c, { price_type: 'MKT', quantity: t.quantity }, t.atMs)?.replace('沒有送出', '到時會被退') ?? null;
    const { session } = taifexSession(c, now);
    const sameNight = session === 'night' && t.untilMs !== undefined && taifexSession(c, t.untilMs - 60_000).session === 'night'
        && t.untilMs - now < 16 * 3600_000;
    const limit = sameNight ? MARKET_LIMIT.night : MARKET_LIMIT.day;
    return t.quantity > limit
        ? `${sameNight ? '夜盤' : '日盤'}市價單每筆最多 ${limit} 口（期交所規定），這張 ${t.quantity} 口觸發也會被退；請改選「範圍市價」（每筆最多 ${bound} 口），或減少口數`
        : null;
}

/** 平倉沒有全部成交：部位還在、還有幾口（`left` 已含單位，由呼叫端決定要不要遮）。 */
export const stillOpenText = (left: string) => `部位沒有全部平掉，仍有 ${left}沒有平倉；不會自動補送，請自行處理`;
/** 範圍市價被退時的常見原因 */
export const RANGE_REFUSED_HINT = '範圍市價在同一個買賣方向沒有限價委託時會被期交所退回';
