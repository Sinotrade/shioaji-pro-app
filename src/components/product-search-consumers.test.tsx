import { createElement, useLayoutEffect, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Window } from 'happy-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProductSuggestion } from '../lib/product-search';
import type { ContractInfo } from '../lib/types/contract';

const mocks = vi.hoisted(() => ({ search: vi.fn(), prime: vi.fn() }));
vi.mock('../lib/product-search', () => ({ searchProducts: mocks.search }));
vi.mock('../lib/contracts-cache', () => ({ primeContract: mocks.prime }));
vi.mock('../lib/workspace', () => ({
    BLOCK_META: { chart: { label: 'K 線圖', description: '價格圖表' } },
}));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => undefined }));
vi.mock('../lib/stream', () => ({ getQuote: () => undefined }));
vi.mock('../lib/limit-style-prefs', () => ({ useLimitStyle: () => 'none' }));
vi.mock('./sparkline', () => ({ Sparkline: () => null }));

import {
    DEBOUNCE, escape, input, key, kinds, render, row, searchLimit, searchOptionsFor, staleRow, text, type as query, unmountAll,
} from './product-search.test-harness';
import * as watchStyles from './watchlist.css';
import { useProductSearch } from '../hooks/use-product-search';
import { ProductSearchDetails } from './product-search-details';

const otcIndex: ProductSuggestion = {
    code: 'IX0043', name: '櫃買指數', security_type: 'IND', exchange: 'OTC', detail: '指數',
};
const warrant: ContractInfo = {
    code: '123456', name: '台積電測試購', security_type: 'WRT', exchange: 'TSE', target_code: null,
    currency: 'TWD', reference: 1.2, limit_up: 0, limit_down: 0, day_trade: '', update_date: '',
    category: '', margin_trading_balance: 0, short_selling_balance: 0,
    underlying_code: '2330', expiry_date: '20261231', call_put: 'C', exercise_ratio: 0.01,
};
const warrantSuggestion: ProductSuggestion = {
    code: warrant.code, name: warrant.name, security_type: 'WRT', exchange: 'TSE', detail: '認購', contract: warrant,
};

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    mocks.search.mockReset().mockResolvedValue([]);
    mocks.prime.mockReset();
});

