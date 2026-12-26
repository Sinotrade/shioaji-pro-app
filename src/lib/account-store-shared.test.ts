// src/lib/account-store-shared.test.ts — boot's store load and the
// trade-report subscription share one /auth/accounts request (#142)

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchAccounts } = vi.hoisted(() => ({ fetchAccounts: vi.fn() }));
vi.mock('./shioaji', () => ({ fetchAccounts }));

const notify = vi.hoisted(() => vi.fn());
vi.mock('./trade', () => ({ notify }));

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
};

const base = vi.hoisted(() => ({ value: '', child: false }));
vi.mock('./window-role', () => ({ isChildWindow: () => base.child }));
vi.mock('./runtime', () => ({ getApiBase: () => base.value, isTauri: false }));
const account = { account_type: 'S', broker_id: 'b', account_id: 'a', person_id: 'A123456789', signed: true, username: 'u' };

let mod: typeof import('./account-store');
let info: typeof import('./server-info-store');
beforeEach(async () => {
    vi.resetModules();
    store.clear();
    base.value = '';
    base.child = false;
    fetchAccounts.mockReset();
    notify.mockClear();
    mod = await import('./account-store');
    info = await import('./server-info-store');
});

describe('unsigned simulation accounts (#228)', () => {
    const unsigned = { ...account, signed: false };
    const mode = (simulation: boolean) => info.observeServerInfo(info.beginServerInfoRequest(), { simulation } as import('./shioaji').ServerInfo);

    it('never substitutes a signed account for the unsigned simulation choice', async () => {
        const signed = { ...account, account_id: 'signed' };
        fetchAccounts.mockResolvedValue([signed, unsigned]);
        mode(true);
        await mod.loadAccountsShared();
        mod.selectAccount(unsigned);
        mode(false);
        expect(mod.accountFor('S')).toBeUndefined();
        await mod.loadAccountsShared();
        mode(true);
        expect(mod.accountFor('S')).toBe(unsigned);
    });

    it('a choice made while the mode is unknown is kept when it is simulation again', async () => {
        const futures = (account_id: string, signed = true) => ({ ...account, account_type: 'F', account_id, signed });
        const [a, b, u] = [futures('a'), futures('b'), futures('u', false)];
        fetchAccounts.mockResolvedValue([a, b, u, unsigned]);
        mode(true);
        await mod.loadAccountsShared();
        mod.selectAccount(a);
        info.forgetServerInfo('');
        mod.selectAccount(b);
        mode(true);
        expect(mod.accountFor('F')).toBe(b);
        expect(mod.accountFor('S')).toBe(unsigned); // the other type is still restored
        // known production: the simulation choice stays its own
        mod.selectAccount(u);
        mode(false);
        mod.selectAccount(a);
        mode(true);
        expect(mod.accountFor('F')).toBe(u);
    });

    it('selects unsigned stock and futures accounts in simulation without changing signed', async () => {
        const futures = { ...unsigned, account_type: 'F', account_id: 'f' };
        fetchAccounts.mockResolvedValue([unsigned, futures]);
        mode(true);
        await mod.loadAccountsShared();
        expect(mod.accountFor('S')).toBe(unsigned);
        expect(mod.accountFor('F')).toBe(futures);
        mod.selectAccount(unsigned);
        expect(mod.getAccountState().selectedStock).toBe(unsigned);
        expect(unsigned.signed).toBe(false);
    });

    it.each([false, undefined])('blocks unsigned accounts when simulation=%s', async simulation => {
        fetchAccounts.mockResolvedValue([unsigned]);
        if (simulation !== undefined) mode(simulation);
        await mod.loadAccountsShared();
        mod.selectAccount(unsigned);
        expect(mod.getAccountState().selectedStock).toBeNull();
        expect(mod.accountFor('S')).toBeUndefined();
    });

    it('recalculates selection when unknown mode becomes simulation, then blocks production and unknown again', async () => {
        const second = { ...unsigned, account_id: 'second' };
        store.set('sj-pro-accounts-selected', JSON.stringify({ stock: 'b-second' }));
        fetchAccounts.mockResolvedValue([unsigned, second]);
        await mod.loadAccountsShared();
        expect(mod.accountFor('S')).toBeUndefined();
        const listener = vi.fn();
        const stop = mod.subscribeAccounts(listener);
        try {
            mode(true);
            expect(mod.accountFor('S')).toBe(second);
            expect(listener).toHaveBeenCalledOnce();
            expect(fetchAccounts).toHaveBeenCalledOnce();
            mode(false);
            expect(mod.getAccountState().selectedStock).toBeNull();
            mode(true);
            expect(mod.accountFor('S')).toBe(second);
            info.forgetServerInfo('');
            expect(mod.getAccountState().selectedStock).toBeNull();
            expect(second.signed).toBe(false);
        } finally { stop(); }
    });
});

