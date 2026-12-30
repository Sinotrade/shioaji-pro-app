// src/lib/limit-state.ts — 成交價是否位於漲停／跌停（各面板共用一份）
//
// 規則：
// - 指數（IND）與興櫃（OES）沒有漲跌停 → 永遠 null
// - 漲跌停價缺席或不合理（limit_up <= limit_down、limit_down <= 0）→ null
// - 以跳動價位的精度（小數位數，至少 2 位）四捨五入後再比較，消掉 0.1
//   級距累加的浮點誤差。不用「半檔容差」：期權級距表尚未載入時
//   tickSizeFor 會退回參考價所在級距，半檔可能大於停板附近的真實級距，
//   把停板前一檔誤判成停板

import { taipeiInstant, taipeiParts } from './conditional/session';
import { isStockFuture } from './flash-link';
import { futuresHours } from './futures-hours';
import type { ContractInfo } from './types/contract';
import { marketTime } from './display-book';
import type { Snapshot, SseBidAsk, SseTick } from './types/market';
import { fmtPrice } from './utils/format';
import { tickDecimals, tickSizeFor } from './utils/ticksize';

export type LimitState = 'up' | 'down' | null;

export type LimitContract = Pick<
    ContractInfo,
    'code' | 'exchange' | 'security_type' | 'target_code' | 'limit_up' | 'limit_down'
> &
    Partial<Pick<ContractInfo, 'tick_rule' | 'tick' | 'underlying_kind' | 'update_date'>>;

// 商品有沒有有效的漲跌停價：指數、興櫃沒有；權證、組合商品退回值是 0／0；
// 漲跌停價缺席或不合理（跌停 <= 0、漲停 <= 跌停）也視為沒有。看板據此決定要不要顯示停板組
export function hasPriceLimits(
    contract: Pick<ContractInfo, 'exchange' | 'security_type' | 'limit_up' | 'limit_down'>,
): boolean {
    if (contract.security_type === 'IND' || contract.exchange === 'OES') return false;
    const lu = Number(contract.limit_up);
    const ld = Number(contract.limit_down);
    return Number.isFinite(lu) && Number.isFinite(ld) && ld > 0 && lu > ld;
}

type DatedContract = Partial<Pick<ContractInfo, 'security_type' | 'update_date'>>;

const dayOf = (ms: number) => {
    const p = taipeiParts(ms);
    return `${p.y}${String(p.mo).padStart(2, '0')}${String(p.d).padStart(2, '0')}`;
};
const updatedDay = (c: DatedContract) => (c.update_date ?? '').replace(/\D/g, '').slice(0, 8);

/** 選擇權的參考價與漲跌停只在早上產生一次（台北 07:45 起），15:00 夜盤開始後就不是這個時段的了 */
const OPTION_VALUES_FROM = 7 * 60 + 45;
const OPTION_VALUES_TO = 15 * 60;

/**
 * 商品資料的參考價、漲跌停是不是 now 這個時段的（#659，各面板共用這一份判斷）。
 * 選擇權夜盤沒有自己的值，update_date 又仍是當天，所以要看時間：false 時一律當成不知道，
 * 不限制價位、不亮燈、不當基準。其他商品夜盤前會換成新的，這裡一律 true（是不是當天的看 limitsCurrent）。
 */
export function sessionValuesKnown(c: DatedContract, now = Date.now()): boolean {
    if (c.security_type !== 'OPT') return true;
    const p = taipeiParts(now);
    const minute = p.h * 60 + p.mi;
    if (minute < OPTION_VALUES_FROM || minute >= OPTION_VALUES_TO) return false;
    const updated = updatedDay(c);
    return updated === '' || updated === dayOf(now);
}

/** sessionValuesKnown 下一次可能改變的時刻；不會隨時間變的商品是 null */
export function nextSessionValuesChange(c: DatedContract, now = Date.now()): number | null {
    if (c.security_type !== 'OPT') return null;
    const p = taipeiParts(now);
    const at = (minute: number, days = 0) => taipeiInstant(p.y, p.mo, p.d + days, 0, minute);
    return [at(OPTION_VALUES_FROM), at(OPTION_VALUES_TO)].find(t => t > now) ?? at(OPTION_VALUES_FROM, 1);
}

/** 這個時段的漲跌停；沒有或不知道的一邊是 0（不限制） */
export function sessionLimits(c: DatedContract & Partial<Pick<ContractInfo, 'limit_up' | 'limit_down'>>, now = Date.now()): { up: number; down: number } {
    if (!sessionValuesKnown(c, now)) return { up: 0, down: 0 };
    return { up: Number(c.limit_up) || 0, down: Number(c.limit_down) || 0 };
}

