// src/lib/flash-trigger.ts — 閃電下單的觸價單與自動停損停利（#216）。
// Pure rules shared by the flash panel and its tests: which way a ladder
// click triggers, whether it opens or closes, the bracket plan a flash entry
// gets, and the marks drawn on the ladder (pending triggers and protection).
// No I/O: orders and triggers go through trigger-engine / panel-bracket.

import { bracketPlanProblem } from './conditional/bracket-rules';
import { dayEnd, sessionEnd } from './conditional/session';
import { getConditionalSettings } from './conditional/settings';
import type { TrailRules } from './conditional/trailing';
import { isOddLot } from './odd-lot';
import type { BracketEntryPlan, TriggerOrder, TriggerSend, TriggerValidity } from './trigger-engine';
import { TRIGGER_CREDIT_TEXT, triggerCreditText } from './trigger-credit';
import type { Action, FuturesOCType } from './types/order';

// ---- settings (saved with the panel, FlashOrderOpts) ----

/** 自動停損停利: every flash entry fill gets a bracket priced from its own
 * fill price. One tier (the whole entry quantity). */
export interface FlashProtect {
    on: boolean;
    stopTicks: number;
    /** null: no fixed take — the 移動停損 takes the profit */
    takeTicks: number | null;
    /**
     * 移動停損：獲利 activateTicks 檔後啟動，距最高點（空單：最低點）distanceTicks 檔，每 stepTicks 檔移動。
     * stepTicks 1＝每 1 檔（同每跳動點）
     */
    trail: { activateTicks: number; distanceTicks: number; stepTicks: number } | null;
    /** 調整方式選「每跳動點」（stepTicks 是 1）；沒有＝每 N 檔移動，N 是 stepTicks。只影響設定框顯示哪一個 */
    stepEveryTick?: true;
    /**
     * 停損用百分比（'pct'）還是檔數（沒有＝檔數）。百分比在送出進場單那一刻照當時的參考價換成檔數
     * （最接近「參考價 ×（1 ∓ 百分比）」的合法跳動點，跨級距照交易所的跳動點），成交後一樣用實際成交價走這麼多檔
     */
    stopUnit?: 'pct';
    /** 停損百分比（1.5＝1.5%）；stopUnit 'pct' 才用，換回檔數時留著 */
    stopPct?: number;
    /** 停利用百分比（'pct'）還是檔數（沒有＝檔數） */
    takeUnit?: 'pct';
    /** 停利百分比；null＝不設停利（同 takeTicks null）；takeUnit 'pct' 才用 */
    takePct?: number | null;
    /**
     * 移動停損的「獲利達 N 後啟動」用百分比（'pct'）還是檔數（沒有＝檔數），和回吐各選各的。
     * trail 不是 null 才有移動停損；trail 的檔數留著換回檔數時用。啟動的 % 在送進場單那一刻照參考價換成檔數
     */
    activateUnit?: 'pct';
    /** 獲利幾 % 後啟動（0＝進場就啟動）；activateUnit 'pct' 才用 */
    activatePct?: number;
    /** 移動停損的「從最高獲利價回吐 M」用百分比（'pct'）還是檔數；% 每次創新高（空單：新低）都用那個價重算出場價 */
    distanceUnit?: 'pct';
    /** 從最高（空單：最低）價回吐幾 %；distanceUnit 'pct' 才用 */
    distancePct?: number;
}

export const DEFAULT_PROTECT: FlashProtect = { on: false, stopTicks: 10, takeTicks: 20, trail: null };
/** 勾起移動停損、回吐還沒填時帶入：獲利 8 檔啟動、回吐 4 檔 */
export const DEFAULT_TRAIL = { activateTicks: 8, distanceTicks: 4 } as const;

/** 觸價後送出: 市價 (futures follow the panel's 市價鈕) or a limit N ticks
 * past the trigger price toward a fill (buy +N, sell −N). */
export type FlashTriggerSend = { type: 'MKT' } | { type: 'LMT'; ticks: number };
export const DEFAULT_TRIGGER_SEND: FlashTriggerSend = { type: 'MKT' };
export const TRIGGER_LIMIT_MAX_TICKS = 50;

const posInt = (v: unknown, max: number): number | null =>
    typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= max ? v : null;
const nonNegInt = (v: unknown, max: number): number | null =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max ? v : null;

export const PROTECT_MAX_TICKS = 500;
/** 百分比停損停利的小數位數 */
export const PROTECT_PCT_DECIMALS = 2;
/** 百分比要小於 100：往下 100% 到 0 以下等於沒有設；往上 100% 當停損也不合理（換算檔數還會拖慢下單） */
const PROTECT_PCT_RANGE = '0.01～99.99';

const pctOk = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 100
    && Math.abs(v * 10 ** PROTECT_PCT_DECIMALS - Math.round(v * 10 ** PROTECT_PCT_DECIMALS)) < 1e-6;
/** 移動停損的啟動可以是 0（一開始就啟動） */
const pct0Ok = (v: unknown): v is number => v === 0 || pctOk(v);

