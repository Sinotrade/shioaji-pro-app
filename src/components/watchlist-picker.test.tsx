// 清單選擇列的狀態：沒有清單、兩段式刪除、建立／改名的取消與焦點、改名刪除時的載入提示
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

import { Watchlist } from './watchlist';

const RENAME = '重新命名清單';
const CREATE = '建立新清單';
const DELETE = '刪除目前清單';
const ARMED = '再按一次確認刪除整個清單';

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
                const title = (el.props as any).title;
                return title === RENAME || title === CREATE ? { focus: () => focused.push(title), ownerDocument: doc } : null;
            },
        });
    });
}

const byTitle = (title: string) => r!.root.find((n) => n.type === 'button' && n.props.title === title);
const hasTitle = (title: string) => r!.root.findAll((n) => n.type === 'button' && n.props.title === title).length > 0;
const byText = (text: string) => r!.root.find((n) => n.type === 'button' && n.children.join('') === text);
const input = (placeholder: string) => r!.root.find((n) => n.type === 'input' && n.props.placeholder === placeholder);
const hasInput = (placeholder: string) => r!.root.findAll((n) => n.type === 'input' && n.props.placeholder === placeholder).length > 0;
const shown = () => JSON.stringify(r!.toJSON());
const click = (node: any) => act(() => node.props.onClick());

it('沒有任何清單時：提示建立清單（不叫人去用停用的輸入框），改名與刪除鈕停用', () => {
    render({ serverLists: [], activeListId: '' });
    expect(shown()).toContain('還沒有自選清單');
    expect(shown()).not.toContain('在下方輸入代碼加入');
    expect(byTitle(RENAME).props['aria-disabled']).toBe(true);
    expect(byTitle(DELETE).props['aria-disabled']).toBe(true);
    click(byText('建立清單'));
    expect(hasInput('新清單名稱')).toBe(true);
});

it('有清單但是空的：維持原本的提示，改名與刪除鈕可用；載入中兩顆都不能按，但焦點留在按鈕上', () => {
    const onDeleteList = vi.fn(async () => {});
    render({ onDeleteList });
    expect(shown()).toContain('清單是空的 — 在下方輸入代碼加入');
    expect(byTitle(RENAME).props['aria-disabled']).toBe(false);
    expect(byTitle(DELETE).props['aria-disabled']).toBe(false);
    // 按下確認刪除後 hook 立刻變忙：真的 disabled 會把鍵盤焦點丟到 <body>
    act(() => r!.update(element({ loading: true, onDeleteList })));
    for (const title of [RENAME, DELETE]) {
        expect(byTitle(title).props.disabled).toBeUndefined();
        expect(byTitle(title).props['aria-disabled']).toBe(true);
    }
    click(byTitle(DELETE));
    click(byTitle(DELETE));
    click(byTitle(RENAME));
    expect(onDeleteList).not.toHaveBeenCalled();
    expect(hasTitle(ARMED)).toBe(false);
    expect(hasInput('清單名稱')).toBe(false);
});

it('兩段式刪除：前一次留下的計時不會提早解除新亮起的「確認?」', () => {
    vi.useFakeTimers();
    const onDeleteList = vi.fn(async () => {});
    render({ onDeleteList });
    click(byTitle(DELETE));
    expect(hasTitle(ARMED)).toBe(true);
    // 1 秒時換清單 → 解除
    act(() => void vi.advanceTimersByTime(1000));
    act(() => r!.update(element({ onDeleteList, activeListId: 'b' })));
    expect(hasTitle(DELETE)).toBe(true);
    // 2 秒時在新清單上再亮起；第一次的計時原本會在 2.5 秒時把它解除
    act(() => void vi.advanceTimersByTime(1000));
    click(byTitle(DELETE));
    act(() => void vi.advanceTimersByTime(600));
    expect(hasTitle(ARMED)).toBe(true);
    click(byTitle(ARMED));
    expect(onDeleteList).toHaveBeenCalledTimes(1);
});

it('兩段式刪除：沒按第二下，2.5 秒後自動解除', () => {
    vi.useFakeTimers();
    render();
    click(byTitle(DELETE));
    act(() => void vi.advanceTimersByTime(2400));
    expect(hasTitle(ARMED)).toBe(true);
    act(() => void vi.advanceTimersByTime(100));
    expect(hasTitle(DELETE)).toBe(true);
});

it('建立清單：按取消離開、放開對外部重新讀取的暫停、清掉草稿、焦點回建立鈕', () => {
    const onHoldReload = vi.fn();
    render({ onHoldReload });
    click(byTitle(CREATE));
    act(() => input('新清單名稱').props.onChange({ target: { value: '草稿' } }));
    expect(onHoldReload.mock.calls).toEqual([[true]]);
    click(byTitle('取消'));
    expect(hasInput('新清單名稱')).toBe(false);
    expect(onHoldReload.mock.calls).toEqual([[true], [false]]);
    expect(focused).toEqual([CREATE]);
    click(byTitle(CREATE));
    expect(input('新清單名稱').props.value).toBe('');
});

it('建立清單成功：焦點回建立鈕；等待期間使用者已移到別的欄位就不搶', async () => {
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
    expect(focused).toEqual([CREATE]);

    await submit();
    doc.activeElement = {};
    await act(async () => finish());
    expect(hasInput('新清單名稱')).toBe(false);
    expect(focused).toEqual([CREATE]);
});

it('建立清單：Esc 也清掉草稿並把焦點還給建立鈕', () => {
    render();
    click(byTitle(CREATE));
    act(() => input('新清單名稱').props.onChange({ target: { value: '草稿' } }));
    act(() => input('新清單名稱').props.onKeyDown({ key: 'Escape' }));
    expect(focused).toEqual([CREATE]);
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

it('改名：Enter 成功或 Esc 取消後焦點回改名鈕', async () => {
    render();
    click(byTitle(RENAME));
    act(() => input('清單名稱').props.onKeyDown({ key: 'Escape' }));
    expect(focused).toEqual([RENAME]);
    click(byTitle(RENAME));
    act(() => input('清單名稱').props.onChange({ target: { value: 'C' } }));
    await act(async () => input('清單名稱').props.onKeyDown({ key: 'Enter' }));
    expect(hasInput('清單名稱')).toBe(false);
    expect(focused).toEqual([RENAME, RENAME]);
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
