// src/lib/execution/background-view.ts — pure mapping between the background
// execution engine (#201 ①-3, desktop, 「背景持續執行（實驗）」) and the
// existing trigger UI. No I/O: background.ts talks to the Tauri host.
//
// One owner per trigger, decided once at creation: a trigger is created
// either in the window's trigger engine (trigger-engine.ts) or as a
// background program — never both, and switching the setting never moves
// one. Rows built here carry `background` and ids prefixed `bg:`, which the
// window's trigger engine never stores, so it can never evaluate or send
// them, and a background command never touches a window trigger.

import { mayNeedSplit } from '../order-split';
import { contractMarket, isWarrantContract } from '../contract-market';
import type { ContractBase, TickBand as ContractTickBand } from '../types/contract';
import { warrantTickTable } from '../warrant-rules';
import type { EndedTrigger, NewTrigger, RestoreReason as TriggerRestoreReason, TriggerOrder, TriggerSend } from '../trigger-engine';
import { accountRef, envKeyOf, programsFromTriggers } from './adapter';
import { isPctProgram } from './background-bracket';
import { bracketEntryWaiting } from './bracket-contract';
import type { Level, OrderProgram, OrderSpec, TickBand } from './model';

export const BACKGROUND_ID_PREFIX = 'bg:';

/** A K 線圖停損停利 (`closeOnly`, chart-exit) run by the background engine:
 * its program id starts with this, so its rows come back as chart exits
 * (they pair with the chart's other side; a new one of the same side
 * replaces them). Nothing else differs: futures go out Cover, a stock sell
 * passes the engine's send-time holding check like any protective trigger. */
export const CHART_EXIT_PROGRAM_PREFIX = 'chart:';

const chartProgramId = (t: Pick<TriggerOrder, 'closeOnly'>, id: string) => (t.closeOnly ? `${CHART_EXIT_PROGRAM_PREFIX}${id}` : id);

export interface BackgroundRef {
    programId: string;
    levelId: string;
}

export type BackgroundTriggerOrder = TriggerOrder & { background: BackgroundRef };

export function isBackgroundId(id: string): boolean {
    return id.startsWith(BACKGROUND_ID_PREFIX);
}

export function backgroundRowId(programId: string, levelId: string): string {
    return `${BACKGROUND_ID_PREFIX}${programId}:${levelId}`;
}

/** Futures / options stop, take and entry triggers (#226: 進場單 with the
 * App's risk checks, 上穿／下穿, 對手價, 市價／範圍市價／觸價後限價, 有效期),
 * with the contract known. Not yet: OCO groups, time orders, a trigger
 * that places a bracket, odd lots, alerts, bracket legs. */
export function backgroundEligible(t: NewTrigger, contract: ContractBase | undefined, inGroup = false): boolean {
    if (t.kind !== 'stop' && t.kind !== 'take') return false;
    // a K 線圖 回補 of today's 當沖先賣 is not a position row the engine can
    // check at send: it stays in this window (its cover room comes from the
    // order reports)
    if (t.closeOnly && t.account?.account_type === 'S' && t.action === 'Buy') return false;
    // #226 options the background engine does not have yet
    if (t.bracketPlan) return false;
    // 時間條件: 指定時間送單 at market / range market, or 收盤前平倉 (futures)
    if (t.time && (t.group || (t.time.kind === 'send' && t.send?.type === 'LMT'))) return false;
    // 二擇一 legs go together (backgroundGroupEligible)
    if (!inGroup && (t.group || t.ocoMode)) return false;
    // #226 step 5: stocks too — 整股 and 盤中零股 (shares); warrants (WRT, or a
    // STK-labelled warrant code) whole lots only
    if (t.bracketId || (t.orderLot && t.orderLot !== 'Common' && t.orderLot !== 'IntradayOdd')) return false;
    if (!t.env || !t.orderCode) return false;
    if (t.account?.account_type === 'S') {
        if (isWarrantContract(contract)) return !t.orderLot || t.orderLot === 'Common';
        return contract?.security_type === 'STK';
    }
    if (t.account?.account_type !== 'F' || (t.orderLot && t.orderLot !== 'Common')) return false;
    // 自動拆單: the engine sends one order only; a condition that may need several stays here
    if (contract && t.time?.kind !== 'flatten' && mayNeedSplit(contract, { quantity: t.quantity, market: (t.send?.type ?? 'MKT') === 'MKT' })) return false;
    return contract?.security_type === 'FUT' || contract?.security_type === 'OPT';
}