/** A saved protect setting, or undefined when it is not one (→ default, off). */
export function normalizeFlashProtect(v: unknown): FlashProtect | undefined {
    if (!v || typeof v !== 'object') return undefined;
    const o = v as Record<string, unknown>;
    const stop = posInt(o.stopTicks, PROTECT_MAX_TICKS);
    if (stop === null) return undefined;
    const take = o.takeTicks === null ? null : posInt(o.takeTicks, PROTECT_MAX_TICKS);
    const t = o.trail && typeof o.trail === 'object' ? o.trail as Record<string, unknown> : null;
    // 每 N 檔移動照存的；沒存（外部 PR 暫時用過的格式）＝每跳動點（1）
    const trail = t && nonNegInt(t.activateTicks, PROTECT_MAX_TICKS) !== null && posInt(t.distanceTicks, PROTECT_MAX_TICKS) !== null
        && (t.stepTicks === undefined || posInt(t.stepTicks, PROTECT_MAX_TICKS) !== null)
        ? { activateTicks: t.activateTicks as number, distanceTicks: t.distanceTicks as number, stepTicks: (t.stepTicks as number | undefined) ?? 1 } : null;
    const out: FlashProtect = { on: o.on === true, stopTicks: stop, takeTicks: take, trail };
    if (o.stepEveryTick === true && trail?.stepTicks === 1) out.stepEveryTick = true;
    // 百分比：單位寫 pct 才算；數字不合法的留著但不能開
    if (pctOk(o.stopPct)) out.stopPct = o.stopPct;
    if (o.takePct === null) out.takePct = null;
    else if (pctOk(o.takePct)) out.takePct = o.takePct;
    if (o.stopUnit === 'pct') out.stopUnit = 'pct';
    if (o.takeUnit === 'pct') out.takeUnit = 'pct';
    // 外部 PR 暫時用過的格式（trailUnit＋trailPct，兩格同一個單位）：轉成各選各的，不然會讀成「回吐 1 檔」
    const old = o.trailPct && typeof o.trailPct === 'object' ? o.trailPct as Record<string, unknown> : null;
    const activatePct = old ? old.activate : o.activatePct;
    const distancePct = old ? old.distance : o.distancePct;
    if (pct0Ok(activatePct)) out.activatePct = activatePct;
    if (pctOk(distancePct)) out.distancePct = distancePct;
    if (o.activateUnit === 'pct' || (old && o.trailUnit === 'pct')) out.activateUnit = 'pct';
    if (o.distanceUnit === 'pct' || (old && o.trailUnit === 'pct')) out.distanceUnit = 'pct';
    // a saved setting that would be refused is kept but never on
    if (flashProtectProblem(out)) out.on = false;
    return out;
}

export function normalizeTriggerSend(v: unknown): FlashTriggerSend | undefined {
    if (!v || typeof v !== 'object') return undefined;
    const o = v as Record<string, unknown>;
    if (o.type === 'MKT') return { type: 'MKT' };
    if (o.type === 'LMT') {
        const n = nonNegInt(o.ticks, TRIGGER_LIMIT_MAX_TICKS);
        return n === null ? undefined : { type: 'LMT', ticks: n };
    }
    return undefined;
}

/** 停損／停利換成檔數以後（送單那一刻算好的；檔數設定的照原樣） */
export interface ProtectTicks {
    stopTicks: number;
    takeTicks: number | null;
    /** 移動停損換好的檔數（移動停損用百分比的才有，帶著拉回的 % distancePct；沒有＝照設定的檔數） */
    trail?: TrailRules | null;
}

/** 停損或停利這一腳用百分比 */
export const protectLegUsesPct = (p: FlashProtect, leg: 'stop' | 'take') => (leg === 'stop' ? p.stopUnit === 'pct' : p.takeUnit === 'pct');
/** 有移動停損、而且啟動或回吐這一格用百分比 */
export const protectTrailPartUsesPct = (p: FlashProtect, part: 'activate' | 'distance') =>
    p.trail !== null && (part === 'activate' ? p.activateUnit : p.distanceUnit) === 'pct';
/** 有移動停損、而且啟動或回吐有一格用百分比 */
export const protectTrailUsesPct = (p: FlashProtect) => protectTrailPartUsesPct(p, 'activate') || protectTrailPartUsesPct(p, 'distance');
/** 這組設定有沒有用到百分比（要照送單那一刻的價換成檔數） */
export const protectUsesPct = (p: FlashProtect): boolean => protectLegUsesPct(p, 'stop') || protectLegUsesPct(p, 'take') || protectTrailUsesPct(p);
/** 這一格真的要照送單那一刻的價換算：選 % 但停利沒填（＝不設）、啟動 0%（＝進場就啟動）不用價 */
export const protectPartNeedsPrice = (p: FlashProtect, part: 'stop' | 'take' | 'activate' | 'distance'): boolean =>
    part === 'stop' || part === 'take' ? protectLegUsesPct(p, part) && (part === 'stop' || p.takePct != null)
    : protectTrailPartUsesPct(p, part) && (part === 'distance' || (p.activatePct ?? 0) > 0);

