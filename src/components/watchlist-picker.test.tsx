// 清單選擇列的狀態：沒有清單、兩段式刪除、建立／改名的取消與焦點、改名刪除時的載入提示
import { HOLDINGS_ID } from '../lib/watchlist-holdings';
import { setPrivacyMode } from '../lib/privacy';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
});
vi.mock('../hooks/use-stream', () => ({ useQuote: () => undefined }));
vi.mock('../lib/stream', () => ({ getQuote: () => undefined }));
vi.mock('./sparkline', () => ({ Sparkline: () => null }));
vi.mock('../lib/limit-style-prefs', () => ({ useLimitStyle: () => 'block' }));
vi.mock('../hooks/use-product-search', () => ({
    useProductSearch: () => ({
        suggestions: [], staleSuggestions: [], searching: false, searchError: false, activeIdentity: null, setActiveIdentity: () => undefined,
        renderedVersion: 0, currentVersion: () => 0, isCurrent: () => true, isComposing: () => false, isStale: () => false,
        cancel: () => undefined, clear: () => undefined, change: () => undefined, retry: () => undefined,
        startComposition: () => undefined, endComposition: () => undefined,
    }),
}));

vi.mock('../lib/risk', () => ({ getRiskSettings: () => ({}) }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../ui', () => import('../ui/test-double'));
import { Watchlist } from './watchlist';

const RENAME = '重新命名清單';
const CREATE = '新增清單';
const DELETE = '刪除目前清單';
const ARMED = '確認刪除清單';
const PICKER = '切換清單，A';

const LISTS = [{ id: 'a', name: 'A', contracts: [] }, { id: 'b', name: 'B', contracts: [] }] as any[];
const ITEM = {
    contract: {
        exchange: 'TSE', code: '2330', security_type: 'STK', target_code: null, name: '台積電', currency: 'TWD',
        limit_up: 110, limit_down: 90, reference: 100, day_trade: 'Yes', update_date: '', category: '',
        margin_trading_balance: 0, short_selling_balance: 0,
    },
} as any;

let r: ReactTestRenderer | null = null;
// react-test-renderer 沒有 DOM：改名鈕、建立鈕的 focus 由假節點記下
const focused: string[] = [];
// 假的 document：焦點預設掉在 <body>（原本有焦點的輸入框或按鈕已卸載）
const doc: { body: object; activeElement: object } = { body: {}, activeElement: {} };
doc.activeElement = doc.body;
afterEach(() => {
    act(() => r?.unmount());
    r = null;
    focused.length = 0;
    store.clear();
    doc.activeElement = doc.body;
    vi.useRealTimers();
});

function element(props: Record<string, unknown>) {
    return createElement(Watchlist, {
        items: [],
        selectedCode: null,
        onSelect: () => {},
        onAdd: async () => {},
        onRemove: () => {},
        onReorder: () => {},
        serverLists: LISTS,
        activeListId: 'a',
        onSelectList: () => {},
        onCreateList: async () => {},
        onRenameList: async () => true,
        onDeleteList: async () => {},
        loading: false,
        structureBusy: false,
        loadError: false,
        onRetryLoad: () => {},
        ...props,
    });
}

function render(props: Record<string, unknown> = {}) {
    act(() => {
        r = create(element(props), {
            createNodeMock: (el) => {
                const title = (el.props as any)['aria-label'];
                return title === PICKER ? { focus: () => focused.push(title), ownerDocument: doc } : null;
            },
        });
    });
}

const byTitle = (title: string) => r!.root.find((n) => n.type === 'button' && (n.children.join('') === title || n.props['aria-label'] === title));
const hasTitle = (title: string) => r!.root.findAll((n) => n.type === 'button' && (n.children.join('') === title || n.props['aria-label'] === title)).length > 0;
const byText = (text: string) => r!.root.find((n) => n.type === 'button' && n.children.join('') === text);
const input = (placeholder: string) => r!.root.find((n) => n.type === 'input' && n.props.placeholder === placeholder);
const hasInput = (placeholder: string) => r!.root.findAll((n) => n.type === 'input' && n.props.placeholder === placeholder).length > 0;
const shown = () => JSON.stringify(r!.toJSON());
const click = (node: any) => act(() => node.props.onClick());

it('沒有任何清單時：提示建立清單（不叫人去用停用的輸入框），改名與刪除鈕停用', () => {
    render({ serverLists: [], activeListId: '' });
    expect(shown()).toContain('還沒有自選清單');
    expect(shown()).not.toContain('在下方輸入代碼加入');
    expect(byTitle(RENAME).props.disabled).toBe(true);
    expect(byTitle(DELETE).props.disabled).toBe(true);
    click(byText('建立清單'));
    expect(hasInput('新清單名稱')).toBe(true);
});

it('有清單但是空的：提示搜尋，改名與刪除可用，載入中兩項都不能按', () => {
    const onDeleteList = vi.fn(async () => {});
    render({ onDeleteList });
    expect(shown()).toContain('清單是空的，按「加入商品」搜尋');
    expect(byTitle(RENAME).props.disabled).toBe(false);
    expect(byTitle(DELETE).props.disabled).toBe(false);
    act(() => r!.update(element({ loading: true, onDeleteList })));
    for (const title of [RENAME, DELETE]) {
        expect(byTitle(title).props.disabled).toBe(true);
    }
    click(byTitle(DELETE));
    click(byTitle(DELETE));
    click(byTitle(RENAME));
    expect(onDeleteList).not.toHaveBeenCalled();
    expect(hasTitle(ARMED)).toBe(false);
    expect(hasInput('清單名稱')).toBe(false);
});

it('清單刪除對話框可取消，換清單時失效，確認才刪除', () => {
    const onDeleteList = vi.fn(async () => {});
    render({ onDeleteList });
    click(byTitle(DELETE));
    expect(hasTitle(ARMED)).toBe(true);
    click(byText('取消'));
    expect(hasTitle(ARMED)).toBe(false);
    click(byTitle(DELETE));
    act(() => r!.update(element({ onDeleteList, activeListId: 'b' })));
    expect(hasTitle(ARMED)).toBe(false);
    expect(onDeleteList).not.toHaveBeenCalled();
    click(byTitle(DELETE));
    click(byTitle(ARMED));
    expect(onDeleteList).toHaveBeenCalledTimes(1);
});

it('建立清單：按取消離開、放開對外部重新讀取的暫停、清掉草稿、焦點回清單選單', () => {
    const onHoldReload = vi.fn();
    render({ onHoldReload });
    click(byTitle(CREATE));
    act(() => input('新清單名稱').props.onChange({ target: { value: '草稿' } }));
    expect(onHoldReload.mock.calls).toEqual([[true]]);
    click(byTitle('取消'));
    expect(hasInput('新清單名稱')).toBe(false);
    expect(onHoldReload.mock.calls).toEqual([[true], [false]]);
    expect(focused).toEqual([PICKER]);
    click(byTitle(CREATE));
    expect(input('新清單名稱').props.value).toBe('');
});

it('建立清單成功：焦點回清單選單；等待期間使用者已移到別的欄位就不搶', async () => {
    let finish!: () => void;
    const onCreateList = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    render({ onCreateList });
    const submit = async () => {
        click(byTitle(CREATE));
        act(() => input('新清單名稱').props.onChange({ target: { value: '新清單' } }));
        act(() => input('新清單名稱').props.onKeyDown({ key: 'Enter' }));
    };
    await submit();
    await act(async () => finish());
    expect(hasInput('新清單名稱')).toBe(false);
    expect(focused).toEqual([PICKER]);

    await submit();
    doc.activeElement = {};
    await act(async () => finish());
    expect(hasInput('新清單名稱')).toBe(false);
    expect(focused).toEqual([PICKER]);
});

it('建立清單：Esc 也清掉草稿並把焦點還給清單選單', () => {
    render();
    click(byTitle(CREATE));
    act(() => input('新清單名稱').props.onChange({ target: { value: '草稿' } }));
    act(() => input('新清單名稱').props.onKeyDown({ key: 'Escape' }));
    expect(focused).toEqual([PICKER]);
    click(byTitle(CREATE));
    expect(input('新清單名稱').props.value).toBe('');
});

it('改名被拒絕後失焦：同一個名稱不再送一次，直接離開編輯', async () => {
    const onRenameList = vi.fn(async () => false);
    render({ onRenameList });
    click(byTitle(RENAME));
    act(() => input('清單名稱').props.onChange({ target: { value: 'B' } }));
    await act(async () => input('清單名稱').props.onKeyDown({ key: 'Enter' }));
    expect(onRenameList).toHaveBeenCalledTimes(1);
    expect(hasInput('清單名稱')).toBe(true);
    await act(async () => input('清單名稱').props.onBlur());
    expect(onRenameList).toHaveBeenCalledTimes(1);
    expect(hasInput('清單名稱')).toBe(false);
    // 焦點是使用者自己移走的：不搶回改名鈕
    expect(focused).toEqual([]);
    // 再開一次改名：上次被拒的名稱不再擋（例如那份清單已刪掉）
    click(byTitle(RENAME));
    act(() => input('清單名稱').props.onChange({ target: { value: 'B' } }));
    await act(async () => input('清單名稱').props.onBlur());
    expect(onRenameList).toHaveBeenCalledTimes(2);
});

it('改名被拒絕後改成別的名稱再失焦：照舊送出', async () => {
    const onRenameList = vi.fn(async (name: string) => name !== 'B');
    render({ onRenameList });
    click(byTitle(RENAME));
    act(() => input('清單名稱').props.onChange({ target: { value: 'B' } }));
    await act(async () => input('清單名稱').props.onKeyDown({ key: 'Enter' }));
    act(() => input('清單名稱').props.onChange({ target: { value: 'C' } }));
    await act(async () => input('清單名稱').props.onBlur());
    expect(onRenameList.mock.calls).toEqual([['B'], ['C']]);
    expect(hasInput('清單名稱')).toBe(false);
});

it('改名：Enter 成功或 Esc 取消後焦點回清單選單', async () => {
    render();
    click(byTitle(RENAME));
    act(() => input('清單名稱').props.onKeyDown({ key: 'Escape' }));
    expect(focused).toEqual([PICKER]);
    click(byTitle(RENAME));
    act(() => input('清單名稱').props.onChange({ target: { value: 'C' } }));
    await act(async () => input('清單名稱').props.onKeyDown({ key: 'Enter' }));
    expect(hasInput('清單名稱')).toBe(false);
    expect(focused).toEqual([PICKER, PICKER]);
});

it('改名、刪除進行中（structureBusy）不顯示載入提示；重新讀取時照常顯示', () => {
    render({ items: [ITEM], loading: true, structureBusy: true });
    expect(shown()).not.toContain('載入其餘商品…');
    act(() => r!.update(element({ items: [ITEM], loading: true, structureBusy: true, reloading: true })));
    expect(shown()).toContain('載入其餘商品…');
    // 空清單：改名刪除時留著空清單提示，重新讀取時才是「載入清單…」
    act(() => r!.update(element({ loading: true, structureBusy: true })));
    expect(shown()).toContain('清單是空的');
    expect(shown()).not.toContain('載入清單…');
    act(() => r!.update(element({ loading: true, structureBusy: true, reloading: true })));
    expect(shown()).toContain('載入清單…');
    // 一般載入不受影響
    act(() => r!.update(element({ loading: true })));
    expect(shown()).toContain('載入清單…');
});

it('改名、刪除進行中錯誤提示留在原位，但重試鈕停用', () => {
    render({ loading: true, structureBusy: true, loadError: true });
    expect(shown()).toContain('自選清單讀取或同步失敗。');
    expect(byText('重試').props.disabled).toBe(true);
    act(() => r!.update(element({ loadError: true })));
    expect(byText('重試').props.disabled).toBe(false);
});

it('Delete 只啟動確認，逾時取消，再次明確確認才移除', () => {
    vi.useFakeTimers();
    try {
        const remove = vi.fn();
        render({ items: [ITEM], onRemove: remove });
        const row = r!.root.findByProps({ 'data-code': '2330' });
        const press = (repeat = false) => act(() => row.props.onKeyDown({ key: 'Delete', repeat, preventDefault: vi.fn() }));
        press(true);
        expect(hasTitle('確認移除 1 檔')).toBe(false);
        press();
        expect(hasTitle('確認移除 1 檔')).toBe(true);
        act(() => { vi.advanceTimersByTime(5000); });
        expect(hasTitle('確認移除 1 檔')).toBe(false);
        expect(remove).not.toHaveBeenCalled();
        press();
        click(byTitle('確認移除 1 檔'));
        expect(remove).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: '2330' }));
    } finally {
        vi.useRealTimers();
    }
});