describe('shared account read', () => {
    it('store load + subscription at the same time → one request', async () => {
        let release!: (v: unknown) => void;
        fetchAccounts.mockReturnValue(new Promise((r) => { release = r; }));
        mod.ensureAccounts();
        const sub = mod.loadAccountsShared();
        release([account]);
        expect(await sub).toEqual([account]);
        expect(fetchAccounts).toHaveBeenCalledTimes(1);
        expect(mod.getAccountState()).toMatchObject({ loaded: true, selectedStock: account });
    });

    it('the subscription sees failures (the store load swallows them)', async () => {
        fetchAccounts.mockRejectedValue(new Error('503'));
        await expect(mod.loadAccountsShared()).rejects.toThrow('503');
        await mod.refreshAccounts();
        expect(mod.getAccountState()).toMatchObject({ loaded: true, loadError: true, accounts: [] });
    });

    it('a re-read keeps this window\'s selection, not what another window saved', async () => {
        const a2 = { ...account, account_id: 'a2' };
        fetchAccounts.mockResolvedValue([account, a2]);
        await mod.loadAccountsShared();
        mod.selectAccount(account); // this window trades on 'a'
        // another window picks a2 and saves it
        store.set('sj-pro-accounts-selected', JSON.stringify({ stock: 'b-a2' }));
        await mod.loadAccountsShared(); // e.g. trade-report re-subscription
        expect(mod.getAccountState().selectedStock).toEqual(account);
        await mod.refreshAccounts();
        expect(mod.getAccountState().selectedStock).toEqual(account);
    });

    it('blocks and warns when the production selection loses signing', async () => {
        const a2 = { ...account, account_id: 'a2' };
        fetchAccounts.mockResolvedValue([account, a2]);
        observe(false);
        await mod.loadAccountsShared();
        mod.selectAccount(a2);
        fetchAccounts.mockResolvedValue([account, { ...a2, signed: false }]);
        await mod.loadAccountsShared();
        expect(mod.getAccountState().selectedStock).toBeNull();
        expect(mod.accountFor('S')).toBeUndefined();
        await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
    });

    it('a type with no signed account at first load still gets the saved pick later', async () => {
        const a2 = { ...account, account_id: 'a2' };
        store.set('sj-pro-accounts-selected', JSON.stringify({ stock: 'b-a2' }));
        fetchAccounts.mockResolvedValue([{ ...account, signed: false }, { ...a2, signed: false }]);
        await mod.loadAccountsShared();
        expect(mod.getAccountState().selectedStock).toBeNull();
        fetchAccounts.mockResolvedValue([account, a2]); // both signed now
        await mod.loadAccountsShared();
        expect(mod.getAccountState().selectedStock).toEqual(a2); // not the first
    });

    it('the first load still honours the saved selection', async () => {
        const a2 = { ...account, account_id: 'a2' };
        store.set('sj-pro-accounts-selected', JSON.stringify({ stock: 'b-a2' }));
        fetchAccounts.mockResolvedValue([account, a2]);
        await mod.loadAccountsShared();
        expect(mod.getAccountState().selectedStock).toEqual(a2);
    });

    it('a later read is a fresh request', async () => {
        fetchAccounts.mockResolvedValue([account]);
        await mod.loadAccountsShared();
        await mod.loadAccountsShared();
        expect(fetchAccounts).toHaveBeenCalledTimes(2);
    });
});

