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
import { HOLDINGS_ID } from '../lib/watchlist-holdings';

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

it('勾選的權證列從 STK 換成 WRT 後仍是同一列（#792）', async () => {
    await render({ items: [item('043693'), item('2317')] });
    await startEdit();
    await click(row('043693'));
    expect(host.textContent).toContain('已選 1／2');
    await act(async () => root.render(<Watchlist items={[item('043693', { security_type: 'WRT' }), item('2317')]} selectedCode={null}
        serverLists={[{ id: 'w', name: 'W', contracts: [] }]} activeListId='w' onSelectList={() => {}}
        onCreateList={async () => {}} onRenameList={async () => true} onDeleteList={async () => {}}
        loading={false} structureBusy={false} loadError={false} onRetryLoad={() => {}} onSelect={() => {}} onRemove={() => {}} onReorder={() => {}} onAdd={async () => {}} />));
    expect(host.textContent).toContain('已選 1／2');
});

it('連動的是權證時，清單裡存成 STK 的那一列標成選取，同代碼的指數不標（#792）', async () => {
    await render({ items: [item('043693', { security_type: 'IND' }), item('043693')], selectedCode: '043693', selectedType: 'WRT' });
    expect([...document.querySelectorAll('[data-code]')].map(n => n.getAttribute('aria-current'))).toEqual([null, 'true']);
});

it.each([['STK', true], ['WRT', true], ['IND', false]])('搜尋到的權證：清單裡同代碼的是 %s 時，已在清單＝%s（#792）', async (security_type, listed) => {
    await render({ items: [item('043693', { security_type })] });
    await click(button('加入商品（/）'));
    search.suggestions = [{ code: '043693', security_type: 'WRT', exchange: 'TSE', detail: '', region: 'TW', name: '測試購' }];
    await act(async () => root.render(null));
    await render({ items: [item('043693', { security_type })] });
    await click(button('加入商品（/）'));
    expect(document.querySelector('[role="option"]')!.textContent!.includes('已在清單')).toBe(listed);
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
    expect(onReorder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: '1102' }), expect.objectContaining({ code: '1101' }));
    onReorder.mockClear();
    // 往下：改成把下一列移上來，這一區的第一檔位置不變，分區順序才不會跟著換
    row('1101').focus();
    await press('ArrowDown', { altKey: true });
    expect(onReorder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: '1102' }), expect.objectContaining({ code: '1101' }));
});

// 同代碼、不同型別的兩檔（只有 Agent 或 SDK 加得進來）：排序、置頂、移動、拖曳與選取各算各的
const pair = () => [item('A1', { name: '股票' }), item('A1', { name: '指數', security_type: 'IND' }), item('2330')];
const rowsOf = (code: string) => [...document.querySelectorAll<HTMLElement>(`[data-code="${code}"]`)];
const typed = (code: string, security_type: string) => expect.objectContaining({ code, security_type });

it('同代碼的股票與指數：Alt+上下移動有焦點的那一檔，兩檔之間也換得過來', async () => {
    const { onReorder } = await render({ items: pair() });
    rowsOf('A1')[1]!.focus();
    await press('ArrowDown', { altKey: true });
    expect(onReorder).toHaveBeenLastCalledWith(typed('A1', 'IND'), typed('2330', 'STK'));
    await press('ArrowUp', { altKey: true });
    expect(onReorder).toHaveBeenLastCalledWith(typed('A1', 'IND'), typed('A1', 'STK'));
    row('2330').focus();
    await press('ArrowUp', { altKey: true });
    expect(onReorder).toHaveBeenLastCalledWith(typed('2330', 'STK'), typed('A1', 'IND'));
});

it('同代碼的股票與指數：編輯清單只勾一檔時，移到最上只帶那一檔', async () => {
    const onToTop = vi.fn();
    await render({ items: pair(), onToTop });
    await startEdit();
    await click(rowsOf('A1')[1]);
    await click(button('移到最上'));
    expect(onToTop).toHaveBeenCalledExactlyOnceWith([typed('A1', 'IND')]);
});

