import { canTrade } from './account-tradable';
// src/lib/account-store.ts — trading accounts: load (and re-load) the full
// account list, let the user pick which stock / futures account to trade
// with; selection feeds every order and portfolio request.
//
// `accounts` holds EVERY account including unsigned ones (issue #16 — an
// unsigned account silently disappearing looked like "帳號抓取異常"); UI
// shows their signing status. Selection and accountFor permit unsigned
// accounts only when the server is known to be in simulation mode.

import { useSyncExternalStore } from 'react';
import { fetchAccounts } from './shioaji';
import type { Account } from './types/portfolio';
import { hashPerson } from './server-adoption';
import { getApiBase } from './runtime';
import { isChildWindow } from './window-role';
import { knownServerInfo, lastConfirmedMode, subscribeServerInfo } from './server-info-store';

const STORAGE_KEY = 'sj-pro-accounts-selected';

interface AccountState {
    accounts: Account[];
    selectedStock: Account | null;
    selectedFutures: Account | null;
    /** 複委託（美股）帳戶 H；H 和 S 可能共用 broker／account id */
    selectedIntl: Account | null;
    loaded: boolean;
    loadError: boolean;
}

let state: AccountState = {
    accounts: [],
    selectedStock: null,
    selectedFutures: null,
    selectedIntl: null,
    loaded: false,
    loadError: false,
};
const listeners = new Set<() => void>();

function emit() {
    listeners.forEach((l) => l());
}

function keyOf(a: Account) {
    return `${a.broker_id}-${a.account_id}`;
}

type Market = 'stock' | 'futures' | 'intl';
type Selection = Partial<Record<Market, string>>;
type Saved = Selection & { person?: string; simulation?: boolean; byLogin?: Record<string, Selection> };

// Only the server's confirmed login and mode distinguish account sets. A new
// port, instance id or disjoint list alone cannot establish a new login.
let person: string | undefined;
let simulation = knownServerInfo()?.simulation;
let listMode: boolean | undefined;
const choices = new Map<string, Selection>();
let missing = new Set<Market>();
let pendingEdits: Selection = {};

function scope(mode: boolean | undefined) {
    return [person, mode].join(':');
}

function loadSelection(): Saved {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {};
    } catch {
        return {};
    }
}

function savedPick(saved: Saved, mode: boolean | undefined): Selection {
    const scoped = saved.byLogin?.[scope(mode)];
    if (scoped) return scoped;
    const different = (person && saved.person && person !== saved.person)
        || (mode !== undefined && saved.simulation !== undefined && mode !== saved.simulation);
    // Legacy choices have no identity. Never discard them just because
    // the selected account isn't in this response.
    if (different) return {};
    return { stock: saved.stock, futures: saved.futures, intl: saved.intl };
}

function selection(): Selection {
    const mode = lastConfirmedMode();
    const key = scope(mode);
    const current = choices.get(key);
    if (current) return current;
    const saved = loadSelection();
    // A first /info response may follow several account reads. Carry over
    // the window's choice unless the saved login was for a different mode.
    const pending = choices.get(scope(undefined));
    const pick = pending && !saved.byLogin?.[key] && (saved.simulation === undefined || saved.simulation === mode)
        ? { ...pending } : { ...savedPick(saved, mode) };
    if (mode !== undefined && pending) {
        choices.delete(scope(undefined));
        if (Object.keys(pendingEdits).length) {
            Object.assign(pick, pendingEdits);
            persistSelection(pendingEdits);
            pendingEdits = {};
        }
    }
    choices.set(key, pick);
    return pick;
}

function persistSelection(change: Selection) {
    // Merge just this explicit choice, preserving the other markets even
    // when a different window has selected one of them since our last read.
    const saved = loadSelection();
    const mode = lastConfirmedMode();
    const pick = { ...savedPick(saved, mode), ...change };
    // Keep the most recent choice for this login while /info is pending.
    const byLogin = { ...saved.byLogin, [scope(mode)]: pick, [scope(undefined)]: pick };
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...pick, person, simulation: mode, byLogin }));
    } catch { /* the in-memory choice remains authoritative */ }
}

let inflight: Promise<void> | null = null;
// one /auth/accounts request at a time, shared by the store load and the
// trade-report subscription (boot used to issue both back to back)
let fetching: Promise<Account[]> | null = null;
function fetchShared(): Promise<Account[]> {
    if (!fetching) {
        const base = getApiBase();
        fetching = fetchAccounts().then(async all => {
            const id = all[0]?.person_id;
            const owner = id && all.every(a => a.person_id === id) ? await hashPerson(id) : null;
            if (base !== getApiBase()) throw new Error('查詢期間伺服器模式已變更，已丟棄回應；請重新更新');
            if (owner && person !== owner) {
                person = owner;
                pendingEdits = {};
                missing.clear();
            }
            return all;
        }).finally(() => {
            fetching = null;
        });
    }
    return fetching;
}