afterEach(() => {
    unmountAll();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe.each(kinds)('$kind 商品搜尋', ({ kind }) => {
    const searchOptions = searchOptionsFor(kind);
    // The palette jumps by code and type; the watchlist also keeps the resolved contract.
    const submitted = (item: ProductSuggestion) => (kind === 'palette'
        ? [item.code, item.security_type] : [item.code, item.security_type, item.contract]);

    it('IND 結果的代碼及型別原樣交出，並明確開啟權證搜尋', async () => {
        mocks.search.mockResolvedValue([otcIndex]);
        const { view, submit, close } = render(kind);
        await query(view, '櫃買');
        expect(mocks.search).toHaveBeenCalledWith('櫃買', searchLimit(kind), searchOptions);
        await act(async () => { await row(view, 'IX0043')!.props.onClick(); });
        expect(submit).toHaveBeenCalledWith(...submitted(otcIndex));
        if (kind === 'palette') expect(close).toHaveBeenCalledOnce();
    });

    it('完整權證合約不額外解碼，不偽裝成股票', async () => {
        mocks.search.mockResolvedValue([warrantSuggestion]);
        const { view, submit } = render(kind, {
            // The palette stores the contract before it jumps.
            submitHandler: async () => { if (kind === 'palette') expect(mocks.prime).toHaveBeenCalledWith(warrant); },
        });
        await query(view, '台積電');
        await act(async () => { await row(view, warrant.code)!.props.onClick(); });
        expect(submit).toHaveBeenCalledWith(...submitted(warrantSuggestion));
        if (kind === 'palette') expect(mocks.prime.mock.calls[0]?.[0]).toBe(warrant);
        else expect((submit.mock.calls[0] as unknown[] | undefined)?.[2]).toBe(warrant);
    });

    it('搜尋失敗和成功空結果不同，重試仍帶權證選項', async () => {
        mocks.search.mockRejectedValueOnce(new Error('來源讀取失敗')).mockResolvedValueOnce([]);
        const { view } = render(kind);
        await query(view, '櫃買');
        expect(text(view.root)).toContain('搜尋失敗，可重試');
        expect(view.root.findAll((node) => node.props.role === 'alert')).toHaveLength(1);
        act(() => row(view, '重試')!.props.onClick());
        await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE); });
        expect(mocks.search).toHaveBeenCalledTimes(2);
        expect(mocks.search).toHaveBeenLastCalledWith('櫃買', searchLimit(kind), searchOptions);
        expect(text(view.root)).not.toContain('搜尋失敗');
        expect(view.root.findAll((node) => node.props.role === 'alert')).toHaveLength(0);
    });

    it.each(['失敗', '結果'] as const)('較舊查詢晚到的%s不可蓋掉較新查詢的結果', async (outcome) => {
        let rejectOld!: (reason: Error) => void;
        let finishOld!: (value: ProductSuggestion[]) => void;
        mocks.search.mockImplementationOnce(() => new Promise((resolve, reject) => { finishOld = resolve; rejectOld = reject; }))
            .mockResolvedValueOnce([otcIndex]);
        const { view } = render(kind);
        await query(view, '台積電');
        await query(view, '櫃買');
        await act(async () => { if (outcome === '失敗') rejectOld(new Error('舊請求失敗')); else finishOld([warrantSuggestion]); });
        expect(row(view, 'IX0043')).toBeDefined();
        expect(row(view, warrant.code)).toBeUndefined();
        expect(text(view.root)).not.toContain('搜尋失敗');
    });

    it('輸入一改舊結果就不能選（原位保留但 inert），debounce 與新請求待決期間不會選到舊商品', async () => {
        let finishNew!: (items: ProductSuggestion[]) => void;
        mocks.search.mockResolvedValueOnce([otcIndex, warrantSuggestion])
            .mockImplementationOnce(() => new Promise((resolve) => { finishNew = resolve; }));
        const { view, submit } = render(kind);
        await query(view, '台積電');
        act(() => key(view, 'ArrowDown'));
        act(() => input(view).props.onChange({ target: { value: '櫃買' } }));
        expect(row(view, warrant.code)).toBeUndefined();
        expect(staleRow(view, warrant.code)).toBeDefined();
        expect(text(view.root)).toContain('搜尋中…');
        act(() => key(view, 'ArrowDown'));
        await act(async () => { input(view).props.onKeyDown({ key: 'Enter' }); });
        await act(async () => { await staleRow(view, warrant.code)!.props.onClick(); });
        expect(submit).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE); });
        await act(async () => { input(view).props.onKeyDown({ key: 'Enter' }); });
        // The watchlist's add button submits the same way.
        if (kind === 'watchlist') await act(async () => { await view.root.find(n => n.type === 'button' && n.props['aria-label'] === '確認加入').props.onClick(); });
        expect(submit).not.toHaveBeenCalled();
        await act(async () => { finishNew([otcIndex]); });
        expect(staleRow(view, warrant.code)).toBeUndefined();
        await act(async () => { input(view).props.onKeyDown({ key: 'Enter' }); });
        expect(submit).toHaveBeenCalledExactlyOnceWith(...submitted(otcIndex));
    });

    it('換字後新結果回來前，舊列原位保留、不在 listbox、讀屏不可見，結果回來才換掉', async () => {
        let finishNew!: (items: ProductSuggestion[]) => void;
        mocks.search.mockResolvedValueOnce([otcIndex, warrantSuggestion])
            .mockImplementationOnce(() => new Promise((resolve) => { finishNew = resolve; }));
        const { view } = render(kind);
        await query(view, '台積電');
        act(() => input(view).props.onChange({ target: { value: '台積電期' } }));
        // Same rows in the same order: the popup keeps its height while the next search runs.
        const kept = view.root.findAll((node) => node.type === 'div' && node.props.inert === true);
        expect(kept).toHaveLength(1);
        expect(kept[0]!.props['aria-hidden']).toBe(true);
        expect(kept[0]!.findAllByType('button').map((node) => text(node).slice(0, 6))).toEqual([otcIndex.code, warrant.code]);
        expect(view.root.findAll((node) => node.props.role === 'listbox')).toHaveLength(0);
        expect(input(view).props['aria-expanded']).toBe(false);
        expect(input(view).props['aria-activedescendant']).toBeUndefined();
        // The details line of the first row stays as well, out of reach.
        expect(view.root.findByType('details').props.inert).toBe(true);
        await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE); });
        expect(staleRow(view, warrant.code)).toBeDefined();
        await act(async () => { finishNew([otcIndex]); });
        expect(view.root.findAll((node) => node.type === 'div' && node.props.inert === true)).toHaveLength(0);
        expect(row(view, otcIndex.code)).toBeDefined();
        expect(row(view, warrant.code)).toBeUndefined();
        expect(view.root.findByType('details').props.inert).toBe(false);
    });

    it('清空輸入會收掉舊列，之後再打字不會冒出更早的結果', async () => {
        mocks.search.mockResolvedValueOnce([otcIndex]).mockImplementation(() => new Promise(() => undefined));
        const { view } = render(kind);
        await query(view, '櫃買');
        await query(view, '');
        act(() => input(view).props.onChange({ target: { value: '台積電' } }));
        expect(staleRow(view, otcIndex.code)).toBeUndefined();
    });

    it('搜尋失敗時畫面上的舊列一併作廢，下一次打字不會再冒出來', async () => {
        let failNew!: (error: Error) => void;
        mocks.search.mockResolvedValueOnce([otcIndex])
            .mockImplementationOnce(() => new Promise((_, reject) => { failNew = reject; }))
            .mockImplementation(() => new Promise(() => undefined));
        const { view } = render(kind);
        await query(view, '櫃買');
        await query(view, '台積電');
        expect(staleRow(view, otcIndex.code)).toBeDefined();
        await act(async () => { failNew(new Error('server switched')); });
        expect(text(view.root)).toContain('搜尋失敗');
        expect(staleRow(view, otcIndex.code)).toBeUndefined();
        act(() => input(view).props.onChange({ target: { value: '台積電期' } }));
        expect(staleRow(view, otcIndex.code)).toBeUndefined();
    });

    it('按在保留的舊列上不會把焦點帶離輸入框；沒有舊列時不攔截', async () => {
        mocks.search.mockResolvedValueOnce([otcIndex]).mockImplementation(() => new Promise(() => undefined));
        const field = { focus: vi.fn() };
        const { view } = render(kind, { createNodeMock: (element) => (element.type === 'input' ? field : null) });
        // Inert rows pass the press to the popup frame, which is where the guard sits.
        const press = (target: object = {}) => {
            const event = { target, preventDefault: vi.fn() };
            view.root.findAll((node) => node.type === 'div' && typeof node.props.onMouseDown === 'function')
                .forEach((node) => node.props.onMouseDown(event));
            return event.preventDefault;
        };
        await query(view, '櫃買');
        expect(press()).not.toHaveBeenCalled();
        act(() => input(view).props.onChange({ target: { value: '櫃買指' } }));
        expect(staleRow(view, otcIndex.code)).toBeDefined();
        expect(press()).toHaveBeenCalled();
        // The palette's input sits inside the guarded frame: a press on it must still place the caret.
        if (kind === 'palette') expect(press(field)).not.toHaveBeenCalled();
    });

    it('注音組字期間舊列也原位保留，組字結束、新結果回來才換掉', async () => {
        let finishNew!: (items: ProductSuggestion[]) => void;
        mocks.search.mockResolvedValueOnce([otcIndex, warrantSuggestion])
            .mockImplementationOnce(() => new Promise((resolve) => { finishNew = resolve; }));
        const { view } = render(kind);
        await query(view, '台');
        act(() => input(view).props.onCompositionStart());
        act(() => input(view).props.onChange({ target: { value: '台ㄐ' } }));
        expect(staleRow(view, warrant.code)).toBeDefined();
        act(() => input(view).props.onCompositionEnd({ currentTarget: { value: '台積' } }));
        await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE); });
        expect(mocks.search).toHaveBeenLastCalledWith('台積', searchLimit(kind), searchOptionsFor(kind));
        expect(staleRow(view, warrant.code)).toBeDefined();
        await act(async () => { finishNew([otcIndex]); });
        expect(staleRow(view, warrant.code)).toBeUndefined();
        expect(row(view, otcIndex.code)).toBeDefined();
    });

    it('換成直接代碼後，即使名稱搜尋還在 debounce 也只送出新代碼', async () => {
        mocks.search.mockResolvedValue([warrantSuggestion]);
        const { view, submit } = render(kind);
        await query(view, '台積電');
        act(() => input(view).props.onChange({ target: { value: 'txfr1' } }));
        await act(async () => { input(view).props.onKeyDown({ key: 'Enter' }); });
        expect(submit).toHaveBeenCalledExactlyOnceWith(...(kind === 'palette' ? ['TXFR1', undefined] : ['TXFR1']));
        expect(mocks.prime).not.toHaveBeenCalled();
    });
});