it.each(['list', 'table', 'chart', 'grid'])('%s 同代碼的股票與指數：可以互相拖曳，落點只標在目標那一列', async mode => {
    localStorage.setItem('sj-pro-watchlist-view', mode);
    const { onReorder } = await render({ items: pair() });
    const fire = (node: HTMLElement, type: string) => act(async () => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.assign(event, { dataTransfer: { setData: vi.fn() } });
        node.dispatchEvent(event);
    });
    const marks = () => [...document.querySelectorAll('[data-code]')].map(n => n.getAttribute('data-drop'));
    await fire(rowsOf('A1')[0]!, 'dragstart');
    await fire(rowsOf('A1')[1]!, 'dragover');
    expect(marks()).toEqual([null, 'after', null]);
    await fire(rowsOf('A1')[1]!, 'drop');
    expect(onReorder).toHaveBeenCalledExactlyOnceWith(typed('A1', 'STK'), typed('A1', 'IND'));
    await fire(row('2330'), 'dragstart');
    await fire(rowsOf('A1')[1]!, 'dragover');
    expect(marks()).toEqual([null, 'before', null]);
    await fire(rowsOf('A1')[1]!, 'drop');
    expect(onReorder).toHaveBeenLastCalledWith(typed('2330', 'STK'), typed('A1', 'IND'));
});

it('同代碼的股票與指數：排序時各用自己的值，不會都排在一起', async () => {
    localStorage.setItem('sj-pro-watchlist-sort', 'priceDesc');
    const at = (close: number) => ({ snapshot: { close, change_price: 0, change_rate: 0, total_volume: 1 } });
    await render({ items: [
        { ...item('A1', { security_type: 'IND' }), ...at(50) }, { ...item('2330'), ...at(100) }, { ...item('A1'), ...at(200) },
    ] });
    const shown = [...document.querySelectorAll('[data-code]')].map(n => n.textContent!.match(/200|100|50/)![0]);
    expect(shown).toEqual(['200', '100', '50']);
});

it('同代碼的股票與指數：選取的列只標使用者點的那一檔；型別對不上時照舊用代碼', async () => {
    const current = () => [...document.querySelectorAll('[data-code]')].map(n => n.getAttribute('aria-current'));
    await render({ items: pair(), selectedCode: 'A1', selectedType: 'IND' });
    expect(current()).toEqual([null, 'true', null]);
    await act(async () => root.unmount());
    await render({ items: pair(), selectedCode: '2330', selectedType: 'WRT' });
    expect(current()).toEqual([null, null, 'true']);
});

it('同代碼的股票與指數：刪的是有焦點的那一列', async () => {
    const { onRemove } = await render({ items: [item('A1'), item('A1', { security_type: 'IND' })] });
    document.querySelectorAll<HTMLElement>('[data-code="A1"]')[1]!.focus();
    await press('Delete');
    await click(button('確認移除 1 檔'));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'A1', security_type: 'IND' }));
});

it('編輯模式：焦點掉到 <body>（搬到其他清單、回到自訂順序）時，Esc 仍先離開編輯模式', async () => {
    const lists = [{ id: 'w', name: 'W', contracts: [] }, { id: 'v', name: 'V', contracts: [] }];
    const onTransfer = vi.fn(async () => {});
    await render({ serverLists: lists, onTransfer });
    await startEdit();
    await click(row('2330'));
    await click(button('移到其他清單'));
    await click(button('V'));
    expect(onTransfer).toHaveBeenCalledOnce();
    await press('Escape');
    expect(button('完成')).toBeUndefined();
    await startEdit();
    await click(button('依成交排序'));
    await click(button('回到自訂順序'));
    await press('Escape');
    expect(button('完成')).toBeUndefined();
    expect(leaked).toBe(0);
    // 最後一次操作在面板外：不吃掉，照常算進雙擊 Esc
    await startEdit();
    await act(async () => {
        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        (document.activeElement as HTMLElement).blur();
    });
    await press('Escape');
    expect(button('完成')).toBeDefined();
    expect(leaked).toBe(1);
});