describe('H (複委託) accounts', () => {
    it('selects H separately from S even with the same broker/account id', async () => {
        const s = { ...account };
        const h = { ...account, account_type: 'H' };
        fetchAccounts.mockResolvedValue([s, h]);
        await mod.loadAccountsShared();
        expect(mod.accountFor('S')).toBe(s);
        expect(mod.accountFor('H')).toBe(h);
        expect(mod.getAccountState().selectedIntl).toBe(h);
        const h2 = { ...h, account_id: 'h2' };
        fetchAccounts.mockResolvedValue([s, h, h2]);
        await mod.loadAccountsShared();
        mod.selectAccount(h2);
        expect(mod.accountFor('H')).toBe(h2);
        expect(mod.accountFor('S')).toBe(s);
        expect(JSON.parse(store.get('sj-pro-accounts-selected')!).intl).toBe('b-h2');
    });
});

describe('missing selection (#762)', () => {
    const other = { ...account, account_id: 'other' };
    const read = async (...list: typeof account[]) => {
        fetchAccounts.mockResolvedValue(list);
        await mod.loadAccountsShared();
    };
    it.each(['S', 'F', 'H'] as const)('never substitutes another %s and restores the fresh account', async type => {
        const a = { ...account, account_type: type };
        const b = { ...other, account_type: type };
        await readInMode(false, [a, b]);
        mod.selectAccount(b);
        await read(a);
        expect.soft(mod.accountFor(type)).toBeUndefined();
        await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
        await read(a);
        const back = { ...b };
        await read(a, back);
        expect(mod.accountFor(type)).toBe(back);
        expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'warn', title: '原本使用的帳戶目前無法使用，請重新選擇', body: '' });
    });

    it('keeps the missing choice across another market pick and restart, unless explicitly replaced', async () => {
        const f = { ...account, account_type: 'F' };
        await read(account, other, f);
        mod.selectAccount(other);
        await read(account, f);
        mod.selectAccount(f);
        vi.resetModules();
        mod = await import('./account-store');
        await read(account, f);
        expect(mod.accountFor('S')).toBeUndefined();
        await read(account, other, f);
        expect(mod.accountFor('S')).toBe(other);
        await read(account, f);
        mod.selectAccount(account);
        await read(other, account, f);
        expect(mod.accountFor('S')).toBe(account);
    });

    it('keeps the first default while missing, even when another window saves a different choice', async () => {
        await read(account);
        store.set('sj-pro-accounts-selected', JSON.stringify({ stock: 'b-other' }));
        await read(other);
        expect(mod.accountFor('S')).toBeUndefined();
        await read(other, account);
        expect(mod.accountFor('S')).toBe(account);
    });

    it('does not treat a failed or empty refresh as removal', async () => {
        await read(account);
        fetchAccounts.mockRejectedValue(new Error('offline'));
        await mod.refreshAccounts();
        expect(mod.accountFor('S')).toBe(account);
        await read();
        expect(mod.accountFor('S')).toBe(account);
        expect(mod.getAccountState().accounts).toEqual([account]);
        expect(notify).not.toHaveBeenCalled();
    });

    it('does not assume a legacy selection belongs to another login', async () => {
        store.set('sj-pro-accounts-selected', JSON.stringify({ stock: 'b-other' }));
        await read(account);
        expect(mod.accountFor('S')).toBeUndefined();
    });

    it('separates confirmed login identities and restores each choice on return', async () => {
        const second = { ...account, person_id: 'B123456789', account_id: 'second' };
        await read(account, other);
        mod.selectAccount(other);
        await read(second);
        expect(mod.accountFor('S')).toBe(second);
        mod.selectAccount(second);
        await read(account, other);
        expect(mod.accountFor('S')).toBe(other);
        expect(store.get('sj-pro-accounts-selected')).not.toContain(second.person_id);
    });
});

it('keeps separate choices for known simulation and production across restart (#762)', async () => {
    const other = { ...account, account_id: 'other' };
    const mode = (simulation: boolean) => info.observeServerInfo(info.beginServerInfoRequest(), { simulation } as import('./shioaji').ServerInfo);
    fetchAccounts.mockResolvedValue([account, other]);
    mode(true);
    await mod.loadAccountsShared();
    mod.selectAccount(other);
    mode(false);
    mod.selectAccount(account);
    vi.resetModules();
    mod = await import('./account-store');
    info = await import('./server-info-store');
    await mod.loadAccountsShared();
    mode(true);
    expect(mod.accountFor('S')).toBe(other);
    mode(false);
    expect(mod.accountFor('S')).toBe(account);
});