/** The stock tick table (TWSE / TPEx; ETFs, codes 00…, their own). */
export function stockTickTable(code: string): TickBand[] {
    return code.startsWith('00')
        ? [{ min: 0, max: 50, tick: 0.01 }, { min: 50, max: null, tick: 0.05 }]
        : [{ min: 0, max: 10, tick: 0.01 }, { min: 10, max: 50, tick: 0.05 }, { min: 50, max: 100, tick: 0.1 },
            { min: 100, max: 500, tick: 0.5 }, { min: 500, max: 1000, tick: 1 }, { min: 1000, max: null, tick: 5 }];
}

const isMarket = (c: ContractBase) => contractMarket(c.security_type) !== null;

/** The engine's security type: stocks and warrants trade on a securities
 * account (a warrant keeps WRT; the engine also reads a STK-labelled
 * warrant code as a warrant). */
type EngineSecurityType = OrderProgram['binding']['contract']['securityType'];
const engineSecurityType = (c: ContractBase): EngineSecurityType => c.security_type as EngineSecurityType;
const isStock = (c: ContractBase) => contractMarket(c.security_type) === 'S';

/** The contract's tick-size table for the engine: the server's bands of
 * its tick rule (`bands`), else its one fixed tick; null when neither is
 * known (nothing can be priced in ticks then). */
export function tickTableOf(contract: ContractBase & { tick_rule?: string; tick?: number },
    bands: readonly ContractTickBand[] | undefined): TickBand[] | null {
    // a warrant has its own table (the engine uses it whatever is sent)
    if (isWarrantContract(contract)) return warrantTickTable();
    if (contract.security_type === 'STK') return stockTickTable(contract.code);
    if (contract.tick_rule) return bands && bands.length ? bands.map(b => ({ min: b.min, max: b.max, tick: b.tick })) : null;
    const tick = Number(contract.tick);
    return Number.isFinite(tick) && tick > 0 ? [{ min: 0, max: null, tick }] : null;
}

/** #263 the trigger's credit condition as the engine's (absent: 現股; one
 * the engine does not know goes as written and the engine refuses it). */
function stockCondOf(credit: Pick<TriggerOrder, 'orderCond'>): NonNullable<OrderSpec['stockCond']> {
    return (credit.orderCond ?? 'Cash') as NonNullable<OrderSpec['stockCond']>;
}

/** The order a firing trigger sends, by its send style (#226); stocks 整股
 * or 盤中零股 (零股: always ROD — at market it goes out as a limit at the
 * price limit), with the credit condition the trigger was created with
 * (#263: 現股, 融資, 融券, 現股當沖先賣). */
function sendOrder(base: OrderSpec, send: TriggerSend | undefined, stockLot?: 'Common' | 'IntradayOdd',
    credit: Pick<TriggerOrder, 'orderCond' | 'daytradeShort'> = {}): OrderSpec {
    const octype = base.octype && !stockLot ? { octype: base.octype } : {};
    const stock = stockLot ? { stockCond: stockCondOf(credit), stockLot, ...(credit.daytradeShort ? { daytradeShort: true } : {}) } : {};
    const odd = stockLot === 'IntradayOdd';
    if (!send || send.type === 'MKT') return { priceType: 'MKT', timeInForce: odd ? 'ROD' : 'IOC', ...octype, ...stock };
    if (send.type === 'MKP') return { priceType: 'MKP', timeInForce: 'IOC', ...octype };
    return { priceType: 'LMT', timeInForce: 'ROD', ...octype, ...stock };
}

/** #226 時間條件: 指定時間送單 (an opening order: risk checks) or 收盤前平倉
 * (全平並取消 of the product / account, run by the engine at the time). */
function programForTimeTrigger(t: TriggerOrder, contract: ContractBase): OrderProgram | null {
    if (!t.time || !isMarket(contract)) return null;
    const flatten = t.time.kind === 'flatten';
    // a flatten closes whatever is held: its own quantity is unused
    const p = programsFromTriggers([{ ...t, quantity: flatten ? 1 : t.quantity }])[0];
    const lv = p?.levels[0];
    if (!p || !lv || p.levels.length !== 1) return null;
    const stockLot = isStock(contract) ? (t.orderLot === 'IntradayOdd' ? 'IntradayOdd' as const : 'Common' as const) : undefined;
    const order: OrderSpec = flatten ? { priceType: 'MKT', timeInForce: 'IOC' } : sendOrder({ priceType: 'MKT' }, t.send, stockLot);
    const entry = { type: 'time' as const, at: t.time.at, order, ...(t.time.kind === 'flatten' ? { flatten: t.time.scope } : {}) };
    const at = t.createdAt ?? Date.now();
    return { ...p, binding: { ...p.binding, contract: { ...p.binding.contract, securityType: engineSecurityType(contract) } },
        levels: [{ ...lv, entry, recross: [] }], ...(t.role === 'entry' && !flatten ? { opens: true } : {}), createdAt: at, updatedAt: at };
}