it('建立清單的輸入框還開著時，列的移除確認照樣先吃 Esc', async () => {
    await render();
    await click(button('切換清單，W'));
    await click(button('新增清單'));
    row('2330').focus();
    await press('Delete');
    expect(document.activeElement).toBe(button('確認移除 1 檔')!.previousElementSibling);
    await press('Escape');
    expect(button('確認移除 1 檔')).toBeUndefined();
    expect(document.querySelector('[aria-label="新清單名稱"]')).not.toBeNull();
    expect(leaked).toBe(0);
});

it('建立清單的輸入框還開著時，搜尋列按鈕上的 Esc 照樣收搜尋列', async () => {
    await render();
    await click(button('加入商品（/）'));
    await click(button('切換清單，W'));
    await click(button('新增清單'));
    button('關閉搜尋')!.focus();
    await press('Escape');
    expect(document.querySelector('[aria-label="搜尋商品"]')).toBeNull();
    expect(leaked).toBe(0);
});

it('焦點還在面板、但最後點的是面板外（例：閃電價梯的標記不搶焦點）時，不吃 Esc', async () => {
    await render();
    await startEdit();
    expect(document.activeElement).toBe(button('完成'));
    await act(async () => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
    await press('Escape');
    expect(button('完成')).toBeDefined();
    expect(leaked).toBe(1);
});

const outside = (type: 'pointerdown' | 'wheel') => act(async () => {
    document.body.dispatchEvent(type === 'wheel' ? new WheelEvent('wheel', { bubbles: true }) : new PointerEvent('pointerdown', { bubbles: true }));
});

it('點搜尋列的空白處讓焦點掉到 <body> 後，Esc 照樣收搜尋列', async () => {
    await render();
    await click(button('加入商品（/）'));
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜尋商品"]')!;
    await act(async () => {
        input.parentElement!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        input.blur();
    });
    expect(document.activeElement).toBe(document.body);
    await press('Escape');
    expect(document.querySelector('[aria-label="搜尋商品"]')).toBeNull();
    expect(leaked).toBe(0);
});

it('點過面板外又回到面板用鍵盤操作：Esc 歸面板', async () => {
    await render();
    await startEdit();
    button('依成交排序')!.focus();
    await outside('pointerdown');
    await press('Enter');
    await press('Escape');
    expect(button('完成')).toBeUndefined();
    expect(leaked).toBe(0);
});

it('編輯模式開著、最後在別的面板滾動（例：閃電價梯）：Esc 不被自選清單吃掉', async () => {
    await render();
    await startEdit();
    await outside('wheel');
    await press('Escape');
    expect(button('完成')).toBeDefined();
    expect(leaked).toBe(1);
});

it('移除確認開著時去操作別的面板，逾時收起後 Esc 不被自選清單吃掉', async () => {
    await render();
    await startEdit();
    await click(row('2330'));
    vi.useFakeTimers();
    try {
        await act(async () => { button('移除')!.focus(); button('移除')!.click(); });
        await outside('pointerdown');
        await act(async () => { vi.advanceTimersByTime(5100); });
    } finally { vi.useRealTimers(); }
    expect(button('確認移除 1 檔')).toBeUndefined();
    expect(document.activeElement).toBe(document.body);
    await press('Escape');
    expect(button('完成')).toBeDefined();
    expect(leaked).toBe(1);
});

it('最後點的搜尋建議已經收掉、焦點在 <body>：Esc 照樣收搜尋列', async () => {
    await render();
    await click(button('加入商品（/）'));
    const row = document.querySelector<HTMLInputElement>('[aria-label="搜尋商品"]')!;
    const gone = document.createElement('button');
    row.parentElement!.appendChild(gone);
    await act(async () => {
        gone.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        gone.remove();
        row.blur();
    });
    expect(document.activeElement).toBe(document.body);
    await press('Escape');
    expect(document.querySelector('[aria-label="搜尋商品"]')).toBeNull();
    expect(leaked).toBe(0);
});

it('打開搜尋列後沒再操作，輸入框停用讓焦點掉到 <body>：Esc 照樣收搜尋列', async () => {
    await render();
    await click(button('加入商品（/）'));
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜尋商品"]')!;
    expect(document.activeElement).toBe(input);
    await act(async () => input.blur());
    await press('Escape');
    expect(document.querySelector('[aria-label="搜尋商品"]')).toBeNull();
    expect(leaked).toBe(0);
});

it('清單載入中打開搜尋列，焦點留在「加入商品」：Esc 照樣收搜尋列', async () => {
    await render({ loading: true });
    await click(button('加入商品（/）'));
    expect(document.querySelector('[aria-label="搜尋商品"]')).not.toBeNull();
    button('加入商品（/）')!.focus();
    await press('Escape');
    expect(document.querySelector('[aria-label="搜尋商品"]')).toBeNull();
    expect(leaked).toBe(0);
});

it('焦點在工具列、最後在搜尋列上滾動：Esc 收搜尋列，不算進雙擊 Esc', async () => {
    await render();
    await click(button('加入商品（/）'));
    button('更多')!.focus();
    await act(async () => {
        document.querySelector('[aria-label="搜尋商品"]')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    });
    await press('Escape');
    expect(document.querySelector('[aria-label="搜尋商品"]')).toBeNull();
    expect(leaked).toBe(0);
});

it('焦點在搜尋結果的商品資料、最後在別的面板滾動：第一下 Esc 只收結果，之後的不被自選清單吃掉', async () => {
    search.suggestions = [{ code: '2454', security_type: 'STK', exchange: 'TSE', detail: '', region: 'TW', name: '聯發科' }];
    await render();
    await click(button('加入商品（/）'));
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜尋商品"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(input, '2454'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    const inside = [...document.querySelectorAll<HTMLElement>('summary, button:not([role=option])')].find(n => !host.contains(n));
    expect(inside).toBeDefined();
    await act(async () => inside!.focus());
    await outside('wheel');
    await press('Escape');
    expect(document.activeElement).toBe(input);
    await press('Escape');
    expect(leaked).toBe(1);
    expect(document.querySelector('[aria-label="搜尋商品"]')).not.toBeNull();
});

async function renderReorderable() {
    const { useState } = await import('react');
    const all = [item('2330'), item('2317')];
    let swap!: () => void;
    function Harness() {
        const [items, setItems] = useState(all);
        swap = () => setItems(list => [...list].reverse());
        return <Watchlist items={items} selectedCode={null} serverLists={[{ id: 'w', name: 'W', contracts: [] }]} activeListId='w'
            onSelectList={() => {}} onCreateList={async () => {}} onRenameList={async () => true} onDeleteList={async () => {}}
            loading={false} structureBusy={false} loadError={false} onRetryLoad={() => {}}
            onSelect={() => {}} onRemove={() => {}} onRemoveMany={() => {}} onReorder={swap} onAdd={async () => {}} />;
    }
    root = createRoot(host);
    await act(async () => root.render(<Harness />));
    return () => act(async () => swap());
}

it('移除確認開著時用 Alt+方向鍵移動有焦點的列，Esc 仍先收確認', async () => {
    await renderReorderable();
    await act(async () => row('2317').focus());
    await press('Delete');
    expect(button('確認移除 1 檔')).toBeDefined();
    await act(async () => row('2330').focus());
    await press('ArrowDown', { altKey: true });
    expect([...document.querySelectorAll('[data-code]')].map(n => n.getAttribute('data-code'))).toEqual(['2317', '2330']);
    await press('Escape');
    expect(button('確認移除 1 檔')).toBeUndefined();
    expect(leaked).toBe(0);
});

it('最後操作在別的面板時，列自己換位置還原焦點不會把 Esc 搶回來', async () => {
    const swap = await renderReorderable();
    await act(async () => row('2317').focus());
    await press('Delete');
    await act(async () => row('2330').focus());
    await outside('wheel');
    await swap();
    await press('Escape');
    expect(button('確認移除 1 檔')).toBeDefined();
    expect(leaked).toBe(1);
});

it('最後操作在別的面板時，選單收起後自動把焦點還給按鈕，不會把 Esc 搶回來', async () => {
    await render();
    await startEdit();
    await act(async () => (document.activeElement as HTMLElement).blur());
    await outside('wheel');
    await act(async () => button('完成')!.focus());
    await press('Escape');
    expect(button('完成')).toBeDefined();
    expect(leaked).toBe(1);
});

it('最後在搜尋列滾動時，選單收起後自動把焦點還給「更多」，Esc 照樣收搜尋列', async () => {
    await render();
    await click(button('加入商品（/）'));
    await act(async () => {
        document.querySelector('[aria-label="搜尋商品"]')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
        button('更多')!.focus();
    });
    await press('Escape');
    expect(document.querySelector('[aria-label="搜尋商品"]')).toBeNull();
    expect(leaked).toBe(0);
});

it('從別的面板按 Tab 移進來後，Esc 歸面板；按 Tab 移出去後不吃 Esc', async () => {
    await render();
    const other = document.createElement('button');
    document.body.appendChild(other);
    await startEdit();
    await act(async () => other.focus());
    await outside('pointerdown');
    await press('Tab');
    await act(async () => button('完成')!.focus());
    await press('Escape');
    expect(button('完成')).toBeUndefined();
    expect(leaked).toBe(0);
    await startEdit();
    await press('Tab');
    await act(async () => { other.focus(); other.blur(); });
    await press('Escape');
    expect(button('完成')).toBeDefined();
    expect(leaked).toBe(1);
});

it('按 Tab 移到別的面板後，程式才把焦點還回來：Esc 不被自選清單吃掉', async () => {
    await render();
    const other = document.createElement('button');
    document.body.appendChild(other);
    await startEdit();
    await press('Tab');
    await act(async () => other.focus());
    await act(async () => button('完成')!.focus());
    await press('Escape');
    expect(button('完成')).toBeDefined();
    expect(leaked).toBe(1);
});

it('搜尋列已開著時在列上按 / 回到輸入框，之後輸入框停用：Esc 照樣收搜尋列', async () => {
    await render();
    await click(button('加入商品（/）'));
    await act(async () => {
        row('2330').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        row('2330').focus();
    });
    await press('/');
    expect(document.activeElement).toBe(document.querySelector('[aria-label="搜尋商品"]'));
    await act(async () => (document.activeElement as HTMLElement).blur());
    await press('Escape');
    expect(document.querySelector('[aria-label="搜尋商品"]')).toBeNull();
    expect(leaked).toBe(0);
});

it('在別的面板操作後按 Tab 移進面板開出來的搜尋結果（在面板外的節點上），Esc 歸面板', async () => {
    search.suggestions = [{ code: '2454', security_type: 'STK', exchange: 'TSE', detail: '', region: 'TW', name: '聯發科' }];
    await render();
    await click(button('加入商品（/）'));
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜尋商品"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(input, '2454'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    const summary = document.querySelector<HTMLElement>('summary')!;
    await act(async () => input.blur());
    await outside('wheel');
    await press('Tab');
    await act(async () => summary.focus());
    await press('Escape');
    await press('Escape');
    await act(async () => (document.activeElement as HTMLElement).blur());
    expect(document.querySelector('[aria-label="搜尋商品"]')).toBeNull();
    expect(leaked).toBe(0);
});

it('搜尋列開著時在面板別處點過，焦點掉到 <body>：Esc 照樣收搜尋列', async () => {
    await render();
    await click(button('加入商品（/）'));
    await act(async () => {
        button('更多')!.parentElement!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        (document.activeElement as HTMLElement).blur();
    });
    await press('Escape');
    expect(document.querySelector('[aria-label="搜尋商品"]')).toBeNull();
    expect(leaked).toBe(0);
});

it('只有搜尋列開著、焦點在清單的列上：Esc 不收搜尋列，照常算進雙擊 Esc', async () => {
    await render();
    await click(button('加入商品（/）'));
    await act(async () => {
        row('2330').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        row('2330').focus();
    });
    await press('Escape');
    expect(document.querySelector('[aria-label="搜尋商品"]')).not.toBeNull();
    expect(leaked).toBe(1);
});

it('在面板外操作後單按修飾鍵，不算回到面板', async () => {
    await render();
    await startEdit();
    await outside('wheel');
    await press('Shift');
    await press('Escape');
    expect(button('完成')).toBeDefined();
    expect(leaked).toBe(1);
});

it('按住 Esc 的連發不會一路收到下一層', async () => {
    await render();
    await startEdit();
    await click(row('2330'));
    await click(button('移除'));
    await press('Escape');
    await press('Escape', { repeat: true });
    expect(button('確認移除 1 檔')).toBeUndefined();
    expect(button('完成')).toBeDefined();
    expect(leaked).toBe(0);
});

it('一下 Esc 只收一層：搜尋框收結果時不會連移除確認一起關掉', async () => {
    await render();
    await click(button('加入商品（/）'));
    row('2330').focus();
    await press('Delete');
    search.suggestions = [{ code: '1101', security_type: 'STK', exchange: 'TSE', detail: '', region: 'TW', name: '台泥' }];
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜尋商品"]')!;
    await act(async () => {
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '台泥');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.querySelector('[role="option"]')).not.toBeNull();
    await press('Escape');
    expect(document.querySelector('[role="option"]')).toBeNull();
    expect(button('確認移除 1 檔')).toBeDefined();
});

it('編輯清單：同代碼的股票與指數可以只勾其中一檔', async () => {
    const onTransfer = vi.fn(async () => {});
    await render({ onTransfer, items: [item('A1'), item('A1', { security_type: 'IND' })],
        serverLists: [{ id: 'w', name: 'W', contracts: [] }, { id: 'v', name: 'V', contracts: [] }] });
    await startEdit();
    await click(document.querySelectorAll<HTMLElement>('[data-code="A1"]')[1]);
    expect(document.querySelectorAll('input[type=checkbox]:checked')).toHaveLength(1);
    await click(button('移到其他清單'));
    await click(button('V'));
    expect(onTransfer).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ security_type: 'IND' })], 'v', true);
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
        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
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