/**
 * The bracket a flash entry of `qty` gets. ticks：送單那一刻 resolveProtectTicks 換好的檔數，一定要給——
 * 用 % 的那一格只有它換得出來；ticks.trail 沒有＝移動停損照設定的檔數
 */
export function flashProtectPlan(p: FlashProtect, qty: number, ticks: ProtectTicks): BracketEntryPlan {
    return {
        // 停損、停利、啟動的百分比是照這筆的參考價換的：觸價單之後改觸發價，換算就不準（改價會被擋下）。
        // 只有回吐用 % 的不鎖：引擎每次創新高照那個價重算，跟觸發價無關
        ...(protectPartNeedsPrice(p, 'stop') || protectPartNeedsPrice(p, 'take') || protectPartNeedsPrice(p, 'activate') ? { fromPct: true } : {}),
        tiers: [{ quantity: qty, takeTicks: ticks.takeTicks }],
        stopTicks: ticks.stopTicks,
        trail: ticks.trail !== undefined ? ticks.trail : p.trail,
        // one tier: after its take there is nothing left to move to cost
        breakeven: null,
    };
}

/** 只拿來檢查格式的檔數（還沒有價可以換）：用 % 的那一格放最小的合法檔數，用檔數的照設定。不能拿去送單 */
function formatCheckTicks(p: FlashProtect): ProtectTicks {
    return {
        stopTicks: protectLegUsesPct(p, 'stop') ? 1 : p.stopTicks,
        takeTicks: protectLegUsesPct(p, 'take') ? (p.takePct == null ? null : 1) : p.takeTicks,
        trail: p.trail && {
            ...p.trail,
            ...(protectTrailPartUsesPct(p, 'activate') ? { activateTicks: 0 } : {}),
            ...(protectTrailPartUsesPct(p, 'distance') ? { distanceTicks: 1 } : {}),
        },
    };
}

/** Why these rules cannot be used (null: fine) — the panel bracket's checks. */
export function flashProtectProblem(p: FlashProtect): string | null {
    if (protectLegUsesPct(p, 'stop') && !pctOk(p.stopPct)) return `停損百分比須為 ${PROTECT_PCT_RANGE}（最多 ${PROTECT_PCT_DECIMALS} 位小數）`;
    if (protectLegUsesPct(p, 'take') && p.takePct !== null && !pctOk(p.takePct)) return `停利百分比須為 ${PROTECT_PCT_RANGE}（最多 ${PROTECT_PCT_DECIMALS} 位小數）`;
    if (protectTrailPartUsesPct(p, 'activate') && !pct0Ok(p.activatePct)) return `移動停損的啟動百分比須為 0～99.99（最多 ${PROTECT_PCT_DECIMALS} 位小數）`;
    if (protectTrailPartUsesPct(p, 'distance') && !pctOk(p.distancePct)) return `移動停損的回吐百分比須為 ${PROTECT_PCT_RANGE}（最多 ${PROTECT_PCT_DECIMALS} 位小數）`;
    return bracketPlanProblem(flashProtectPlan(p, 1, formatCheckTicks(p)));
}

const pctText = (v: number) => `${Number(v.toFixed(PROTECT_PCT_DECIMALS))}%`;

/**
 * One line: 「損 10・利 20 檔・移動停損 獲利 8 檔啟動、回吐 4 檔」；百分比寫「損 1.5%・利 3%」（混用時各寫各的單位）。
 * ticks：送單那一刻換好的檔數（有給就把百分比換成幾檔一起寫，例「損 1.5%（7 檔）」；回吐 % 之後跟著最高價重算，寫「約」）。
 * fixedTrail：背景執行，回吐 % 在送出那一刻換成固定檔數，寫「回吐 230 檔（送出時 1%）」
 */
export function flashProtectText(p: FlashProtect, ticks?: ProtectTicks, fixedTrail = false): string {
    const conv = (n: number | null | undefined) => (ticks && n != null ? `（${n} 檔）` : '');
    let trail = '';
    if (p.trail) {
        const actPct = protectTrailPartUsesPct(p, 'activate') && p.activatePct !== undefined ? p.activatePct : null;
        const act = (actPct ?? p.trail.activateTicks) === 0 ? '進場就啟動'
            : actPct !== null ? `獲利 ${pctText(actPct)}${conv(ticks?.trail?.activateTicks)}啟動` : `獲利 ${p.trail.activateTicks} 檔啟動`;
        const distPct = protectTrailPartUsesPct(p, 'distance') && p.distancePct !== undefined ? p.distancePct : null;
        const distTicks = ticks?.trail?.distanceTicks;
        const back = distPct === null ? `回吐 ${p.trail.distanceTicks} 檔`
            // 背景執行只認檔數：送出那一刻換好就固定，不會再跟著最高價重算
            : fixedTrail && distTicks != null ? `回吐 ${distTicks} 檔（送出時 ${pctText(distPct)}）`
            : `回吐 ${pctText(distPct)}${distTicks != null ? `（約 ${distTicks} 檔）` : ''}`;
        trail = `・移動停損 ${act}、${back}${p.trail.stepTicks > 1 ? `、每 ${p.trail.stepTicks} 檔移動` : ''}`;
    }
    if (!protectUsesPct(p)) {
        const parts = [`損 ${p.stopTicks}`];
        if (p.takeTicks !== null) parts.push(`利 ${p.takeTicks}`);
        return `${parts.join('・')} 檔${trail}`;
    }
    const stop = protectLegUsesPct(p, 'stop') ? `損 ${pctText(p.stopPct ?? 0)}${conv(ticks?.stopTicks)}` : `損 ${p.stopTicks} 檔`;
    const takeV = protectLegUsesPct(p, 'take') ? p.takePct : p.takeTicks;
    const take = takeV == null ? '' : protectLegUsesPct(p, 'take') ? `利 ${pctText(takeV)}${conv(ticks?.takeTicks)}` : `利 ${takeV} 檔`;
    return `${[stop, take].filter(Boolean).join('・')}${trail}`;
}

