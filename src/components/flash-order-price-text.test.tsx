import '../test/mock-order-reconciliation';
import '../test/server-mode-confirmed';
// 閃電下單價梯的價格：畫面照商品的跳動單位寫小數位（跳動小於 0.01 的刻意維持兩位，見 ladderPriceDecimals）；
// 點價、掛觸價、拖曳改價、刪單傳出去的是數值，不從畫面文字換算。格子一律用 data-side／data-trigger 與第幾列找，不看文字。送單、改單、刪單全部是 mock
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LadderMark } from '../lib/flash-trigger';
import type { ContractInfo } from '../lib/types/contract';
import type { Trade } from '../lib/types/order';
import type { Account } from '../lib/types/portfolio';

const m = vi.hoisted(() => ({ close: 0, marks: new Map<string, { buy: LadderMark[]; sell: LadderMark[] }>(),
    place: vi.fn(), add: vi.fn(), modify: vi.fn(), cancel: vi.fn() }));
const accounts: Account[] = [
    { account_type: 'S', broker_id: 'BR', account_id: 'S1', signed: true, person_id: '', username: '' },
    { account_type: 'F', broker_id: 'BR', account_id: 'F1', signed: true, person_id: '', username: '' },
];
vi.mock('../lib/account-store', () => ({ ensureAccounts: () => undefined, useAccounts: () => ({ loaded: true, accounts, selectedStock: accounts[0], selectedFutures: accounts[1] }) }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live', useQuote: () => undefined, useTradingLive: () => true }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: { tick: { close: String(m.close), volume: 1 } }, snapshot: { close: m.close }, book: undefined }) }));
vi.mock('../hooks/use-flash-ladder', () => ({ useFlashLadder: () => ({ marks: m.marks, protectedQty: 0, background: false }) }));
vi.mock('../lib/flash-conditional', () => ({ flashAddTrigger: m.add, flashModifyTrigger: m.modify, flashRemoveTrigger: vi.fn(), flashPlaceBracket: vi.fn(),
    flashStopProtections: async () => ({ stopped: 0, blocked: [], failed: [], restore: [] }) }));
// 級距表不連線：要用的表由測試自己灌（setTickBands）
vi.mock('../lib/shioaji', () => ({ cancelOrder: vi.fn(), cancelOrders: m.cancel, fetchTickBands: () => new Promise(() => {}) }));
vi.mock('../lib/trade', () => ({ notify: vi.fn(), placeQuickOrder: m.place, placeStockExitByShares: vi.fn() }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined }));
import { clearTickBands, setTickBands } from '../lib/tick-bands';
import { FlashOrder } from './flash-order';
import * as styles from './flash-order.css';

const ROWS = 7;
const ROW_H = 22;
const fut = (code: string, tick: number, extra: Partial<ContractInfo> = {}) => ({ code, name: code, security_type: 'FUT', exchange: 'TAIFEX', target_code: null,
    tick, reference: 0, limit_up: 0, limit_down: 0, ...extra }) as unknown as ContractInfo;
const stk = (code: string) => ({ code, name: code, security_type: 'STK', exchange: 'TSE', target_code: null, day_trade: 'Yes', reference: 0, limit_up: 0, limit_down: 0 }) as unknown as ContractInfo;
// server 的級距表（同 ticksize.test.ts）
const STOCK_FUT = [{ min: 0, max: 10, tick: 0.01 }, { min: 10, max: 50, tick: 0.05 }, { min: 50, max: 100, tick: 0.1 }, { min: 100, max: 500, tick: 0.5 }, { min: 500, max: 2500, tick: 1 }, { min: 2500, max: null, tick: 5 }];
const TXO = [{ min: 0, max: 10, tick: 0.1 }, { min: 10, max: 50, tick: 0.5 }, { min: 50, max: 500, tick: 1 }, { min: 500, max: 1000, tick: 5 }, { min: 1000, max: null, tick: 10 }];

/** 七列由上到下的價格與畫面文字，現價在正中間 */
const LADDERS: { name: string; contract: ContractInfo; prices: number[]; texts: string[] }[] = [
    { name: '跳動 0.0001、低於 500（匯率期貨）', contract: fut('XEFR1', 0.0001),
        prices: [1.0824, 1.0823, 1.0822, 1.0821, 1.082, 1.0819, 1.0818],
        texts: ['1.08', '1.08', '1.08', '1.08', '1.08', '1.08', '1.08'] },
    { name: '跳動 0.0001、高於 500', contract: fut('ZZAR1', 0.0001),
        prices: [612.3403, 612.3402, 612.3401, 612.34, 612.3399, 612.3398, 612.3397],
        texts: ['612.34', '612.34', '612.34', '612.34', '612.34', '612.34', '612.34'] },
    { name: '跳動 0.05、低於 500（個股期級距表）', contract: fut('CCFR1', 0.05, { tick_rule: 'stock_fut', underlying_kind: 'S' }),
        prices: [45.2, 45.15, 45.1, 45.05, 45, 44.95, 44.9],
        texts: ['45.20', '45.15', '45.10', '45.05', '45.00', '44.95', '44.90'] },
    { name: '跳動 0.05、高於 500（電子期）', contract: fut('EXFR1', 0.05),
        prices: [2345.2, 2345.15, 2345.1, 2345.05, 2345, 2344.95, 2344.9],
        texts: ['2,345.20', '2,345.15', '2,345.10', '2,345.05', '2,345.00', '2,344.95', '2,344.90'] },
    { name: '跳動 0.01、低於 500（個股期級距表）', contract: fut('CHFR1', 0.01, { tick_rule: 'stock_fut', underlying_kind: 'S' }),
        prices: [9.54, 9.53, 9.52, 9.51, 9.5, 9.49, 9.48],
        texts: ['9.54', '9.53', '9.52', '9.51', '9.50', '9.49', '9.48'] },
    { name: '跳動 0.01、高於 500', contract: fut('ZZBR1', 0.01),
        prices: [612.13, 612.12, 612.11, 612.1, 612.09, 612.08, 612.07],
        texts: ['612.13', '612.12', '612.11', '612.10', '612.09', '612.08', '612.07'] },
    { name: '跳動 1、高於 500（台指期）', contract: fut('TXFR1', 1),
        prices: [23289, 23288, 23287, 23286, 23285, 23284, 23283],
        texts: ['23,289', '23,288', '23,287', '23,286', '23,285', '23,284', '23,283'] },
    { name: '選擇權跨級距：50 以上跳 1、以下跳 0.5', contract: { ...fut('TXO23000A7', 1, { tick_rule: 'txo' }), security_type: 'OPT' } as ContractInfo,
        prices: [53, 52, 51, 50, 49.5, 49, 48.5],
        texts: ['53.00', '52.00', '51.00', '50.00', '49.50', '49.00', '48.50'] },
    { name: '個股跨 500：以上跳 1、以下跳 0.5', contract: stk('2454'),
        prices: [503, 502, 501, 500, 499.5, 499, 498.5],
        texts: ['503', '502', '501', '500', '499.50', '499.00', '498.50'] },
    { name: 'ETF 跳 0.01', contract: stk('00878'),
        prices: [23.48, 23.47, 23.46, 23.45, 23.44, 23.43, 23.42],
        texts: ['23.48', '23.47', '23.46', '23.45', '23.44', '23.43', '23.42'] },
];

const text = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c : text(c))).join('');
const button = (r: ReactTestRenderer, label: string) => r.root.findAllByType('button').find(b => text(b).includes(label))!;
const cells = (r: ReactTestRenderer, attr: 'data-side' | 'data-trigger', side: 'buy' | 'sell') => r.root.findAll(n => n.type === 'div' && n.props[attr] === side);
/** 第 i 列中間那一格（買量格的下一格）的價格；現價列後面接的「×單量」不算 */
const priceText = (r: ReactTestRenderer, i: number) => {
    const row = cells(r, 'data-side', 'buy')[i]!.parent!;
    return text(row.children[row.children.findIndex(c => typeof c !== 'string' && c.props['data-side'] === 'buy') + 1] as ReactTestInstance).split('×')[0];
};
const listeners: Record<string, ((e: unknown) => void)[]> = {};
let wheel: ((e: unknown) => void) | undefined;
let panelWidth = 0; // 0＝還沒量到，照設定（觸買／觸賣欄）
const fire = (type: string, e: unknown) => { for (const fn of [...(listeners[type] ?? [])]) fn(e); };
const roots: ReactTestRenderer[] = [];
const mount = async (contract: ContractInfo, prices: number[], trades: Trade[] = []) => {
    m.close = prices[3]!;
    let r!: ReactTestRenderer;
    await act(async () => {
        r = create(createElement(FlashOrder, { contract, trades, positions: [] }),
            { createNodeMock: () => ({ getBoundingClientRect: () => ({ top: 0, width: panelWidth }), clientHeight: ROWS * ROW_H,
                addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'wheel') wheel = fn; }, removeEventListener() {} }) });
    });
    roots.push(r);
    expect(cells(r, 'data-side', 'buy')).toHaveLength(ROWS);
    return r;
};
const arm = async (r: ReactTestRenderer) => { await act(async () => { button(r, '啟用閃電下單').props.onClick(); }); };
const order = (contract: ContractInfo, id: string, action: 'Buy' | 'Sell', price: number) => {
    const account = accounts[contract.security_type === 'STK' ? 0 : 1]!;
    return { account, contract: { code: contract.code, security_type: contract.security_type },
        order: { id, seqno: id, ordno: id, account, action, price, quantity: 2, order_lot: 'Common', order_cond: 'Cash', daytrade_short: false },
        status: { id, status: 'Submitted', order_ts: Date.now() / 1000, order_quantity: 2, deal_quantity: 0, cancel_quantity: 0, deals: [] } } as unknown as Trade;
};
const cancelButtons = (r: ReactTestRenderer, side: 'buy' | 'sell') => r.root.findAll(n => n.type === 'button' && n.props['data-testid'] === `flash-cell-${side}-cancel`);