const HELD = { activeListId: HOLDINGS_ID, holdings: { keys: ['2330', '2317'], phase: 'ready', retained: false, reconcile: false, unread: 0,
    options: [], selected: '', select: () => {}, retry: () => {}, read: () => {} } };

it('庫存是目前清單時：刪除鍵、Alt+方向鍵、/ 都不動作，Esc 照常算進雙擊 Esc', async () => {
    const handlers = await render({ ...HELD, onTransfer: vi.fn(), onToTop: vi.fn() });
    await click(row('2330'));
    for (const key of ['Delete', 'Backspace', '/']) await press(key);
    for (const key of ['ArrowUp', 'ArrowDown']) await press(key, { altKey: true });
    expect(button('取消')).toBeUndefined();
    expect(document.querySelector('[aria-label="搜尋商品"]')).toBeNull();
    for (const call of [handlers.onRemove, handlers.onRemoveMany, handlers.onReorder, handlers.onAdd]) expect(call).not.toHaveBeenCalled();
    await press('Escape');
    expect(leaked).toBe(1);
});

it('搜尋列、編輯或移除確認開著時切到庫存：看不到的那一層不會吃掉 Esc', async () => {
    const at = (props: Record<string, unknown>) => act(async () => root.render(<Watchlist items={[item('2330'), item('2317')]} selectedCode={null}
        serverLists={[{ id: 'w', name: 'W', contracts: [] }]} activeListId='w' onSelectList={() => {}}
        onCreateList={async () => {}} onRenameList={async () => true} onDeleteList={async () => {}} onSelect={() => {}} onRemove={() => {}} onReorder={() => {}} onAdd={async () => {}}
        loading={false} structureBusy={false} loadError={false} onRetryLoad={() => {}} {...props} />));
    const open = [
        () => click(button('加入商品（/）')),
        startEdit,
        async () => { await act(async () => row('2330').focus()); await press('Delete'); },
    ];
    await render();
    for (const [index, layer] of open.entries()) {
        await layer();
        await at(HELD);
        await settle();
        await act(async () => row('2330').focus());
        await press('Escape');
        await act(async () => (document.activeElement as HTMLElement).blur());
        await press('Escape');
        expect(leaked).toBe((index + 1) * 2);
        await at({});
        await settle();
        if (button('關閉搜尋')) await click(button('關閉搜尋'));
    }
});

