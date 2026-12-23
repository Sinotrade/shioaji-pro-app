// 權證閃電下單（docs/qa/warrant-rules.md）：權證走證券帳戶、固定整張現股
//（不得零股、不適用信用），外國標的權證（第六碼 F／Q）無漲跌幅、市價鈕停用。
// SDK 1.7 以前權證可能標成 STK：以代號判斷，行為與 WRT 相同。
import { createElement } from 'react';
import '../test/server-mode-confirmed';
import { ensureServerMode } from '../lib/server-mode-ready';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../hooks/use-flash-ladder', () => ({ useFlashLadder: () => ({ marks: new Map(), protectedQty: 0, background: false }) }));
vi.mock('../lib/flash-conditional', () => ({ flashStopProtections: mocks.stop,
    flashAddTrigger: mocks.add, flashPlaceBracket: mocks.bracket }));
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
const mocks = vi.hoisted(() => ({ place: vi.fn(), notify: vi.fn(), add: vi.fn(), bracket: vi.fn(), stop: vi.fn(), stockExit: vi.fn(), store: new Map<string, string>() }));
const accounts: Account[] = [
    { account_type: 'S', broker_id: 'BR', account_id: 'A1234', signed: true, person_id: '', username: '' },
    { account_type: 'F', broker_id: 'BR', account_id: 'F5678', signed: true, person_id: '', username: '' },
];
vi.mock('../lib/account-store', () => ({ ensureAccounts: () => undefined, useAccounts: () => ({ loaded: true, accounts, selectedStock: accounts[0], selectedFutures: accounts[1] }) }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live', useQuote: () => undefined, useTradingLive: () => true }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: { tick: { close: '5', volume: 1 } }, snapshot: { close: 5 }, book: undefined }) }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: vi.fn(), cancelOrders: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: mocks.notify, placeQuickOrder: mocks.place, placeStockExitByShares: mocks.stockExit }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined }));
vi.mock('../lib/tick-bands', () => ({ useTickBandsVersion: () => 0, bandTickFor: () => undefined, prefetchTickBands: () => undefined }));
import { FlashOrder } from './flash-order';
import { WARRANT_FLASH_TEXT, WARRANT_TEXT } from '../lib/warrant-rules';
import * as css from './flash-order.css';

const wrt = { code: '030392', name: '台積電群益64購09', security_type: 'WRT', exchange: 'TSE', target_code: null, reference: 5, limit_up: 7.2, limit_down: 3.1 } as unknown as ContractInfo;
const otcWrt = { ...wrt, code: '700001', name: '上櫃測試購', exchange: 'OTC' } as ContractInfo;
const stkTyped = { ...wrt, security_type: 'STK' } as ContractInfo;
const foreign = { ...wrt, code: '03001F', name: '外國標的購', limit_up: 0, limit_down: 0 } as ContractInfo;
const foreignStkTyped = { ...foreign, security_type: 'STK' } as ContractInfo;
const stk = { code: '2330', name: '台積電', security_type: 'STK', exchange: 'TSE', target_code: null, reference: 100, limit_up: 110, limit_down: 90 } as unknown as ContractInfo;

const text = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c : text(c))).join('');
const roots: ReactTestRenderer[] = [];
const button = (r: ReactTestRenderer, label: string) => r.root.findAllByType('button').find(b => text(b).includes(label))!;
const mktBtn = (r: ReactTestRenderer, side: '買' | '賣') => r.root.findAllByType('button').find(b => text(b) === `市價${side}`)!;
const kind = (r: ReactTestRenderer) => text(r.root.findAll(n => n.props['data-testid'] === 'flash-kind')[0]!);
const props = (contract: ContractInfo, extra: Record<string, unknown> = {}) => ({ contract, trades: [], positions: [], ...extra });
const mount = async (contract: ContractInfo, extra: Record<string, unknown> = {}) => {
    let r!: ReactTestRenderer;
    await act(async () => { r = create(createElement(FlashOrder, props(contract, extra))); });
    roots.push(r);
    return r;
};
const show = async (r: ReactTestRenderer, contract: ContractInfo, extra: Record<string, unknown> = {}) => {
    await act(async () => { r.update(createElement(FlashOrder, props(contract, extra))); });
};
const arm = async (r: ReactTestRenderer) => { await act(async () => { button(r, '啟用閃電下單').props.onClick(); }); };
const buyCellAt = (r: ReactTestRenderer, price: string) => r.root.findAll(n => {
    if (n.type !== 'div') return false;
    const title = String(n.props.title ?? '');
    return title.startsWith(`限價買 ${price}`) && !/[\d.]/.test(title.charAt(`限價買 ${price}`.length));
})[0];

