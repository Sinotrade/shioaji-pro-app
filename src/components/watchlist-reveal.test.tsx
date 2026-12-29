// @vitest-environment happy-dom
// 加入自選後看得到新商品：清單只捲自己的位置、標示跟著那一檔走，焦點留在搜尋框、選取的商品不變。
import { act, useState } from 'react';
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
import { WatchlistWriteError } from '../lib/watchlist-confirm';
import { Watchlist } from './watchlist';
import * as styles from './watchlist.css';

const contract = (code: string, over: object = {}) => ({
    exchange: 'TSE', code, security_type: 'STK', target_code: null, name: `商品${code}`, currency: 'TWD',
    limit_up: 110, limit_down: 90, reference: 100, day_trade: 'Yes', update_date: '', category: '',
    margin_trading_balance: 0, short_selling_balance: 0, ...over,
}) as any;
const item = (code: string, over: object = {}) => ({ contract: contract(code, over) }) as any;
const many = () => Array.from({ length: 31 }, (_, i) => item(String(1001 + i)));
// 漲跌幅 pct%：參考價 100
const snap = (pct: number) => ({ close: 100 + pct, change_price: pct, change_rate: pct, total_volume: 1 });

// happy-dom 不排版：清單看得到的範圍高 VIEW、上緣在 TOP，固定表頭高 HEAD，每一列高 ROW，列的位置跟著清單的 scrollTop 走
const TOP = 100, VIEW = 200, HEAD = 24, ROW = 40;
const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 300, width: 300, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
const listBox = () => document.querySelector<HTMLElement>(`.${styles.list}`)!;
const lines = () => [...listBox().querySelectorAll<HTMLElement>('[data-key]')];
const codes = () => lines().map(node => node.dataset.code);
const row = (code: string) => listBox().querySelector<HTMLElement>(`[data-code="${code}"]`)!;
// 有標示的列
const marked = () => lines().filter(node => [...node.querySelectorAll('*')].some(part => part.className === styles.addedOverlay)).map(node => node.dataset.code);
// 整列在看得到的範圍裡，沒有被固定表頭（高 head）蓋住
const shown = (code: string, head: number) => {
    const at = row(code).getBoundingClientRect();
    return at.top >= TOP + head && at.bottom <= TOP + VIEW;
};
// 被 scrollIntoView 捲過的清單列：它會連外層一起捲，清單列一律不能用
let intoView: ReturnType<typeof vi.spyOn>;
const pageScrolled = () => (intoView.mock.contexts as Element[]).filter(node => listBox().contains(node));
// 只給螢幕閱讀器的那一則提示（一直掛著的 role="status"，沒有提示時是空的）
const status = () => [...document.querySelectorAll<HTMLElement>('[role="status"]')].find(node => node.className === styles.srOnly)!;
const said = () => [...document.querySelectorAll('[role="status"]')].map(node => node.textContent).filter(Boolean);
// 瀏覽器在捲動位置改變後會補發一次 scroll，程式改的、使用者捲的（滾輪、觸控、拖捲軸、鍵盤）都一樣；happy-dom 不會發，beforeEach 補上
const setScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!.set!;
// 使用者自己捲清單
const userScroll = (top: number) => act(async () => { listBox().scrollTop = top; });
// 清單收到幾次 scroll
let scrolls: number;
const snapshotOf = (code: string, pct: number) => act(async () => api.items(prev => prev.map(entry => entry.contract.code === code ? { ...entry, snapshot: snap(pct) } : entry)));

let root: Root;
let host: HTMLElement;
let api: { items: (update: (prev: any[]) => any[]) => void; list: (id: string, items: any[]) => void };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
    localStorage.clear();
    search.suggestions = [];
    scrolls = 0;
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, value: number) {
        setScrollTop.call(this, value);
        queueMicrotask(() => {
            if (this === listBox()) scrolls += 1;
            this.dispatchEvent(new Event('scroll'));
        });
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const list = listBox();
        if (!list?.contains(this)) return box(0, 0);
        if (this === list) return box(TOP, VIEW);
        const index = lines().indexOf(this as HTMLElement);
        // 不是列的（固定表頭）貼在看得到的範圍最上面
        return index < 0 ? box(TOP, HEAD) : box(TOP + HEAD + index * ROW - list.scrollTop, ROW);
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this === listBox() ? VIEW : 0;
    });
    intoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    host = document.createElement('div');
    document.body.appendChild(host);
});
afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});

