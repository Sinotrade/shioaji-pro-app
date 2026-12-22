import '../test/mock-order-reconciliation';
import '../test/server-mode-confirmed';
// 五檔點價開的閃電視窗：價格梯對準點的價、停止跟隨；同價再點（新的 seq）也重新對準；
// 零股也對準（單位不換）；別檔的價不動；只移動價格梯，不送單也不通知
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';

const m = vi.hoisted(() => ({ notify: vi.fn(), place: vi.fn() }));
const accounts: Account[] = [
    { account_type: 'S', broker_id: 'BR', account_id: 'S1', signed: true, person_id: '', username: '' },
    { account_type: 'F', broker_id: 'BR', account_id: 'F1', signed: true, person_id: '', username: '' },
];
vi.mock('../lib/account-store', () => ({ ensureAccounts: () => undefined, useAccounts: () => ({ loaded: true, accounts, selectedStock: accounts[0], selectedFutures: accounts[1] }) }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live', useQuote: () => undefined, useTradingLive: () => true }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: undefined, snapshot: { close: 100 },
    book: { source: 'stream', time: 't', bids: [{ price: 100, vol: 5 }], asks: [{ price: 101, vol: 3 }] } }) }));
vi.mock('../hooks/use-flash-ladder', () => ({ useFlashLadder: () => ({ marks: new Map(), protectedQty: 0, background: false }) }));
vi.mock('../lib/flash-conditional', () => ({ flashStopProtections: async () => ({ stopped: 0, blocked: [], failed: [], restore: [] }) }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: vi.fn(), cancelOrders: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: m.notify, placeQuickOrder: m.place, placeStockExitByShares: vi.fn() }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined }));
vi.mock('../lib/tick-bands', () => ({ useTickBandsVersion: () => 0 }));
vi.mock('../lib/utils/ticksize', () => ({ roundToTick: (_c: unknown, p: number) => p, stepPrice: (_c: unknown, p: number, step: number) => p + step }));
import { FlashOrder } from './flash-order';
import * as styles from './flash-order.css';

// 一格 1 元、成交 100、梯子 21 列（跟隨時 110～90）
const stk = { code: '2316', name: '楠梓電', security_type: 'STK', exchange: 'TSE', day_trade: 'Yes', reference: 100, limit_up: 150, limit_down: 50 } as unknown as ContractInfo;

const text = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c : text(c))).join('');
const PRICE_CLASSES = styles.priceCell.split(' ');
const prices = (r: ReactTestRenderer) => r.root.findAll(n => typeof n.type === 'string' && typeof n.props.className === 'string'
    && PRICE_CLASSES.every(c => (n.props.className as string).split(' ').includes(c))).map(text);
/** 價格欄標題的跟隨鈕：title 寫目前是跟隨還是固定 */
const followBtn = (r: ReactTestRenderer) => r.root.findAllByType('button').find(b => /^(自動跟隨|已固定)/.test(String(b.props.title)))!;
const following = (r: ReactTestRenderer) => String(followBtn(r).props.title).startsWith('自動跟隨');
const roots: ReactTestRenderer[] = [];
const props = (extra: Record<string, unknown>) => ({ contract: stk, trades: [], positions: [], ...extra }) as never;
const mount = async (extra: Record<string, unknown> = {}) => {
    let r!: ReactTestRenderer;
    await act(async () => {
        r = create(createElement(FlashOrder, props(extra)),
            { createNodeMock: () => ({ getBoundingClientRect: () => ({ top: 0 }), clientHeight: 21 * 22, addEventListener() {}, removeEventListener() {} }) });
    });
    roots.push(r);
    return r;
};
const show = async (r: ReactTestRenderer, extra: Record<string, unknown>) => {
    await act(async () => { r.update(createElement(FlashOrder, props(extra))); });
};

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(async () => { for (const r of roots.splice(0)) await act(async () => r.unmount()); vi.unstubAllGlobals(); });

