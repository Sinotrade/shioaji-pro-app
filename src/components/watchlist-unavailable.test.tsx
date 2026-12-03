// 自選清單有查不到的商品時：調整順序不鎖、那一檔顯示成可辨識的列（可刪、可排序、
// 不能點選連動），錯誤提示說出是哪幾檔、原因，並保留重試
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
const asked: string[] = [];
vi.mock('../hooks/use-stream', () => ({
    useQuote: (code: string) => { asked.push(code); return undefined; },
}));
vi.mock('../lib/stream', () => ({ getQuote: () => undefined }));
const sparkFor: string[] = [];
vi.mock('./sparkline', () => ({ Sparkline: ({ contract }: { contract: { code: string } }) => { sparkFor.push(contract.code); return null; } }));
vi.mock('../lib/limit-style-prefs', () => ({ useLimitStyle: () => 'block' }));
vi.mock('../hooks/use-product-search', () => ({
    useProductSearch: () => ({
        suggestions: [], searching: false, searchError: false, activeIdentity: null, setActiveIdentity: () => undefined,
        renderedVersion: 0, currentVersion: () => 0, isCurrent: () => true, isComposing: () => false, isStale: () => false,
        cancel: () => undefined, clear: () => undefined, change: () => undefined, retry: () => undefined,
        startComposition: () => undefined, endComposition: () => undefined,
    }),
}));

import { Check, GripVertical } from 'lucide-react';
import { Watchlist, watchIssuesText } from './watchlist';

const contract = (code: string, securityType = 'STK') => ({
    exchange: securityType === 'FUT' ? 'TAIFEX' : 'TSE', code, security_type: securityType, target_code: null,
    name: code === '2330' ? '台積電' : '', currency: 'TWD', limit_up: 0, limit_down: 0, reference: 0,
    day_trade: '', update_date: '', category: '', margin_trading_balance: 0, short_selling_balance: 0,
}) as any;
const tsmc = contract('2330');
const expired = contract('TXFL5', 'FUT');
const hon = contract('2317');

let r: ReactTestRenderer | null = null;
afterEach(() => {
    act(() => r?.unmount());
    r = null;
    asked.length = 0;
    sparkFor.length = 0;
    store.clear();
});

function render(props: Record<string, unknown> = {}) {
    const handlers = { onSelect: vi.fn(), onRemove: vi.fn(), onReorder: vi.fn(), onRetryLoad: vi.fn() };
    act(() => {
        r = create(createElement(Watchlist, {
            items: [{ contract: tsmc }, { contract: expired, unavailable: true }, { contract: hon }],
            issues: [{ key: 'TXFL5', code: 'TXFL5', reason: 'resolve' }],
            selectedCode: null,
            onAdd: async () => {},
            serverLists: [{ id: 'w', name: 'W', contracts: [] } as any],
            activeListId: 'w',
            onSelectList: () => {},
            onCreateList: async () => {},
            onRenameList: async () => true,
            onDeleteList: async () => {},
            loading: false,
            structureBusy: false,
            loadError: false,
            ...handlers,
            ...props,
        }));
    });
    return handlers;
}

const arrangeButton = () => r!.root.find((n) => n.type === 'button' &&
    n.findAll((c) => c.type === GripVertical || c.type === Check).length > 0);
const rowByKey = (key: string) => r!.root.find((n) => n.type === 'div' && n.props['data-key'] === key);
const text = (node: any): string => node.findAll(() => true)
    .flatMap((n: any) => (n.children ?? []).filter((c: unknown) => typeof c === 'string')).join('|');

it('keeps 調整順序 available while a member cannot be loaded', () => {
    render();
    expect(arrangeButton().props.disabled).toBe(false);
});

it('shows the unavailable member as a recognisable row that cannot be selected', () => {
    const { onSelect } = render();
    const row = rowByKey('TXFL5');
    expect(row.props['data-unavailable']).toBe('resolve');
    expect(text(row)).toContain('TXFL5');
    expect(text(row)).toContain('無法載入');
    expect(row.props.onClick).toBeUndefined();
    expect(onSelect).not.toHaveBeenCalled();
    // 不為查不到的商品訂閱行情
    expect(asked).not.toContain('TXFL5');
});

it('removes the unavailable member through the normal remove path', () => {
    const { onRemove } = render();
    const remove = rowByKey('TXFL5').find((n) => n.type === 'button' && n.props.title === '從清單移除');
    expect(remove.props.disabled).toBe(false);
    act(() => { remove.props.onClick({ stopPropagation: () => undefined }); });
    expect(onRemove).toHaveBeenCalledWith('TXFL5');
});

it('moves the unavailable member while arranging', () => {
    const { onReorder } = render();
    act(() => { arrangeButton().props.onClick(); });
    const up = rowByKey('TXFL5').find((n) => n.type === 'button' && n.props.title === '上移');
    act(() => { up.props.onClick({ stopPropagation: () => undefined }); });
    expect(onReorder).toHaveBeenCalledWith('TXFL5', '2330');
});

it('names the failing symbols and reasons, and keeps retry', () => {
    const { onRetryLoad } = render({
        issues: [
            { key: 'TXFL5', code: 'TXFL5', reason: 'resolve' },
            { key: '2317', code: '2317', reason: 'subscribe' },
        ],
    });
    const all = text(r!.root);
    expect(all).toContain('TXFL5（查不到商品資料）');
    expect(all).toContain('2317（行情訂閱失敗）');
    const retry = r!.root.find((n) => n.type === 'button' && n.children.includes('重試'));
    act(() => { retry.props.onClick(); });
    expect(onRetryLoad).toHaveBeenCalledTimes(1);
});

it('does not draw a sparkline for the unavailable member', () => {
    store.set('sj-pro-watchlist-spark', '1');
    render();
    expect(sparkFor).toEqual(['2330', '2317']);
});

it('still locks 調整順序 while loading or after a server sync failure', () => {
    render({ loading: true });
    expect(arrangeButton().props.disabled).toBe(true);
    act(() => r?.unmount());
    render({ loadError: true });
    expect(arrangeButton().props.disabled).toBe(true);
    expect(arrangeButton().props.title).toContain('同步失敗');
});

it('formats the issue summary', () => {
    expect(watchIssuesText([{ key: '2330', code: '2330', reason: 'subscribe' }]))
        .toBe('1 檔商品無法載入：2330（行情訂閱失敗）。按重試再載入一次');
});