// ---- what a click does ----

export type FlashMarketKind = 'S' | 'F';

/** Whether the panel's order conditions can carry 自動停損停利 (null: yes). */
export function protectConditionProblem(c: {
    market: FlashMarketKind;
    odd: boolean;
    creditCond: string;
    daytradeShort: boolean;
    octype?: FuturesOCType;
}): string | null {
    if (c.market === 'F') {
        const oc = c.octype ?? 'Auto';
        return oc === 'Auto' || oc === 'New' ? null : '自動停損停利只用於新倉：期貨倉別請選自動或新倉';
    }
    if (c.odd) return '盤中零股暫不支援自動停損停利，請改整股或關閉';
    if (c.creditCond !== 'Cash' || c.daytradeShort) return '自動停損停利只支援現股（不含融資券、借券與當沖先賣）';
    return null;
}

/** Whether triggers can be placed with these conditions at all (null: yes).
 * A trigger keeps the panel's credit condition and goes out with it (#263:
 * 現股, 融資, 融券, 現股當沖先賣 — both engines send them); 借券 neither
 * engine sends. Each side still follows the panel's own rules when clicked
 * (融券 only sells, 當沖先賣 only on a sell: a buy is a cash buy). */
export function triggerConditionProblem(c: { market: FlashMarketKind; creditCond: string; daytradeShort: boolean }): string | null {
    if (c.market !== 'S') return null;
    if (c.creditCond === 'SBLShort' || c.creditCond === 'SBLShortPriceExempt') return TRIGGER_CREDIT_TEXT.sbl;
    return null;
}

/** What an order of `qty` does to a position of `held` (signed, same unit). */
export type PositionEffect = 'open' | 'reduce' | 'reverse';
export function positionEffect(held: number, action: Action, qty: number): PositionEffect {
    const against = held !== 0 && (held > 0) !== (action === 'Buy');
    if (!against) return 'open';
    return qty <= Math.abs(held) ? 'reduce' : 'reverse';
}

/** The trigger condition of a ladder click at `price`, from the price the
 * trigger watches; a string when it cannot be placed there. */
export function clickCondition(price: number, ref: number | null): 'above' | 'below' | string {
    if (ref === null || !Number.isFinite(ref) || ref <= 0) return '這個時段尚未收到成交價，無法判斷觸價方向；可到條件單面板新增觸價單，自己選方向';
    if (Math.abs(price - ref) < 1e-9) return '觸發價等於目前成交價，會立刻觸發；請改用限價或選其他價位';
    return price > ref ? 'above' : 'below';
}

/** A stop sells below / buys above; a take the other way round. */
export const triggerKind = (condition: 'below' | 'above', action: Action): 'stop' | 'take' =>
    (condition === 'below') === (action === 'Sell') ? 'stop' : 'take';

/** 觸價單的預設有效期：條件單設定的「本盤／今日」 */
export function defaultValidity(futures: boolean, now = Date.now()): TriggerValidity {
    const market = futures ? 'futures' : 'stock';
    const type = getConditionalSettings().defaultValidity;
    return { type, until: type === 'session' ? sessionEnd(now, market) : dayEnd(now, market) };
}

/** The send style of a flash trigger. 零股: the engine sends at the price
 * limit (no choice). */
export function triggerSendOf(s: FlashTriggerSend, c: { market: FlashMarketKind; odd: boolean; mktPriceType: 'MKT' | 'MKP'; action: Action }): TriggerSend | undefined {
    if (c.odd) return undefined;
    if (s.type === 'LMT') return { type: 'LMT', ticks: c.action === 'Buy' ? s.ticks : -s.ticks };
    return c.market === 'F' && c.mktPriceType === 'MKP' ? { type: 'MKP' } : undefined;
}