beforeEach(() => {
    vi.clearAllMocks();
    clearTickBands();
    setTickBands('stock_fut', STOCK_FUT);
    setTickBands('txo', TXO);
    m.marks = new Map();
    m.place.mockResolvedValue({ order: { id: 'o1' }, status: { status: 'Submitted' } });
    m.add.mockResolvedValue({ id: 'tg-1' });
    m.modify.mockResolvedValue(undefined);
    m.cancel.mockResolvedValue([]);
    for (const k of Object.keys(listeners)) delete listeners[k];
    wheel = undefined;
    panelWidth = 0;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    vi.stubGlobal('window', {
        addEventListener: (type: string, fn: (e: unknown) => void) => { (listeners[type] ??= []).push(fn); },
        removeEventListener: (type: string, fn: (e: unknown) => void) => { listeners[type] = (listeners[type] ?? []).filter(f => f !== fn); },
    });
    // 量到面板高度才會是七列
    vi.stubGlobal('ResizeObserver', class {
        constructor(private readonly cb: (entries: unknown[]) => void) {}
        observe() { this.cb([{ contentRect: { width: panelWidth } }]); }
        disconnect() {}
    });
});
afterEach(async () => { for (const r of roots.splice(0)) await act(async () => r.unmount()); clearTickBands(); vi.unstubAllGlobals(); });