type Options = { start: any[]; fail?: () => Error; silent?: boolean; selectedCode?: string | null; hold?: Promise<void> };
function Harness({ start, fail, silent, selectedCode = null, hold, onSelect }: Options & { onSelect: () => void }) {
    const [state, setState] = useState({ id: 'w', items: start });
    api = {
        items: update => setState(prev => ({ ...prev, items: update(prev.items) })),
        list: (id, items) => setState({ id, items }),
    };
    // 同 use-watchlist 的 addSymbol：已在清單就只回合約，否則加在最後再回合約；快照之後才到。
    // hold：寫入還在等伺服器。等到的時候畫面上還是送出時的那份清單，才把新的一列加上去
    const onAdd = async (code: string, type?: string | null, resolved?: any) => {
        const error = fail?.();
        if (error) throw error;
        const { id } = state;
        await hold;
        const found = resolved ?? contract(code, type ? { security_type: type } : {});
        setState(prev => prev.id !== id || prev.items.some(i => i.contract.code === found.code && i.contract.security_type === found.security_type)
            ? prev : { ...prev, items: [...prev.items, { contract: found }] });
        return silent ? undefined : found;
    };
    return <Watchlist items={state.items} selectedCode={selectedCode} onSelect={onSelect} onAdd={onAdd} onRemove={() => {}} onReorder={() => {}}
        serverLists={[{ id: 'w', name: 'W', contracts: [] }, { id: 'x', name: 'X', contracts: [] }]} activeListId={state.id} onSelectList={() => {}}
        onCreateList={async () => {}} onRenameList={async () => true} onDeleteList={async () => {}}
        loading={false} structureBusy={false} loadError={false} onRetryLoad={() => {}} />;
}
async function mount(options: Options) {
    const onSelect = vi.fn();
    root = createRoot(host);
    await act(async () => root.render(<Harness {...options} onSelect={onSelect} />));
    return { onSelect };
}
const settle = (ms = 40) => act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(ms);
    else await new Promise(r => setTimeout(r, ms));
});
const button = (label: string) => [...document.querySelectorAll<HTMLElement>('button')].find(n => n.getAttribute('aria-label') === label)!;
const input = () => document.querySelector<HTMLInputElement>('[aria-label="搜尋商品"]')!;
async function open() {
    await act(async () => { button('加入商品（/）').focus(); button('加入商品（/）').click(); });
    await settle();
}
async function type(text: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
        input().dispatchEvent(new Event('input', { bubbles: true }));
    });
}
// 在搜尋框打字後按 Enter，像使用者連續加入時一樣不離開搜尋框
async function add(text: string) {
    await type(text);
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await settle();
}

it('30 檔以上的清單：加入後新的一列整列看得到並有標示，只動清單自己的捲動位置', async () => {
    await mount({ start: many() });
    await open();
    await add('2454');
    expect(codes().at(-1)).toBe('2454');
    expect(marked()).toEqual(['2454']);
    expect(shown('2454', HEAD)).toBe(true);
    // 第 32 列的底邊剛好貼齊看得到的範圍：直接到位，不多捲
    expect(listBox().scrollTop).toBe(HEAD + 32 * ROW - VIEW);
    expect(pageScrolled()).toEqual([]);
});

it('從搜尋結果加入也一樣標示', async () => {
    await mount({ start: many() });
    await open();
    search.suggestions = [{ code: '2454', security_type: 'STK', exchange: 'TSE', detail: '', region: 'TW', name: '聯發科' }];
    await add('聯發');
    expect(marked()).toEqual(['2454']);
    expect(shown('2454', HEAD)).toBe(true);
    expect(pageScrolled()).toEqual([]);
});