/** 不會成交的價位的原因（null＝沒有；不知道漲跌停就不擋）。期貨選擇權盤中會放寬漲跌停，只擋放寬後也到不了的 */
export function limitProblem(c: Parameters<typeof sessionLimits>[0] & Partial<Pick<ContractInfo, 'reference'>>, price: number, now = Date.now()): string | null {
    if (c.security_type === 'FUT' || c.security_type === 'OPT') return beyondWidenedLimits(c, price, now) ? `離參考價 ${fmtPrice(c.reference)} 太遠` : null;
    const { up, down } = sessionLimits(c, now);
    if (up && price > up) return `超出漲停價 ${fmtPrice(up)}`;
    return down && price < down ? `超出跌停價 ${fmtPrice(down)}` : null;
}

/** 這個時段的參考價；沒有或不知道是 null */
export function sessionReference(c: DatedContract & Partial<Pick<ContractInfo, 'reference'>>, now = Date.now()): number | null {
    return sessionValuesKnown(c, now) ? Number(c.reference) || null : null;
}

type DrawnWindow = { start: number; end?: number; night?: boolean };
type QuotedSnapshot = Pick<Snapshot, 'close' | 'change_price' | 'datetime'>;

type WindowQuote = {
    snapshot?: QuotedSnapshot;
    tick?: Pick<SseTick, 'close' | 'price_chg' | 'date' | 'time'>;
    index?: { date: string; time: string; reference?: string | number };
};

/** 期貨的參考價與漲跌停在日盤收盤後、夜盤前就換（指數期貨約 14:42），過了這段時間就不算日盤的 */
const FUTURES_CLOSE_GRACE = 55 * 60;

const wall = (ms: number) => ms / 1000 + 8 * 3600;

/** 報價時間屬於那個時段。收盤後還有零星更新（股票定盤 14:30、興櫃到 15:00）：
 * 現貨當天都算，期貨選擇權只算到換值之前 */
function inWindow(c: DatedContract, win: DrawnWindow, t: number): boolean {
    if (win.end === undefined || !(t >= win.start)) return false;
    return c.security_type === 'FUT' || c.security_type === 'OPT'
        ? t < win.end + FUTURES_CLOSE_GRACE
        : Math.floor(t / 86400) === Math.floor(win.start / 86400);
}

/** 那個時段的報價推出的參考價（官方值，除權息日也對）：快照、最後成交或指數；都是別的時段的回 null */
export function windowQuoteReference(c: DatedContract, win: DrawnWindow, q: WindowQuote): number | null {
    const at = (date: string, time?: string) => wall(marketTime(date, time));
    if (q.snapshot && inWindow(c, win, at(q.snapshot.datetime))) {
        const ref = quoteReference(undefined, q.snapshot);
        if (ref) return ref;
    }
    if (q.tick && inWindow(c, win, at(q.tick.date, q.tick.time))) {
        const ref = quoteReference(q.tick, undefined);
        if (ref) return ref;
    }
    return q.index && inWindow(c, win, at(q.index.date, q.index.time)) ? Number(q.index.reference) || null : null;
}

/** 商品資料是不是那個時段的：早上換成當天的值，之後就不能拿來畫前一天。夜盤屬於下一個交易日 */
function datedFor(c: DatedContract, win: DrawnWindow, now: number): boolean {
    // 期貨日盤收盤後會換成夜盤的值，日期卻還是同一天
    if (c.security_type === 'FUT' && !win.night && win.end !== undefined && wall(now) >= win.end + FUTURES_CLOSE_GRACE) return false;
    const updated = updatedDay(c);
    const day = new Date(win.start * 1000).toISOString().slice(0, 10).replace(/-/g, '');
    return !updated || (win.night ? updated >= day : updated === day);
}

/**
 * 圖上那個時段（start、end 是台北牆鐘秒數）的漲跌停與參考價：畫日盤就用日盤的值，不管現在幾點。
 * 先用那個時段的報價，再用日期相符的商品資料；都沒有時參考價是 null、漲跌停是 0（不知道）。
 */
export function windowValues(
    c: DatedContract & Partial<Pick<ContractInfo, 'limit_up' | 'limit_down' | 'reference'>>, win: DrawnWindow, quote: WindowQuote = {}, now = Date.now(),
): { up: number; down: number; reference: number | null } {
    const at = win.start * 1000 - 8 * 3600_000;
    const quoted = windowQuoteReference(c, win, quote);
    const dated = datedFor(c, win, now);
    const own = dated ? sessionReference(c, at) : null;
    // 參考價和報價不同：商品資料已經換成下一個時段的，漲跌停也不是這個時段的
    const same = quoted === null || own === null || Math.abs(quoted - own) < 0.005;
    return { ...(dated && same ? sessionLimits(c, at) : { up: 0, down: 0 }), reference: quoted ?? own };
}

