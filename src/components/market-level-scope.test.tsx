import '../test/mock-order-reconciliation';
// 市價檔只有上市櫃整股股票：權證（WRT 或標成 STK 的權證代號）、興櫃、期貨、美股、盤中零股的五檔收到價格 0 的檔位時，
// 五檔與閃電下單都不顯示市價、不算進 Σ／五檔買量合計、也沒有「市價買 N」；2316、7765 照舊算進去。
// 五檔走真的 useDisplayBook／displayBook，只換掉行情與網路
import { createElement, type ReactElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCK_TITLE, TRIAL_LOCK_NOTE } from '../lib/market-order-text';
import type { ContractInfo } from '../lib/types/contract';
import type { Snapshot, SseBidAsk } from '../lib/types/market';
import type { Account } from '../lib/types/portfolio';

const m = vi.hoisted(() => ({ lot: undefined as { bidask: unknown } | undefined, odd: undefined as { bidask: unknown } | undefined }));
const accounts: Account[] = [
    { account_type: 'S', broker_id: 'BR', account_id: 'S1', signed: true, person_id: '', username: '' },
    { account_type: 'F', broker_id: 'BR', account_id: 'F1', signed: true, person_id: '', username: '' },
];
vi.mock('../lib/account-store', () => ({ ensureAccounts: () => undefined, useAccounts: () => ({ loaded: true, accounts, selectedStock: accounts[0], selectedFutures: accounts[1] }) }));
// 整股、零股行情各一份（同一個物件，render 之間參照不變）
vi.mock('../hooks/use-stream', () => ({
    useQuote: (code: string | null, o?: { oddLot?: boolean }) => (code ? (o?.oddLot ? m.odd : m.lot) : undefined),
    useTradingLive: () => true,
}));
vi.mock('../hooks/use-us-snapshot', () => ({ useUsSnapshot: () => undefined }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: vi.fn(), cancelOrders: vi.fn(), fetchSnapshots: vi.fn(async () => []) }));
vi.mock('../hooks/use-flash-ladder', () => ({ useFlashLadder: () => ({ marks: new Map(), protectedQty: 0, background: false }) }));
vi.mock('../lib/flash-conditional', () => ({ flashStopProtections: async () => ({ stopped: 0, blocked: [], failed: [], restore: [] }) }));
vi.mock('../lib/trade', () => ({ notify: vi.fn(), placeQuickOrder: vi.fn(), placeStockExitByShares: vi.fn() }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined }));
vi.mock('../lib/tick-bands', () => ({ useTickBandsVersion: () => 0, bandTickFor: () => undefined, prefetchTickBands: () => undefined }));
import { DepthLadder } from './depth-ladder';
import { FitVol } from './fit-vol';
import { FlashOrder } from './flash-order';

const book = (code: string, bid_price: string[], bid_volume: number[]): SseBidAsk =>
    ({ code, date: '2026-12-03', time: '11:30:35', bid_price, bid_volume, ask_price: [], ask_volume: [] });
// 2316 漲停那筆的形狀：價格 0 的那檔 1,172，有價格的四檔合計 1,386
const limitUpBook = (code: string) => book(code, ['0', '134.5', '134', '133.5', '133'], [1172, 1369, 4, 4, 9]);
// 測試合約：漲停 134.5、跌停 110.5（參考 122.5 是照 2316 那天的五檔推算的測試值）
const c = (over: Partial<ContractInfo>) => ({ name: '測試', currency: 'TWD', day_trade: 'Yes', target_code: null, exchange: 'TSE',
    security_type: 'STK', code: '2316', reference: 122.5, limit_up: 134.5, limit_down: 110.5, ...over }) as ContractInfo;
// 比五檔舊的快照（梯子以收盤價置中）
const snap = (code: string, close: number) => ({ code, datetime: '2026-12-03 09:00:00', close, buy_price: 0, buy_volume: 0, sell_price: 0, sell_volume: 0 }) as Snapshot;
const stk7765 = c({ code: '7765', reference: 335.5, limit_up: 369, limit_down: 302 });
// 7765 2026-12-03 鎖漲停 369 的五檔（市價買 1,539）
const book7765 = book('7765', ['0', '369', '368.5', '367', '366'], [1539, 368, 1, 1, 4]);

