// 鎖漲停 hook：連線狀態只看這個視窗的報價串流（不看彈出視窗的帳務鏡像），漲跌停是不是今天的由成交（沒有成交看快照）推出的參考價判斷
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BookLock } from '../lib/book-lock';
import type { DisplayBook } from '../lib/display-book';
import type { ContractInfo } from '../lib/types/contract';
import type { Snapshot, SseTick } from '../lib/types/market';

const m = vi.hoisted(() => ({ status: 'live', tradingLive: true }));
vi.mock('./use-stream', () => ({ useStreamStatus: () => m.status, useTradingLive: () => m.tradingLive }));
import { useBookLock } from './use-book-lock';

// 7765 2026-12-03 鎖漲停 369（參考 335.5、跌停 302 是依漲停推算的測試值）
const stk = { code: '7765', exchange: 'TSE', security_type: 'STK', target_code: null, reference: 335.5, limit_up: 369, limit_down: 302 } as ContractInfo;
const book: DisplayBook = { source: 'stream', time: '2026-12-03 13:00:00', bidMarket: 1539,
    bids: [{ price: 369, vol: 368 }, { price: 368.5, vol: 1 }, { price: 367, vol: 1 }, { price: 366, vol: 4 }], asks: [] };
const today = { tick: { close: '369', price_chg: '33.5' } as SseTick };

let result: BookLock | null | undefined;
let root: ReactTestRenderer | undefined;
function Probe(p: { contract?: ContractInfo; quote?: { tick?: SseTick }; snapshot?: Snapshot }) {
    result = useBookLock(book, p.contract, p.quote, p.snapshot);
    return null;
}
const run = (p: Parameters<typeof Probe>[0]) => {
    act(() => root?.unmount());
    act(() => { root = create(createElement(Probe, p)); });
    return result;
};

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); m.status = 'live'; m.tradingLive = true; result = undefined; });
afterEach(() => { act(() => root?.unmount()); root = undefined; vi.unstubAllGlobals(); });

it('串流 live、今天的成交 → 鎖漲停', () => {
    expect(run({ contract: stk, quote: today })).toEqual({ side: 'up', trial: false });
});

it('串流不是 live → null', () => {
    m.status = 'stale';
    expect(run({ contract: stk, quote: today })).toBeNull();
});

it('彈出視窗的帳務過期（不能下單）但報價串流 live：照樣標示，和主視窗的五檔一致', () => {
    m.tradingLive = false;
    expect(run({ contract: stk, quote: today })).toEqual({ side: 'up', trial: false });
});

it('成交是前一天的（推出的參考價和合約差超過半檔）→ null', () => {
    expect(run({ contract: stk, quote: { tick: { close: '335.5', price_chg: '30.5' } as SseTick } })).toBeNull();
});

it('還沒有成交：看快照推出的參考價', () => {
    expect(run({ contract: stk, snapshot: { close: 369, change_price: 33.5 } as Snapshot })).toEqual({ side: 'up', trial: false });
    expect(run({ contract: stk, snapshot: { close: 335.5, change_price: 30.5 } as Snapshot })).toBeNull();
});

it('合約還沒載入 → null', () => {
    expect(run({ quote: today })).toBeNull();
});