describe('點價傳出的數值', () => {
    it.each(LADDERS)('$name：每一列的限價買、限價賣送出那一列的價格', async ({ contract, prices }) => {
        const r = await mount(contract, prices);
        await arm(r);
        for (const side of ['buy', 'sell'] as const) {
            for (let i = 0; i < ROWS; i++) await act(async () => { await cells(r, 'data-side', side)[i]!.props.onClick({ altKey: false }); });
        }
        expect(m.place.mock.calls.map(c => [(c[0] as ContractInfo).code, c[1], c[2], c[3]])).toEqual([
            ...prices.map(p => [contract.code, 'Buy', p, 1]),
            ...prices.map(p => [contract.code, 'Sell', p, 1]),
        ]);
        expect(m.add).not.toHaveBeenCalled();
    });

    it.each(LADDERS)('$name：觸買、觸賣掛在那一列的價格（現價那一列不掛）', async ({ contract, prices }) => {
        const r = await mount(contract, prices);
        await arm(r);
        for (const side of ['buy', 'sell'] as const) {
            for (let i = 0; i < ROWS; i++) await act(async () => { await cells(r, 'data-trigger', side)[i]!.props.onClick(); });
        }
        const others = prices.filter((_, i) => i !== 3);
        expect(m.add.mock.calls.map(c => [c[0].action, c[0].price, c[0].condition])).toEqual((['Buy', 'Sell'] as const)
            .flatMap(action => others.map(p => [action, p, p > prices[3]! ? 'above' : 'below'])));
        expect(m.place).not.toHaveBeenCalled();
    });

    it.each(LADDERS.filter(l => l.contract.tick !== 0.0001))('$name：點單量刪掉那一列的委託', async ({ contract, prices }) => {
        const trades = prices.flatMap(p => [order(contract, `buy ${p}`, 'Buy', p), order(contract, `sell ${p}`, 'Sell', p)]);
        const r = await mount(contract, prices, trades);
        for (const side of ['buy', 'sell'] as const) {
            for (let i = 0; i < ROWS; i++) await act(async () => { await cancelButtons(r, side)[i]!.props.onClick({ stopPropagation() {} }); });
        }
        expect(m.cancel.mock.calls.map(c => c[0])).toEqual([...prices.map(p => [`buy ${p}`]), ...prices.map(p => [`sell ${p}`])]);
    });

    it.each(LADDERS)('$name，窄面板收起觸價欄：點是限價、Alt＋點是觸價，都用那一列的價格', async ({ contract, prices }) => {
        panelWidth = 259;
        const r = await mount(contract, prices);
        await arm(r);
        expect(cells(r, 'data-trigger', 'buy')).toHaveLength(0);
        for (const side of ['buy', 'sell'] as const) {
            for (let i = 0; i < ROWS; i++) {
                await act(async () => { await cells(r, 'data-side', side)[i]!.props.onClick({ altKey: false }); });
                await act(async () => { await cells(r, 'data-side', side)[i]!.props.onClick({ altKey: true }); });
            }
        }
        expect(m.place.mock.calls.map(c => [c[1], c[2]])).toEqual((['Buy', 'Sell'] as const).flatMap(action => prices.map(p => [action, p])));
        expect(m.add.mock.calls.map(c => [c[0].action, c[0].price])).toEqual((['Buy', 'Sell'] as const)
            .flatMap(action => prices.filter((_, i) => i !== 3).map(p => [action, p])));
    });

    it('匯率期貨的觸價單拖到別的價位：改成那一列的價格', async () => {
        const { contract, prices } = LADDERS[0]!;
        const mark: LadderMark = { id: 'tg-9', side: 'buy', price: 1.0824, quantity: 1, kind: 'trigger', protects: false, paused: false, pending: false,
            editable: true, background: false, condition: 'above', title: '觸價單' };
        m.marks = new Map([['1.08', { buy: [mark], sell: [] }]]);
        const r = await mount(contract, prices);
        await arm(r);
        const chip = r.root.findAll(n => n.type === 'button' && n.props['data-testid'] === 'flash-trigger-mark')[0]!;
        const ev = (row: number) => ({ button: 0, clientY: row * ROW_H + 5, preventDefault() {}, stopPropagation() {} });
        await act(async () => { chip.props.onPointerDown(ev(0)); });
        await act(async () => { fire('pointermove', ev(2)); });
        await act(async () => { fire('pointerup', ev(2)); });
        expect(m.modify.mock.calls).toEqual([['tg-9', { price: 1.0822 }]]);
    });
});

