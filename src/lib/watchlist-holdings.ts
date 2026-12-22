import { contractLinkKey } from './contract-key';
import type { Account } from './types/portfolio';
import { decCompare } from './us/decimal';

// A local URI, never a server watchlist path segment.
export const HOLDINGS_ID = 'sj-pro-watchlist://holdings';

type Position = { account?: Account; code: string; quantity: string | number };
type Input = {
    connected: boolean;
    loaded: boolean;
    loadError: boolean;
    accounts: Account[];
    tw: Position[];
    intl: Position[];
    status: (account: Account) => 'ready' | 'loading' | 'error';
};

export const accountKey = (a: Account) => `${a.account_type}:${a.broker_id}:${a.account_id}`;

// Stable local preference across account reordering. Never use the actual
// account key for a menu value, DOM attribute or persisted filter.
function optionValue(account: Account) {
    let hash = 14695981039346656037n;
    for (const ch of accountKey(account)) hash = BigInt.asUintN(64, (hash ^ BigInt(ch.charCodeAt(0))) * 1099511628211n);
    return hash.toString(36);
}

export function holdingsView(input: Input, saved: string) {
    const options = (input.connected ? input.accounts : []).map(account => ({ account, value: optionValue(account) }));
    const chosen = options.find(o => o.value === saved);
    const scope = chosen ? [chosen.account] : options.map(o => o.account);
    const status = new Map(scope.map(a => [accountKey(a), input.status(a)]));
    let retained = false;
    const keys = new Set<string>();
    // trading-state 把剛重查的帳號排到最後：依帳號順序收集，單一帳號更新時其他列不換位置。
    for (const account of scope) {
        const id = accountKey(account);
        const region = account.account_type === 'H' ? 'US' : 'TW';
        for (const p of region === 'US' ? input.intl : input.tw) {
            if (!p.account || accountKey(p.account) !== id) continue;
            const qty = region === 'US' ? decCompare(p.quantity, '0') : p.quantity;
            if (!Number.isFinite(qty) || typeof p.code !== 'string' || !p.code.trim()) {
                status.set(id, 'error');
                continue;
            }
            if (qty === 0) continue;
            if (input.loadError || status.get(id) === 'error') retained = true;
            keys.add(contractLinkKey({ region, code: p.code }));
        }
    }
    const failed = scope.filter(a => status.get(accountKey(a)) === 'error');
    const phase: 'signedOut' | 'error' | 'loading' | 'partial' | 'ready' | 'empty' = !input.connected ? 'signedOut'
        : input.loadError ? 'error'
        : !input.loaded ? 'loading'
        : !scope.length ? 'signedOut'
        : failed.length ? failed.length === scope.length ? 'error' : 'partial'
        : [...status.values()].includes('loading') ? 'loading'
        : keys.size ? 'ready' : 'empty';
    return { options, selected: chosen?.value ?? '', keys: [...keys], phase, failed, retained };
}

export type WatchlistHoldings = Omit<ReturnType<typeof holdingsView>, 'failed'> & {
    /** 不是查詢失敗，而是可能漏收成交（例如串流中斷過），要重新查詢才能確認 */
    reconcile: boolean;
    /** 範圍內的美股庫存還沒有人查過，或可能漏收成交後還沒重查：只有庫存是目前清單時才查（read）。
     * 0＝不用查；每次漏收換一個值，讀取中又漏收也會再查 */
    unread: number;
    /** 只重查美股庫存；台股的對帳由 trading-state 自己安排 */
    read(): void;
    select(value: string): void;
    retry(): void;
};