/** #226 二擇一: both legs (same group, environment, account and contract,
 * a known mode) run in the background, or neither. #403 the legs must also
 * share their role: the program has one `opens`, so a 二擇一 mixing an
 * entry leg with an exit leg (a 條件單 panel breakout buy and a sell of
 * shares held) stays in the window, where each leg keeps its own. */
export function backgroundGroupEligible(legs: readonly NewTrigger[], contract: ContractBase | undefined): boolean {
    const [first] = legs;
    if (!first?.group || legs.length < 2) return false;
    const mode = first.ocoMode ?? 'trigger';
    if (mode !== 'trigger' && mode !== 'fill') return false;
    if (legs.some(l => (l.role === 'entry') !== (first.role === 'entry'))) return false;
    return legs.every(l => l.group === first.group && (l.ocoMode ?? 'trigger') === mode && l.env === first.env
        && l.orderCode === first.orderCode && l.account?.account_id === first.account?.account_id
        && l.account?.broker_id === first.account?.broker_id && backgroundEligible(l, contract, true));
}

/** The one program a 二擇一 becomes: one level per leg; the first leg that
 * fires decides (`trigger`: ends the others; `fill`: they wait for its final
 * fills and lose exactly that — a limit goes out IOC so the order ends by
 * itself). Null: a leg is not mappable. */
export function programForNewGroup(legs: readonly TriggerOrder[], contract: ContractBase, tickTable: TickBand[] | null = null): OrderProgram | null {
    const first = legs[0];
    const made = legs.map(l => programForNewTrigger(l, contract, tickTable));
    if (!first?.group || made.some(p => !p)) return null;
    const programs = made as OrderProgram[];
    const fill = (first.ocoMode ?? 'trigger') === 'fill';
    const levels = programs.map(p => {
        const lv = p.levels[0]!;
        if (!fill || lv.entry.type !== 'touch' || lv.entry.order.priceType !== 'LMT') return lv;
        return { ...lv, entry: { ...lv.entry, order: { ...lv.entry.order, timeInForce: 'IOC' as const } } };
    });
    return { ...programs[0]!, id: chartProgramId(first, `grp:${first.group}:${first.id}`), levels, ocoLevels: true,
        ...(fill ? { ocoMode: 'fill' as const } : {}),
        ...(programs.some(p => p.opens) ? { opens: true } : {}) };
}

/** The program a new stop / take / entry trigger becomes (null: not
 * mappable — e.g. a limit in ticks without a tick table). */
export function programForNewTrigger(t: TriggerOrder, contract: ContractBase, tickTable: TickBand[] | null = null): OrderProgram | null {
    if (t.time) return programForTimeTrigger(t, contract);
    const p = programsFromTriggers([t])[0];
    if (!p || !isMarket(contract)) return null;
    const lv = p.levels[0];
    if (!lv || lv.entry.type !== 'touch' || p.levels.length !== 1) return null;
    const stockLot = isStock(contract) ? (t.orderLot === 'IntradayOdd' ? 'IntradayOdd' as const : 'Common' as const) : undefined;
    const ticks = t.send?.type === 'LMT' ? t.send.ticks : null;
    if (ticks !== null && ticks !== 0 && !tickTable) return null;
    // a chart stop / take only closes: futures always Cover
    const base = t.closeOnly && !stockLot ? { ...lv.entry.order, octype: 'Cover' as const } : lv.entry.order;
    const entry = {
        ...lv.entry,
        order: sendOrder(base, t.send, stockLot, t),
        ...(t.cross ? { cross: true } : {}),
        // 對手價: a sell watches the best bid, a buy the best ask; 零股: its trades
        ...(stockLot === 'IntradayOdd' ? { feed: 'odd' as const }
            : t.source === 'opposite' ? { feed: t.action === 'Sell' ? 'bid' as const : 'ask' as const } : {}),
        ...(ticks !== null ? { limitTicks: ticks } : {}),
        ...(t.validity ? { validity: { type: t.validity.type, until: t.validity.until } } : {}),
    };
    const at = t.createdAt ?? Date.now();
    return { ...p, id: chartProgramId(t, p.id), binding: { ...p.binding, contract: { ...p.binding.contract, securityType: engineSecurityType(contract) } },
        levels: [{ ...lv, entry, recross: [] }],
        ...(t.role === 'entry' ? { opens: true } : {}),
        ...(tickTable ? { tickTable } : {}),
        createdAt: at, updatedAt: at };
}