describe('價梯的文字照商品的跳動單位', () => {
    it.each(LADDERS)('$name', async ({ contract, prices, texts }) => {
        const r = await mount(contract, prices);
        await arm(r);
        expect(texts.map((_, i) => priceText(r, i))).toEqual(texts);
        // 滑過提示寫的就是送出的價格
        expect(texts.map((_, i) => cells(r, 'data-side', 'buy')[i]!.props.title)).toEqual(texts.map(t => `限價買 ${t}`));
        expect(cells(r, 'data-trigger', 'buy')[0]!.props.title).toContain(`成交價 ≥ ${texts[0]} 時`);
    });

    it('級距表還沒到：文字和修改前相同，到了以後照跳動單位重畫', async () => {
        clearTickBands();
        const r = await mount(fut('ZZCR1', 0.05, { tick_rule: 'late' }), [2345.2, 2345.15, 2345.1, 2345.05, 2345, 2344.95, 2344.9]);
        expect([0, 1, 4].map(i => priceText(r, i))).toEqual(['2,345.2', '2,345.15', '2,345']);
        await act(async () => { setTickBands('late', [{ min: 0, max: null, tick: 0.05 }]); });
        expect([0, 1, 4].map(i => priceText(r, i))).toEqual(['2,345.20', '2,345.15', '2,345.00']);
    });

    it.each([
        { name: '匯率期貨維持兩位', ladder: LADDERS[0]!, close: 1.1021, expected: '▲ 現價 1.10' },
        { name: '電子期照跳動單位', ladder: LADDERS[3]!, close: 2684.5, expected: '▲ 現價 2,684.50' },
    ])('現價不在畫面上時，「現價」按鈕的小數位和價梯相同：$name', async ({ ladder: { contract, prices }, close, expected }) => {
        const r = await mount(contract, prices);
        await act(async () => { r.root.findAll(n => n.type === 'button' && String(n.props.title).startsWith('自動跟隨現價中'))[0]!.props.onClick(); });
        m.close = close;
        await act(async () => { r.update(createElement(FlashOrder, { contract, trades: [], positions: [] })); });
        expect(text(button(r, '現價'))).toBe(expected);
    });
});