it('庫存只標選取的那一檔：選的是同代碼的指數時不標庫存的股票，拖曳與置頂也不作用', async () => {
    const onToTop = vi.fn();
    const handlers = await render({ ...HELD, selectedCode: '2330', selectedType: 'IND', onToTop });
    expect(row('2330').getAttribute('aria-current')).toBeNull();
    await act(async () => {
        for (const type of ['dragstart', 'dragover', 'drop']) row(type === 'dragstart' ? '2330' : '2317')
            .dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: { setData() {} } }));
    });
    expect(handlers.onReorder).not.toHaveBeenCalled();
    expect(onToTop).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    await render({ ...HELD, selectedCode: '2330', selectedType: 'STK' });
    expect(row('2330').getAttribute('aria-current')).toBe('true');
    expect(row('2317').getAttribute('aria-current')).toBeNull();
});

it.each(['table', 'chart', 'grid'])('%s 同代碼只選到指定型別，Alt 移動、移除取消與 Esc 沿用條列規則', async mode => {
    localStorage.setItem('sj-pro-watchlist-view', mode);
    const { onReorder, onSelect, onRemove } = await render({ items: pair(), selectedCode: 'A1', selectedType: 'IND' });
    const [stock, index] = rowsOf('A1');
    expect(stock!.getAttribute('aria-current')).toBeNull();
    expect(index!.getAttribute('aria-current')).toBe('true');
    index!.focus();
    await press('Enter');
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(typed('A1', 'IND'));
    await press('ArrowUp', { altKey: true });
    expect(onReorder).toHaveBeenCalledExactlyOnceWith(typed('A1', 'IND'), typed('A1', 'STK'));
    await press('Backspace');
    expect(button('確認移除 1 檔')).toBeDefined();
    await press('Escape');
    expect(leaked).toBe(0);
    expect(button('確認移除 1 檔')).toBeUndefined();
    expect(onRemove).not.toHaveBeenCalled();
    await press('Escape');
    expect(leaked).toBe(1);
});