const restoreReason = (p: OrderProgram, r: string | undefined): TriggerRestoreReason =>
    r === 'disconnect' || r === 'env' ? r
        // a trigger turned back on in a new session (contract v2) starts with a resume check
        : r === 'resume' ? (p.id.startsWith('rearm:') ? 'rearm' : 'resume') : 'restart';

/** A stop sells below / buys above; a take the other way round. */
const kindOf = (condition: 'below' | 'above', action: 'Buy' | 'Sell'): 'stop' | 'take' =>
    (condition === 'below') === (action === 'Sell') ? 'stop' : 'take';

function row(p: OrderProgram, lv: Level): BackgroundTriggerOrder | null {
    if (lv.entry.type === 'time') return timeRow(p, lv);
    if (lv.entry.type !== 'touch') return null;
    const e = lv.entry;
    const b = p.binding;
    // an order whose outcome is unknown is decided on the 委託待確認 card
    const pending = lv.phase === 'needsConfirm' && lv.pending && lv.pending.reason !== 'unknownNotSent'
        ? { price: lv.pending.price ?? e.price, at: lv.pending.ts, reason: restoreReason(p, lv.pending.reason) }
        : undefined;
    if (lv.phase !== 'idle' && !pending) return null;
    // #226 options, shown as the window shows them
    const send: TriggerSend | undefined = e.order.priceType === 'MKP' ? { type: 'MKP' }
        : e.order.priceType === 'LMT' ? { type: 'LMT', ticks: e.limitTicks ?? 0 } : undefined;
    return {
        id: backgroundRowId(p.id, lv.id),
        code: b.contract.quoteCode,
        condition: e.condition,
        price: e.price,
        action: lv.side,
        quantity: lv.qty,
        kind: kindOf(e.condition, lv.side),
        env: envKeyOf(b),
        account: accountRef(b.account),
        orderCode: b.contract.orderCode,
        createdAt: p.createdAt,
        ...(pending ? { pending } : {}),
        ...(lv.recross.includes('entry') ? { awaitingRecross: true } : {}),
        ...(p.status === 'paused' ? { paused: true } : {}),
        ...(p.opens ? { role: 'entry' as const } : {}),
        ...(e.cross ? { cross: true } : {}),
        ...(e.feed === 'bid' || e.feed === 'ask' ? { source: 'opposite' as const } : {}),
        ...(e.order.stockLot === 'IntradayOdd' ? { orderLot: 'IntradayOdd' as const } : {}),
        // #263 the credit condition it goes out with (kept by a modify)
        ...(e.order.stockCond && e.order.stockCond !== 'Cash' ? { orderCond: e.order.stockCond } : {}),
        ...(e.order.daytradeShort ? { daytradeShort: true } : {}),
        ...(send ? { send } : {}),
        ...(e.validity ? { validity: { type: e.validity.type, until: e.validity.until } } : {}),
        // 二擇一: one group per program; a waiting side names the row it waits for
        ...(p.ocoLevels ? { group: p.id, ocoMode: p.ocoMode === 'fill' ? 'fill' as const : 'trigger' as const } : {}),
        ...(lv.ocoLock ? { ocoLock: backgroundRowId(p.id, lv.ocoLock) } : {}),
        // a K 線圖停損停利: futures Cover (kept by a modify)
        ...(p.id.startsWith(CHART_EXIT_PROGRAM_PREFIX) ? { closeOnly: true as const,
            ...(e.order.octype === 'Cover' ? { octype: 'Cover' as const } : {}) } : {}),
        background: { programId: p.id, levelId: lv.id },
    };
}