it('Esc 只在自選清單裡處理：先取消移除確認、再離開編輯模式；已被別的元件用掉的 Esc 不處理', () => {
    render({ items: [ITEM, { contract: { ...ITEM.contract, code: '2317' } }] });
    const frame = () => r!.root.find(n => n.type === 'div' && typeof n.props.onKeyDown === 'function' && n.props.className?.includes('frame'));
    const esc = (defaultPrevented = false) => {
        const event = { key: 'Escape', defaultPrevented, nativeEvent: {}, target: null, preventDefault: vi.fn() };
        act(() => frame().props.onKeyDown(event));
        return event.preventDefault;
    };
    click(byText('編輯清單'));
    act(() => r!.root.findAllByType('input')[0]!.props.onChange());
    click(r!.root.find(n => n.type === 'button' && n.props['aria-label'] === '移除'));
    expect(hasTitle('確認移除 1 檔')).toBe(true);
    expect(esc(true)).not.toHaveBeenCalled();
    expect(hasTitle('確認移除 1 檔')).toBe(true);
    expect(esc()).toHaveBeenCalledOnce();
    expect(hasTitle('確認移除 1 檔')).toBe(false);
    expect(shown()).toContain('已選');
    expect(esc()).toHaveBeenCalledOnce();
    expect(shown()).not.toContain('已選');
    // 沒有可關的東西：不吃掉這一下 Esc（照常算進雙擊 Esc 全部刪單）
    expect(esc()).not.toHaveBeenCalled();
});

