// #762 每人、每市場、每模式只記住最後一次選擇。沒有自己的選擇才沿用另一模式。
// 從未選過才預設第一個可交易帳戶。有紀錄只恢復符合且可交易的帳戶，否則停用。
// 模式未知或名單仍屬前一模式時不通知。空回應暫留同一位址的名單，仍須重試。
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

const initialState: AccountState = {
    accounts: [],
    selectedStock: null,
    selectedFutures: null,
    selectedIntl: null,
    loaded: false,
    loadError: false,
};
let state = initialState;
const listeners = new Set<() => void>();

function emit() {
    listeners.forEach((l) => l());
}

function keyOf(a: Account) {
    return `${a.broker_id}-${a.account_id}`;
}

type Market = 'stock' | 'futures' | 'intl';
type Selection = Partial<Record<Market, string>>;
type Saved = { legacy?: Selection; byLogin: Record<string, Selection> };

let person: string | undefined;
let simulation = knownServerInfo()?.simulation;
let instance = knownServerInfo()?.instance_id;
let base = getApiBase();
let listMode: boolean | undefined;
let missing = new Set<Market>();
// Each window keeps its own choices. Defaults stick within a mode but are
// never saved or inherited. Before /info, only manual edits go in pending.
const choices = new Map<string, { pick: Selection; defaults: Selection }>();

function scope(mode?: boolean) {
    return [person, mode].join(':');
}

function readChoices(): Saved {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
        if (saved.byLogin) return saved;
        // The released format has no owner. Keep the original values apart
        // from the downgrade mirror, even after a different login saves.
        const { stock, futures, intl } = saved;
        return { legacy: { stock, futures, intl }, byLogin: {} };
    } catch {
        return { byLogin: {} };
    }
}

function selection(mode?: boolean) {
    if (!choices.has(scope())) {
        const { legacy, byLogin } = readChoices();
        for (const m of [true, false, undefined]) {
            const key = scope(m);
            const pick = { ...(m === undefined ? {} : legacy), ...byLogin[key] };
            choices.set(key, { pick, defaults: {} });
        }
    }
    return choices.get(scope(mode))!;
}

function persistSelection(mode: boolean | undefined, change: Selection, saved = readChoices()) {
    Object.assign(selection(mode).pick, change);
    const { legacy, byLogin } = saved;
    const key = scope(mode);
    const pick = { ...byLogin[key], ...change };
    byLogin[key] = pick;
    if (mode !== undefined) delete byLogin[scope()];
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...legacy, ...pick, legacy, byLogin }));
    } catch { /* the in-memory choice remains authoritative */ }
}

function apply(all: Account[], fresh = true) {
    const mode = lastConfirmedMode();
    if (!all.length) {
        if (fresh) state = { ...state, loaded: true, loadError: state.accounts.length > 0 };
        return;
    }
    if (fresh || listMode === undefined) listMode = mode;
    const provisional = listMode !== mode;
    const { pick, defaults } = selection(mode);
    const pending = selection();
    if (mode !== undefined) {
        if (Object.keys(pending.pick).length) {
            persistSelection(mode, pending.pick);
            pending.pick = {};
        }
        Object.assign(defaults, pending.defaults);
        pending.defaults = {};
    }
    const paper = selection(true).pick;
    const live = selection(false).pick;
    const nextMissing = new Set<Market>();
    const inherited: Selection = {};
    let saved: Saved | undefined;
    const resolve = (market: Market, type: string) => {
        const rows = all.filter(a => a.account_type === type);
        // Until /info, a choice shared by both modes or a new edit is safe.
        if (mode === undefined && !pick[market] && paper[market] !== live[market]) return null;
        const fallback = (mode ? live : paper)[market];
        let current = pick[market];
        if (!current && fallback && simulation !== undefined) {
            // Another window may have saved this market since we cached both modes.
            saved ??= readChoices();
            current = saved.byLogin[scope(mode)]?.[market];
            if (current && !provisional) pick[market] = current;
        }
        const explicit = current ?? fallback;
        const wanted = explicit ?? defaults[market];
        if (!wanted) {
            if (provisional) return null;
            const first = rows.find(canTrade);
            if (first) defaults[market] = keyOf(first);
            return first ?? null;
        }
        const match = rows.find(a => keyOf(a) === wanted && canTrade(a));
        if (match && explicit && !current) inherited[market] = explicit;
        if (!match) nextMissing.add(market);
        return match ?? null;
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
    if (Object.keys(inherited).length) persistSelection(mode, inherited, saved);
    if (!isChildWindow() && [...nextMissing].some(market => !missing.has(market))) {
        void import('./trade').then(({ notify }) => notify({
            kind: 'warn', title: '原本使用的帳戶目前無法使用，請重新選擇', body: '',
        }));
    }
    missing = nextMissing;
}

let fetching: Promise<Account[]> | null = null;
// An empty response can retain old rows with loadError for explicit bootstrap
// retries. Repeated /info events must still respect that successful read.
let lastReadEmpty = false;

// Share one read with the trade-report subscription. An old request must
// neither apply its rows nor finish a newer server's refresh.
export function loadAccountsShared(): Promise<Account[]> {
    if (fetching) return fetching;
    const mode = lastConfirmedMode();
    const request = fetchAccounts().then(async all => {
        const id = all[0]?.person_id;
        const owner = id && all.every(a => a.person_id === id) ? await hashPerson(id) : null;
        if (fetching !== request || base !== getApiBase() || (mode !== undefined && mode !== lastConfirmedMode())) {
            throw new Error('查詢期間伺服器模式已變更，已丟棄回應；請重新更新');
        }
        if (owner && person !== owner) {
            person = owner;
            missing.clear();
        }
        lastReadEmpty = !all.length;
        apply(all);
        emit();
        return all;
    }).catch(error => {
        if (fetching === request) {
            lastReadEmpty = false;
            state = { ...state, loaded: true, loadError: true };
            emit();
        }
        throw error;
    }).finally(() => {
        if (fetching === request) fetching = null;
    });
    fetching = request;
    return request;
}

export async function refreshAccounts(): Promise<void> {
    try { await loadAccountsShared(); } catch { /* ensureAccounts can retry */ }
}

export function ensureAccounts() {
    if (!fetching && (!state.accounts.length || state.loadError)) void refreshAccounts();
}

const stopServerInfo = subscribeServerInfo(() => {
    const info = knownServerInfo();
    const nextBase = getApiBase();
    const moved = base !== nextBase;
    const restarted = instance !== undefined && info?.instance_id !== undefined && instance !== info.instance_id;
    base = nextBase;
    instance = info?.instance_id ?? (moved ? undefined : instance);
    if (moved || restarted) {
        fetching = null;
        void refreshAccounts();
    } else if (info && state.loaded && !lastReadEmpty) {
        ensureAccounts();
    }
    if (!moved && simulation === info?.simulation) return;
    simulation = info?.simulation;
    if (moved) {
        listMode = undefined;
        state = initialState;
    } else {
        // Eligibility changed. Invalidate menus memoized on the account array.
        apply([...state.accounts], false);
    }
    emit();
});
import.meta.hot?.dispose(stopServerInfo);

export function selectAccount(account: Account) {
    const market = account.account_type === 'S' ? 'stock' : account.account_type === 'F' ? 'futures'
        : account.account_type === 'H' ? 'intl' : null;
    if (!market || !state.accounts.some(a => a.account_type === account.account_type
        && keyOf(a) === keyOf(account) && canTrade(a))) return;
    persistSelection(lastConfirmedMode(), { [market]: keyOf(account) });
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
