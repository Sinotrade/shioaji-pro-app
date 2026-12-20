// @vitest-environment happy-dom
// 自選清單的焦點與鍵盤：用真的 DOM 與 src/ui，驗證關掉一層後焦點留在面板裡。
// 焦點掉到 <body> 時，下一下 Esc 不會經過面板，會被算成雙擊 Esc 全部刪單的第一下（UX-KEY-1）。
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const search = vi.hoisted(() => ({ suggestions: [] as any[], retry: vi.fn() }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => undefined }));
vi.mock('../lib/stream', () => ({ getQuote: () => undefined }));
vi.mock('./sparkline', () => ({ Sparkline: () => null }));
vi.mock('../lib/risk', () => ({ getRiskSettings: () => ({}) }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../hooks/use-product-search', async () => {
    const { useReducer } = await import('react');
    return { useProductSearch: () => {
        const [, redraw] = useReducer((n: number) => n + 1, 0);
        return {
        suggestions: search.suggestions, staleSuggestions: [], searching: false, searchError: false, activeIdentity: null, setActiveIdentity: () => undefined,
        renderedVersion: 0, currentVersion: () => 0, isCurrent: () => true, isComposing: () => false, isStale: () => false,
        cancel: () => undefined, clear: () => { search.suggestions = []; redraw(); }, change: () => undefined, retry: search.retry,
        startComposition: () => undefined, endComposition: () => undefined,
        };
    } };
});
import { Watchlist } from './watchlist';

const item = (code: string, over: object = {}) => ({ contract: {
    exchange: 'TSE', code, security_type: 'STK', target_code: null, name: `商品${code}`, currency: 'TWD',
    limit_up: 110, limit_down: 90, reference: 100, day_trade: 'Yes', update_date: '', category: '',
    margin_trading_balance: 0, short_selling_balance: 0, ...over,
} }) as any;

let root: Root;
let host: HTMLElement;
// 面板處理過的 Esc 會 preventDefault；沒處理的傳到 window，算進雙擊 Esc 全部刪單
let leaked: number;
const onWindowKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) leaked += 1; };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
    localStorage.clear();
    search.suggestions = [];
    search.retry.mockClear();
    leaked = 0;
    window.addEventListener('keydown', onWindowKey);
    host = document.createElement('div');
    document.body.appendChild(host);
});
afterEach(async () => {
    await act(async () => root.unmount());
    window.removeEventListener('keydown', onWindowKey);
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});

async function render(props: Record<string, unknown> = {}) {
    const handlers = { onSelect: vi.fn(), onRemove: vi.fn(), onRemoveMany: vi.fn(), onReorder: vi.fn(), onAdd: vi.fn(async () => {}) };
    root = createRoot(host);
    await act(async () => root.render(<Watchlist items={[item('2330'), item('2317')]} selectedCode={null}
        serverLists={[{ id: 'w', name: 'W', contracts: [] }]} activeListId='w' onSelectList={() => {}}
        onCreateList={async () => {}} onRenameList={async () => true} onDeleteList={async () => {}}
        loading={false} structureBusy={false} loadError={false} onRetryLoad={() => {}} {...handlers} {...props} />));
    return handlers;
}
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 40)); });
const button = (label: string) => [...document.querySelectorAll<HTMLElement>('button, [role^="menuitem"]')]
    .find(n => n.getAttribute('aria-label') === label || n.textContent === label);
const row = (code: string) => document.querySelector<HTMLElement>(`[data-code="${code}"]`)!;
const click = async (node: HTMLElement | undefined) => { await act(async () => { node!.focus(); node!.click(); }); await settle(); };
const press = async (key: string, init: KeyboardEventInit = {}) => {
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
    await settle();
};
async function startEdit() {
    await click(button('更多'));
    await click(button('編輯清單'));
}

it('編輯清單：取消移除確認後焦點留在面板，下一下 Esc 離開編輯模式，都不算進雙擊 Esc', async () => {
    await render();
    await startEdit();
    expect(host.contains(document.activeElement)).toBe(true);
    await click(row('2330'));
    await click(button('移除'));
    expect(document.activeElement).toBe(button('取消'));
    await press('Escape');
    expect(button('取消')).toBeUndefined();
    expect(document.activeElement).toBe(button('移除'));
    await press('Escape');
    expect(button('移除')).toBeUndefined();
    expect(document.activeElement).toBe(button('更多'));
    expect(leaked).toBe(0);
});

it('編輯清單：確認批次移除後焦點在「完成」，Esc 照樣離開編輯模式', async () => {
    const { onRemove } = await render();
    await startEdit();
    await click(row('2330'));
    await click(button('移除'));
    await click(button('確認移除 1 檔'));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: '2330' }));
    expect(document.activeElement).toBe(button('完成'));
    await press('Escape');
    expect(button('完成')).toBeUndefined();
    expect(leaked).toBe(0);
});

it('列上的 Delete：取消後焦點回到那一列，確認後移到下一列，沒有別列時回「加入商品」', async () => {
    const { onRemove } = await render();
    row('2330').focus();
    await press('Delete');
    await press('Escape');
    expect(document.activeElement).toBe(row('2330'));
    await press('Delete');
    await click(button('確認移除 1 檔'));
    expect(onRemove).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(row('2317'));
    await act(async () => root.unmount());
    await render({ items: [item('2330')] });
    row('2330').focus();
    await press('Delete');
    await click(button('確認移除 1 檔'));
    expect(document.activeElement).toBe(button('加入商品（/）'));
    expect(leaked).toBe(0);
});