it('requires a choice even with a single unrelated account in the new mode', async () => {
    const mode = (simulation: boolean) => info.observeServerInfo(info.beginServerInfoRequest(), { simulation } as import('./shioaji').ServerInfo);
    fetchAccounts.mockResolvedValue([account]);
    mode(true);
    await mod.loadAccountsShared();
    mod.selectAccount(account);
    const production = { ...account, account_id: 'production' };
    fetchAccounts.mockResolvedValue([production]);
    mode(false);
    await mod.loadAccountsShared();
    expect(mod.accountFor('S')).toBeUndefined();
    await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
});

it('first mode discovery must not forget a missing in-memory default', async () => {
    fetchAccounts.mockResolvedValue([account]);
    await mod.loadAccountsShared();
    fetchAccounts.mockResolvedValue([{ ...account, account_id: 'other' }]);
    await mod.loadAccountsShared();
    info.observeServerInfo(info.beginServerInfoRequest(), { simulation: false } as import('./shioaji').ServerInfo);
    expect(mod.accountFor('S')).toBeUndefined();
});

it('a manual change in another window survives saving a different market here', async () => {
    const f = { ...account, account_type: 'F' };
    fetchAccounts.mockResolvedValue([account, f]);
    await mod.loadAccountsShared();
    store.set('sj-pro-accounts-selected', JSON.stringify({ stock: 'b-other' }));
    mod.selectAccount(f);
    expect(mod.accountFor('S')).toBe(account);
    expect(JSON.parse(store.get('sj-pro-accounts-selected')!).stock).toBe('b-other');
});

it('a new choice before the first mode response wins over a saved mode-specific choice', async () => {
    const mode = () => info.observeServerInfo(info.beginServerInfoRequest(), { simulation: true } as import('./shioaji').ServerInfo);
    const other = { ...account, account_id: 'other' };
    fetchAccounts.mockResolvedValue([account, other]);
    mode();
    await mod.loadAccountsShared();
    mod.selectAccount(account);
    vi.resetModules();
    mod = await import('./account-store');
    info = await import('./server-info-store');
    await mod.loadAccountsShared();
    mod.selectAccount(other);
    mode();
    expect(mod.accountFor('S')).toBe(other);
    vi.resetModules();
    mod = await import('./account-store');
    info = await import('./server-info-store');
    mode();
    await mod.loadAccountsShared();
    expect(mod.accountFor('S')).toBe(other);
});

it('waits for late mode discovery before reporting an unavailable inherited selection', async () => {
    const mode = (simulation: boolean) => info.observeServerInfo(info.beginServerInfoRequest(), { simulation } as import('./shioaji').ServerInfo);
    const other = { ...account, account_id: 'other' };
    fetchAccounts.mockResolvedValue([account, other]);
    mode(false);
    await mod.loadAccountsShared();
    mod.selectAccount(other);
    vi.resetModules();
    mod = await import('./account-store');
    info = await import('./server-info-store');
    fetchAccounts.mockResolvedValue([account]);
    await mod.loadAccountsShared();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(notify).not.toHaveBeenCalled();
    mode(true);
    expect(mod.accountFor('S')).toBeUndefined();
    await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
});

it('does not assume a different login when the new list lacks a person id', async () => {
    const other = { ...account, account_id: 'other' };
    fetchAccounts.mockResolvedValue([account, other]);
    await mod.loadAccountsShared();
    mod.selectAccount(other);
    fetchAccounts.mockResolvedValue([{ ...account, person_id: '' }]);
    await mod.loadAccountsShared();
    expect(mod.accountFor('S')).toBeUndefined();
    await mod.loadAccountsShared();
    expect(mod.accountFor('S')).toBeUndefined();
});

