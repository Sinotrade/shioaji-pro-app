import '../test/mock-order-reconciliation';
import '../test/server-mode-confirmed';
// 閃電下單的市價列：整股價格梯在漲停價上面固定一列「市價」（市價買進的量）、跌停價下面一列（市價賣出）；
// 量算進合計、只顯示不能點；市價單來去價位不移動；漲停／跌停價不在畫面上時改寫在提示列；
// 期貨、零股沒有這一列；自己的市價單在這一列、點了刪單；觸價單拖到市價列不改價
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
import type { Trade } from '../lib/types/order';
import type { LadderMark } from '../lib/flash-trigger';

const m = vi.hoisted(() => ({
    book: undefined as unknown, close: 110, quote: undefined as unknown, oddQuote: undefined as unknown,
    marks: new Map<string, { buy: LadderMark[]; sell: LadderMark[] }>(),
    cancel: vi.fn(), notify: vi.fn(), place: vi.fn(), add: vi.fn(), modify: vi.fn(), remove: vi.fn(),
}));
const accounts: Account[] = [
    { account_type: 'S', broker_id: 'BR', account_id: 'S1', signed: true, person_id: '', username: '' },
    { account_type: 'F', broker_id: 'BR', account_id: 'F1', signed: true, person_id: '', username: '' },
];
vi.mock('../lib/account-store', () => ({ ensureAccounts: () => undefined, useAccounts: () => ({ loaded: true, accounts, selectedStock: accounts[0], selectedFutures: accounts[1] }) }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live', useTradingLive: () => true,
    useQuote: (code: string | null, opts?: { oddLot?: boolean }) => (code && opts?.oddLot ? m.oddQuote : undefined) }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: m.quote, snapshot: { close: m.close }, book: m.book }) }));
vi.mock('../hooks/use-flash-ladder', () => ({ useFlashLadder: () => ({ marks: m.marks, protectedQty: 0, background: false }) }));
vi.mock('../lib/flash-conditional', () => ({ flashAddTrigger: m.add, flashModifyTrigger: m.modify, flashRemoveTrigger: m.remove,
    flashStopProtections: async () => ({ stopped: 0, blocked: [], failed: [], restore: [] }) }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: vi.fn(), cancelOrders: m.cancel }));
vi.mock('../lib/trade', () => ({ notify: m.notify, placeQuickOrder: m.place, placeStockExitByShares: vi.fn() }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined }));
vi.mock('../lib/tick-bands', () => ({ useTickBandsVersion: () => 0 }));
// 鎖漲停判定要真的檔位位數（漲停價比對）；梯子的取整與跳檔照舊簡化
vi.mock('../lib/utils/ticksize', async (orig) => ({ ...(await orig<typeof import('../lib/utils/ticksize')>()),
    roundToTick: (_c: unknown, p: number) => p, stepPrice: (_c: unknown, p: number, step: number) => p + step }));
import { FlashOrder } from './flash-order';
import { FitVol } from './fit-vol';
import * as styles from './flash-order.css';
import { marketRowTitle } from '../lib/market-order-text';

// 一格 1 元、漲停 110、跌停 90、梯子 21 列
const stk = { code: '2316', name: '楠梓電', security_type: 'STK', exchange: 'TSE', day_trade: 'Yes', reference: 100, limit_up: 110, limit_down: 90 } as unknown as ContractInfo;
const fut = { code: 'TXFL6', security_type: 'FUT', exchange: 'TAIFEX', reference: 100, limit_up: 110, limit_down: 90, multiplier: 200 } as unknown as ContractInfo;
const S = accounts[0]!;