it('欄位表只留選定欄位，分區表頭不算商品，按欄位值分區內排序', async () => {
    localStorage.setItem('sj-pro-watchlist-view-by-list', JSON.stringify({ w: { mode: 'table', config: {
        tableGroups: [{ name: '開盤', columns: ['open', 'amp'] }],
    } } }));
    localStorage.setItem('sj-pro-watchlist-group', 'type');
    localStorage.setItem('sj-pro-watchlist-sort', 'openDesc');
    await render({ items: pair().map((i, n) => ({ ...i, snapshot: { close: 100, change_price: 0, high: 105, low: 99, open: 97 + n } })) });
    expect([...host.querySelectorAll('thead th')].map(n => n.textContent)).toEqual(['商品', '開盤', '振幅']);
    expect([...host.querySelectorAll('tbody th')].map(n => n.textContent)).toEqual(['台股', '指數']);
    expect([...host.querySelectorAll('[data-code]')].map(n => n.getAttribute('data-code'))).toEqual(['2330', 'A1', 'A1']);
    expect([...row('2330').querySelectorAll('[data-col]')].map(n => n.textContent)).toEqual(['99.00', '6.00%']);
});

it.each(['list', 'table', 'chart', 'grid'])('%s 呈現設定開著時，一下 Esc 只關設定；面板的狀態留給下一下，都收完才算進雙擊 Esc', async mode => {
    localStorage.setItem('sj-pro-watchlist-view', mode);
    await render();
    row('2330').focus();
    await press('Delete');
    await click(button('更多'));
    await click(button('呈現設定…'));
    const dialog = () => document.querySelector('[role="dialog"]');
    expect(dialog()).not.toBeNull();
    await press('Escape');
    expect(dialog()).toBeNull();
    expect(button('確認移除 1 檔')).toBeDefined();
    await press('Escape');
    expect(button('確認移除 1 檔')).toBeUndefined();
    expect(leaked).toBe(0);
    await press('Escape');
    expect(leaked).toBe(1);
});