export function triggerSendText(s: FlashTriggerSend, c: { market: FlashMarketKind; odd: boolean; mktPriceType: 'MKT' | 'MKP' }): string {
    if (c.odd) return '零股以漲跌停價限價';
    if (s.type === 'LMT') return s.ticks === 0 ? '觸發價限價' : `觸發價 ± ${s.ticks} 檔限價`;
    return c.market === 'F' && c.mktPriceType === 'MKP' ? '範圍市價' : '市價';
}

/** Entry or protective exit, and the futures position effect it goes out with.
 * Futures opposite and within the position (自動) or 平倉: a protective exit
 * sent as Cover (close only, never blocked by the risk limits).
 * Stocks (#403), only in plain cash (no 融資券, not 當沖先賣):
 * - a buy within today's 當沖先賣 still to cover (`coverRoom`, from the order
 *   and fill reports — not the position projection, #401) is a 回補 exit;
 * - a sell within the cash shares held (`effect` reduce on plain cash rows,
 *   `exitSafe`; unknown holdings are none) is an exit.
 * Everything else is an entry (risk checks apply when it fires). An exit
 * that no longer reduces by the time it fires: the background engine sends
 * a stock exit only against the shares it finds held then; the window
 * engine applies the risk checks to it (`stockExitRoom`). */
export function triggerIntent(c: {
    market: FlashMarketKind;
    octype?: FuturesOCType;
    effect: PositionEffect;
    /** the position rows are plain (one direction, cash for stocks) */
    exitSafe: boolean;
    /** stocks: the side, quantity (order unit) and credit fields it goes out with */
    action?: Action;
    qty?: number;
    credit?: { orderCond?: string; daytradeShort?: boolean };
    /** stocks: today's 當沖先賣 still to cover by a cash buy (order unit) */
    coverRoom?: number;
}): { role: 'entry' | 'exit'; octype?: FuturesOCType } {
    if (c.market === 'F') {
        const oc = c.octype ?? 'Auto';
        if (oc === 'Cover') return { role: 'exit', octype: 'Cover' };
        if (oc === 'Auto' && c.effect === 'reduce' && c.exitSafe) return { role: 'exit', octype: 'Cover' };
        return { role: 'entry', ...(oc !== 'Auto' ? { octype: oc } : {}) };
    }
    const cash = (!c.credit?.orderCond || c.credit.orderCond === 'Cash') && !c.credit?.daytradeShort;
    const qty = c.qty ?? 0;
    if (!cash || !(qty > 0)) return { role: 'entry' };
    if (c.action === 'Buy' && qty <= (c.coverRoom ?? 0)) return { role: 'exit' };
    if (c.action === 'Sell' && c.effect === 'reduce' && c.exitSafe) return { role: 'exit' };
    return { role: 'entry' };
}

/** The position effect that decides 自動停損停利: a futures 新倉 order
 * always opens (a separate position), whatever is held. */
export function protectEffect(effect: PositionEffect, market: FlashMarketKind, octype?: FuturesOCType): PositionEffect {
    return market === 'F' && octype === 'New' ? 'open' : effect;
}

// ---- ladder marks ----

export interface LadderMark {
    id: string;
    side: 'buy' | 'sell';
    price: number;
    quantity: number;
    /** trigger: a pending 觸價單 (dashed); stop / take: protection (solid) */
    kind: 'trigger' | 'stop' | 'take';
    /** a trigger entry that places a bracket when it fills */
    protects: boolean;
    paused: boolean;
    pending: boolean;
    /** click deletes, drag moves (plain triggers only) */
    editable: boolean;
    /** 停損停利用百分比換算（照送單那一刻的觸發價）：可以刪，不能拖曳改觸發價 */
    priceLocked?: boolean;
    background: boolean;
    condition?: 'above' | 'below';
    title: string;
}

export interface MarkScope {
    code: string;
    /** the quote code of a continuous alias (TXFR1 → TXFJ6) */
    aliasOf?: (code: string) => string | undefined;
    account: { account_type: string; broker_id: string; account_id: string } | undefined;
    odd: boolean;
    /** current protection environment; null: unknown (shown regardless) */
    env: string | null;
}

/** The part of a background bracket view the ladder needs. */
export interface ProtectionView {
    id: string;
    quoteCode: string;
    env: string;
    account: { accountType: string; brokerId: string; accountId: string };
    side: 'Buy' | 'Sell';
    stop: number | null;
    take: number | null;
    position: number;
    state: string;
}

const priceKey = (p: number) => p.toFixed(2);

function codeMatches(code: string, s: MarkScope): boolean {
    return code === s.code || s.aliasOf?.(code) === s.code;
}

function accountIs(a: { account_type: string; broker_id: string; account_id: string } | undefined, s: MarkScope): boolean {
    return !!a && !!s.account && a.account_type === s.account.account_type && a.broker_id === s.account.broker_id
        && a.account_id === s.account.account_id;
}

const qtyUnit = (odd: boolean, futures: boolean) => (futures ? '口' : odd ? '股' : '張');

