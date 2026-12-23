// src/lib/flash-conditional.ts — the flash panel's entry points into the
// conditional-order engines (#216). Loaded on first use so the panel does not
// pull the engines (and their stream / background wiring) in by itself; in
// the App they are already running, so the import resolves at once.

import type { PanelBracketRequest } from './conditional/panel-bracket';
import { protectionTargets, type ProtectionScope, type ProtectionSnapshot } from './flash-trigger';
import type { NewTrigger, TriggerOrder, TriggerPatch } from './trigger-engine';
import type { ContractBase } from './types/contract';
import type { Account } from './types/portfolio';

export async function flashAddTrigger(t: NewTrigger, contract: ContractBase, account: Account): Promise<TriggerOrder | null> {
    const { addTrigger } = await import('./trigger-engine');
    return addTrigger(t, contract, { account });
}

export async function flashModifyTrigger(id: string, patch: TriggerPatch): Promise<void> {
    const { modifyTrigger } = await import('./trigger-engine');
    return modifyTrigger(id, patch);
}

export async function flashRemoveTrigger(id: string): Promise<void> {
    // strict: a removal that is not confirmed throws (never announced as deleted)
    const { removeTriggerStrict } = await import('./trigger-engine');
    return removeTriggerStrict(id);
}

export async function flashPlaceBracket(r: PanelBracketRequest): ReturnType<typeof import('./conditional/panel-bracket').placePanelBracket> {
    const { placePanelBracket } = await import('./conditional/panel-bracket');
    return placePanelBracket(r);
}

/** #216 平倉／全刪: end this panel's protections (window and background
 * brackets of the account + product + unit). Nothing is ended while any
 * exit is out or unknown (`blocked`); `failed`: an end that was not confirmed. */
export async function flashStopProtections(scope: Omit<ProtectionScope, 'env'>): Promise<{ stopped: number; blocked: string[]; failed: string[]; restore: ProtectionSnapshot[]; env?: string }> {
    const [{ getBrackets, dismissBracket, bracketSnapshotStale }, { isLive }, { getExits, getTriggers, getDisplayTriggers, holdsLots, removeTriggerStrict, setTriggerGroup }, bg, { bracketViews }, { currentProtectionEnv }] = await Promise.all([
        import('./bracket'), import('./bracket-core'), import('./trigger-engine'), import('./execution/background'), import('./execution/bracket-contract'),
        import('./protection-env')]);
    const env = currentProtectionEnv();
    if (!env) return { stopped: 0, blocked: ['伺服器模式（模擬／正式）尚未確認，無法確認停損停利'], failed: [], restore: [] };
    // never "nothing to stop" from a list that may be out of date
    if (bracketSnapshotStale()) return { stopped: 0, blocked: ['主視窗的停損停利狀態未更新（主視窗可能已關閉或重新載入）'], failed: [], restore: [] };
    if (bg.backgroundSupported() && bg.getBackgroundHealth() === null) return { stopped: 0, blocked: ['背景執行的狀態尚未取得'], failed: [], restore: [] };
    const full: ProtectionScope = { ...scope, env };
    const read = () => protectionTargets(full,
        getBrackets().map(p => ({ ...p, live: isLive(p), timed: getTriggers().some(t => t.bracketId === p.id && !!t.time),
            legs: getTriggers().filter(t => t.bracketId === p.id && !t.time).map(t => ({ kind: t.kind, price: t.price, quantity: t.quantity, action: t.action })) })),
        // an exit of an ended session is over, also when its end was never reported
        getExits().filter(holdsLots),
        bracketViews(bg.getBackgroundPrograms()).map(v => ({ ...v, canEnd: v.actions.markHandled,
            exitBusy: !!v.exit && (v.exit.status === 'pendingSubmit' || v.exit.status === 'working') })),
        getDisplayTriggers());
    const t = read();
    if (t.blocked.length) return { stopped: 0, blocked: t.blocked, failed: [], restore: [] };
    let stopped = 0;
    const failed: string[] = [];
    for (const id of t.triggers?.single ?? []) {
        try { await removeTriggerStrict(id); stopped += 1; } catch (e) { failed.push(e instanceof Error ? e.message : String(e)); }
    }
    for (const ids of t.triggers?.groups ?? []) {
        try { await setTriggerGroup(ids, 'remove'); stopped += 1; } catch (e) { failed.push(e instanceof Error ? e.message : String(e)); }
    }
    for (const id of t.window) {
        try { await dismissBracket(id); stopped += 1; } catch (e) { failed.push(e instanceof Error ? e.message : String(e)); }
    }
    for (const b of t.background) {
        const handledScope = { account: { accountType: scope.account.account_type, brokerId: scope.account.broker_id, accountId: scope.account.account_id },
            codes: [...scope.codes] };
        try { await bg.markBackgroundHandled(b.programId, b.levelId, handledScope); stopped += 1; } catch (e) { failed.push(`背景執行：${e instanceof Error ? e.message : String(e)}`); }
    }
    // read back: a protection may have fired while it was being ended — its
    // exit is then out (never close on top of it), or it is still tracked
    const ids = new Set(t.window);
    const exitAfter = getExits().some(e => !!e.bracketId && ids.has(e.bracketId)
        && (e.status === 'sending' || e.status === 'working' || (e.status === 'unknown' && !e.acknowledged)));
    const again = read();
    const blocked = [...again.blocked, ...(exitAfter ? ['取消期間停損停利已觸發，出場單正在送出或結果未知'] : [])];
    if (!failed.length && (again.window.length || again.background.length || again.triggers)) failed.push('停損停利仍在執行中，取消未確認');
    return { stopped, blocked, failed, restore: t.snapshots, env };
}