beforeEach(() => {
    vi.clearAllMocks();
    mocks.store.clear();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: (k: string) => mocks.store.get(k) ?? null, setItem: (k: string, v: string) => { mocks.store.set(k, v); } });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    mocks.place.mockResolvedValue({ status: { status: 'PendingSubmit' } });
    mocks.add.mockResolvedValue({ id: 't1' });
    mocks.bracket.mockResolvedValue('trigger');
    mocks.stop.mockResolvedValue({ stopped: 1, blocked: [], failed: [], restore: [] });
    mocks.stockExit.mockResolvedValue([]);
});
afterEach(async () => {
    for (const r of roots.splice(0)) await act(async () => r.unmount());
    vi.unstubAllGlobals();
});

describe.each([
    ['WRT 上市權證', wrt],
    ['WRT 上櫃權證', otcWrt],
    ['標成 STK 的權證代號', stkTyped],
])('%s 可以閃電下單', (_name, contract) => {
    it('走證券帳戶、整張現股，限價點價送出', async () => {
        const r = await mount(contract);
        expect(kind(r)).toBe('權證張');
        await arm(r);
        const cell = buyCellAt(r, '5.00');
        expect(cell).toBeDefined();
        await act(async () => { cell!.props.onClick({ altKey: false }); });
        expect(mocks.place).toHaveBeenCalledOnce();
        const [sent, action, price, qty, opts] = mocks.place.mock.calls[0]!;
        expect(sent).toMatchObject({ code: contract.code });
        expect(action).toBe('Buy');
        expect(price).toBe(5);
        expect(qty).toBe(1);
        expect(opts.account).toBe(accounts[0]);
        expect(opts.orderLot).toBeUndefined();
        expect(opts.orderCond).toBeUndefined();
    });

    it('階梯照權證級距：5 元以上跳 0.05、以下跳 0.01', async () => {
        const r = await mount(contract);
        await arm(r);
        expect(buyCellAt(r, '5.05')).toBeDefined();
        expect(buyCellAt(r, '4.99')).toBeDefined();
        // 股票表在 5–10 元是 0.01，權證不會出現 5.01
        expect(buyCellAt(r, '5.01')).toBeUndefined();
    });

    it('國內標的權證有漲跌幅：市價鈕可用', async () => {
        const r = await mount(contract);
        expect(mktBtn(r, '買').props.disabled).toBe(false);
        expect(mktBtn(r, '賣').props.disabled).toBe(false);
    });
});

it('面板存著盤中零股與融資：權證固定整張現股，設定保留，換回股票時恢復', async () => {
    const owner = { lot: 'IntradayOdd', credit: { cond: 'MarginTrading', daytradeShort: false } };
    const extra = () => ({ lot: owner.lot, onLotChange: (l: string) => { owner.lot = l; }, credit: owner.credit, onCreditChange: (c: typeof owner.credit) => { owner.credit = c; } });
    const r = await mount(wrt, extra());
    expect(kind(r)).toBe('權證張');
    expect(text(r.root)).not.toContain('融資');
    await arm(r);
    await act(async () => { buyCellAt(r, '5.00')!.props.onClick({ altKey: false }); });
    const opts = mocks.place.mock.calls[0]![4];
    expect(opts.orderLot).toBeUndefined();
    expect(opts.orderCond).toBeUndefined();
    expect(owner.lot).toBe('IntradayOdd');
    expect(owner.credit.cond).toBe('MarginTrading');
    await show(r, stk, extra());
    expect(kind(r)).toBe('零股股');
});