/** A background 時間條件 as the window shows it (armed only). */
function timeRow(p: OrderProgram, lv: Level): BackgroundTriggerOrder | null {
    const e = lv.entry;
    if (e.type !== 'time' || lv.phase !== 'idle') return null;
    const b = p.binding;
    return {
        id: backgroundRowId(p.id, lv.id),
        code: b.contract.quoteCode,
        condition: 'below',
        price: 0,
        action: lv.side,
        quantity: e.flatten ? 0 : lv.qty,
        kind: 'stop',
        env: envKeyOf(b),
        account: accountRef(b.account),
        orderCode: b.contract.orderCode,
        createdAt: p.createdAt,
        time: e.flatten ? { kind: 'flatten', at: e.at, scope: e.flatten } : { kind: 'send', at: e.at },
        ...(e.order.priceType === 'MKP' ? { send: { type: 'MKP' as const } } : {}),
        ...(e.order.stockLot === 'IntradayOdd' ? { orderLot: 'IntradayOdd' as const } : {}),
        ...(p.opens ? { role: 'entry' as const } : {}),
        ...(p.status === 'paused' ? { paused: true } : {}),
        background: { programId: p.id, levelId: lv.id },
    };
}

/** Armed (or 待確認) background triggers as trigger rows: the pending list
 * and the chart lines. Fired, finished or stopped ones are not triggers any
 * more (their orders show in the orders list), like a fired window trigger. */
export function triggerRowsFromPrograms(programs: readonly OrderProgram[]): BackgroundTriggerOrder[] {
    const out: BackgroundTriggerOrder[] = [];
    for (const p of programs) {
        if (p.status === 'stopped' || p.status === 'stopping') continue;
        if (p.kind === 'bracket') {
            // #226 a bracket whose 觸價 entry did not fire yet is a trigger
            // carrying its plan, as in this window
            const e = bracketEntryWaiting(p);
            const r = e ? row(p, e) : null;
            if (r) out.push({ ...r, bracketPlan: planOf(p) });
            continue;
        }
        if (p.kind !== 'trigger') continue;
        for (const lv of p.levels) {
            const r = row(p, lv);
            if (r) out.push(r);
        }
    }
    return out;
}

/** How the order of a background condition that went off stands, as a line
 * for 已結束（今日）. `ok`: nothing for the user to check. */
export const BG_ORDER_TEXT = {
    sending: '委託送出中',
    working: '委託已送出',
    filled: '全部成交',
    partial: '部分成交',
    unfilled: '委託未成交，已結束',
    rejected: '委託被拒絕',
    notSent: '委託未送出',
    unknown: '委託結果不明，請核對委託',
    checked: '委託結果不明，已人工核對',
} as const;

/** An engine code is not for the user; the App's and the broker's text is. */
const readable = (detail: string | null) => (detail && !/^[A-Za-z][\w.:-]*$/.test(detail) ? `：${detail}` : '');

function orderResult(lv: Level): string | null {
    const slot = lv.orders.filter(o => o.role === 'entry').at(-1);
    if (!slot) return null;
    const fill = `${slot.filled}/${slot.qty}`;
    if (slot.status === 'notSent') return `${BG_ORDER_TEXT.notSent}${readable(slot.detail)}`;
    if (slot.acknowledged) return BG_ORDER_TEXT.checked;
    if (slot.status === 'unknown') return lv.phase === 'done' || lv.phase === 'disabled' ? BG_ORDER_TEXT.checked : BG_ORDER_TEXT.unknown;
    if (slot.status === 'filled') return `${BG_ORDER_TEXT.filled} ${fill}`;
    if (slot.status === 'pendingSubmit') return BG_ORDER_TEXT.sending;
    if (slot.status === 'working') return slot.filled > 0 ? `${BG_ORDER_TEXT.working} ${fill}` : BG_ORDER_TEXT.working;
    // without `rejected` a refusal with a reason cannot be told from a cancel: 未成交 and the reason
    if (slot.filled === 0 && (slot.rejected || slot.detail === 'failed')) return `${BG_ORDER_TEXT.rejected}${readable(slot.detail)}`;
    return slot.filled > 0 ? `${BG_ORDER_TEXT.partial} ${fill}，其餘已結束` : `${BG_ORDER_TEXT.unfilled}${readable(slot.detail)}`;
}

/** The order went out and nothing went wrong with it. */
export const backgroundResultOk = (detail: string | undefined): boolean =>
    !detail || !([BG_ORDER_TEXT.partial, BG_ORDER_TEXT.unfilled, BG_ORDER_TEXT.rejected, BG_ORDER_TEXT.notSent, BG_ORDER_TEXT.unknown, BG_ORDER_TEXT.checked] as const)
        .some(t => detail.startsWith(t));

type Ended = Omit<EndedTrigger, 'id'>;