function triggerTitle(t: TriggerOrder, editable: boolean, unit: string, priceLocked = false): string {
    const side = t.action === 'Buy' ? '買' : '賣';
    const cond = t.condition === 'above' ? '≥' : '≤';
    if (t.bracketId) return `${t.kind === 'stop' ? '停損' : '停利'} ${side} ${t.quantity} ${unit} @ ${t.price}（括號單保護；請到條件單面板修改）`;
    const what = t.role === 'entry' ? '觸價單' : t.kind === 'stop' ? '停損觸價' : '停利觸價';
    const state = t.pending ? '・待確認（請到條件單面板處理）' : t.paused ? '・已暫停' : '';
    const credit = triggerCreditText(t);
    const extra = `${credit ? `・${credit}` : ''}${t.bracketPlan ? '・成交後附停損停利' : ''}`;
    const how = !editable ? '\n二擇一／時間條件請到條件單面板處理'
        : priceLocked ? '\n點一下刪除（停損停利照觸發價換算 %，不能拖曳改價）' : '\n點一下刪除・拖曳改觸發價';
    return `${what} 成交價 ${cond} ${t.price} → ${side} ${t.quantity} ${unit}${extra}${state}${how}`;
}

function triggerInScope(t: TriggerOrder, s: MarkScope, futures: boolean): boolean {
    if (t.kind === 'alert' || t.time || !(t.price > 0)) return false;
    if (!codeMatches(t.code, s) || !accountIs(t.account, s)) return false;
    if (!futures && isOddLot(t.orderLot) !== s.odd) return false;
    return !(s.env && t.env && t.env !== s.env);
}

const HOLDING = ['protected', 'exiting', 'needsConfirm'];
function viewInScope(v: ProtectionView, s: MarkScope): boolean {
    // background brackets are whole lots / contracts only
    if (s.odd || !HOLDING.includes(v.state) || v.position <= 0 || !codeMatches(v.quoteCode, s)) return false;
    if (!accountIs({ account_type: v.account.accountType, broker_id: v.account.brokerId, account_id: v.account.accountId }, s)) return false;
    return !(s.env && v.env !== s.env);
}

/** Marks per price key: this panel's account, product, unit and environment. */
export function ladderMarks(triggers: readonly TriggerOrder[], views: readonly ProtectionView[], s: MarkScope, futures: boolean): Map<string, { buy: LadderMark[]; sell: LadderMark[] }> {
    const out = new Map<string, { buy: LadderMark[]; sell: LadderMark[] }>();
    const add = (m: LadderMark) => {
        const key = priceKey(m.price);
        const cur = out.get(key) ?? { buy: [], sell: [] };
        cur[m.side].push(m);
        out.set(key, cur);
    };
    const unit = qtyUnit(s.odd, futures);
    for (const t of triggers) {
        if (!triggerInScope(t, s, futures)) continue;
        const editable = !t.bracketId && !t.group && !t.ocoLock && !t.pending;
        const priceLocked = !!t.bracketPlan?.fromPct;
        add({
            id: t.id,
            side: t.action === 'Buy' ? 'buy' : 'sell',
            price: t.price,
            quantity: t.quantity,
            kind: t.bracketId ? (t.kind === 'take' ? 'take' : 'stop') : 'trigger',
            protects: !!t.bracketPlan,
            paused: !!t.paused,
            pending: !!t.pending,
            editable,
            ...(priceLocked ? { priceLocked } : {}),
            background: t.id.startsWith('bg:'),
            condition: t.condition,
            title: triggerTitle(t, editable, unit, priceLocked),
        });
    }
    // background brackets: their stop / take while they hold a position
    for (const v of views) {
        if (!viewInScope(v, s)) continue;
        const side = v.side === 'Buy' ? 'sell' as const : 'buy' as const;
        const exitWord = side === 'sell' ? '賣' : '買';
        for (const [kind, price] of [['stop', v.stop], ['take', v.take]] as const) {
            if (price === null || !(price > 0)) continue;
            add({ id: `${v.id}:${kind}`, side, price, quantity: v.position, kind, protects: false, paused: false,
                pending: v.state === 'needsConfirm', editable: false, background: true,
                title: `${kind === 'stop' ? '停損' : '停利'} ${exitWord} ${v.position} ${unit} @ ${price}（括號單保護・背景執行；請到條件單面板修改）` });
        }
    }
    return out;
}

/** Quantity under protection for this panel (window bracket legs counted
 * once per bracket, background brackets by the position they hold). */
export function protectedQuantity(triggers: readonly TriggerOrder[], views: readonly ProtectionView[], s: MarkScope, futures: boolean): number {
    const perBracket = new Map<string, number>();
    for (const t of triggers) {
        if (!t.bracketId || !triggerInScope(t, s, futures)) continue;
        perBracket.set(t.bracketId, Math.max(perBracket.get(t.bracketId) ?? 0, t.quantity));
    }
    let n = 0;
    for (const q of perBracket.values()) n += q;
    for (const v of views) if (viewInScope(v, s)) n += v.position;
    return n;
}