it('設定選單：權證不顯示零股與信用選項，改顯示說明', async () => {
    const r = await mount(wrt);
    await act(async () => { r.root.findAll(n => n.props['data-testid'] === 'flash-settings')[0]!.props.onClick(); });
    const all = text(r.root);
    expect(all).toContain('權證只能以整張');
    expect(all).not.toContain('股（盤中零股）');
    expect(r.root.findAll(n => n.props.role === 'menuitemcheckbox' && text(n).includes('現股當沖先賣'))).toHaveLength(0);
    expect(r.root.findAll(n => n.props.role === 'menuitemradio' && text(n).includes('融資'))).toHaveLength(0);
});

describe.each([
    ['WRT 外國標的', foreign],
    ['標成 STK 的外國標的權證', foreignStkTyped],
])('%s：無漲跌幅、交易所不收市價', (_name, contract) => {
    it('市價鈕停用並說明原因，點價限價照常', async () => {
        const r = await mount(contract);
        for (const side of ['買', '賣'] as const) {
            expect(mktBtn(r, side).props.disabled).toBe(true);
            expect(mktBtn(r, side).props.title).toBe(WARRANT_TEXT.foreignMarket);
        }
        await arm(r);
        await act(async () => { buyCellAt(r, '5.00')!.props.onClick({ altKey: false }); });
        expect(mocks.place).toHaveBeenCalledOnce();
        expect(mocks.place.mock.calls[0]![2]).toBe(5);
    });

    it('即使市價鈕被觸發（快捷鍵等），也不送出', async () => {
        const r = await mount(contract);
        await arm(r);
        await act(async () => { mktBtn(r, '買').props.onClick(); });
        expect(mocks.place).not.toHaveBeenCalled();
        expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ body: WARRANT_TEXT.foreignMarket }));
    });
});

describe('外國標的權證：市價停用要看得出來', () => {
    it('市價鈕帶鎖頭與規則樣式，面板上直接寫出原因', async () => {
        const r = await mount(foreign);
        const note = r.root.findAll(n => n.props['data-testid'] === 'flash-warrant-market');
        expect(note).toHaveLength(1);
        expect(text(note[0]!)).toBe(WARRANT_FLASH_TEXT.foreignMarket);
        expect(String(mktBtn(r, '買').props.className)).toContain(css.ruleLocked);
        expect(mktBtn(r, '買').findAll(n => n.props.className === css.ruleLockIcon).length).toBeGreaterThan(0);
    });

    it('國內標的權證與股票沒有這行說明，市價鈕不是規則停用樣式', async () => {
        for (const c of [wrt, stk]) {
            const r = await mount(c);
            expect(r.root.findAll(n => n.props['data-testid'] === 'flash-warrant-market')).toHaveLength(0);
            expect(String(mktBtn(r, '買').props.className)).not.toContain(css.ruleLocked);
        }
    });
});