// Keep this window's intended account even when it cannot currently be
// selected. Re-reading storage on each subscription could silently pick an
// account saved by another window.
function apply(all: Account[], fresh = true) {
    if (!all.length && state.accounts.length) return;
    const mode = lastConfirmedMode();
    if (fresh || listMode === undefined) listMode = mode;
    const pick = selection();
    const nextMissing = new Set<Market>();
    // A saved mode may not be this login's mode. Block substitution now,
    // but wait for /info before announcing that the account is gone.
    const waitingForMode = mode === undefined && loadSelection().simulation !== undefined;
    const resolve = (market: Market, type: string) => {
        const wanted = pick[market];
        const listed = wanted && all.find(a => a.account_type === type && keyOf(a) === wanted);
        if (listed && canTrade(listed)) return listed;
        if (wanted && (!listed || missing.has(market))) {
            if (all.length && !waitingForMode) nextMissing.add(market);
            return null;
        }
        // Still listed but unsigned: retain the existing signing policy.
        // A mode change can re-evaluate the previous list before the new
        // one arrives. Never remember a default from that provisional list.
        const first = all.find(a => a.account_type === type && canTrade(a));
        if (first && !wanted && mode === listMode) pick[market] = keyOf(first);
        return first ?? null;
    };
    state = {
        accounts: all,
        selectedStock: resolve('stock', 'S'),
        selectedFutures: resolve('futures', 'F'),
        selectedIntl: resolve('intl', 'H'),
        loaded: true,
        loadError: fresh ? false : state.loadError,
    };
    if (!isChildWindow() && [...nextMissing].some(market => !missing.has(market))) {
        // trade imports the account store too. Keep module initialization independent.
        void import('./trade').then(({ notify }) => notify({
            kind: 'warn', title: '原本選的帳戶目前不在名單中，請重新選擇', body: '',
        }));
    }
    missing = nextMissing;
}

const stopServerInfo = subscribeServerInfo(() => {
    const next = knownServerInfo()?.simulation;
    if (next === simulation) return;
    simulation = next;
    if (state.loaded) {
        // Eligibility changed even though the wire rows didn't. Invalidate
        // menus memoized on the account array.
        apply([...state.accounts], false);
    } else {
        state = { ...state };
    }
    emit();
});
import.meta.hot?.dispose(stopServerInfo);

async function load(): Promise<void> {
    try {
        apply(await fetchShared());
    } catch {
        state = { ...state, loaded: true, loadError: true };
    }
    emit();
}

/** Accounts for the trade-report subscription: joins an in-flight read
 * instead of issuing a second one, updates the store, and — unlike the
 * store load — rethrows, so the caller can mark itself not subscribed. */
export async function loadAccountsShared(): Promise<Account[]> {
    const all = await fetchShared();
    apply(all);
    emit();
    return all;
}

function startLoad(): Promise<void> {
    if (!inflight) {
        inflight = load().finally(() => {
            inflight = null;
        });
    }
    return inflight;
}

// idempotent bootstrap — but a failed/empty first fetch must NOT lock the
// store empty forever (issue #16: the app booted while the server was still
// warming up and never saw the accounts). While the list is empty, every
// call may retry; once accounts are in, this is a no-op.
export function ensureAccounts() {
    if (state.accounts.length > 0 || inflight) return;
    void startLoad();
}

// force a re-fetch and re-emit — the 設定 dialog's 重新整理帳號 button, and
// anything that knows the server-side account list changed
export function refreshAccounts(): Promise<void> {
    return startLoad();
}

export function selectAccount(account: Account) {
    const market = account.account_type === 'S' ? 'stock' : account.account_type === 'F' ? 'futures'
        : account.account_type === 'H' ? 'intl' : null;
    if (!market || !state.accounts.some(a => a.account_type === account.account_type
        && keyOf(a) === keyOf(account) && canTrade(a))) return;
    const id = keyOf(account);
    selection()[market] = id;
    if (lastConfirmedMode() === undefined) pendingEdits[market] = id;
    persistSelection({ [market]: id });
    apply(state.accounts, false);
    emit();
}

export function getAccountState(): AccountState {
    return state;
}

// Undefined means no usable selection. Never send to a server default.
export function accountFor(type: 'S' | 'F' | 'H'): Account | undefined {
    const acc = type === 'S' ? state.selectedStock : type === 'F' ? state.selectedFutures : state.selectedIntl;
    return acc && canTrade(acc) ? acc : undefined;
}

export function subscribeAccounts(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function useAccounts(): AccountState {
    return useSyncExternalStore(
        (l) => {
            listeners.add(l);
            return () => listeners.delete(l);
        },
        () => state,
    );
}