function endedFlatten(lv: Level, at: number, dueAt: number): Omit<Ended, 'trigger'> | null {
    if (lv.phase !== 'done') return null;
    if (lv.detail === 'flattenStarted') return { at, reason: 'fired', detail: '時間到，全平並取消' };
    // stopped before its time: by another 全平並取消 that covers it
    if (lv.detail === 'stopped' && at < dueAt) return { at, reason: 'cancelled' };
    return { at, reason: 'expired', detail: lv.detail === 'timeMissed' ? TIME_MISSED_TEXT : '時間到了但沒有輪到執行，沒有送出' };
}

const TIME_MISSED_TEXT = '時間已過（App 當時沒有執行或連線中斷），沒有送出';

function endedOrder(lv: Level, at: number): Omit<Ended, 'trigger'> | null {
    // it went off: listed from the moment its order goes out, then updated
    const result = orderResult(lv);
    if (result) return { at, reason: 'fired', detail: result };
    if (lv.phase !== 'done' && lv.phase !== 'disabled') return null;
    switch (lv.detail) {
        case 'ocoCancelled': return { at, reason: 'oco' };
        case 'ocoFilled': return { at, reason: 'oco', detail: '另一邊的成交已達這一邊的數量' };
        case 'expired': return { at, reason: 'expired' };
        case 'timeMissed': return { at, reason: 'expired', detail: TIME_MISSED_TEXT };
        case 'noTickTable': return { at, reason: 'fired', detail: `${BG_ORDER_TEXT.notSent}：跳動點級距尚未取得，無法計算限價` };
        case 'cancelled': return { at, reason: 'cancelled', detail: '待確認時取消，沒有送單' };
        default: return { at, reason: 'cancelled' };
    }
}

/** 觸價單、二擇一、指定時間（送單／收盤前平倉） the engine is through with, for
 * 已結束（今日）: the main window drops a finished program from the engine
 * right after, so what it was is kept there. Still armed: not in here. */
export function endedConditions(programs: readonly OrderProgram[]): Ended[] {
    return programs.flatMap(p => p.kind !== 'trigger' ? [] : p.levels.flatMap((lv): Ended[] => {
        const e = lv.entry;
        const end = e.type === 'time' && e.flatten ? endedFlatten(lv, p.updatedAt, e.at) : endedOrder(lv, p.updatedAt);
        const shown = end && row(p, { ...lv, phase: 'idle' });
        if (!shown) return [];
        const { background: _ref, paused: _paused, awaitingRecross: _recross, ocoLock: _lock, ...trigger } = shown;
        return [{ trigger, ...end }];
    }));
}

/** The plan of a panel bracket's tiers (as the panel created it). */
export function planOf(p: OrderProgram): NonNullable<TriggerOrder['bracketPlan']> {
    const tiers = p.levels.filter(lv => lv.entry.type === 'tier')
        .sort((a, b) => (a.entry.type === 'tier' ? a.entry.index : 0) - (b.entry.type === 'tier' ? b.entry.index : 0));
    const rules = tiers.map(t => t.rules).find(Boolean);
    const trail = tiers.map(t => t.rules?.trail).find(Boolean);
    const be = rules?.breakeven;
    return {
        // 用百分比換算的（本機記的）：觸發價不能改
        ...(isPctProgram(p.id) ? { fromPct: true } : {}),
        tiers: tiers.map(t => ({ quantity: t.qty, takeTicks: t.rules?.takeTicks ?? null })),
        stopTicks: rules?.stopTicks ?? 0,
        trail: trail ? { activateTicks: trail.activateTicks, distanceTicks: trail.distanceTicks, stepTicks: trail.stepTicks } : null,
        breakeven: be ? { afterTier: be.afterTier, offsetTicks: be.offsetTicks } : null,
    };
}

/** Safe to drop: nothing working, no unknown outcome, no position, and
 * stopped or every level done / disabled. */
export function programFinished(p: OrderProgram): boolean {
    // an order of unknown outcome stays until the 委託待確認 card decides it
    const busy = p.levels.some(lv => lv.position > 0 || lv.unprotected > 0 || lv.pending?.reason === 'unknownNotSent' || lv.orders.some(o =>
        o.status === 'pendingSubmit' || o.status === 'working' || (o.status === 'unknown' && !o.acknowledged)));
    if (busy) return false;
    return p.status === 'stopped' || p.levels.every(lv => lv.phase === 'done' || lv.phase === 'disabled');
}