const DAY_OPEN = 8 * 60 + 45;

/** 期貨選擇權現在這個時段（08:45 日盤、15:00 夜盤）從什麼時候開始；08:45 以前算前一晚的夜盤 */
export function sessionStart(now = Date.now()): number {
    const p = taipeiParts(now);
    const minute = p.h * 60 + p.mi;
    return minute >= OPTION_VALUES_TO ? taipeiInstant(p.y, p.mo, p.d, 15, 0)
        : minute >= DAY_OPEN ? taipeiInstant(p.y, p.mo, p.d, 8, 45)
        : taipeiInstant(p.y, p.mo, p.d - 1, 15, 0);
}

type OpenContract = Pick<ContractInfo, 'security_type'> & Partial<Pick<ContractInfo, 'code' | 'underlying_kind' | 'underlying_code' | 'spec_kind' | 'root' | 'category'>>;

/** 一天裡的開盤時刻（台北，分鐘），期貨選擇權照 futures-hours。
 * 個股期多半沒有夜盤，只算日盤 */
function openMinutes(c: OpenContract): number[] {
    if (c.security_type !== 'FUT' && c.security_type !== 'OPT') return [9 * 60];
    if (isStockFuture(c)) return [DAY_OPEN];
    const { dayOpen, nightOpen } = futuresHours(c);
    return [dayOpen, nightOpen];
}

/** 這個商品前後幾天的開盤時刻（週末不算；國定假日不知道，照平日算） */
function opens(c: OpenContract, now: number): number[] {
    const p = taipeiParts(now);
    const minutes = openMinutes(c);
    return [-3, -2, -1, 0, 1, 2, 3].flatMap(d => minutes.map(m => taipeiInstant(p.y, p.mo, p.d + d, 0, m)))
        .filter(t => taipeiParts(t).dow % 6 !== 0);
}

/** 最近一次開盤：在這之前的成交價不是這個時段的。收盤後、週末仍是上一個時段（那時的價還能用） */
export const lastOpen = (c: OpenContract, now = Date.now()): number => opens(c, now).filter(t => t <= now).at(-1)!;

export const nextOpen = (c: OpenContract, now = Date.now()): number => opens(c, now).find(t => t > now)!;

/** 自動送單跨時段要停的下一個時刻：08:45，以及 15:00（期貨選擇權）或 13:45（沒有夜盤的商品）。
 * 期貨選擇權一律照這兩個時刻，不查 futures-hours：要和 sessionStart（不重送結果不明的單）一起改（#703） */
export function nextSessionChange(type: ContractInfo['security_type'] | undefined, now = Date.now()): number {
    const p = taipeiParts(now);
    const at = (minute: number, days = 0) => taipeiInstant(p.y, p.mo, p.d + days, 0, minute);
    const close = type === 'FUT' || type === 'OPT' ? OPTION_VALUES_TO : 13 * 60 + 45;
    return [at(DAY_OPEN), at(close)].find(t => t > now) ?? at(DAY_OPEN, 1);
}

/** 漲跌停是現在這個交易時段的：update_date 是商品檔的產出日（台北）。期貨夜盤跨午夜，
 * 到早上換檔（07:45）前，前一個日曆日產出的仍然有效。選擇權夜盤見 sessionValuesKnown。 */
export function limitsCurrent(c: DatedContract, now: number): boolean {
    if (!sessionValuesKnown(c, now)) return false;
    const updated = updatedDay(c);
    if (updated === dayOf(now)) return true;
    return c.security_type === 'FUT' && taipeiParts(now).h < 7 && updated === dayOf(now - 24 * 3600_000);
}

/** 期貨選擇權的漲跌停盤中會放寬（例如 7／13／20%、8／12／16%），商品資訊只有第一階段：
 * 離參考價超過第一階段幅度的這個倍數，才確定不是合法價格。一般最寬 3 倍，匯率期貨最後交易日前
 * 到 4 倍，布蘭特原油到期月份最後一個盤後時段到 4.3 倍；第一階段價格又有取整，所以留到 4.5 */
const WIDEST_STAGES = 4.5;

/** 期貨選擇權的價格放寬後也不可能合法（多半是打錯）。漲跌停、參考價缺席或不是當天的：不知道，回 false */
export function beyondWidenedLimits(
    c: Partial<Pick<ContractInfo, 'security_type' | 'reference' | 'limit_up' | 'limit_down' | 'update_date'>>,
    price: number, now: number,
): boolean {
    const [ref, up, down] = [Number(c.reference), Number(c.limit_up), Number(c.limit_down)];
    if (!(down > 0 && up > down && ref >= down && ref <= up) || !limitsCurrent(c, now)) return false;
    return price > ref + WIDEST_STAGES * (up - ref) || price < ref - WIDEST_STAGES * (ref - down);
}