it('remembers the first tradable account even when it became eligible only after /info', async () => {
    fetchAccounts.mockResolvedValue([{ ...account, signed: false }]);
    await mod.loadAccountsShared();
    info.observeServerInfo(info.beginServerInfoRequest(), { simulation: true } as import('./shioaji').ServerInfo);
    expect(mod.accountFor('S')?.account_id).toBe('a');
    fetchAccounts.mockResolvedValue([{ ...account, account_id: 'other', signed: false }]);
    await mod.loadAccountsShared();
    expect(mod.accountFor('S')).toBeUndefined();
});

function observe(simulation: boolean, instance_id?: string) {
    info.observeServerInfo(info.beginServerInfoRequest(), { simulation, instance_id } as import('./shioaji').ServerInfo);
}
async function readInMode(simulation: boolean, list: typeof account[], instance?: string) {
    fetchAccounts.mockResolvedValue(list);
    observe(simulation, instance);
    await mod.loadAccountsShared();
}
async function restart() {
    vi.resetModules();
    mod = await import('./account-store');
    info = await import('./server-info-store');
}
describe('account selection and server changes (#762)', () => {
    const second = { ...account, account_id: 'second' };
    const read = async (...list: typeof account[]) => {
        fetchAccounts.mockResolvedValue(list);
        await mod.loadAccountsShared();
    };
    it.each([false, true])('inherits the simulation selection in production (restart=%s)', async cold => {
        await readInMode(true, [account, second]);
        mod.selectAccount(second);
        if (cold) await restart();
        await readInMode(false, [account, second]);
        expect(mod.accountFor('S')).toBe(second);
        expect(notify).not.toHaveBeenCalled();
    });

    it('does not expose the last mode’s selection while waiting for /info', async () => {
        await readInMode(false, [account, second]);
        mod.selectAccount(second);
        await readInMode(true, [account, second]);
        mod.selectAccount(account);
        await restart();
        await read(account, second);
        expect(mod.getAccountState().loaded).toBe(true); // positions can use the list before /info
        expect(mod.accountFor('S')).toBeUndefined();
        observe(false);
        expect(mod.accountFor('S')).toBe(second);
    });

    it('seeds both modes from legacy storage before the first simulation edit', async () => {
        store.set('sj-pro-accounts-selected', JSON.stringify({ stock: 'b-second' }));
        const f = { ...account, account_type: 'F' };
        await readInMode(true, [account, second, f]);
        mod.selectAccount(f);
        mod.selectAccount(account);
        await restart();
        await readInMode(false, [account, second, f]);
        expect(mod.accountFor('S')).toBe(second);
    });

    it('keeps the unowned legacy choice for another login across restart', async () => {
        store.set('sj-pro-accounts-selected', JSON.stringify({ stock: 'b-second' }));
        const b = { ...account, person_id: 'B123456789' };
        await readInMode(false, [b]);
        expect(mod.accountFor('S')).toBeUndefined();
        mod.selectAccount(b);
        await restart();
        await readInMode(false, [account, second]);
        expect(mod.accountFor('S')).toBe(second);
    });

    it('does not substitute or notify during a temporary loss of simulation mode', async () => {
        const unsigned = { ...second, signed: false };
        await readInMode(true, [account, unsigned]);
        mod.selectAccount(unsigned);
        info.forgetServerInfo('');
        expect(mod.accountFor('S')).toBeUndefined();
        await vi.dynamicImportSettled();
        expect(notify).not.toHaveBeenCalled();
        observe(true);
        expect(mod.accountFor('S')).toBe(unsigned);
    });

    it('takes the first eligible account for a new user', async () => {
        await readInMode(false, [{ ...account, signed: false }, second]);
        expect(mod.accountFor('S')).toBe(second);
    });

    it('does not warn against the previous mode’s rows', async () => {
        await readInMode(false, [second]);
        mod.selectAccount(second);
        await readInMode(true, [account]);
        mod.selectAccount(account);
        await vi.dynamicImportSettled();
        notify.mockClear();
        observe(false);
        await vi.dynamicImportSettled();
        expect(notify).not.toHaveBeenCalled();
        await read(second);
        expect(mod.accountFor('S')).toBe(second);
    });

    it('uses only the latest choice when an older one returns, even across restart', async () => {
        await readInMode(false, [account, second]);
        mod.selectAccount(second);
        await read(account);
        await vi.dynamicImportSettled();
        expect(notify).toHaveBeenCalledOnce();
        mod.selectAccount(account);
        notify.mockClear();
        await read(second, account);
        await vi.dynamicImportSettled();
        expect.soft(mod.accountFor('S')).toBe(account);
        expect.soft(notify).not.toHaveBeenCalled();
        await read(second);
        await read(second);
        await vi.dynamicImportSettled();
        expect.soft(mod.accountFor('S')).toBeUndefined();
        expect(notify).toHaveBeenCalledOnce();
        await restart();
        await readInMode(false, [second, account]);
        expect(mod.accountFor('S')).toBe(account);
    });

    it('does not inherit an automatic first account in another mode', async () => {
        await readInMode(true, [account]);
        await readInMode(false, [second, account]);
        expect(mod.accountFor('S')).toBe(second);
        expect(notify).not.toHaveBeenCalled();
    });

    it('saves a successful inheritance independently of later simulation edits', async () => {
        await readInMode(true, [account, second]);
        mod.selectAccount(second);
        await readInMode(false, [account, second]);
        expect(mod.accountFor('S')).toBe(second);
        await readInMode(true, [account, second]);
        mod.selectAccount(account);
        await restart();
        await readInMode(false, [account, second]);
        expect(mod.accountFor('S')).toBe(second);
    });

    it('keeps the main window’s manual production choice when a popout inherits late', async () => {
        await readInMode(true, [account, second]);
        mod.selectAccount(second);
        const main = mod;
        const mainInfo = info;
        await restart(); // independent popout store, same localStorage
        base.child = true;
        observe(true);
        await mod.loadAccountsShared();
        expect(mod.accountFor('S')).toBe(second);

        base.child = false;
        mainInfo.observeServerInfo(mainInfo.beginServerInfoRequest(), { simulation: false } as import('./shioaji').ServerInfo);
        await main.loadAccountsShared();
        expect(main.accountFor('S')).toBe(second);
        main.selectAccount(account);
        expect(main.accountFor('S')).toBe(account);

        base.child = true;
        const write = vi.spyOn(localStorage, 'setItem');
        try {
            observe(false);
            expect.soft(mod.accountFor('S')).toBe(account);
            await mod.loadAccountsShared();
            expect.soft(mod.accountFor('S')).toBe(account);
            expect.soft(write).not.toHaveBeenCalled();
        } finally { write.mockRestore(); }
        base.child = false;
        await restart();
        observe(false);
        await mod.loadAccountsShared();
        expect(mod.accountFor('S')).toBe(account);
    });

    it('updates the legacy fields on a known-mode save', async () => {
        store.set('sj-pro-accounts-selected', JSON.stringify({ stock: 'b-a' }));
        await readInMode(false, [account, second]);
        mod.selectAccount(second);
        expect(JSON.parse(store.get('sj-pro-accounts-selected')!).stock).toBe('b-second');
    });

    it.each([false, true])('refreshes on instance change without losing the selection (child=%s)', async child => {
        base.child = child;
        await readInMode(false, [account, second], 'one');
        mod.selectAccount(second);
        const seen: (typeof account | null)[] = [];
        const stop = mod.subscribeAccounts(() => seen.push(mod.getAccountState().selectedStock));
        let release!: (rows: typeof account[]) => void;
        fetchAccounts.mockReturnValue(new Promise(resolve => { release = resolve; }));
        observe(false, 'two');
        observe(false, 'two');
        expect.soft(fetchAccounts).toHaveBeenCalledTimes(2);
        expect.soft(mod.getAccountState().accounts).toEqual([account, second]);
        expect(mod.accountFor('S')).toBe(second);
        const fresh = { ...second };
        release([fresh]);
        await vi.waitFor(() => expect(mod.accountFor('S')).toBe(fresh));
        stop();
        expect(seen).not.toContain(null);
        expect(notify).not.toHaveBeenCalled();
    });

    it.each([false, true])('refreshes on address change and ignores the old response (child=%s)', async child => {
        base.child = child;
        await readInMode(false, [account], 'one');
        let release!: (rows: typeof account[]) => void;
        fetchAccounts.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
        const old = mod.refreshAccounts();
        const fresh = { ...second, person_id: 'B123456789' };
        fetchAccounts.mockResolvedValue([fresh]);
        base.value = 'https://fixture.invalid';
        info.forgetServerInfo(base.value);
        expect.soft(fetchAccounts).toHaveBeenCalledTimes(3);
        expect(mod.getAccountState().accounts).toEqual([]);
        observe(false, 'two');
        release([account]);
        await old;
        await vi.waitFor(() => expect(mod.accountFor('S')).toBe(fresh));
        expect(mod.getAccountState().loadError).toBe(false);
    });

    it('retries a failed popout address change only on successful /info, even in the same mode', async () => {
        base.child = true;
        await readInMode(false, [account], 'one');
        fetchAccounts.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('starting'));
        base.value = 'https://fixture.invalid';
        info.forgetServerInfo(base.value);
        await vi.waitFor(() => expect(mod.getAccountState()).toMatchObject({ loadError: true, accounts: [] }));
        info.observeServerInfo(info.beginServerInfoRequest(), undefined);
        expect(fetchAccounts).toHaveBeenCalledTimes(2);
        observe(false, 'two');
        expect(fetchAccounts).toHaveBeenCalledTimes(3);
        await expect(mod.loadAccountsShared()).rejects.toThrow('starting');
        expect(fetchAccounts).toHaveBeenCalledTimes(3);
        fetchAccounts.mockResolvedValue([second]);
        observe(false, 'two');
        observe(false, 'two');
        await vi.waitFor(() => expect(mod.getAccountState()).toMatchObject({ loadError: false, accounts: [second] }));
        expect(mod.accountFor('S')).toBeUndefined(); // the original default is missing
        expect(fetchAccounts).toHaveBeenCalledTimes(4);
    });

    it('does not start the first account read on /info', () => {
        fetchAccounts.mockResolvedValue([]);
        observe(false, 'one');
        observe(false, 'one');
        expect(fetchAccounts).not.toHaveBeenCalled();
    });

    it('accepts a successful empty list until the instance changes', async () => {
        await readInMode(false, [], 'one');
        observe(false, 'one');
        info.forgetServerInfo('');
        observe(false, 'one');
        expect(fetchAccounts).toHaveBeenCalledOnce();
        fetchAccounts.mockResolvedValue([account]);
        observe(false, 'two');
        await vi.waitFor(() => expect(mod.accountFor('S')).toBe(account));
        expect(fetchAccounts).toHaveBeenCalledTimes(2);
    });

    it('remembers the instance through unavailable /info and retries a failed reread', async () => {
        await readInMode(false, [account], 'one');
        info.forgetServerInfo('');
        await read(account);
        fetchAccounts.mockRejectedValueOnce(new Error('offline'));
        observe(false, 'two');
        expect(fetchAccounts).toHaveBeenCalledTimes(3);
        await vi.waitFor(() => expect(mod.getAccountState().loadError).toBe(true));
        expect(mod.accountFor('S')).toBe(account);
        mod.ensureAccounts();
        expect(fetchAccounts).toHaveBeenCalledTimes(4);
        await vi.waitFor(() => expect(mod.getAccountState().loadError).toBe(false));
    });

    it('ignores the legacy mirror when both modes have since selected another account', async () => {
        store.set('sj-pro-accounts-selected', JSON.stringify({ stock: 'b-a' }));
        await readInMode(true, [account, second]);
        mod.selectAccount(second);
        await readInMode(false, [account, second]);
        mod.selectAccount(second);
        await restart();
        await read(account, second);
        expect(mod.accountFor('S')).not.toBe(account);
        observe(false);
        expect(mod.accountFor('S')).toBe(second);
    });

    it('retries a retained empty response during bootstrap', async () => {
        await readInMode(false, [account], 'one');
        await read();
        expect(mod.accountFor('S')).toBe(account);
        observe(false, 'one');
        expect(fetchAccounts).toHaveBeenCalledTimes(2);
        fetchAccounts.mockResolvedValue([second]);
        mod.ensureAccounts();
        expect(fetchAccounts).toHaveBeenCalledTimes(3);
        await mod.refreshAccounts();
        expect(mod.getAccountState().accounts).toEqual([second]);
    });
});