/** #216 put a protection back after an unfilled 平倉: an OCO of protective
 * stop / take (futures close only), or one leg. Sends nothing by itself. */
export async function flashRestoreProtection(legs: NewTrigger[], contract: ContractBase, account: Account): Promise<false | { present: () => boolean; remove: () => Promise<void> }> {
    const { addTrigger, addTriggerGroup, getDisplayTriggers, removeTriggerStrict, setTriggerGroup } = await import('./trigger-engine');
    const one = legs.length === 1 ? await addTrigger(legs[0]!, contract, { account }) : null;
    const made = legs.length === 1 ? (one ? [one] : null) : await addTriggerGroup(legs, contract, { account });
    if (!made?.length) return false;
    const ids = made.map(t => t.id);
    return {
        present: () => getDisplayTriggers().some(t => ids.includes(t.id)),
        remove: () => (ids.length === 1 ? removeTriggerStrict(ids[0]!) : setTriggerGroup(ids, 'remove')),
    };
}

/** #216 the account's signed position in `codes` read from the broker now
 * (stocks in whole lots), for the restore after an unfilled 平倉. */
export async function flashReadHeld(account: Account, codes: readonly string[], stockLots: boolean): Promise<number> {
    const { fetchAccountPositions } = await import('./execution/rearm');
    const view = await fetchAccountPositions({ order: { code: codes[0] ?? '', action: 'Sell', quantity: 1, quantityUnit: 'contract' },
        account: { accountType: account.account_type === 'F' ? 'F' : 'S', brokerId: account.broker_id, accountId: account.account_id } } as never);
    let net = 0;
    for (const p of view.positions) if (codes.includes(p.code)) net += p.direction === 'Sell' ? -p.quantity : p.quantity;
    return stockLots ? Math.sign(net) * Math.floor(Math.abs(net) / 1000) : net;
}

/** #216 the close order's state from the sidecar's cache (no broker call). */
export async function flashReadClose(account: Account, orderId: string): Promise<{ final: boolean; filled: number } | null> {
    const { fetchTrades } = await import('./shioaji');
    const rows = await fetchTrades(account.account_type === 'F' ? 'F' : 'S', { broker_id: account.broker_id, account_id: account.account_id } as never, { refresh: false });
    const t = rows.find(r => r.order?.id === orderId);
    if (!t) return null;
    // Inactive is the SDK's placeholder before the broker answered: not final (#177)
    const final = ['Filled', 'Cancelled', 'Failed'].includes(String(t.status?.status));
    const deals = (t.status?.deals ?? []).reduce((n, d) => n + (Number(d.quantity) || 0), 0);
    return { final, filled: Math.max(Number(t.status?.deal_quantity) || 0, deals) };
}

/** #216 the traded price of `code` now (null: no tick yet). */
export async function flashLastPrice(code: string): Promise<number | null> {
    const { getQuote } = await import('./stream');
    const close = Number(getQuote(code)?.tick?.close);
    return Number.isFinite(close) && close > 0 ? close : null;
}

/** #216 still the protection environment `env` (server + mode). */
export async function flashEnvIs(env: string | undefined): Promise<boolean> {
    if (!env) return false;
    const { currentProtectionEnv } = await import('./protection-env');
    return currentProtectionEnv() === env;
}