/** 選擇權打錯價的門檻：差到這個倍數，而且差超過 100 點，兩個都成立才擋。
 * 深度價外的選擇權幾點就能翻好幾倍，所以光看倍數不行（2 點掛 50 點是正常的）；高價的選擇權一天
 * 也會動幾百點，所以光看點數也不行。多打或少打一個 0 正好是 10 倍。 */
const TYPO_RATIO = 10;
const TYPO_POINTS = 100;

type LiveQuote = {
    tick?: Pick<SseTick, 'close' | 'date' | 'time' | 'simtrade'>;
    bidask?: Pick<SseBidAsk, 'bid_price' | 'ask_price' | 'date' | 'time' | 'simtrade'>;
};

/** 這個時段（08:45 日盤、15:00 夜盤起）知道的即時價：最後成交、買價、賣價；試撮不算。
 * 少成交的選擇權最後成交可能是幾小時前的，所以買賣價也要一起看 */
function sessionLivePrices(quote: LiveQuote | undefined, now: number): number[] {
    const start = sessionStart(now);
    const { tick, bidask } = quote ?? {};
    const real = (q: { date: string; time: string; simtrade?: boolean } | undefined) => !!q && !q.simtrade && marketTime(q.date, q.time) >= start;
    return [real(tick) && tick?.close, ...(real(bidask) ? [bidask?.bid_price[0], bidask?.ask_price[0]] : [])]
        .map(Number).filter(p => Number.isFinite(p) && p > 0);
}

/**
 * 使用者輸入選擇權價格時（改價、設定條件單），沒有這個時段的漲跌停可比（夜盤），就拿即時價抓明顯
 * 打錯的（#659）。離每一個知道的即時價都太遠才算，回傳最接近的那個；沒問題、不適用或沒有即時價回 null。
 * 只用在輸入的時候：已經觸發的條件單，價格是之前設定的或跟著行情來的，送出時不能用這個擋。
 */
export function optionTypoAgainst(c: DatedContract, price: number, quote: LiveQuote | undefined, now = Date.now()): number | null {
    if (c.security_type !== 'OPT' || limitsCurrent(c, now)) return null;
    const live = sessionLivePrices(quote, now);
    const far = (p: number) => Math.abs(price - p) > TYPO_POINTS && (price >= p * TYPO_RATIO || price * TYPO_RATIO <= p);
    if (!live.length || !live.every(far)) return null;
    return live.reduce((a, b) => Math.abs(b - price) < Math.abs(a - price) ? b : a);
}

export function limitStateOf(
    contract: LimitContract,
    price: number | undefined | null,
    now = Date.now(),
): LimitState {
    if (!hasPriceLimits(contract) || !sessionValuesKnown(contract, now)) return null;
    if (price === undefined || price === null || !Number.isFinite(price) || price <= 0) {
        return null;
    }
    const lu = Number(contract.limit_up);
    const ld = Number(contract.limit_down);
    const decimals = Math.max(
        2,
        tickDecimals(tickSizeFor(contract, lu)),
        tickDecimals(tickSizeFor(contract, ld)),
    );
    const round = (v: number) => Number(v.toFixed(decimals));
    const px = round(price);
    if (px >= round(lu)) return 'up';
    if (px <= round(ld)) return 'down';
    return null;
}

// 參考價跟著報價自己推（現價減漲跌）：盤前開 App 或 App 跨夜開著時，合約已換成新交易日的參考價與漲跌停，
// 快照或即時成交卻還是前一天的。沒成交商品的快照可能是 0／0，推出 0 時回 undefined（照用合約參考價）
export function quoteReference(
    tick: Pick<SseTick, 'close' | 'price_chg'> | undefined,
    snapshot: Pick<Snapshot, 'close' | 'change_price'> | undefined,
): number | undefined {
    const derived = tick
        ? tick.price_chg ? Number(tick.close) - Number(tick.price_chg) : NaN
        : snapshot ? snapshot.close - snapshot.change_price : NaN;
    return Number.isFinite(derived) && derived > 0 ? derived : undefined;
}

// 漲跌停跟著合約走：報價推出的參考價（quoteReference）和合約差超過半個跳動時，兩者不是同一個交易日，
// 不判停板。推不出參考價時當成同一天
export function limitsSameDay(
    contract: Parameters<typeof tickSizeFor>[0] & Pick<ContractInfo, 'reference'>,
    quoteRef: number | undefined,
): boolean {
    return quoteRef === undefined
        || Math.abs(quoteRef - contract.reference) < tickSizeFor(contract, contract.reference) / 2;
}