describe('權證觸價單與自動停損停利（背景執行引擎 #217 已支援）', () => {
    const openMenu = async (r: ReactTestRenderer) => {
        await act(async () => { r.root.findAll(n => n.props['data-testid'] === 'flash-settings')[0]!.props.onClick(); });
    };
    const group = (r: ReactTestRenderer, label: string) => r.root.findAll(n => n.props.role === 'group' && n.props['aria-label'] === label);
    const headers = (r: ReactTestRenderer) => r.root.findAll(n => n.type === 'span' && (text(n) === '觸買' || text(n) === '觸賣'));
    const testId = (r: ReactTestRenderer, id: string) => r.root.findAll(n => n.props['data-testid'] === id && typeof n.type === 'string');
    // the 觸買 column on the row of `price` (same rows as the 限價買 cells)
    const trigBuyAt = (r: ReactTestRenderer, price: string) => {
        const cells = r.root.findAll(n => n.type === 'div' && String(n.props.title ?? '').startsWith('限價買 '));
        const row = cells.indexOf(buyCellAt(r, price)!);
        return r.root.findAll(n => n.type === 'div' && n.props['data-trigger'] === 'buy')[row]!;
    };
    const trigger = (send: { type: 'MKT' } | { type: 'LMT'; ticks: number }, protect = false) => ({
        orderOpts: { orderType: 'ROD', octype: 'Auto', futuresPriceType: 'MKT', triggerSend: send,
            protect: { on: protect, stopTicks: 10, takeTicks: 20, trail: null } },
        onOrderOptsChange: vi.fn(),
    });
    const marketItem = (r: ReactTestRenderer) => group(r, '觸價後')[0]!.findAll(n => n.type === 'button' && text(n) === '市價')[0]!;

    describe.each([
        ['WRT 上市權證', wrt],
        ['WRT 上櫃權證', otcWrt],
        ['標成 STK 的權證代號', stkTyped],
    ])('%s', (_name, contract) => {
        it('有觸買／觸賣欄；點觸買在權證價位掛整張觸價單（不帶零股）', async () => {
            const r = await mount(contract);
            expect(headers(r)).toHaveLength(2);
            await arm(r);
            await act(async () => { await trigBuyAt(r, '5.10').props.onClick(); });
            expect(mocks.add).toHaveBeenCalledOnce();
            const [t, sent, account] = mocks.add.mock.calls[0]!;
            expect(t).toMatchObject({ code: contract.code, condition: 'above', price: 5.1, action: 'Buy', quantity: 1, role: 'entry' });
            expect(t.orderLot).toBeUndefined();
            expect(t.send).toBeUndefined(); // 觸價後市價（國內標的有漲跌幅）
            expect(sent).toMatchObject({ code: contract.code });
            expect(account).toBe(accounts[0]);
        });

        it('選單有觸價後（市價可選）、觸價點法、自動停損停利', async () => {
            const r = await mount(contract);
            await openMenu(r);
            expect(group(r, '觸價後')).toHaveLength(1);
            expect(marketItem(r).props.disabled).toBe(false);
            expect(group(r, '觸價點法')).toHaveLength(1);
            expect(r.root.findAll(n => n.props.role === 'menuitem' && text(n).includes('自動停損停利'))).toHaveLength(1);
            expect(testId(r, 'flash-warrant-trigger-note')).toHaveLength(0);
            expect(testId(r, 'flash-warrant-protect-note')).toHaveLength(0);
        });

        it('自動停損停利開啟：觸價進場附括號單', async () => {
            const r = await mount(contract, trigger({ type: 'MKT' }, true));
            expect(testId(r, 'flash-protect').length).toBeGreaterThan(0);
            await arm(r);
            await act(async () => { await trigBuyAt(r, '5.10').props.onClick(); });
            expect(mocks.add).not.toHaveBeenCalled();
            expect(mocks.bracket).toHaveBeenCalledOnce();
            expect(mocks.bracket.mock.calls[0]![0]).toMatchObject({ action: 'Buy', entry: { type: 'touch', price: 5.1, condition: 'above' } });
        });
    });

    describe.each([
        ['WRT 外國標的', foreign],
        ['標成 STK 的外國標的權證', foreignStkTyped],
    ])('%s', (_name, contract) => {
        it('觸價後市價：觸價單不建立並說明要改限價', async () => {
            const r = await mount(contract, trigger({ type: 'MKT' }));
            expect(headers(r)).toHaveLength(2);
            await arm(r);
            await act(async () => { await trigBuyAt(r, '5.10').props.onClick(); });
            expect(mocks.add).not.toHaveBeenCalled();
            expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ body: WARRANT_FLASH_TEXT.foreignTrigger }));
            expect(trigBuyAt(r, '5.10').props.title).toBe(WARRANT_FLASH_TEXT.foreignTrigger);
        });

        it('觸價後限價：照權證價位掛觸價單', async () => {
            const r = await mount(contract, trigger({ type: 'LMT', ticks: 2 }));
            await arm(r);
            await act(async () => { await trigBuyAt(r, '5.10').props.onClick(); });
            expect(mocks.add).toHaveBeenCalledOnce();
            expect(mocks.add.mock.calls[0]![0]).toMatchObject({ price: 5.1, action: 'Buy', send: { type: 'LMT', ticks: 2 } });
        });

        it('選單：觸價後的市價停用並寫原因；自動停損停利收起並寫原因', async () => {
            const r = await mount(contract, trigger({ type: 'LMT', ticks: 1 }));
            await openMenu(r);
            expect(marketItem(r).props.disabled).toBe(true);
            expect(marketItem(r).props.title).toBe(WARRANT_FLASH_TEXT.foreignTriggerMenu);
            expect(text(testId(r, 'flash-warrant-trigger-note')[0]!)).toContain(WARRANT_FLASH_TEXT.foreignTriggerMenu);
            expect(r.root.findAll(n => n.props.role === 'menuitem' && text(n).includes('自動停損停利'))).toHaveLength(0);
            expect(text(testId(r, 'flash-warrant-protect-note')[0]!)).toContain(WARRANT_FLASH_TEXT.foreignProtect);
            expect(testId(r, 'flash-protect')).toHaveLength(0);
        });

        it('面板存著停損停利開啟：鈕留著讓使用者關掉，點價不送並說明', async () => {
            const r = await mount(contract, trigger({ type: 'LMT', ticks: 1 }, true));
            expect(testId(r, 'flash-protect').length).toBeGreaterThan(0);
            await arm(r);
            await act(async () => { buyCellAt(r, '5.00')!.props.onClick({ altKey: false }); });
            expect(mocks.place).not.toHaveBeenCalled();
            expect(mocks.bracket).not.toHaveBeenCalled();
            expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining(WARRANT_FLASH_TEXT.foreignProtect) }));
        });
    });

    it('股票：觸買／觸賣欄、觸價設定、停損停利照常，沒有權證說明', async () => {
        const r = await mount(stk);
        expect(headers(r)).toHaveLength(2);
        expect(r.root.findAll(n => n.props['data-trigger'] === 'buy' && n.type === 'div').length).toBeGreaterThan(0);
        expect(r.root.findAll(n => n.props['data-testid'] === 'flash-protect')).toHaveLength(1);
        await openMenu(r);
        expect(group(r, '觸價後')).toHaveLength(1);
        expect(marketItem(r).props.disabled).toBe(false);
        expect(group(r, '觸價點法')).toHaveLength(1);
        expect(r.root.findAll(n => n.props.role === 'menuitem' && text(n).includes('自動停損停利'))).toHaveLength(1);
        expect(testId(r, 'flash-warrant-trigger-note')).toHaveLength(0);
        expect(testId(r, 'flash-warrant-protect-note')).toHaveLength(0);
    });
});