it('Backspace 和 Delete 一樣只啟動移除確認（Mac 鍵盤的刪除鍵）', () => {
    const remove = vi.fn();
    render({ items: [ITEM], onRemove: remove });
    const row = r!.root.findByProps({ 'data-code': '2330' });
    act(() => row.props.onKeyDown({ key: 'Backspace', preventDefault: vi.fn(), target: undefined, currentTarget: undefined }));
    expect(hasTitle('確認移除 1 檔')).toBe(true);
    expect(remove).not.toHaveBeenCalled();
});

it('編輯清單勾選兩檔，整批置頂與確認移除都依原順序', () => {
    const top = vi.fn(), remove = vi.fn();
    render({ items: [ITEM, { contract: { ...ITEM.contract, code: '2317' } }], onToTop: top, onRemoveMany: remove });
    click(byText('編輯清單'));
    for (const box of r!.root.findAllByType('input').reverse()) act(() => box.props.onChange());
    const tool = (label: string) => r!.root.find(n => n.type === 'button' && n.props['aria-label'] === label);
    click(tool('移到最上'));
    expect(top).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ code: '2330' }), expect.objectContaining({ code: '2317' })]);
    click(tool('移除'));
    expect(remove).not.toHaveBeenCalled();
    click(byText('確認移除 2 檔'));
    expect(remove.mock.calls.map(([list]) => list.map((c: { code: string }) => c.code))).toEqual([['2330', '2317']]);
});

