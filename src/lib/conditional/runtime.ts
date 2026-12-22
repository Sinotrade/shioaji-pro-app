// src/lib/conditional/runtime.ts — panel-wide actions of the 條件單管理面板
// (#226): 全部暫停／全部恢復 and 全平並取消 (also run by a 收盤前平倉 time
// order in the executing main window). Every step goes through the engine
// that owns the order.

import { dismissBracket, getBrackets } from '../bracket';
import { isLive } from '../bracket-core';
import { beginWindowFlatten, endWindowFlatten, flattenPausedCloses, getBackgroundPrograms, keepWindowFlatten, stillHoldingFlatten, markBackgroundHandled, pauseBackgroundProgram,
    resumeBackgroundProgram } from '../execution/background';
import { bracketViews } from '../execution/bracket-contract';
import { readWithin } from '../cancel-verification';
import { ensureContract, getCachedContract } from '../contracts-cache';
import { currentProtectionEnv } from '../protection-env';
import { secretMoney } from '../privacy';
import { SHARED_ORDERS_PARTIAL } from '../shared-order';
import { notify } from '../trade';
import { getDisplayTriggers, getExits, onTimedFlatten, removeTriggerStrict, setTriggerGroup, setTriggerPaused, type TriggerOrder } from '../trigger-engine';
import type { AccountRef } from '../bracket-core';
import { executeFlatten, inScope, quantityText, type FlattenResult, type FlattenScope } from './flatten';
import { recordFlattenLeftovers } from './flatten-leftovers';
export { remainingScopes } from './flatten-text';
import { getConditionalSettings } from './settings';
import { openUnknownExits } from './unknown-exits';

const codesOf = (t: Pick<TriggerOrder, 'code' | 'orderCode'>) => [t.code, t.orderCode].filter((c): c is string => !!c);

/** A product this run leaves alone: the result of its last close is not known (#585). */
type LeftAlone = (account: AccountRef, code: string) => boolean;
const none: LeftAlone = () => false;
const closeUnknown = (where: string) => `前一張委託的結果不明或尚未結束，未刪單也未平倉；請核對委託與持倉${where}；急需平倉請用持倉或下單面板`;
const CLOSE_UNKNOWN = closeUnknown('（「委託待確認」有列出的，請在那裡處理）');
/** A trigger order of this window: decided in its own row there. */
const EXIT_UNKNOWN = closeUnknown('，再到條件單管理按那一筆的「我已核對」');

/** The product a trigger orders. One saved without it: its real month is looked
 * up; not known, the code itself (it is then stopped like the others — left
 * armed it could open a position in a product that was closed). */
async function orderCodeOf(t: Pick<TriggerOrder, 'code' | 'orderCode'>): Promise<string> {
    if (t.orderCode) return t.orderCode;
    const c = getCachedContract(t.code) ?? await readWithin(ensureContract(t.code), 3000).catch(() => null);
    return c?.target_code || c?.code || t.code;
}

/** Step 1 of 全平並取消: stop every conditional order in scope (those of an
 * account `canClose` refuses, or that order a product `left` alone, stay:
 * nothing of it will be closed). */
