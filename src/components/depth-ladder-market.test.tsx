// 台股五檔的市價委託（漲停的市價買、跌停的市價賣）排第一列、算進 Σ，點了不帶價；有價格的檔位照常可點
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractBase } from '../lib/types/contract';

const m = vi.hoisted(() => ({ book: null as unknown, picked: [] as [string, number][] }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ book: m.book }) }));
vi.mock('../lib/price-sync', () => ({ setPickedPrice: (code: string, price: number) => { m.picked.push([code, price]); } }));

import { DepthLadder } from './depth-ladder';

const stk = { region: 'TW', exchange: 'TSE', code: '2316', security_type: 'STK' } as unknown as ContractBase;
let view: ReactTestRenderer | undefined;
const text = () => JSON.stringify(view!.toJSON());
const tracks = () => view!.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function');

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); m.book = null; m.picked = []; });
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
        act(() => { tracks()[1]!.props.onClick(); }); // 第一列賣方＝市價
        expect(m.picked).toEqual([]);
    });

    it('沒有市價委託：跟原本一樣五列都是價格', () => {
        m.book = { source: 'stream', time: 't', bids: [{ price: 100, vol: 3 }], asks: [{ price: 100.5, vol: 2 }] };
        act(() => { view = create(createElement(DepthLadder, { code: '2316', contract: stk })); });
        expect(text()).not.toContain('市價');
        expect(text()).toContain('價差');
        act(() => { tracks()[0]!.props.onClick(); });
        expect(m.picked).toEqual([['2316', 100]]);
    });
});