it('呈現選單提供七種模式，切換清單、全部套用和還原各自生效', () => {
    render({ items: [ITEM] });
    const mode = () => r!.root.findByProps({ 'data-code': '2330' }).props['data-mode'];
    expect(mode()).toBe('list');
    expect(hasTitle('色塊熱圖')).toBe(false);
    for (const [title, value] of [['欄位表', 'table'], ['多筆走勢格', 'chart'], ['報價方格', 'grid']] as const) {
        act(() => byText(title).props.onClick());
        expect(mode()).toBe(value);
    }
    click(byText('雙行列'));
    expect(mode()).toBe('expanded');
    act(() => r!.update(element({ activeListId: 'b', items: [ITEM] })));
    expect(mode()).toBe('list');
    click(byText('緊湊條列'));
    expect(mode()).toBe('compact');
    click(byText('大字條列'));
    click(byText('套用到所有清單'));
    act(() => r!.update(element({ activeListId: 'a', items: [ITEM] })));
    expect(mode()).toBe('big');
    click(byText('恢復預設'));
    expect(mode()).toBe('list');
});

it('右鍵的圖表與到價通知傳入該列的商品，加入其他清單保留來源', () => {
    const onChart = vi.fn(), onTransfer = vi.fn();
    render({ items: [ITEM], onChart, onTransfer });
    click(byText('開啟 K 線'));
    click(byText('新增到價通知'));
    expect(onChart.mock.calls).toEqual([['2330', false], ['2330', true]]);
    click(byText('加到其他清單…'));
    click(byText('B'));
    expect(onTransfer).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ code: '2330' })], 'b', false);
});