export async function stopConditionalInScope(scope: FlattenScope, canClose: (account: AccountRef) => boolean = () => true, left = none): Promise<{ stopped: number; failed: string[] }> {
    let stopped = 0;
    const failed: string[] = [];
    const tryDo = async (what: string, fn: () => Promise<unknown>) => {
        try { await fn(); stopped += 1; } catch (e) { failed.push(`${what}：${e instanceof Error ? e.message : String(e)}`); }
    };
    const groups = new Map<string, string[]>();
    const now = Date.now();
    // looked up side by side: the engine waits for the whole answer only so long
    const codes = new Map(left === none ? [] : await Promise.all(getDisplayTriggers()
        .filter(t => !t.orderCode && codesOf(t).some(c => inScope(scope, t.account, c)))
        .map(async t => [t.id, await orderCodeOf(t)] as const)));
    for (const t of getDisplayTriggers()) {
        // a due 收盤前平倉 waits for its turn: it still runs after this one (#571)
        if (t.time?.kind === 'flatten' && !t.paused && t.time.at <= now) continue;
        if (t.bracketId || !codesOf(t).some(c => inScope(scope, t.account, c)) || (t.account && !canClose(t.account))) continue;
        if (left !== none && t.account && left(t.account, t.orderCode ?? codes.get(t.id) ?? t.code)) continue;
        // 二擇一: both legs in one step, so neither can fire in between
        if (t.group) { groups.set(`${t.env}|${t.group}`, [...(groups.get(`${t.env}|${t.group}`) ?? []), t.id]); continue; }
        await tryDo(`${t.code} 觸價單`, () => removeTriggerStrict(t.id));
    }
    for (const ids of groups.values()) {
        try { await setTriggerGroup(ids, 'remove'); stopped += ids.length; } catch (e) { failed.push(`二擇一：${e instanceof Error ? e.message : String(e)}`); }
    }
    for (const p of getBrackets()) {
        if (p.dismissed || !isLive(p) || !(inScope(scope, p.account, p.orderCode) || inScope(scope, p.account, p.quoteCode)) || (p.account && (!canClose(p.account) || left(p.account, p.orderCode)))) continue;
        await tryDo(`${p.quoteCode} 括號單`, () => dismissBracket(p.id));
    }
    for (const v of bracketViews(getBackgroundPrograms())) {
        const account = { account_type: v.account.accountType, broker_id: v.account.brokerId, account_id: v.account.accountId };
        if (!(inScope(scope, account, v.orderCode) || inScope(scope, account, v.quoteCode))) continue;
        const ended = v.state === 'done' || v.state === 'handled' || v.state === 'rearmed';
        if (ended || !canClose(account) || left(account, v.orderCode)) continue;
        // still tracking but cannot be ended now (an order is leaving): not stopped
        if (!v.actions.markHandled) { failed.push(`${v.quoteCode} 括號單正在送單，暫時無法停止`); continue; }
        await tryDo(`${v.quoteCode} 括號單`, () => markBackgroundHandled(v.programId, v.levelId));
    }
    return { stopped, failed };
}

export function flattenSummary(r: FlattenResult): string {
    const parts = [
        `停止條件單 ${r.stopped} 張`,
        `刪除委託 ${r.cancelled} 筆`,
        ...r.gone ? [`另有 ${r.gone} 筆已不在市場上（可能已成交或已取消）`] : [],
        // 平倉量／剩餘量＝持倉數量：遮金額時不露，畫面渲染時可重遮（#268）
        r.sent.length ? `送出平倉 ${r.sent.map(s => `${s.code} ${s.action === 'Buy' ? '買' : '賣'} ${secretMoney(quantityText(s.market, s.quantity))}`).join('、')}` : r.notSent.length ? '未確認平倉' : r.cancelFailed.length || r.skipped.length ? '未送出平倉單' : r.noTrade?.length ? '可交易的帳戶沒有需要平倉的部位' : '沒有需要平倉的部位',
    ];
    const problems = [
        ...remainingText(r),
        ...r.cancelFailed, ...r.notSent, ...r.skipped, ...r.noTrade ?? [],
        ...r.ordersMayBePartial ? [SHARED_ORDERS_PARTIAL] : []];
    // every conditional order in scope was stopped first (also by an earlier run): nothing protects what is left
    // (except of a product left alone, which keeps its own)
    const kept = r.leftAlone?.length ?? 0;
    const open = r.cancelFailed.length + r.notSent.length - kept + r.skipped.length + r.remaining.length > 0;
    if (open && (!r.stopFailed || r.stopped)) problems.unshift(`${r.stopFailed ? '部分停損停利已停止' : `${kept ? '除結果不明的商品外，' : ''}剩餘部位沒有停損停利`}，請立即核對持倉並手動處理`);
    return `${parts.join('；')}${problems.length ? `。需要你處理：${problems.join('；')}` : ''}`;
}

/** 「2330 仍有 7 張未平倉」 per product read back after sending. */
export function remainingText(r: Pick<FlattenResult, 'remaining'>): string[] {
    return (r.remaining ?? []).map(o => o.unconfirmed
        ? `${o.code} 平倉結果未能確認，請到持倉核對`
        : `${o.code} 仍有 ${o.action === 'Sell' ? '多單' : '空單'} ${secretMoney(quantityText(o.market, o.quantity))} 未平倉`);
}

export const IN_FLIGHT_WAIT_MS = 10_000;
/** A conditional order that already fired is sending its order: wait for its answer. */
export async function waitInFlight(scope: FlattenScope, maxMs = IN_FLIGHT_WAIT_MS, left = none): Promise<boolean> {
    const busy = () => getExits().some(e => e.status === 'sending' && inScope(scope, e.account, e.orderCode) && !(e.account && left(e.account, e.orderCode)))
        // background programs: an order still leaving
        || getBackgroundPrograms().some(p => {
            const a = p.binding.account;
            const account = { account_type: a.accountType, broker_id: a.brokerId, account_id: a.accountId };
            return (inScope(scope, account, p.binding.contract.orderCode) || inScope(scope, account, p.binding.contract.quoteCode))
                && !left(account, p.binding.contract.orderCode)
                && p.levels.some(lv => lv.orders.some(o => o.status === 'pendingSubmit'));
        });
    const until = Date.now() + maxMs;
    while (busy()) {
        if (Date.now() >= until) return false;
        await new Promise(r => setTimeout(r, 200));
    }
    return true;
}