const EXCLUDED: [string, ContractInfo][] = [
    ['權證 WRT 030392', c({ code: '030392', security_type: 'WRT' })],
    ['標成 STK 的權證代號', c({ code: '030392' })],
    ['興櫃股票', c({ code: '7777', exchange: 'OES', limit_up: 0, limit_down: 0 })],
    ['期貨 TXFL6', c({ code: 'TXFL6', exchange: 'TAIFEX', security_type: 'FUT', tick: 1, multiplier: 200 })],
];

const roots: ReactTestRenderer[] = [];
async function mount(el: ReactElement) {
    let r!: ReactTestRenderer;
    await act(async () => {
        r = create(el, { createNodeMock: () => ({ getBoundingClientRect: () => ({ top: 0 }), clientHeight: 21 * 22, addEventListener() {}, removeEventListener() {} }) });
    });
    roots.push(r);
    return r;
}
const flash = (extra: Record<string, unknown>) => createElement(FlashOrder, { trades: [], positions: [], ...extra } as never);
/** 量的寫法都在 DOM 裡（容器查詢只在瀏覽器生效）：FitVol 取第一個（完整）寫法 */
const shown = (n: ReactTestInstance): string => n.children.map(x => (typeof x === 'string' ? x.replace(' ', ' ') : x.type === FitVol ? shown(x.children[0] as ReactTestInstance).replace(/…$/, '') : shown(x))).join('');
const json = (r: ReactTestRenderer) => JSON.stringify(r.toJSON());
/** 五檔買量合計那一格（台股 Σ買、美股 買；title 是提示，children 是畫面上的字） */
const bidTotal = (r: ReactTestRenderer, label = 'Σ買') => r.root.findAll(n => n.type === 'span' && n.children[0] === label)[0]!.parent!;
const byId = (r: ReactTestRenderer, id: string) => r.root.findAll(n => n.props['data-testid'] === id && typeof n.type === 'string');