it('固定庫存在同名自選之前，帳號選項遮蔽，保留報價功能並封鎖鍵盤和拖曳編輯', () => {
    const account = { account_id: '1234567', broker_id: '9A95', account_type: 'H' };
    const holdings = { keys: ['2330'], selected: '', options: [{ account, value: 'local' }], phase: 'ready', select: vi.fn() };
    setPrivacyMode(true);
    try {
        render({ activeListId: HOLDINGS_ID, holdings, items: [ITEM], serverLists: [{ id: 'w', name: '庫存', contracts: [] }] });
        const choices = r!.root.findAllByProps({ role: 'menuitemradio' }).map(n => n.children.join(''));
        expect(choices.slice(0, 2)).toEqual(['庫存', '庫存（自選）（0）']);
        expect(shown()).toContain('•••••67');
        expect(shown()).not.toContain('1234567');
        for (const label of ['編輯清單', '加入商品（/）', '從清單移除', '移到最上', '移到最下', RENAME, DELETE]) {
            expect(hasTitle(label)).toBe(false);
        }
        for (const label of ['開啟 K 線', '複製代碼', '加到其他清單…']) expect(byTitle(label).props.disabled).toBeFalsy();
        const row = r!.root.findByProps({ 'data-key': '2330' });
        expect(row.props.draggable).toBe(false);
        for (const key of ['Delete', 'Backspace']) act(() => row.props.onKeyDown({ key, preventDefault: vi.fn() }));
        expect(shown()).not.toContain('確認移除');
        expect(row.props['aria-keyshortcuts']).not.toContain('Delete');
    } finally { setPrivacyMode(false); }
});

it('庫存查詢錯誤與空結果分開，更新時保留既有列', () => {
    const props = { activeListId: HOLDINGS_ID, holdings: { options: [], selected: '', keys: [], phase: 'error' }, loadError: true };
    render(props);
    expect(shown()).toContain('庫存查詢失敗');
    expect(hasTitle('重試')).toBe(true);
    expect(shown()).not.toContain('沒有持倉');
    act(() => r!.update(element({ ...props, items: [ITEM], holdings: { ...props.holdings, phase: 'partial', retained: true } })));
    expect(shown()).toContain('部分帳號');
    expect(shown()).toContain('上次');
    const row = r!.root.findByProps({ 'data-key': '2330' });
    act(() => r!.update(element({ ...props, items: [ITEM], loadError: false, loading: true, holdings: { ...props.holdings, phase: 'loading' } })));
    expect(r!.root.findByProps({ 'data-key': '2330' })).toBe(row);
    // 背景更新的提示放在列的後面：出現、消失時不把整份清單往下推
    expect(shown().indexOf('更新庫存…')).toBeGreaterThan(shown().lastIndexOf('2330'));
    act(() => r!.update(element({ ...props, items: [ITEM], holdings: { ...props.holdings, phase: 'partial', retained: true, reconcile: true } })));
    expect(shown()).toContain('部分帳號庫存待對帳');
    expect(shown()).not.toContain('查詢失敗');
    act(() => r!.update(element({ ...props, loadError: false, holdings: { ...props.holdings, phase: 'empty' } })));
    expect(shown()).toContain('沒有持倉');
    act(() => r!.update(element({ ...props, loadError: false, holdings: { ...props.holdings, phase: 'signedOut' } })));
    expect(shown()).toContain('未登入');
});