it('同一檔的點價：價格梯對準該價、停止跟隨；不送單也不通知', async () => {
    const plain = await mount();
    expect(prices(plain)[10]).toBe('100.00');
    expect(following(plain)).toBe(true);

    const r = await mount({ focusedPrice: { code: '2316', price: 130, seq: 1 } });
    const p = prices(r);
    expect(p).toHaveLength(21);
    expect(p[10]).toBe('130.00');
    expect(p).not.toContain('100.00');
    expect(following(r)).toBe(false);
    expect(m.place).not.toHaveBeenCalled();
    expect(m.notify).not.toHaveBeenCalled();
});

it('別檔的點價不動價格梯', async () => {
    const other = await mount({ focusedPrice: { code: '2330', price: 130, seq: 1 } });
    expect(prices(other)).not.toContain('130.00');
    expect(following(other)).toBe(true);
});

it('零股的視窗也對準點的價（價格級距同整股），單位維持零股；不送單', async () => {
    const onLotChange = vi.fn();
    const odd = await mount({ lot: 'IntradayOdd', onLotChange, focusedPrice: { code: '2316', price: 130, seq: 1 } });
    expect(prices(odd)[10]).toBe('130.00');
    expect(following(odd)).toBe(false);
    expect(onLotChange).not.toHaveBeenCalled();
    expect(m.place).not.toHaveBeenCalled();
});

it('同價再點（新的 seq）重新對準；新的價移過去', async () => {
    const r = await mount({ focusedPrice: { code: '2316', price: 130, seq: 1 } });
    await act(async () => { followBtn(r).props.onClick(); }); // 恢復跟隨：回到成交價
    expect(following(r)).toBe(true);
    expect(prices(r)).not.toContain('130.00');
    await show(r, { focusedPrice: { code: '2316', price: 130, seq: 2 } });
    expect(prices(r)[10]).toBe('130.00');
    expect(following(r)).toBe(false);
    await show(r, { focusedPrice: { code: '2316', price: 70, seq: 3 } });
    expect(prices(r)[10]).toBe('70.00');
    expect(m.place).not.toHaveBeenCalled();
});

it('收到點價先鎖定：沿用的視窗會被拉到最前面，避免在五檔連點的第二下落在梯子上直接下單', async () => {
    const r = await mount();
    const armBtn = () => r.root.findAllByType('button').find(b => b.props.className === styles.armBtn.on || b.props.className === styles.armBtn.off)!;
    await act(async () => { armBtn().props.onClick(); });
    expect(text(armBtn())).toContain('點價即下單');
    await show(r, { focusedPrice: { code: '2316', price: 130, seq: 1 } });
    expect(text(armBtn())).toBe('啟用閃電下單');
    expect(m.place).not.toHaveBeenCalled();
});

// 鎖定時序：沿用的視窗被拉到最前面時，五檔連點的第二下可能在 React 重畫（effect 鎖定）之前落在梯子上。
// 收到點價就在 flash-focus 的 listener 裡同步鎖定：同一個 act 裡（React 還沒重畫），舊的點擊處理也不送單
const buyCell = (r: ReactTestRenderer, price: number) =>
    r.root.findAll(n => n.type === 'div' && n.props['data-side'] === 'buy').find(n => text(n.parent!).includes(`${price}.00`))!;
const armAndFocusThenClick = async (r: ReactTestRenderer) => {
    const { focusFlashPrice } = await import('../lib/flash-focus');
    const armBtn = r.root.findAllByType('button').find(b => b.props.className === styles.armBtn.on || b.props.className === styles.armBtn.off)!;
    await act(async () => { armBtn.props.onClick(); });
    const stale = buyCell(r, 100).props.onClick as (e: { altKey: boolean }) => Promise<void> | void;
    await act(async () => {
        void focusFlashPrice({ win: 'w-sync', code: '2316', price: 130 });
        await stale({ altKey: false });
    });
};

it('收到點價在 listener 裡同步鎖定：React 重畫前落在梯子上的點擊也不送單', async () => {
    const r = await mount({ focusWin: 'w-sync' });
    await armAndFocusThenClick(r);
    expect(m.place).not.toHaveBeenCalled();
});

it('對照：不是點價送到的視窗（沒有 focusWin）照常下單，確認上一個測試量的是同步鎖定', async () => {
    const r = await mount();
    await armAndFocusThenClick(r);
    expect(m.place).toHaveBeenCalledTimes(1);
});