it('自選保留舊列時「搜尋中…」只給讀屏、不佔一行；Esc 收起後再打字不會冒出舊列', async () => {
    mocks.search.mockResolvedValueOnce([otcIndex]).mockImplementation(() => new Promise(() => undefined));
    const { view } = render('watchlist');
    const status = () => view.root.find((node) => typeof node.type === 'string' && node.props.role === 'status' && text(node).includes('搜尋中…'));
    act(() => input(view).props.onChange({ target: { value: '櫃' } }));
    expect(status().props.className).toContain(watchStyles.loadingHint);
    await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE); });
    act(() => input(view).props.onChange({ target: { value: '櫃買' } }));
    expect(staleRow(view, otcIndex.code)).toBeDefined();
    expect(status().props.className).toContain(watchStyles.srOnly);
    expect(status().props.className).not.toContain(watchStyles.loadingHint);
    act(() => { escape(view, 'watchlist'); });
    expect(staleRow(view, otcIndex.code)).toBeUndefined();
    act(() => input(view).props.onChange({ target: { value: '櫃買指' } }));
    expect(staleRow(view, otcIndex.code)).toBeUndefined();
});

it('注音組字開始與結束的每一次 commit 都保留舊列，不會空一格再補回來', async () => {
    mocks.search.mockResolvedValueOnce([otcIndex, warrantSuggestion]).mockImplementation(() => new Promise(() => undefined));
    // Every commit, including the one before the search effect runs again.
    const commits: number[] = [];
    let search!: ReturnType<typeof useProductSearch>;
    function Probe({ text: value }: { text: string }) {
        search = useProductSearch(value, { limit: 10 });
        const kept = search.suggestions.length + search.staleSuggestions.length;
        useLayoutEffect(() => { commits.push(kept); });
        return null;
    }
    let view!: ReturnType<typeof create>;
    act(() => { view = create(createElement(Probe, { text: '台' })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE); });
    commits.length = 0;
    act(() => search.startComposition());
    act(() => { search.change('台ㄐ'); view.update(createElement(Probe, { text: '台ㄐ' })); });
    act(() => { search.endComposition(); view.update(createElement(Probe, { text: '台積' })); });
    expect(commits.length).toBeGreaterThan(2);
    expect(commits.every((rows) => rows === 2)).toBe(true);
    act(() => view.unmount());
});