it('搜尋結果已在清單時，Enter 和點選一樣先問是否移除；狀態也唸得出來', async () => {
    const { onAdd, onRemove } = await render();
    await click(button('加入商品（/）'));
    search.suggestions = [{ code: '2330', security_type: 'STK', exchange: 'TSE', detail: '', region: 'TW', name: '台積電' }];
    await act(async () => root.render(null));
    const next = await render();
    await click(button('加入商品（/）'));
    expect(document.querySelector('[role="option"]')!.textContent).toContain('已在清單');
    await press('Enter');
    expect(button('確認移除 1 檔')).toBeDefined();
    expect(next.onAdd).not.toHaveBeenCalled();
    expect(next.onRemove).not.toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
    await press('Escape');
    expect(document.activeElement).toBe(document.querySelector('[aria-label="搜尋商品"]'));
});

it('關閉再開搜尋列，留下的文字會重新搜尋', async () => {
    await render();
    await click(button('加入商品（/）'));
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜尋商品"]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '台積');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(search.retry).not.toHaveBeenCalled();
    await click(button('關閉搜尋'));
    await click(button('加入商品（/）'));
    expect(document.querySelector<HTMLInputElement>('[aria-label="搜尋商品"]')!.value).toBe('台積');
    expect(search.retry).toHaveBeenCalled();
});

it('部分商品讀取失敗時，已載入的列仍可移除，但不能調整順序', async () => {
    const { onRemove, onReorder } = await render({ loadError: true });
    row('2317').focus();
    await press('ArrowUp', { altKey: true });
    expect(onReorder).not.toHaveBeenCalled();
    await press('Delete');
    await click(button('確認移除 1 檔'));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: '2317' }));
});

it('依類別分區時，Alt+上下只和同一區看得到的相鄰列交換', async () => {
    localStorage.setItem('sj-pro-watchlist-group', 'type');
    const { onReorder } = await render({ items: [item('1101'), item('AAPL', { region: 'US', exchange: 'NASDAQ' }), item('1102')] });
    row('1102').focus();
    await press('ArrowDown', { altKey: true });
    expect(onReorder).not.toHaveBeenCalled();
    await press('ArrowUp', { altKey: true });
    expect(onReorder).toHaveBeenCalledExactlyOnceWith('1102', '1101');
    onReorder.mockClear();
    // 往下：改成把下一列移上來，這一區的第一檔位置不變，分區順序才不會跟著換
    row('1101').focus();
    await press('ArrowDown', { altKey: true });
    expect(onReorder).toHaveBeenCalledExactlyOnceWith('1102', '1101');
});

it('同代碼的股票與指數：刪的是有焦點的那一列', async () => {
    const { onRemove } = await render({ items: [item('A1'), item('A1', { security_type: 'IND' })] });
    document.querySelectorAll<HTMLElement>('[data-code="A1"]')[1]!.focus();
    await press('Delete');
    await click(button('確認移除 1 檔'));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'A1', security_type: 'IND' }));
});

it('搜尋結果開著、焦點在搜尋列的按鈕時，Esc 先收結果再收搜尋列，不算進雙擊 Esc', async () => {
    search.suggestions = [{ code: '1101', security_type: 'STK', exchange: 'TSE', detail: '', region: 'TW', name: '台泥' }];
    await render();
    await click(button('加入商品（/）'));
    button('關閉搜尋')!.focus();
    expect(document.querySelector('[role="option"]')).not.toBeNull();
    await press('Escape');
    await press('Escape');
    expect(document.querySelector('[aria-label="搜尋商品"]')).toBeNull();
    expect(leaked).toBe(0);
});

it('移除確認逾時收起：使用者已離開面板就不搶焦點，還在面板裡才補回', async () => {
    await render();
    vi.useFakeTimers();
    try {
        const del = () => act(async () => {
            row('2330').focus();
            row('2330').dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
        });
        await del();
        (document.activeElement as HTMLElement).blur();
        await act(async () => { vi.advanceTimersByTime(5100); });
        expect(button('取消')).toBeUndefined();
        expect(document.activeElement).toBe(document.body);
        await del();
        expect(document.activeElement).toBe(button('取消'));
        await act(async () => { vi.advanceTimersByTime(5100); });
        expect(document.activeElement).toBe(row('2330'));
    } finally { vi.useRealTimers(); }
});

it('等伺服器建立清單時不能先關掉輸入框（完成後會切到新清單），Esc 也不清掉草稿', async () => {
    let done!: () => void;
    await render({ onCreateList: () => new Promise<void>(resolve => { done = resolve; }) });
    await click(button('切換清單，W'));
    await click(button('新增清單'));
    const input = document.querySelector<HTMLInputElement>('[aria-label="新清單名稱"]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '新的');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    input.focus();
    await press('Enter');
    await press('Escape');
    expect(document.querySelector<HTMLInputElement>('[aria-label="新清單名稱"]')!.value).toBe('新的');
    await act(async () => done());
    expect(document.querySelector('[aria-label="新清單名稱"]')).toBeNull();
});