describe('價格欄寬照商品最長的價格', () => {
    const limits = (limit_down: number, reference: number, limit_up: number) => ({ limit_down, reference, limit_up });
    /** 面板拿到的字數；沒有＝照原本的欄寬（放得下六個字） */
    const chars = (r: ReactTestRenderer) => {
        const panel = r.root.findAll(n => n.type === 'div' && String(n.props.className).split(' ').includes(styles.wrap))[0]!;
        const long = String(panel.props.className).split(' ').includes(styles.longPrice);
        expect(panel.props.style).toEqual(long ? { '--flash-price-chars': expect.any(String) } : undefined);
        return long ? panel.props.style['--flash-price-chars'] : undefined;
    };

    it.each([
        { name: '電子期', contract: fut('EXFR1', 0.05, limits(2416.05, 2684.5, 2952.95)), close: 2684.5, expected: '8' },
        { name: '現價三位數、漲停四位數：先照漲停留寬度', contract: fut('EXFR1', 0.05, limits(872.15, 969.05, 1065.95)), close: 969.05, expected: '8' },
        { name: '金融期', contract: fut('FXFR1', 0.2, limits(2101.2, 2334.6, 2568)), close: 2334.6, expected: '7' },
        { name: '沒有漲跌停：照現價', contract: fut('ZZDR1', 0.05), close: 2684.5, expected: '8' },
        { name: '台指期', contract: fut('TXFR1', 1, limits(20958, 23286, 25614)), close: 23286, expected: undefined },
        { name: '匯率期貨', contract: fut('XEFR1', 0.0001, limits(1.0064, 1.0821, 1.1578)), close: 1.0821, expected: undefined },
        { name: '個股', contract: { ...stk('2330'), ...limits(972, 1080, 1185) } as ContractInfo, close: 1080, expected: undefined },
    ])('$name', async ({ contract, close, expected }) => {
        panelWidth = 259;
        expect(chars(await mount(contract, [0, 0, 0, close]))).toBe(expected);
    });

    it('捲到別的價位、現價變動時欄寬不變，游標下面的欄位不會移動', async () => {
        panelWidth = 259;
        const contract = fut('EXFR1', 0.05, limits(872.15, 969.05, 1065.95));
        const r = await mount(contract, [0, 0, 0, 999.95]);
        expect(priceText(r, 0)).toBe('1,000.10');
        await act(async () => { wheel!({ deltaMode: 0, deltaY: 100 * ROW_H, preventDefault() {} }); });
        expect(priceText(r, 0)).toBe('995.10');
        expect(chars(r)).toBe('8');
        m.close = 995;
        await act(async () => { r.update(createElement(FlashOrder, { contract, trades: [], positions: [] })); });
        expect(chars(r)).toBe('8');
    });

    it('分段顯示的價格欄本來就放得下，不加寬', async () => {
        panelWidth = 400;
        expect(chars(await mount(fut('EXFR1', 0.05, limits(2416.05, 2684.5, 2952.95)), [0, 0, 0, 2684.5]))).toBeUndefined();
    });

    it('只有中間三欄的分配不同：沒有加寬時和原本同一組欄寬，收起觸價欄的門檻不變', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/flash-order.css.ts'), 'utf8');
        const columns = (name: string) => new RegExp(`const ${name} = ['\`](.+)['\`];`).exec(css)![1]!;
        for (const [long, base] of [['COLS7_LONG', 'COLS7'], ['COLS5_NARROW_LONG', 'COLS5_NARROW']] as const) {
            expect(columns(long).replace(/\$\{longMiddle\('(.+?)', '(.+?)', '(.+?)'\)\}/, 'minmax($1, 1fr) minmax($2, $3) minmax($1, 1fr)')).toBe(columns(base));
        }
    });
});