let flattening = false;
/** Another 全平並取消 is running: nothing was done. */
class FlattenBusy extends Error {}
/** Only the product of this one keeps it from running (#585). */
class FlattenPaused extends FlattenBusy {}
const BUSY = '全平並取消正在執行（可能在其他視窗），請等它完成';
/** One at a time across every window of this App (two runs could read the
 * same holdings and both close them). */
async function exclusively<T>(fn: () => Promise<T>): Promise<T> {
    if (flattening) throw new FlattenBusy(BUSY);
    flattening = true;
    try {
        const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
        if (!locks?.request) return await fn();
        let ran = false;
        const out = await locks.request('sj-pro-flatten', { ifAvailable: true }, async lock => {
            if (!lock) return undefined;
            ran = true;
            return await fn();
        });
        if (!ran) throw new FlattenBusy(BUSY);
        return out as T;
    } finally {
        flattening = false;
    }
}

/** Closes whose outcome a run here did not learn, and when. */
let unsettled: { account: AccountRef; code: string; at: number }[] = [];
/** When the background engine's last had the hold: the positions may lag its fills. */
let engineBusyAt = 0;
/** The same per product: when a close of it last had no result (#585). */
let pausedSeen: { account: AccountRef; code: string; at: number }[] = [];
export const FLATTEN_SETTLE_MS = 3000;
/** A close of unknown result also counts for a 收盤前平倉 set this soon after it. */
const UNKNOWN_CLOSE_MS = 30_000;

export function runFlatten(scope: FlattenScope): Promise<FlattenResult> {
    return flattenNow(scope) as Promise<FlattenResult>; // only a 收盤前平倉 can be off
}

/** `timed`: a 收盤前平倉 set for `at`; `begin` as in onTimedFlatten (null: resolves null, nothing done). */
async function flattenNow(scope: FlattenScope, timed?: { at: number; begin: () => number | null }): Promise<FlattenResult | null> {
    let env = currentProtectionEnv();
    const r = await exclusively(async () => {
        // one 全平並取消 at a time with the background engine's 收盤前平倉 too
        if (!(await beginWindowFlatten())) {
            engineBusyAt = Date.now();
            throw new FlattenBusy('背景執行的收盤前平倉正在執行（或它的平倉單尚未結束），請等它完成');
        }
        keepWindowFlatten();
        let out: FlattenResult | undefined;
        try {
            // a product with a close whose result is not known is left alone;
            // one of just that product does not run (a 收盤前平倉 waits)
            const same = (u: { account: AccountRef; code: string }, account: AccountRef, code: string) => u.code === code
                && inScope({ type: 'account', account }, u.account, code);
            const seen = Date.now();
            // also a trigger order of this window whose result is not known, as
            // the background engine's 收盤前平倉 does
            const now = [...flattenPausedCloses().map(p => ({ ...p, why: CLOSE_UNKNOWN })),
                ...openUnknownExits(getExits(), env).map(e => ({ account: e.account, code: e.orderCode, why: EXIT_UNKNOWN }))]
                .filter((p, i, all) => all.findIndex(q => same(q, p.account, p.code)) === i);
            const paused = now.filter(p => inScope(scope, p.account, p.code));
            pausedSeen = [...pausedSeen.filter(s => seen - s.at < FLATTEN_SETTLE_MS && !now.some(p => same(p, s.account, s.code))),
                ...now.map(({ account, code }) => ({ account, code, at: seen }))];
            if (paused.length && scope.type === 'code' && scope.account) throw new FlattenPaused(`${paused[0]!.code} ${paused[0]!.why}`);
            // the position of a product that just got its result may lag the fill
            const got = pausedSeen.filter(s => s.at !== seen && inScope(scope, s.account, s.code)).map(s => s.at);
            const settle = timed ? Math.max(engineBusyAt, ...got) + FLATTEN_SETTLE_MS - Date.now() : 0;
            if (settle > 0) await new Promise(res => setTimeout(res, settle));
            const closeAt = timed?.begin();
            if (closeAt === null) return null;
            env = currentProtectionEnv();
            // what an earlier run left unknown while a 收盤前平倉 waited is never closed twice
            const left: LeftAlone = (account, code) => paused.some(p => same(p, account, code))
                || (!!timed && unsettled.some(u => u.at + UNKNOWN_CLOSE_MS >= timed.at && same(u, account, code)));
            out = await executeFlatten(scope, { stopConditional: canClose => stopConditionalInScope(scope, canClose, left),
                waitInFlight: () => waitInFlight(scope, undefined, left),
                stillOwned: stillHoldingFlatten,
                ...(timed || paused.length ? { unsettled: left } : {}),
                ...(timed && closeAt !== undefined ? { closed: () => Date.now() >= closeAt } : {}) });
            for (const p of paused) {
                if (out.leftAlone?.some(l => same(l, p.account, p.code))) continue;
                out.notSent.push(`${p.code}：${p.why}`);
                (out.leftAlone ??= []).push({ account: p.account, code: p.code });
            }
            return out;
        } finally {
            await endWindowFlatten(out?.unsettled);
        }
    });
    if (!r) return null;
    const ended = Date.now();
    unsettled = [...unsettled.filter(u => ended - u.at < 24 * 3600_000), ...(r.unsettled ?? []).map(u => ({ ...u, at: ended }))];
    // what is still held after the read-back goes to 需要你處理 (with 再平倉)
    if (r.sent.length || r.remaining.length) recordFlattenLeftovers(r.sent, r.remaining, env);
    // the 委託／持倉 panels show what the broker has now (QA 10/12: stale rows after a flatten)
    if (r.sent.length || r.cancelled || r.gone) void import('../trading-state').then(m => m.refreshTradingState('all')).catch(() => undefined);
    const bad = r.cancelFailed.length + r.notSent.length + r.skipped.length + r.remaining.length > 0 || !!r.ordersMayBePartial || !!r.noTrade?.length;
    notify({ kind: bad ? 'warn' : 'ok', title: bad ? '全平並取消未完成' : '全平並取消已送出', body: flattenSummary(r) });
    return r;
}