/** 附百分比停損停利的觸價單不能改觸發價（百分比是照原本的觸發價換成檔數的） */
export const PCT_PRICE_LOCKED = '停損停利是照原本觸發價換算的百分比，不能改觸發價；請刪除後重新下';

/** Why a trigger cannot be dragged to `price` (null: it can). The new price
 * must stay on the same side of the price it watches (else it fires at once). */
export function dragProblem(m: Pick<LadderMark, 'editable' | 'condition' | 'price' | 'priceLocked'>, price: number, ref: number | null): string | null {
    if (!m.editable) return '這張觸價單請到條件單面板修改';
    if (Math.abs(price - m.price) < 1e-9) return null;
    if (m.priceLocked) return PCT_PRICE_LOCKED;
    if (ref === null) return '這個時段尚未收到成交價，無法確認新觸發價；可到條件單面板修改這張觸價單';
    const cond = clickCondition(price, ref);
    if (cond !== 'above' && cond !== 'below') return cond;
    if (cond !== m.condition) return '不能拖過目前成交價（會立刻觸發）；請刪除後重新設定';
    return null;
}

// ---- 平倉／全刪 also end this product's protection (#216, 2026-10-13) ----

/** The panel's account + product (+ unit for stocks). */
export interface ProtectionScope {
    account: { account_type: string; broker_id: string; account_id: string };
    /** quote and order codes of the panel's product (TXFR1, TXFJ6) */
    codes: string[];
    /** stocks: the unit (null: both — a stock 平倉 closes whole and odd lots) */
    odd: boolean | null;
    /** protection environment; only this server / mode */
    env: string;
}

/** What the selector needs of a window bracket plan. */
export interface WindowPlanLike {
    id: string;
    env: string;
    account: { account_type: string; broker_id: string; account_id: string };
    quoteCode: string;
    orderCode: string;
    orderLot?: string;
    securityType: string;
    dismissed?: boolean;
    live: boolean;
    exit: { status: string; acknowledged?: boolean } | null;
    /** its armed stop / take legs (prices to restore after an unfilled 平倉) */
    legs?: readonly { kind: string; price: number; quantity: number; action: 'Buy' | 'Sell' }[];
    /** its 時間出場 is armed */
    timed?: boolean;
}

export interface ExitLike {
    bracketId?: string;
    triggerId?: string;
    account: { account_type: string; broker_id: string; account_id: string };
    orderCode: string;
    status: string;
    acknowledged?: boolean;
}

export interface BackgroundViewLike {
    programId: string;
    env: string;
    /** its last exit order is still leaving or working */
    exitBusy: boolean;
    levelId: string;
    account: { accountType: string; brokerId: string; accountId: string };
    quoteCode: string;
    orderCode: string;
    state: string;
    canEnd: boolean;
    side?: 'Buy' | 'Sell';
    stop?: number | null;
    take?: number | null;
    position?: number;
}

/** A protection as it was when 平倉 ended it: what to put back for the lots
 * still held when the close does not fill (fixed prices; a trailing stop's
 * current price). */
export interface ProtectionSnapshot {
    /** the exit direction (a long's protection sells) */
    exitAction: 'Buy' | 'Sell';
    stop: number | null;
    take: number | null;
    quantity: number;
    /** stocks: 盤中零股 (quantity in shares) */
    odd?: boolean;
    /** its bracket had a 時間出場, which is not put back */
    timed?: boolean;
}

/** A plain protective stop / take trigger (not a bracket leg, not an entry):
 * one a flash 觸價欄 exit or a restore after an unfilled 平倉 created. */
export interface ExitTriggerLike {
    id: string;
    code: string;
    orderCode?: string;
    env?: string;
    account?: { account_type: string; broker_id: string; account_id: string };
    kind: string;
    role?: string;
    bracketId?: string;
    time?: unknown;
    group?: string;
    pending?: unknown;
    ocoLock?: string;
    action: 'Buy' | 'Sell';
    price: number;
    quantity: number;
    orderLot?: string;
}

export interface ProtectionTargets {
    /** plain protective triggers to remove: single ids and 二擇一 groups (all legs together) */
    triggers?: { single: string[]; groups: string[][] };
    window: string[];
    background: { programId: string; levelId: string }[];
    /** why the protection cannot be ended now (an exit is out or its outcome unknown) */
    blocked: string[];
    /** the protections being ended, for a restore after an unfilled 平倉 */
    snapshots: ProtectionSnapshot[];
}

const sameAccount = (a: { account_type: string; broker_id: string; account_id: string }, s: ProtectionScope) =>
    a.account_type === s.account.account_type && a.broker_id === s.account.broker_id && a.account_id === s.account.account_id;
const exitOut = (status: string, acknowledged?: boolean) =>
    status === 'sending' || status === 'working' || (status === 'unknown' && !acknowledged);

/** The protections 平倉／全刪 end for this panel, and what stops them.
 * An exit in flight or of unknown outcome is never raced: it blocks. */