it('標示停留 1 到 2 秒後自己消失，清單留在原位', async () => {
    await mount({ start: many() });
    await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await add('2454');
    expect(marked()).toEqual(['2454']);
    await settle(950);
    expect(marked()).toEqual(['2454']);
    await settle(1000);
    expect(marked()).toEqual([]);
    expect(shown('2454', HEAD)).toBe(true);
});

it('焦點留在搜尋框，連續加 3 檔每一檔都看得到；選取的商品不變', async () => {
    const { onSelect } = await mount({ start: many(), selectedCode: '1001' });
    await open();
    for (const code of ['2454', '2603', '3008']) {
        await add(code);
        expect(document.activeElement).toBe(input());
        expect(input().value).toBe('');
        expect(marked()).toEqual([code]);
        expect(shown(code, HEAD)).toBe(true);
        // 每一檔各唸一次，換成這一檔的代碼與名稱
        expect(said()).toEqual([`已加入自選 ${code} 商品${code}`]);
    }
    expect(codes().slice(-3)).toEqual(['2454', '2603', '3008']);
    expect(onSelect).not.toHaveBeenCalled();
    expect(lines().filter(node => node.getAttribute('aria-current')).map(node => node.dataset.code)).toEqual(['1001']);
    expect(pageScrolled()).toEqual([]);
});

it('依漲跌幅排序：新商品先排最後，快照到了換位置，標示與捲動位置都跟著同一檔', async () => {
    localStorage.setItem('sj-pro-watchlist-sort', 'pctDesc');
    await mount({ start: many().map((entry, i) => ({ ...entry, snapshot: snap(i / 10) })) });
    await open();
    await add('2454');
    expect(codes().at(-1)).toBe('2454');
    expect(marked()).toEqual(['2454']);
    expect(shown('2454', HEAD)).toBe(true);
    await act(async () => api.items(prev => prev.map(entry => entry.contract.code === '2454' ? { ...entry, snapshot: snap(9) } : entry)));
    expect(codes()[0]).toBe('2454');
    expect(marked()).toEqual(['2454']);
    // 往回捲到最上面：固定表頭沒有蓋住它
    expect(shown('2454', HEAD)).toBe(true);
    expect(listBox().scrollTop).toBe(0);
    expect(pageScrolled()).toEqual([]);
});

// 以下 5 項：使用者一旦自己捲過清單，同一次標示就不再自動捲；沒有捲過才跟著同一檔換位置
const sorted = async () => {
    localStorage.setItem('sj-pro-watchlist-sort', 'pctDesc');
    await mount({ start: many().map((entry, i) => ({ ...entry, snapshot: snap(i / 10) })) });
    await open();
};

it('依漲跌幅排序：標示期間自己把清單捲到中段，之後快照讓它換到第 1 名，捲動位置不變，標示留到時間到', async () => {
    await sorted();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await add('2454');
    expect(codes().at(-1)).toBe('2454');
    expect(shown('2454', HEAD)).toBe(true);
    await userScroll(600);
    await snapshotOf('2454', 9);
    expect(codes()[0]).toBe('2454');
    expect(listBox().scrollTop).toBe(600);
    expect(marked()).toEqual(['2454']);
    await settle(900);
    expect(marked()).toEqual(['2454']);
    await settle(1000);
    expect(marked()).toEqual([]);
    expect(listBox().scrollTop).toBe(600);
});

it('自己捲走又捲回原來的位置也算捲過：之後換位置不再自動捲', async () => {
    await sorted();
    await add('2454');
    const placed = listBox().scrollTop;
    await userScroll(600);
    await userScroll(placed);
    await snapshotOf('2454', 9);
    expect(codes()[0]).toBe('2454');
    expect(marked()).toEqual(['2454']);
    expect(listBox().scrollTop).toBe(placed);
});

it('剛捲完、scroll 事件還沒送到就換位置：同樣不拉回去', async () => {
    await sorted();
    await add('2454');
    // 瀏覽器晚一個畫格才送 scroll，快照可能先到：只改位置、不送事件
    setScrollTop.call(listBox(), 600);
    await snapshotOf('2454', 9);
    expect(codes()[0]).toBe('2454');
    expect(marked()).toEqual(['2454']);
    expect(listBox().scrollTop).toBe(600);
});