it('自選：Tab 跳過保留中（inert）的完整資訊，結果是新的才進浮層', async () => {
    mocks.search.mockResolvedValueOnce([otcIndex]).mockImplementation(() => new Promise(() => undefined));
    // A real DOM node as the popup, filled with the markup React emits for the details, so the real selector runs.
    const popup = new Window().document.createElement('div') as unknown as HTMLElement;
    const { view } = render('watchlist', {
        createNodeMock: (element: ReactElement) => (element.type === 'div'
            && (element.props as { className?: string }).className === watchStyles.suggestBox ? popup : null),
    });
    const tab = () => {
        popup.innerHTML = renderToStaticMarkup(createElement(ProductSearchDetails, view.root.findByType(ProductSearchDetails).props));
        const event = { key: 'Tab', shiftKey: false, preventDefault: vi.fn() };
        act(() => input(view).props.onKeyDown(event));
        return event.preventDefault;
    };
    await query(view, '櫃買');
    expect(tab()).toHaveBeenCalled();
    act(() => input(view).props.onChange({ target: { value: '櫃買指' } }));
    expect(staleRow(view, otcIndex.code)).toBeDefined();
    expect(tab()).not.toHaveBeenCalled();
});

it('命令面板直接代碼跳轉失敗後，已離開畫面的舊列不會在下一次打字時冒回來', async () => {
    mocks.search.mockResolvedValueOnce([otcIndex]).mockImplementation(() => new Promise(() => undefined));
    const { view, submit } = render('palette', { submitHandler: async () => { throw new Error('not found'); } });
    await query(view, '櫃買');
    act(() => input(view).props.onChange({ target: { value: 'IX00439' } }));
    expect(staleRow(view, otcIndex.code)).toBeDefined();
    await act(async () => { input(view).props.onKeyDown({ key: 'Enter' }); });
    expect(submit).toHaveBeenCalledExactlyOnceWith('IX00439', undefined);
    expect(text(view.root)).toContain('找不到此商品代碼');
    expect(staleRow(view, otcIndex.code)).toBeUndefined();
    act(() => input(view).props.onChange({ target: { value: 'IX004391' } }));
    expect(staleRow(view, otcIndex.code)).toBeUndefined();
});

it('命令面板保留方向鍵與 Enter 選擇，以及無建議時的直接代碼', async () => {
    mocks.search.mockResolvedValue([otcIndex, warrantSuggestion]);
    const { view, submit } = render('palette');
    await query(view, '台積電');
    act(() => key(view, 'ArrowDown'));
    await act(async () => { input(view).props.onKeyDown({ key: 'Enter' }); });
    expect(submit).toHaveBeenLastCalledWith(warrant.code, 'WRT');
    mocks.search.mockResolvedValue([]);
    await query(view, 'txfr1');
    await act(async () => { input(view).props.onKeyDown({ key: 'Enter' }); });
    expect(submit).toHaveBeenLastCalledWith('TXFR1', undefined);
});