it('庫存是唯一清單時，選單仍能回到一般自選的空畫面', () => {
    render({ activeListId: HOLDINGS_ID, serverLists: [] });
    expect(hasTitle('回到自選清單')).toBe(true);
    expect(hasTitle(CREATE)).toBe(false);
});

it.each(['table', 'grid', 'chart'])('%s 庫存沒有欄名排序、拖曳或編輯入口，保留選取和商品選單', mode => {
    store.set('sj-pro-watchlist-view', mode);
    store.set('sj-pro-watchlist-sort', 'priceDesc');
    const onSelect = vi.fn(), onReorder = vi.fn();
    render({ activeListId: HOLDINGS_ID, items: [ITEM], onSelect, onReorder });
    const row = r!.root.findByProps({ 'data-code': '2330' });
    expect(row.props['data-mode']).toBe(mode);
    expect(row.props.draggable).toBe(false);
    for (const label of ['成交，高到低', '依成交排序', '編輯清單', '加入商品（/）', '從清單移除', '移到最上', '移到最下']) expect(hasTitle(label)).toBe(false);
    expect(hasTitle('開啟 K 線')).toBe(true);
    for (const key of ['Delete', 'Backspace', 'ArrowUp', 'Enter']) {
        act(() => row.props.onKeyDown({ key, target: row, currentTarget: row, altKey: key === 'ArrowUp', preventDefault: vi.fn() }));
    }
    expect(onSelect).toHaveBeenCalledWith(ITEM.contract);
    expect(onReorder).not.toHaveBeenCalled();
    expect(shown()).not.toContain('確認移除');
});

it('呈現設定即時生效，套用到全部後繼續修改，再切回單份清單', () => {
    store.set('sj-pro-watchlist-view', 'grid');
    render({ items: [ITEM] });
    const settings = r!.root.findAll(n => n.type === 'button' && n.children.join('') === '呈現設定…')[0]!;
    act(() => settings.props.onClick());
    const row = () => r!.root.findByProps({ 'data-code': '2330' });
    const volume = () => JSON.stringify(row().findAllByType('span').map(n => n.children.filter(c => typeof c === 'string'))).includes('總量');
    expect(volume()).toBe(true);
    act(() => byTitle('顯示總量').props.onClick());
    expect(volume()).toBe(false);
    act(() => byText('所有清單').props.onClick());
    act(() => byTitle('顯示總量').props.onClick());
    expect(Object.keys(JSON.parse(store.get('sj-pro-watchlist-view-by-list')!))).toEqual(['*']);
    act(() => byText('這份清單').props.onClick());
    act(() => byTitle('顯示總量').props.onClick());
    expect(volume()).toBe(false);
    act(() => r!.update(element({ activeListId: 'b', items: [ITEM] })));
    expect(volume()).toBe(true);
});

it.each(['table', 'grid', 'chart'])('%s 庫存待對帳時留著上次的列，可以重試；載入、沒有持倉、未登入照樣分開', mode => {
    store.set('sj-pro-watchlist-view', mode);
    const onRetryLoad = vi.fn();
    const holdings = { phase: 'partial', retained: true, reconcile: true, options: [], selected: '', select: vi.fn() };
    const props = { activeListId: HOLDINGS_ID, items: [ITEM], loadError: true, onRetryLoad, holdings };
    render(props);
    expect(shown()).toContain('部分帳號庫存待對帳，保留上次取得的資料');
    expect(r!.root.findByProps({ 'data-code': '2330' }).props['data-mode']).toBe(mode);
    const retry = r!.root.findAll(n => n.type === 'button' && n.children.join('') === '重試')[0]!;
    act(() => retry.props.onClick());
    expect(onRetryLoad).toHaveBeenCalledOnce();
    const states = [['error', true, '庫存待對帳'], ['empty', false, '目前沒有持倉'], ['signedOut', false, '未登入']] as const;
    for (const [phase, loadError, text] of states) {
        act(() => r!.update(element({ ...props, items: [], loadError, holdings: { ...holdings, phase, retained: false } })));
        expect(shown()).toContain(text);
        expect(r!.root.findAllByProps({ 'data-code': '2330' })).toHaveLength(0);
    }
});