describe('平倉：權證先確認能平倉，才取消停損停利', () => {
    const held = (contract: ContractInfo, shares: number) => ({ positions: [{ account: accounts[0], id: 1, code: contract.code, direction: 'Buy' as const,
        quantity: shares, price: 5, last_price: 5, pnl: 0, cond: 'Cash' }] });

    it.each([['WRT 外國標的', foreign], ['標成 STK 的外國標的', foreignStkTyped]])('%s：不取消保護、不送單，直接說明原因', async (_n, contract) => {
        const r = await mount(contract, held(contract, 2000));
        await arm(r);
        await act(async () => { await button(r, '平倉').props.onClick(); });
        expect(mocks.stop).not.toHaveBeenCalled();
        expect(mocks.stockExit).not.toHaveBeenCalled();
        expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '⚡ 平倉未送出',
            body: expect.stringContaining(WARRANT_TEXT.foreignMarket) }));
        expect(mocks.notify.mock.calls.at(-1)![0].body).toContain('停損停利維持不變');
    });

    it('國內標的權證有未滿一張的餘數：同樣先擋，不動保護', async () => {
        const r = await mount(wrt, held(wrt, 1500));
        await arm(r);
        await act(async () => { await button(r, '平倉').props.onClick(); });
        expect(mocks.stop).not.toHaveBeenCalled();
        expect(mocks.stockExit).not.toHaveBeenCalled();
        expect(mocks.notify.mock.calls.at(-1)![0].body).toContain('權證沒有零股');
    });

    it('國內標的權證整張：照常先取消停損停利再市價平倉', async () => {
        const sent = vi.fn();
        mocks.stockExit.mockImplementation(async (...a: unknown[]) => { await (a[4] as { beforeOrders: () => Promise<void> }).beforeOrders(); sent(); return []; });
        const r = await mount(wrt, held(wrt, 2000));
        await arm(r);
        await act(async () => { await button(r, '平倉').props.onClick(); });
        expect(mocks.stop).toHaveBeenCalledOnce();
        expect(mocks.stockExit).toHaveBeenCalledWith(expect.objectContaining({ code: wrt.code }), 'Sell', 2000, accounts[0], expect.anything());
        expect(sent).toHaveBeenCalledOnce();
        expect(mocks.stop.mock.invocationCallOrder[0]!).toBeLessThan(sent.mock.invocationCallOrder[0]!);
    });

    it('使用者不同意價格、或查不到價格：停損停利不取消', async () => {
        mocks.stockExit.mockRejectedValue(Object.assign(new Error('使用者取消委託'), { mutationNotStarted: true }));
        const r = await mount(stk, held(stk, 2000));
        await arm(r);
        await act(async () => { await button(r, '平倉').props.onClick(); });
        expect(mocks.stockExit).toHaveBeenCalledOnce();
        expect(mocks.stop).not.toHaveBeenCalled();
        expect(JSON.stringify(mocks.notify.mock.calls)).not.toContain('未受保護');
    });

    it('只送出整張、零股沒送（讀不到今天的漲跌停價）：說明留下的零股沒有保護，不說結果不明', async () => {
        mocks.stop.mockResolvedValue({ stopped: 1, blocked: [], failed: [], restore: [{ exitAction: 'Sell', stop: 95, take: 110, quantity: 1 }] });
        mocks.stockExit.mockImplementation(async (...a: unknown[]) => {
            await (a[4] as { beforeOrders: () => Promise<void> }).beforeOrders();
            throw Object.assign(new Error('整張分單已送出，零股 200 股未送出'), { oddNotSent: true });
        });
        const r = await mount(stk, held(stk, 1200));
        await arm(r);
        await act(async () => { await button(r, '平倉').props.onClick(); });
        expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '平倉只送出整張', body: expect.stringContaining('零股 200 股未送出') }));
        expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '⚡ 停損停利已取消（未受保護）', body: expect.stringContaining('留下的零股') }));
        expect(JSON.stringify(mocks.notify.mock.calls)).not.toMatch(/結果不明|結果未知/);
    });

    it('停損停利取消不了：不送出', async () => {
        const sent = vi.fn();
        mocks.stop.mockResolvedValue({ stopped: 0, blocked: ['出場委託處理中'], failed: [], restore: [] });
        mocks.stockExit.mockImplementation(async (...a: unknown[]) => { await (a[4] as { beforeOrders: () => Promise<void> }).beforeOrders(); sent(); return []; });
        const r = await mount(stk, held(stk, 2000));
        await arm(r);
        await act(async () => { await button(r, '平倉').props.onClick(); });
        expect(sent).not.toHaveBeenCalled();
        expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '⚡ 平倉未送出', body: expect.stringContaining('出場委託處理中') }));
    });
    it('模式無法確認：平倉不送，停損停利不動', async () => {
        const r = await mount(wrt, held(wrt, 2000));
        await arm(r);
        vi.mocked(ensureServerMode).mockClear();
        vi.mocked(ensureServerMode).mockRejectedValueOnce(Object.assign(new Error('還無法確認伺服器是模擬還是正式環境'), { mutationNotStarted: true as const }));
        await act(async () => { await button(r, '平倉').props.onClick(); });
        // 數量來自按下時那個模式的持倉：有開確認視窗也要比對
        expect(vi.mocked(ensureServerMode).mock.calls[0]![1]?.dialog).toBeFalsy();
        expect(mocks.stop).not.toHaveBeenCalled();
        expect(mocks.stockExit).not.toHaveBeenCalled();
        expect(mocks.place).not.toHaveBeenCalled();
    });
});
