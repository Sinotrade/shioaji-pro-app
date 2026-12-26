// #762 每人、每市場、每模式記住最近五個選擇。沒有自己的選擇才沿用另一模式。
// 從未選過才預設第一個可交易帳戶。有紀錄只恢復唯一符合且可交易的帳戶，否則停用。
// 模式未知或名單仍屬前一模式時不通知。空回應只暫留同一伺服器的名單，仍須重試。
// 名單包含未簽署帳戶（#16），只有已確認的模擬環境可用它交易。

import { useSyncExternalStore } from 'react';
import { canTrade } from './account-tradable';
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
type Selection = Partial<Record<Market, string | string[]>>;
type Saved = Selection & { person?: string; simulation?: boolean; byLogin?: Record<string, Selection> };
const HISTORY_LIMIT = 5;

let person: string | undefined;
let simulation = knownServerInfo()?.simulation;
let source: { base: string; instance?: string; mode?: boolean } | undefined;
let missing = new Set<Market>();
// Keep this window's choices stable across refreshes, even when another
// window writes storage. Only merge the changed market when saving.
const choices = new Map<string, Selection>();
let pendingEdits: Selection = {};

function scope(mode: boolean | undefined, owner = person) {
    return [owner, mode].join(':');
}

function loadSelection(): Saved {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {};
    } catch {
        return {};
    }
}

function save(saved: Saved) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch { /* the in-memory choice remains authoritative */ }
}

function readChoices() {
    const saved = loadSelection();
    const byLogin = saved.byLogin ?? {};
    if (!saved.byLogin && (saved.stock || saved.futures || saved.intl)) {
        // Pre-#762 files have no mode. Seed both before any edit, including
        // when the first login after upgrade is someone else.
        const { stock, futures, intl } = saved;
        const legacy = { stock, futures, intl };
        if (saved.simulation === undefined) {
            byLogin[scope(true, saved.person)] = legacy;
            byLogin[scope(false, saved.person)] = legacy;
        }
        byLogin[scope(saved.simulation, saved.person)] = legacy;
        save({ ...saved, byLogin });
    }
    return { saved, byLogin };
}

function selection(mode: boolean | undefined) {
    const key = scope(mode);
    if (!choices.has(key)) {
        const { byLogin } = readChoices();
        for (const m of [true, false, undefined]) {
            choices.set(scope(m), { ...byLogin[scope(m)] });
        }
    }
    return choices.get(key)!;
}

function persistSelection(mode: boolean | undefined, change: Selection) {
    const { saved, byLogin } = readChoices();
    const key = scope(mode);
    const pick = { ...byLogin[key], ...change };
    byLogin[key] = pick;
    save(mode === undefined ? { ...pick, person, byLogin } : { ...saved, byLogin });
}

function history(value: string | string[] | undefined) {
    return typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
}

function differentServer() {
    const instance = knownServerInfo()?.instance_id;
    return source && (source.base !== getApiBase()
        || (instance !== undefined && source.instance !== undefined && source.instance !== instance));
}

let inflight: Promise<void> | null = null;
let fetching: Promise<Account[]> | null = null;
function fetchShared(): Promise<Account[]> {
    if (!fetching) {
        const base = getApiBase();
        const server = knownServerInfo();
        fetching = fetchAccounts().then(async all => {
            const id = all[0]?.person_id;
            const owner = id && all.every(a => a.person_id === id) ? await hashPerson(id) : null;
            const current = knownServerInfo();
            if (base !== getApiBase() || (server && current && (server.simulation !== current.simulation
                || (server.instance_id && server.instance_id !== current.instance_id)))) {
                throw new Error('查詢期間伺服器模式已變更，已丟棄回應；請重新更新');
            }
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

function apply(all: Account[], fresh = true) {
    const mode = lastConfirmedMode();
    const instance = knownServerInfo()?.instance_id;
    if (differentServer()) {
        source = undefined;
        state = { ...state, accounts: [], selectedStock: null, selectedFutures: null, selectedIntl: null };
        if (!fresh) return;
    }
    if (!all.length) {
        // A retained list is usable but cannot satisfy the next bootstrap read.
        if (fresh) state = { ...state, loaded: true, loadError: state.accounts.length > 0 };
        return;
    }
    source ??= { base: getApiBase() };
    source.instance ??= instance;
    if (fresh || source.mode === undefined) source.mode = mode;
    const provisional = source.mode !== mode;
    const pick = selection(mode);
    const paper = selection(true);
    const live = selection(false);
    const pending = selection(undefined);
    if (mode !== undefined && Object.keys(pendingEdits).length) {
        Object.assign(pick, pendingEdits);
        persistSelection(mode, pendingEdits);
        pendingEdits = {};
    }
    const nextMissing = new Set<Market>();
    const resolve = (market: Market, type: string) => {
        const rows = all.filter(a => a.account_type === type);
        // An old unscoped mirror may be stale. Before the first /info,
        // only an explicit edit or a choice common to both modes is safe.
        if (mode === undefined && !pendingEdits[market] && paper[market] !== live[market]) return null;
        const scoped = mode === undefined ? pendingEdits[market] : pick[market];
        const wanted = history(scoped ?? paper[market] ?? live[market] ?? pending[market]);
        if (!wanted.length) {
            if (provisional) return null;
            const first = rows.find(canTrade);
            if (first) pick[market] = keyOf(first);
            return first ?? null;
        }
        const matches = rows.filter(a => wanted.includes(keyOf(a)));
        if (matches.length === 1 && canTrade(matches[0])) return matches[0]!;
        if (simulation !== undefined && !provisional) nextMissing.add(market);
        return null;
    };
    state = {
        accounts: all,
        selectedStock: resolve('stock', 'S'),
        selectedFutures: resolve('futures', 'F'),
        selectedIntl: resolve('intl', 'H'),
        loaded: true,
        loadError: fresh ? false : state.loadError,
    };
    if (simulation === undefined || provisional) return;
    if (!isChildWindow() && [...nextMissing].some(market => !missing.has(market))) {
        void import('./trade').then(({ notify }) => notify({
            kind: 'warn', title: '原本使用的帳戶目前無法使用，請重新選擇', body: '',
        }));
    }
    missing = nextMissing;
}

const stopServerInfo = subscribeServerInfo(() => {
    const next = knownServerInfo()?.simulation;
    if (next === simulation && !differentServer()) {
        if (source) source.instance ??= knownServerInfo()?.instance_id;
        return;
    }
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
    if (inflight || (state.accounts.length && !state.loadError && !differentServer())) return;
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
    const mode = lastConfirmedMode();
    const pick = selection(mode);
    // A manual choice settles all alternatives visible together. Keep
    // choices from disjoint key lists so they can be restored later.
    const previous = history(pick[market]);
    const others = previous.filter(key => !state.accounts.some(a => a.account_type === account.account_type && keyOf(a) === key));
    const value = others.length ? [id, ...others].slice(0, HISTORY_LIMIT) : id;
    pick[market] = value;
    if (mode === undefined) pendingEdits[market] = value;
    persistSelection(mode, { [market]: value });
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