beforeEach(() => {
    m.lot = undefined;
    m.odd = undefined;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(async () => { for (const r of roots.splice(0)) await act(async () => r.unmount()); vi.unstubAllGlobals(); });

describe('五檔', () => {
    it.each(EXCLUDED)('%s：價格 0 的檔位不顯示市價、不算進 Σ買', async (_name, contract) => {
        m.lot = { bidask: limitUpBook(contract.code) };
        const r = await mount(createElement(DepthLadder, { code: contract.code, contract, snapshot: snap(contract.code, 134.5) }));
        expect(json(r)).not.toContain('市價');
        expect(shown(bidTotal(r))).toBe('Σ買 1,386');
        expect(bidTotal(r).props.title).toBe('買量合計 1,386 張');
    });

    it('美股：價格 0 的檔位不顯示市價，最佳一檔是有價格的那檔', async () => {
        const aapl = { region: 'US', exchange: 'NASDAQ', code: 'AAPL', security_type: 'STK', target_code: null } as unknown as ContractInfo;
        m.lot = { bidask: { ...book('US:AAPL', ['0', '190.12'], [5, 10]), ask_price: ['190.15'], ask_volume: [7] } };
        const r = await mount(createElement(DepthLadder, { code: 'AAPL', contract: aapl }));
        const t = json(r);
        expect(t).not.toContain('市價');
        expect(t).toContain('190.12');
        expect(shown(bidTotal(r, '買'))).toBe('買 10');
    });

    it('2316：市價買 1,172 排第一列、算進 Σ買', async () => {
        m.lot = { bidask: limitUpBook('2316') };
        const r = await mount(createElement(DepthLadder, { code: '2316', contract: c({}), snapshot: snap('2316', 134.5) }));
        expect(json(r)).toContain('"市價"');
        expect(shown(bidTotal(r))).toBe('Σ買 2,558');
        expect(bidTotal(r).props.title).toBe('買量合計 2,558 張（含市價買進委託 1,172 張）');
    });

    it('7765 鎖漲停 369：Σ買 1,913（含市價買 1,539）', async () => {
        m.lot = { bidask: book7765 };
        const r = await mount(createElement(DepthLadder, { code: '7765', contract: stk7765, snapshot: snap('7765', 369) }));
        expect(shown(bidTotal(r))).toBe('Σ買 1,913');
        expect(bidTotal(r).props.title).toBe('買量合計 1,913 張（含市價買進委託 1,539 張）');
    });
});

describe('閃電下單', () => {
    it.each(EXCLUDED)('%s：沒有市價列，價格 0 的檔位不算進買量合計、也沒有「市價買 N」', async (_name, contract) => {
        m.lot = { bidask: limitUpBook(contract.code) };
        const r = await mount(flash({ contract, snapshot: snap(contract.code, 134.5) }));
        expect(byId(r, 'flash-mkt-buy')).toHaveLength(0);
        expect(byId(r, 'flash-mkt-note-buy')).toHaveLength(0);
        expect(byId(r, 'flash-tot-bidvol')[0]!.props.title).toBe('五檔買量合計 1,386');
    });

    it('盤中零股：零股五檔價格 0 的檔位不算', async () => {
        m.lot = { bidask: limitUpBook('2316') };
        m.odd = { bidask: book('2316', ['0', '134.5'], [3000, 1200]) };
        const r = await mount(flash({ contract: c({}), snapshot: snap('2316', 134.5), lot: 'IntradayOdd', onLotChange: () => {} }));
        expect(byId(r, 'flash-mkt-buy')).toHaveLength(0);
        expect(byId(r, 'flash-mkt-note-buy')).toHaveLength(0);
        expect(byId(r, 'flash-tot-bidvol')[0]!.props.title).toBe('五檔買量合計 1,200 股');
    });

    it('2316：漲停價上面是市價列 1,172，買量合計 2,558', async () => {
        m.lot = { bidask: limitUpBook('2316') };
        const r = await mount(flash({ contract: c({}), snapshot: snap('2316', 134.5) }));
        expect(shown(byId(r, 'flash-mkt-buy')[0]!)).toBe('1,172市價');
        expect(byId(r, 'flash-tot-bidvol')[0]!.props.title).toBe('五檔買量合計 2,558（含市價買進委託 1,172 張）');
    });

    it('7765 鎖漲停 369：買量合計 1,913（含市價買 1,539）', async () => {
        m.lot = { bidask: book7765 };
        const r = await mount(flash({ contract: stk7765, snapshot: snap('7765', 369) }));
        expect(shown(byId(r, 'flash-mkt-buy')[0]!)).toBe('1,539市價');
        expect(byId(r, 'flash-tot-bidvol')[0]!.props.title).toBe('五檔買量合計 1,913（含市價買進委託 1,539 張）');
        expect(shown(byId(r, 'flash-totals')[0]!)).not.toContain('市價');
    });
});

describe('鎖漲停標示：五檔與閃電下單對同一筆報價判定相同', () => {
    /** 同一筆五檔各掛一次兩個面板，回傳各自的標示 */
    const both = async (bidask: SseBidAsk, contract: ContractInfo, close: number) => {
        m.lot = { bidask };
        const depth = await mount(createElement(DepthLadder, { code: contract.code, contract, snapshot: snap(contract.code, close) }));
        const ladder = await mount(flash({ contract, snapshot: snap(contract.code, close) }));
        return [byId(depth, 'book-lock'), byId(ladder, 'book-lock')];
    };

    it('7765 鎖漲停 369：兩個面板都標「鎖漲停」，提示寫判定條件與聲明', async () => {
        for (const lock of await both(book7765, stk7765, 369)) {
            expect(lock).toHaveLength(1);
            expect(shown(lock[0]!)).toBe('鎖漲停');
            expect(lock[0]!.props.title).toBe(LOCK_TITLE.up);
            expect(lock[0]!.props['data-trial']).toBeUndefined();
        }
    });

    it('試撮的五檔：兩個面板都是「試撮」徽章接「鎖漲停」，提示另起一行加試撮說明', async () => {
        for (const lock of await both({ ...book7765, simtrade: true }, stk7765, 369)) {
            expect(shown(lock[0]!)).toBe('試撮鎖漲停');
            expect(lock[0]!.props['data-trial']).toBe(true);
            expect(lock[0]!.props.title).toBe(`${LOCK_TITLE.up}
${TRIAL_LOCK_NOTE}`);
        }
    });

    it('賣方還有 1 張、或市價買單只有 1 張：兩個面板都不標', async () => {
        const withAsk = { ...book7765, ask_price: ['369'], ask_volume: [1] };
        const oneLot = book('7765', ['0', '369', '368.5'], [1, 368, 1]);
        for (const bidask of [withAsk, oneLot]) {
            for (const lock of await both(bidask, stk7765, 369)) expect(lock).toHaveLength(0);
        }
    });

    it.each(EXCLUDED)('%s：沒有市價量，不標示', async (_name, contract) => {
        for (const lock of await both(limitUpBook(contract.code), contract, 134.5)) expect(lock).toHaveLength(0);
    });
});
