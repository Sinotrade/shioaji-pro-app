// 零股下單區：排行按「下單」帶入（買進、委賣價、預設股數、不超過委賣量）→ 按兩次才送 → 走 placeQuickOrder（盤中零股、手動）；
// 檢查跳動點、漲跌停、LIVE、帳號；取消確認與失敗寫原因；換帳號切全域帳號
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Acc = { account_type: string; person_id: string; broker_id: string; account_id: string; signed: boolean; username: string };
const A1: Acc = { account_type: 'S', person_id: 'P', broker_id: '9A95', account_id: '1234567', signed: true, username: '王小明' };
const A2: Acc = { account_type: 'S', person_id: 'P', broker_id: '9A95', account_id: '7654321', signed: true, username: '王小明' };
const F1: Acc = { account_type: 'F', person_id: 'P', broker_id: 'F002', account_id: '1111111', signed: true, username: '王小明' };

const m = vi.hoisted(() => ({
    quotes: new Map<string, unknown>(),
    live: true,
    accounts: [] as unknown[],
    selected: null as unknown,
    selectedCalls: [] as unknown[],
    orders: [] as unknown[][],
    orderResult: null as null | Error,
}));

vi.mock('../hooks/use-stream', () => ({
    useQuote: (code: string | null, opts?: { oddLot?: boolean }) => (code ? m.quotes.get(`${code}|${opts?.oddLot ? 'odd' : 'reg'}`) : undefined),
    useTradingLive: () => m.live,
}));
vi.mock('../lib/account-store', () => ({
    useAccounts: () => ({ accounts: m.accounts, selectedStock: m.selected, selectedFutures: null }),
    selectAccount: (a: unknown) => {
        m.selectedCalls.push(a);
        m.selected = a;
    },
}));
vi.mock('../lib/account-tradable', () => ({ canTrade: (a: { signed: boolean } | null) => !!a?.signed }));
vi.mock('../lib/contracts-cache', () => ({
    ensureContract: (code: string) => Promise.resolve({ code, exchange: 'TSE', security_type: 'STK', limit_up: 2330, limit_down: 1910, reference: 2120 }),
}));
vi.mock('../lib/privacy', () => ({
    usePrivacyMode: () => false,
    maskAccountId: (id: string) => id,
    maskName: (n: string) => n,
}));
vi.mock('../lib/shioaji', () => ({ fetchInfo: () => Promise.resolve({ simulation: true }) }));
vi.mock('../lib/trade', () => ({
    placeQuickOrder: (...args: unknown[]) => {
        m.orders.push(args);
        return m.orderResult ? Promise.reject(m.orderResult) : Promise.resolve({});
    },
}));

import { OddOrderForm, type OddOrderTarget } from './odd-order-form';

let view: ReactTestRenderer | undefined;
const flush = async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
};
function textOf(n: ReactTestInstance | string): string {
    return typeof n === 'string' ? n : n.children.map(textOf).join('');
}
const all = () => textOf(view!.root);
const btn = (label: string) => view!.root.findAll((n) => n.type === 'button' && textOf(n) === label)[0]!;
const submit = () => view!.root.findAll((n) => n.type === 'button' && n.props.id === 'oddorder-submit')[0]!;
const input = (label: string) => view!.root.findAll((n) => n.type === 'input' && n.props['aria-label'] === label)[0]!;
const T = (over: Partial<OddOrderTarget> = {}): OddOrderTarget => ({ code: '2330', name: '台積電', exchange: 'TSE', ask: 2120, askVolume: 420, nonce: 1, ...over });