it('表格：標示期間自己往右捲，之後換位置也不再自動捲', async () => {
    localStorage.setItem('sj-pro-watchlist-view', 'table');
    await sorted();
    await add('2454');
    const placed = listBox().scrollTop;
    await act(async () => {
        listBox().scrollLeft = 120;
        listBox().dispatchEvent(new Event('scroll'));
    });
    await snapshotOf('2454', 9);
    expect(codes()[0]).toBe('2454');
    expect(marked()).toEqual(['2454']);
    expect(listBox().scrollTop).toBe(placed);
});

it('程式自己定位造成的 scroll 不算使用者捲動：這一列再換位置，清單照樣跟著', async () => {
    await mount({ start: many() });
    await open();
    await add('2454');
    const bottom = listBox().scrollTop;
    expect(bottom).toBe(HEAD + 32 * ROW - VIEW);
    // 定位那一次，清單收到瀏覽器補發的 scroll
    expect(scrolls).toBe(1);
    // 別處把這一檔移到最上面、再移回最後（例：另一個面板調整順序）
    await act(async () => api.items(prev => [prev.at(-1), ...prev.slice(0, -1)]));
    expect(codes()[0]).toBe('2454');
    expect(listBox().scrollTop).toBe(0);
    expect(scrolls).toBe(2);
    await act(async () => api.items(prev => [...prev.slice(1), prev[0]]));
    expect(codes().at(-1)).toBe('2454');
    expect(listBox().scrollTop).toBe(bottom);
    expect(scrolls).toBe(3);
    expect(marked()).toEqual(['2454']);
    expect(pageScrolled()).toEqual([]);
});

it('依類別分區：標示的是剛加入的那一檔，捲到它所在的分區', async () => {
    localStorage.setItem('sj-pro-watchlist-group', 'type');
    const us = Array.from({ length: 12 }, (_, i) => item(`U${String.fromCharCode(65 + i)}`, { region: 'US', exchange: 'NASDAQ' }));
    await mount({ start: [...many(), ...us] });
    await open();
    await add('2454');
    // 台股那一區的最後一檔，後面還有 12 檔美股
    expect(codes().indexOf('2454')).toBe(31);
    expect(codes()).toHaveLength(44);
    expect(marked()).toEqual(['2454']);
    expect(shown('2454', HEAD)).toBe(true);
    expect(listBox().scrollTop).toBe(HEAD + 32 * ROW - VIEW);
});

it.each(['list', 'table'])('%s：要加的商品已在清單上方時往回捲，不被固定表頭蓋住', async (mode) => {
    localStorage.setItem('sj-pro-watchlist-view', mode);
    await mount({ start: many() });
    await open();
    listBox().scrollTop = 1000;
    await add('1002');
    expect(codes()).toHaveLength(31);
    expect(marked()).toEqual(['1002']);
    // 沒有新增：提示用搜尋結果裡既有的說法
    expect(said()).toEqual(['已在清單 1002 商品1002']);
    expect(row('1002').getBoundingClientRect().top).toBe(TOP + HEAD);
    expect(listBox().scrollTop).toBe(ROW);
});

it('方格：沒有固定表頭，新的卡片整張看得到並有標示', async () => {
    localStorage.setItem('sj-pro-watchlist-view', 'grid');
    await mount({ start: many() });
    await open();
    await add('2454');
    expect(marked()).toEqual(['2454']);
    expect(shown('2454', 0)).toBe(true);
    expect(pageScrolled()).toEqual([]);
});

it('標示期間使用者自己捲走、別的列更新時，不把清單拉回去', async () => {
    await mount({ start: many() });
    await open();
    await add('2454');
    expect(shown('2454', HEAD)).toBe(true);
    await userScroll(0);
    await snapshotOf('1005', 1);
    expect(marked()).toEqual(['2454']);
    expect(listBox().scrollTop).toBe(0);
});