/** Whether 全部暫停 pauses this trigger: new entries (面板的觸價單、指定時間送單);
 * protective stops / takes and 收盤前平倉 only with the setting on. */
export function pauseAllEligible(t: Pick<TriggerOrder, 'role' | 'kind' | 'time' | 'bracketId'>, exitsToo: boolean): boolean {
    if (t.bracketId) return false;
    if (t.role === 'entry') return true;
    return exitsToo && t.kind !== 'alert';
}

/** 全部暫停 pauses new entries (entry triggers, time orders, brackets still
 * waiting for their entry); stop / take keep watching unless the setting
 * says otherwise. 全部恢復 resumes what is paused. */
export async function pauseAll(pause: boolean): Promise<{ changed: number; failed: string[] }> {
    const exitsToo = getConditionalSettings().pauseStopsExits;
    let changed = 0;
    const failed: string[] = [];
    for (const t of getDisplayTriggers()) {
        if (t.bracketId || t.pending || !!t.paused === pause) continue;
        // resume: everything paused; pause: entries (and exits when the setting says so)
        if (pause && !pauseAllEligible(t, exitsToo)) continue;
        try { await setTriggerPaused(t.id, pause); changed += 1; } catch (e) { failed.push(`${t.code}：${e instanceof Error ? e.message : String(e)}`); }
    }
    const done = new Set<string>(); // pause / resume act on the whole program (all its tiers)
    for (const v of bracketViews(getBackgroundPrograms())) {
        const can = pause ? v.actions.pause : v.actions.resume;
        if (!can || done.has(v.programId)) continue;
        done.add(v.programId);
        try {
            await (pause ? pauseBackgroundProgram(v.programId) : resumeBackgroundProgram(v.programId));
            changed += 1;
        } catch (e) { failed.push(`${v.quoteCode}：${e instanceof Error ? e.message : String(e)}`); }
    }
    return { changed, failed };
}

/** Main window: a due 收盤前平倉 time order runs 全平並取消 here. */
export function startConditionalRuntime(): void {
    onTimedFlatten(async (t, begin) => {
        if (!t.account) {
            if (begin() !== null) notify({ kind: 'err', title: '收盤前平倉沒有執行', body: `${t.code}：條件單沒有帳戶，沒有刪單也沒有平倉，請手動處理` });
            return;
        }
        const scope: FlattenScope = t.time?.kind === 'flatten' && t.time.scope === 'account'
            ? { type: 'account', account: t.account }
            : { type: 'code', codes: codesOf(t), account: t.account };
        try {
            await flattenNow(scope, { at: t.time!.at, begin });
        } catch (e) {
            if (e instanceof FlattenPaused) return 'next';
            if (e instanceof FlattenBusy) return; // tried again until the close
            notify({ kind: 'err', title: '收盤前平倉沒有完成', body: e instanceof Error ? e.message : String(e) });
        }
    });
}