async function mount(target: OddOrderTarget | null) {
    await act(async () => {
        view = create(createElement(OddOrderForm, { target }));
        await flush();
    });
}
async function rerender(target: OddOrderTarget | null) {
    await act(async () => {
        view!.update(createElement(OddOrderForm, { target }));
        await flush();
    });
}
async function click(b: ReactTestInstance) {
    await act(async () => {
        b.props.onClick();
        await flush();
    });
}

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    // 測試環境（node）沒有 localStorage：用記憶體版的，記設定的那幾個值看得到
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, String(v)),
        removeItem: (k: string) => void store.delete(k),
        clear: () => store.clear(),
    });
    m.quotes = new Map();
    m.quotes.set('2330|odd', { bidask: { code: '2330', bid_price: ['2115'], bid_volume: [30], ask_price: ['2120'], ask_volume: [420] } });
    m.quotes.set('2330|reg', { tick: { code: '2330', close: '2130' } });
    m.live = true;
    m.accounts = [A1, A2, F1];
    m.selected = A1;
    m.selectedCalls = [];
    m.orders = [];
    m.orderResult = null;
    try {
        localStorage.clear();
    } catch {
        /* 沒有 localStorage */
    }
});
afterEach(() => {
    act(() => view?.unmount());
    view = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('零股下單區', () => {
    it('還沒帶股票：提示到左邊按「下單」，送出按不下去', async () => {
        await mount(null);
        expect(all()).toContain('在左邊排行按「下單」帶入股票');
        expect(submit().props.disabled).toBe(true);
    });

    it('帶入：買進、價格＝委賣一、股數＝預設；按一次只待確認，再按一次才用盤中零股、手動的路送出', async () => {
        await mount(T());
        expect(all()).toContain('2330');
        expect(all()).toContain('台積電');
        expect(all()).toContain('模擬');
        expect(input('價格').props.value).toBe('2120');
        expect(input('股數').props.value).toBe(1);
        expect(btn('買進').props['aria-pressed']).toBe(true);

        await click(btn('100 股'));
        expect(input('股數').props.value).toBe(100);
        expect(all()).toContain('約 212,000 元');

        await click(submit());
        expect(m.orders).toHaveLength(0);
        expect(textOf(submit())).toContain('再按一次送出：買進 100 股 @ 2,120');

        await click(submit());
        expect(m.orders).toHaveLength(1);
        const [contract, action, price, qty, opts] = m.orders[0]!;
        expect(contract).toMatchObject({ code: '2330', exchange: 'TSE', security_type: 'STK' });
        expect([action, price, qty]).toEqual(['Buy', 2120, 100]);
        expect(opts).toEqual({ orderLot: 'IntradayOdd', account: A1, source: 'manual' });
        expect(all()).toContain('已送出：買進 2330 100 股 @ 2,120');
    });

    it('預設股數 50＋不超過委賣量：委賣只有 20 股就帶 20；不勾就帶 50；再按一次「下單」重新帶入', async () => {
        localStorage.setItem('sj-oddrank-orderqty', '50');
        await mount(T({ askVolume: 20 }));
        expect(input('股數').props.value).toBe(20);
        expect(input('預設股數').props.value).toBe(50);

        const cap = view!.root.findAll((n) => n.type === 'input' && n.props.type === 'checkbox')[0]!;
        await act(async () => cap.props.onChange({ target: { checked: false } }));
        expect(localStorage.getItem('sj-oddrank-ordercap')).toBe('0');
        await rerender(T({ askVolume: 20, nonce: 2 }));
        expect(input('股數').props.value).toBe(50);
    });

    it('委賣價、委買價、整股價一鍵帶入；跳動點加減一檔', async () => {
        await mount(T());
        await click(btn('委買價'));
        expect(input('價格').props.value).toBe('2115');
        await click(btn('整股價'));
        expect(input('價格').props.value).toBe('2130');
        await click(view!.root.findAll((n) => n.type === 'button' && n.props['aria-label'] === '價格加一檔')[0]!);
        expect(input('價格').props.value).toBe('2135');
        await click(btn('委賣量'));
        expect(input('股數').props.value).toBe(420);
    });

    it('檢查：不在跳動點、超過漲停、低於跌停、行情不是 LIVE、沒有證券帳號 → 送不出去', async () => {
        await mount(T());
        const setPrice = async (v: string) => act(async () => input('價格').props.onChange({ target: { value: v } }));
        await setPrice('2121');
        expect(all()).toContain('價格不在跳動點上');
        expect(submit().props.disabled).toBe(true);
        await setPrice('2400');
        expect(all()).toContain('超過漲停 2,330');
        await setPrice('1900');
        expect(all()).toContain('低於跌停 1,910');
        await setPrice('2120');
        expect(submit().props.disabled).toBe(false);

        m.live = false;
        await rerender(T());
        expect(all()).toContain('行情連線不是 LIVE');
        expect(submit().props.disabled).toBe(true);

        m.live = true;
        m.accounts = [F1];
        m.selected = null;
        await rerender(T());
        expect(all()).toContain('沒有可以下單的證券帳號');
    });

    it('賣出；確認視窗按取消寫「已取消」；送單失敗寫原因', async () => {
        await mount(T());
        await click(btn('賣出'));
        m.orderResult = Object.assign(new Error('已取消下單'), { name: 'OrderConfirmCancelled' });
        await click(submit());
        await click(submit());
        expect(m.orders[0]![1]).toBe('Sell');
        expect(all()).toContain('已取消下單');

        m.orderResult = new Error('庫存不足');
        await click(submit());
        await click(submit());
        expect(all()).toContain('沒有送出：庫存不足');
    });

    it('換帳號：切全域帳號（跟帳務同步）、待確認取消；期貨帳號不列', async () => {
        await mount(T());
        await click(submit());
        expect(textOf(submit())).toContain('再按一次送出');
        const select = view!.root.findAll((n) => n.type === 'select')[0]!;
        expect(select.findAllByType('option').map((o) => o.props.value)).toEqual(['9A95-1234567', '9A95-7654321']);
        await act(async () => select.props.onChange({ target: { value: '9A95-7654321' } }));
        expect(m.selectedCalls).toEqual([A2]);
        expect(textOf(submit())).not.toContain('再按一次送出');
    });

    it('按了第一次 5 秒沒按第二次：待確認自動取消', async () => {
        vi.useFakeTimers();
        await mount(T());
        await click(submit());
        expect(textOf(submit())).toContain('再按一次送出');
        await act(async () => {
            vi.advanceTimersByTime(5_000);
            await flush();
        });
        expect(textOf(submit())).not.toContain('再按一次送出');
        expect(m.orders).toHaveLength(0);
    });
});