const text = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c : text(c))).join('');
/** FitVol 的第一個（完整）寫法：盒子 > 尺寸容器 > 各種寫法；空格子只有盒子 */
const firstFit = (f: ReactTestInstance): string => {
    const fit = (f.children[0] as ReactTestInstance).children[0] as ReactTestInstance | undefined;
    return fit ? text(fit.children[0] as ReactTestInstance) : '';
};
/** 畫面上的字：量（FitVol）取第一個（完整）寫法，容器查詢只在瀏覽器生效 */
const shown = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c.replace(' ', ' ') : c.type === FitVol ? firstFit(c) : shown(c))).join('');
/** 每個量格顯示的完整數字＝FitVol 的第一個寫法（測試環境不跑容器查詢，縮寫與「…」也都在 DOM 裡）；空格子是 '' */
const vols = (n: ReactTestInstance) => n.findAllByType(FitVol).map(firstFit);
const byId = (r: ReactTestRenderer, id: string) => r.root.findAll(n => n.props['data-testid'] === id && typeof n.type === 'string');
const button = (r: ReactTestRenderer, label: string) => r.root.findAllByType('button').find(b => text(b).includes(label));
/** 梯子由上到下每一列的價格欄（市價列寫「市價」）；priceCell 是組合樣式，本身就是好幾個 class */
const PRICE_CLASSES = styles.priceCell.split(' ');
const prices = (r: ReactTestRenderer) => r.root.findAll(n => typeof n.type === 'string' && typeof n.props.className === 'string'
    && PRICE_CLASSES.every(c => (n.props.className as string).split(' ').includes(c))).map(text);
const listeners: Record<string, ((e: unknown) => void)[]> = {};
const fire = (type: string, e: unknown) => { for (const fn of [...(listeners[type] ?? [])]) fn(e); };
const roots: ReactTestRenderer[] = [];
const props = (extra: Record<string, unknown>) => ({ trades: [], positions: [], ...extra }) as never;
const mount = async (extra: Record<string, unknown>) => {
    let r!: ReactTestRenderer;
    await act(async () => {
        r = create(createElement(FlashOrder, props(extra)),
            { createNodeMock: () => ({ getBoundingClientRect: () => ({ top: 0 }), clientHeight: 21 * 22, addEventListener() {}, removeEventListener() {} }) });
    });
    roots.push(r);
    return r;
};
const limitUpBook = (extra: Record<string, unknown> = {}) => ({ source: 'stream', time: 't', bids: [{ price: 110, vol: 1857 }, { price: 109, vol: 4 }], asks: [], ...extra });