it('加入後馬上換到另一份也有這檔的清單：不標示、不捲動', async () => {
    await mount({ start: many() });
    await open();
    await add('2454');
    expect(marked()).toEqual(['2454']);
    const at = listBox().scrollTop;
    await act(async () => api.list('x', [item('2454'), ...many()]));
    expect(codes()[0]).toBe('2454');
    expect(marked()).toEqual([]);
    expect(said()).toEqual([]);
    expect(listBox().scrollTop).toBe(at);
});

it('加入後換到別的清單再切回來（寫入已完成）：標示作廢，切回來不再標示、不再定位', async () => {
    await mount({ start: many() });
    await open();
    // 標示的時間還沒到
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await add('2454');
    expect(marked()).toEqual(['2454']);
    await act(async () => api.list('x', many()));
    expect(marked()).toEqual([]);
    // 另一份清單停在最上面：切回來要是又定位，捲動位置會離開 0
    setScrollTop.call(listBox(), 0);
    await act(async () => api.list('w', [...many(), item('2454')]));
    expect(codes().at(-1)).toBe('2454');
    expect(marked()).toEqual([]);
    expect(said()).toEqual([]);
    expect(listBox().scrollTop).toBe(0);
});

it('加入還在等伺服器時換到別的清單再切回來：之後才回來的結果不標示、不捲動', async () => {
    let done!: () => void;
    await mount({ start: many(), hold: new Promise<void>(resolve => { done = resolve; }) });
    await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await add('2454');
    expect(codes()).toHaveLength(31);
    await act(async () => api.list('x', many()));
    await act(async () => api.list('w', many()));
    await act(async () => done());
    await settle();
    // 伺服器加進去了：列照樣出現在最後
    expect(codes().at(-1)).toBe('2454');
    expect(marked()).toEqual([]);
    expect(said()).toEqual([]);
    expect(listBox().scrollTop).toBe(0);
});

it('另有一則只給螢幕閱讀器的提示：加入時出現一次，標示消失時清掉，畫面上不多字', async () => {
    await mount({ start: many() });
    // 容器一直都在、平常是空的：內容變了螢幕閱讀器才會唸
    expect(status().textContent).toBe('');
    await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await add('2454');
    expect(said()).toEqual(['已加入自選 2454 商品2454']);
    // 整個畫面只有這一處有這段文字：列裡沒有，不會唸兩次
    expect(document.body.textContent!.split('已加入').length - 1).toBe(1);
    expect(row('2454').textContent).not.toContain('已加入');
    // 這一列換位置、清單重畫時文字節點不換，不會再唸一次
    const text = status().firstChild;
    await act(async () => api.items(prev => [prev.at(-1), ...prev.slice(0, -1)]));
    expect(codes()[0]).toBe('2454');
    expect(status().firstChild).toBe(text);
    expect(said()).toEqual(['已加入自選 2454 商品2454']);
    await settle(1700);
    expect(marked()).toEqual([]);
    expect(status().textContent).toBe('');
});

it.each([
    ['失敗', () => new Error('offline'), '加入自選失敗，可重新搜尋'],
    ['結果未確認', () => new WatchlistWriteError('unconfirmed', '伺服器沒有加入這檔商品'), '加入自選結果未確認，正在重新讀取清單，請核對後再加'],
])('加入%s：不標示、不捲動，錯誤文字照舊', async (_name, fail, text) => {
    await mount({ start: many(), fail });
    await open();
    await add('2454');
    expect(document.body.textContent).toContain(text);
    expect(input().value).toBe('2454');
    expect(marked()).toEqual([]);
    expect(said()).toEqual([]);
    expect(listBox().scrollTop).toBe(0);
    // 結果未確認時清單會重新讀取：之後才出現的那一列也不標示、不捲過去
    await act(async () => api.items(prev => [...prev, item('2454')]));
    expect(codes().at(-1)).toBe('2454');
    expect(marked()).toEqual([]);
    expect(said()).toEqual([]);
    expect(listBox().scrollTop).toBe(0);
});

it('上層沒有回傳加入的合約時不標示、不捲動', async () => {
    await mount({ start: many(), silent: true });
    await open();
    await add('2454');
    expect(codes().at(-1)).toBe('2454');
    expect(marked()).toEqual([]);
    expect(said()).toEqual([]);
    expect(listBox().scrollTop).toBe(0);
});