export function protectionTargets(s: ProtectionScope, plans: readonly WindowPlanLike[], exits: readonly ExitLike[],
    views: readonly BackgroundViewLike[], triggers: readonly ExitTriggerLike[] = []): ProtectionTargets {
    const out: ProtectionTargets = { window: [], background: [], blocked: [], snapshots: [] };
    const inCodes = (...cs: string[]) => cs.some(c => s.codes.includes(c));
    // an exit a plain protective trigger already sent (the trigger is gone
    // then): never close on top of it
    for (const e of exits) {
        if (e.bracketId || !sameAccount(e.account, s) || !inCodes(e.orderCode)) continue;
        if (exitOut(e.status, e.acknowledged)) {
            out.blocked.push(`${e.orderCode} 停損停利觸價單的出場單${e.status === 'unknown' ? '結果未知' : '正在送出或等待成交'}`);
        }
    }
    // plain protective stop / take triggers of this account + product (+ unit)
    const groups = new Map<string, ExitTriggerLike[]>();
    const single: string[] = [];
    for (const t of triggers) {
        if (t.bracketId || t.role === 'entry' || t.time || (t.kind !== 'stop' && t.kind !== 'take')) continue;
        if (!t.account || !sameAccount(t.account, s) || !inCodes(t.code, t.orderCode ?? '') || (t.env && t.env !== s.env)) continue;
        if (s.odd !== null && isOddLot(t.orderLot) !== s.odd) continue;
        if (t.pending || t.ocoLock) { out.blocked.push(`${t.code} 停損停利觸價單待確認或另一邊已觸發`); continue; }
        if (t.group) groups.set(t.group, [...(groups.get(t.group) ?? []), t]); else single.push(t.id);
        const snap: ProtectionSnapshot = { exitAction: t.action, stop: t.kind === 'stop' ? t.price : null, take: t.kind === 'take' ? t.price : null,
            quantity: t.quantity, ...(isOddLot(t.orderLot) ? { odd: true } : {}) };
        // a 二擇一's two legs are one protection
        const twin = t.group ? out.snapshots.find(x => (x as ProtectionSnapshot & { group?: string }).group === t.group) : undefined;
        if (twin) { twin.stop ??= snap.stop; twin.take ??= snap.take; twin.quantity = Math.max(twin.quantity, snap.quantity); }
        else out.snapshots.push(t.group ? Object.assign(snap, { group: t.group }) : snap);
    }
    if (single.length || groups.size) out.triggers = { single, groups: [...groups.values()].map(g => g.map(t => t.id)) };
    for (const p of plans) {
        if (p.dismissed || !p.live || p.env !== s.env || !sameAccount(p.account, s) || !inCodes(p.quoteCode, p.orderCode)) continue;
        if (p.securityType === 'STK' && s.odd !== null && isOddLot(p.orderLot) !== s.odd) continue;
        const legOut = exits.some(e => e.bracketId === p.id && exitOut(e.status, e.acknowledged));
        if ((p.exit && exitOut(p.exit.status, p.exit.acknowledged)) || legOut) {
            out.blocked.push(`${p.quoteCode} 停損停利的出場單${p.exit?.status === 'unknown' || exits.some(e => e.bracketId === p.id && e.status === 'unknown') ? '結果未知' : '正在送出或等待成交'}`);
            continue;
        }
        out.window.push(p.id);
        const legs = p.legs ?? [];
        const stop = legs.find(l => l.kind === 'stop');
        const take = legs.find(l => l.kind === 'take');
        const quantity = Math.max(0, ...legs.map(l => l.quantity));
        const action = (stop ?? take)?.action;
        if (action && quantity > 0) out.snapshots.push({ exitAction: action, stop: stop?.price ?? null, take: take?.price ?? null, quantity,
            ...(p.securityType === 'STK' && isOddLot(p.orderLot) ? { odd: true } : {}), ...(p.timed ? { timed: true } : {}) });
    }
    // background brackets are whole lots / contracts only
    if (s.odd !== true) {
        for (const v of views) {
            const account = { account_type: v.account.accountType, broker_id: v.account.brokerId, account_id: v.account.accountId };
            if (v.env !== s.env || !sameAccount(account, s) || !inCodes(v.quoteCode, v.orderCode)) continue;
            if (v.state === 'done' || v.state === 'handled' || v.state === 'rearmed') continue;
            // the exit order itself, not the display state (unprotected lots outrank 出場中)
            if (v.exitBusy || v.state === 'exiting' || v.state === 'unknown' || !v.canEnd) {
                out.blocked.push(`${v.quoteCode} 停損停利（背景執行）${v.state === 'unknown' ? '的出場單結果未知' : '的出場單正在送出或等待成交'}`);
                continue;
            }
            out.background.push({ programId: v.programId, levelId: v.levelId });
            if (v.side && (v.position ?? 0) > 0 && ((v.stop ?? null) !== null || (v.take ?? null) !== null)) {
                out.snapshots.push({ exitAction: v.side === 'Buy' ? 'Sell' : 'Buy', stop: v.stop ?? null, take: v.take ?? null, quantity: v.position! });
            }
        }
    }
    return out;
}