beforeEach(() => {
    vi.clearAllMocks();
    m.book = undefined;
    m.close = 110;
    m.quote = undefined;
    m.oddQuote = undefined;
    m.marks = new Map();
    m.modify.mockResolvedValue(undefined);
    m.cancel.mockResolvedValue([{ status: 'rejected', reason: new Error('測試') }]);
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    vi.stubGlobal('window', {
        addEventListener: (type: string, fn: (e: unknown) => void) => { (listeners[type] ??= []).push(fn); },
        removeEventListener: (type: string, fn: (e: unknown) => void) => { listeners[type] = (listeners[type] ?? []).filter(f => f !== fn); },
    });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(async () => { for (const r of roots.splice(0)) await act(async () => r.unmount()); vi.unstubAllGlobals(); });

it('漲停：最上面一列是市價（市價買進的量），算進買量合計，整列不能點', async () => {
    m.book = limitUpBook({ bidMarket: 1172 });
    const r = await mount({ contract: stk });
    const p = prices(r);
    expect(p).toHaveLength(21);
    expect(p.slice(0, 3)).toEqual(['市價', '110.00', '109.00']);
    const row = byId(r, 'flash-mkt-buy')[0]!;
    expect(vols(row)).toEqual(['1,172', '']);
    expect(text(row).endsWith('市價')).toBe(true);
    expect(row.findAll(n => typeof n.props.onClick === 'function')).toHaveLength(0);
    expect(row.findAll(n => n.props['data-mkt'] === 'buy')[0]!.props.title).toBe(marketRowTitle('buy', 1172));
    expect(byId(r, 'flash-mkt-sell')).toHaveLength(0);
    // 畫面只顯示合計，含多少市價委託寫在提示
    expect(byId(r, 'flash-tot-bidvol')[0]!.props.title).toBe('五檔買量合計 3,033（含市價買進委託 1,172 張）');
    expect(text(byId(r, 'flash-totals')[0]!)).not.toContain('市價');
    // 已經在梯子上，提示列不再重複
    expect(byId(r, 'flash-mkt-note-buy')).toHaveLength(0);
});

it('市價單來去，價位不移動（漲停價在畫面上時市價列一直佔著）', async () => {
    m.book = limitUpBook({ bidMarket: 1172 });
    const r = await mount({ contract: stk });
    const before = prices(r);
    m.book = limitUpBook();
    await act(async () => { r.update(createElement(FlashOrder, props({ contract: stk }))); });
    expect(prices(r)).toEqual(before);
    const row = byId(r, 'flash-mkt-buy')[0]!;
    expect(text(row)).toBe('市價');
    expect(row.findAll(n => n.props['data-mkt'] === 'buy')[0]!.props.title).toBe(marketRowTitle('buy', 0));
    expect(byId(r, 'flash-tot-bidvol')[0]!.props.title).toBe('五檔買量合計 1,861');
});

it('跌停：最下面一列是市價（市價賣出的量），算進賣量合計', async () => {
    m.close = 90;
    m.book = { source: 'stream', time: 't', askMarket: 500, bids: [], asks: [{ price: 90, vol: 30 }] };
    const r = await mount({ contract: stk });
    const p = prices(r);
    expect(p).toHaveLength(21);
    expect(p.slice(-3)).toEqual(['91.00', '90.00', '市價']);
    expect(vols(byId(r, 'flash-mkt-sell')[0]!)).toEqual(['', '500']);
    expect(text(byId(r, 'flash-mkt-sell')[0]!).startsWith('市價')).toBe(true);
    expect(byId(r, 'flash-mkt-buy')).toHaveLength(0);
    expect(byId(r, 'flash-tot-askvol')[0]!.props.title).toBe('五檔賣量合計 530（含市價賣出委託 500 張）');
});

it('漲停／跌停價不在畫面上（例如開盤前試撮）：沒有市價列，提示列寫市價買／市價賣', async () => {
    m.close = 100;
    m.book = { source: 'stream', time: 't', bidMarket: 50, askMarket: 20, bids: [{ price: 100, vol: 5 }], asks: [{ price: 101, vol: 3 }] };
    const r = await mount({ contract: { ...stk, limit_up: 150, limit_down: 50 } });
    expect(prices(r)).not.toContain('市價');
    expect(shown(byId(r, 'flash-mkt-note-buy')[0]!)).toBe('市價買 50');
    expect(shown(byId(r, 'flash-mkt-note-sell')[0]!)).toBe('市價賣 20');
    expect(byId(r, 'flash-mkt-note-buy')[0]!.props.title).toBe(marketRowTitle('buy', 50));
    expect(byId(r, 'flash-mkt-note-sell')[0]!.props.title).toBe(marketRowTitle('sell', 20));
    expect(byId(r, 'flash-tot-bidvol')[0]!.props.title).toBe('五檔買量合計 55（含市價買進委託 50 張）');
    expect(byId(r, 'flash-tot-askvol')[0]!.props.title).toBe('五檔賣量合計 23（含市價賣出委託 20 張）');
});

it('期貨、盤中零股沒有市價列（漲停價照樣貼在最上面）', async () => {
    m.book = { source: 'stream', time: 't', bids: [{ price: 110, vol: 9 }], asks: [] };
    const f = await mount({ contract: fut });
    expect(byId(f, 'flash-mkt-buy')).toHaveLength(0);
    expect(prices(f)[0]).toBe('110.00');
    const odd = await mount({ contract: stk, lot: 'IntradayOdd', onLotChange: () => {} });
    expect(byId(odd, 'flash-mkt-buy')).toHaveLength(0);
    expect(prices(odd)[0]).toBe('110.00');
});

it('自己掛著的市價買單顯示在市價列，點了刪單', async () => {
    m.book = limitUpBook({ bidMarket: 1172 });
    const t = { contract: { code: '2316', security_type: 'STK' }, account: S,
        order: { id: 'mk1', account: S, action: 'Buy', price: 0, price_type: 'MKT', quantity: 3, order_lot: 'Common', order_cond: 'Cash' },
        status: { id: 'mk1', status: 'Submitted', order_ts: Date.now() / 1000, order_quantity: 3, deal_quantity: 0, cancel_quantity: 0, deals: [] } } as unknown as Trade;
    const r = await mount({ contract: stk, trades: [t] });
    const chip = byId(r, 'flash-mkt-buy')[0]!.findAll(n => n.type === 'button')[0]!;
    expect(text(chip)).toBe('3');
    await act(async () => { chip.props.onClick(); });
    await vi.waitFor(() => expect(m.notify).toHaveBeenCalled());
    expect(m.cancel.mock.calls[0]![0]).toEqual(['mk1']);
    expect(m.notify.mock.calls.at(-1)![0].body).toContain('2316 @ 市價');
});

it('觸價單拖到市價列不改價（拖到漲停價照常改）', async () => {
    m.close = 105;
    m.quote = { tick: { close: '105', volume: 1 } };
    m.book = { source: 'stream', time: 't', bids: [{ price: 105, vol: 5 }], asks: [{ price: 106, vol: 5 }] };
    const mark: LadderMark = { id: 'tg-9', side: 'buy', price: 108, quantity: 2, kind: 'trigger', protects: false, paused: false, pending: false,
        editable: true, background: false, condition: 'above', title: '觸價單' };
    m.marks = new Map([['108.00', { buy: [mark], sell: [] }]]);
    const r = await mount({ contract: stk });
    // 由上到下：市價、110、109、108 …
    expect(prices(r).slice(0, 4)).toEqual(['市價', '110.00', '109.00', '108.00']);
    await act(async () => { button(r, '啟用閃電下單')!.props.onClick(); });
    const chip = () => byId(r, 'flash-trigger-mark')[0]!;
    const ev = (y: number) => ({ button: 0, clientY: y, preventDefault() {}, stopPropagation() {} });
    const drag = async (toRow: number) => {
        await act(async () => { chip().props.onPointerDown(ev(3 * 22 + 5)); });
        await act(async () => { fire('pointermove', ev(toRow * 22 + 5)); });
        await act(async () => { fire('pointerup', ev(toRow * 22 + 5)); });
    };
    await drag(0);
    expect(m.modify).not.toHaveBeenCalled();
    await drag(1);
    expect(m.modify).toHaveBeenCalledWith('tg-9', { price: 110 });
});

it('零股不判定鎖漲停：試撮的零股五檔買一在漲停、賣方沒掛單，也不標（整股同樣的五檔會標試撮鎖漲停）', async () => {
    // 試撮旗標＋買一＝漲停＋賣方空：試撮不看市價量門檻，整股會標「試撮 鎖漲停」
    m.book = limitUpBook({ simtrade: true });
    const lot = await mount({ contract: stk });
    expect(byId(lot, 'book-lock')).toHaveLength(1);
    // 零股：同樣的揭示（以股計）不標
    m.oddQuote = { bidask: { code: '2316', date: '2026-12-07', time: '13:29:00', simtrade: true,
        bid_price: ['110', '109'], bid_volume: [5000, 300], ask_price: [], ask_volume: [] } };
    const odd = await mount({ contract: stk, lot: 'IntradayOdd', onLotChange: () => {} });
    expect(byId(odd, 'book-lock')).toHaveLength(0);
});
