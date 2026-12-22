// 台股五檔的市價委託（漲停的市價買、跌停的市價賣）排第一列、算進 Σ，點了不帶價；有價格的檔位照常可點
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { marketRowTitle } from '../lib/market-order-text';
import type { ContractBase } from '../lib/types/contract';

const m = vi.hoisted(() => ({ book: null as unknown, odd: undefined as unknown, picked: [] as [string, number][] }));
vi.mock('../hooks/use-display-book', () => ({ useOddLotBook: () => m.odd, useDisplayBook: () => ({ book: m.book }) }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live', useQuote: () => undefined, useTradingLive: () => true }));
vi.mock('../lib/price-sync', () => ({ setPickedPrice: (code: string, price: number) => { m.picked.push([code, price]); } }));

import { DepthLadder } from './depth-ladder';
import { FitVol } from './fit-vol';

const stk = { region: 'TW', exchange: 'TSE', code: '2316', security_type: 'STK' } as unknown as ContractBase;
let view: ReactTestRenderer | undefined;
const text = () => JSON.stringify(view!.toJSON());
const tracks = () => view!.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function');
/** Σ買／Σ賣那一格：title 是提示，children 是畫面上的字 */
const total = (label: 'Σ買' | 'Σ賣') => view!.root.findAll(n => n.type === 'span' && n.children[0] === label)[0]!.parent!;
/** 量的寫法都在 DOM 裡（容器查詢只在瀏覽器生效）：FitVol 取第一個（完整）寫法 */
const shown = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c.replace(' ', ' ') : c.type === FitVol ? shown(c.children[0] as ReactTestInstance).replace(/…$/, '') : shown(c))).join('');

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); m.book = null; m.odd = undefined; m.picked = []; });
afterEach(() => { act(() => view?.unmount()); view = undefined; vi.unstubAllGlobals(); });

describe('DepthLadder 市價委託（台股）', () => {
    it('漲停：市價買排第一列、算進 Σ買，點了不帶價；有價格的檔位照常可點', () => {
        m.book = { source: 'stream', time: '2026-12-03 11:30:35', bidMarket: 1172,
            bids: [{ price: 134.5, vol: 1369 }, { price: 134, vol: 4 }, { price: 133.5, vol: 4 }, { price: 133, vol: 9 }], asks: [] };
        act(() => { view = create(createElement(DepthLadder, { code: '2316', contract: stk })); });
        const t = text();
        expect(t).toContain('"市價"'); // 價格那一格寫市價（游標提示另外有「市價買進委託」）
        expect(t).toContain('1,172');
        expect(t).toContain('2,558'); // Σ買＝市價 1,172＋有價格的 1,386
        expect(t.indexOf('"市價"')).toBeLessThan(t.indexOf('134.50'));
        expect(tracks()[0]!.props.title).toBe(marketRowTitle('buy', 1172));
        expect(tracks()[2]!.props.title).toBeUndefined();
        // Σ 畫面只有數字，提示註明含多少市價委託
        expect(shown(total('Σ買'))).toBe('Σ買 2,558');
        expect(total('Σ買').props.title).toBe('買量合計 2,558 張（含市價買進委託 1,172 張）');
        expect(total('Σ賣').props.title).toBe('賣量合計 0 張');
        act(() => { tracks()[0]!.props.onClick(); }); // 第一列買方＝市價
        expect(m.picked).toEqual([]);
        act(() => { tracks()[2]!.props.onClick(); }); // 第二列買方＝134.5
        expect(m.picked).toEqual([['2316', 134.5]]);
    });

    it('跌停：市價賣排在賣方第一列、算進 Σ賣', () => {
        m.book = { source: 'stream', time: 't', askMarket: 500, bids: [], asks: [{ price: 110.5, vol: 30 }] };
        act(() => { view = create(createElement(DepthLadder, { code: '2316', contract: stk })); });
        const t = text();
        expect(t).toContain('"市價"');
        expect(t).toContain('530');
        expect(tracks()[1]!.props.title).toBe(marketRowTitle('sell', 500));
        expect(shown(total('Σ賣'))).toBe('Σ賣 530');
        expect(total('Σ賣').props.title).toBe('賣量合計 530 張（含市價賣出委託 500 張）');
        act(() => { tracks()[1]!.props.onClick(); }); // 第一列賣方＝市價
        expect(m.picked).toEqual([]);
    });

    it('點買方、賣方有價格的檔位：帶價之外也通知 onPickPrice（開閃電下單）；市價列、空檔都不會', () => {
        m.book = { source: 'stream', time: 't', bidMarket: 1172, bids: [{ price: 134.5, vol: 1369 }], asks: [{ price: 135, vol: 8 }] };
        const flash: number[] = [];
        act(() => { view = create(createElement(DepthLadder, { code: '2316', contract: stk, onPickPrice: (p: number) => { flash.push(p); } })); });
        act(() => { tracks()[0]!.props.onClick(); }); // 第一列買方＝市價
        expect(flash).toEqual([]);
        act(() => { tracks()[1]!.props.onClick(); }); // 第一列賣方＝135
        act(() => { tracks()[2]!.props.onClick(); }); // 第二列買方＝134.5
        act(() => { tracks()[3]!.props.onClick(); }); // 第二列賣方沒有委託
        expect(flash).toEqual([135, 134.5]);
        expect(m.picked).toEqual([['2316', 135], ['2316', 134.5]]);
    });

    it('沒有市價委託：跟原本一樣五列都是價格', () => {
        m.book = { source: 'stream', time: 't', bids: [{ price: 100, vol: 3 }], asks: [{ price: 100.5, vol: 2 }] };
        act(() => { view = create(createElement(DepthLadder, { code: '2316', contract: stk })); });
        expect(text()).not.toContain('市價');
        expect(text()).toContain('價差');
        expect(total('Σ買').props.title).toBe('買量合計 3 張');
        expect(total('Σ賣').props.title).toBe('賣量合計 2 張');
        act(() => { tracks()[0]!.props.onClick(); });
        expect(m.picked).toEqual([['2316', 100]]);
    });
});

it('零股五檔是試撮時標「試撮」，真行情不標；整股的試撮不影響零股', () => {
    const odd = { source: 'stream', time: '2026-12-22 08:45:05', bids: [{ price: 120, vol: 300 }], asks: [{ price: 121, vol: 200 }] };
    m.book = { ...odd, simtrade: true };
    m.odd = { ...odd, simtrade: true };
    act(() => { view = create(createElement(DepthLadder, { code: '2330', contract: { ...stk, code: '2330' }, oddLot: true })); });
    expect(text()).toContain('"試撮"');
    act(() => view!.unmount());
    m.odd = odd;
    act(() => { view = create(createElement(DepthLadder, { code: '2330', contract: { ...stk, code: '2330' }, oddLot: true })); });
    expect(text()).not.toContain('試撮');
});
