// @vitest-environment happy-dom
// 獨立視窗閃電下單的「換商品」：四個分類、自選清單、常用期貨、指數不能選、選好才換。
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProductSuggestion } from '../lib/product-search';
import type { ServerWatchlist } from '../lib/shioaji';
import type { ContractInfo } from '../lib/types/contract';

const m = vi.hoisted(() => ({
    contracts: {} as Record<string, Partial<ContractInfo>>,
    lists: [] as unknown[],
    suggestions: [] as unknown[],
    queries: [] as string[],
    ensure: vi.fn(),
}));

vi.mock('../ui', () => import('../ui/test-double'));
vi.mock('../lib/contracts-cache', () => ({
    getCachedContract: (key: string) => m.contracts[key],
    primeContract: () => undefined,
    ensureContract: async (key: string, type?: string) => {
        await m.ensure(key, type);
        const hit = m.contracts[key];
        if (!hit) throw new Error('not found');
        return hit;
    },
}));
vi.mock('../lib/shioaji', async (orig) => ({
    ...(await orig<typeof import('../lib/shioaji')>()),
    fetchWatchlists: async () => m.lists,
}));
vi.mock('../hooks/use-product-search', () => ({
    useProductSearch: (query: string, { enabled }: { enabled?: boolean }) => {
        if (enabled) m.queries.push(query);
        return {
            suggestions: enabled && query ? m.suggestions : [],
            searching: false,
            searchError: false,
            isComposing: () => false,
            startComposition: () => undefined,
            endComposition: () => undefined,
            change: () => undefined,
            clear: () => undefined,
        };
    },
}));

const { FlashProductPicker } = await import('./flash-product-picker');

const contract = (code: string, security_type: ContractInfo['security_type'], extra: Partial<ContractInfo> = {}): Partial<ContractInfo> =>
    ({ code, name: code, security_type, exchange: 'TSE', ...extra });
const list = (id: string, name: string, codes: [string, string][]): ServerWatchlist =>
    ({ id, name, contracts: codes.map(([code, security_type]) => ({ code, security_type })) }) as unknown as ServerWatchlist;
const suggestion = (code: string, security_type: ProductSuggestion['security_type'], extra: Partial<ProductSuggestion> = {}): ProductSuggestion =>
    ({ code, name: `${code} 名稱`, security_type, exchange: 'TSE', detail: '', ...extra });

const textOf = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(textOf).join(''));
const buttons = (r: ReactTestRenderer) => r.root.findAll((n) => n.type === 'button');
const button = (r: ReactTestRenderer, label: string) => {
    const hit = buttons(r).find((b) => textOf(b).includes(label));
    if (!hit) throw new Error(`沒有按鈕：${label}；有 ${buttons(r).map(textOf).join('｜')}`);
    return hit;
};
const options = (r: ReactTestRenderer) => r.root.findAll((n) => n.type === 'button' && n.props.role === 'option');
const input = (r: ReactTestRenderer) => r.root.find((n) => n.type === 'input');
const dialogOpen = (r: ReactTestRenderer) => r.root.findAll((n) => n.props.role === 'dialog').length > 0;

async function render(currentKey: string | null, onPick = vi.fn()) {
    let r!: ReactTestRenderer;
    await act(async () => {
        r = create(createElement(FlashProductPicker, { currentKey, onPick }));
    });
    await act(async () => {
        button(r, '換商品').props.onClick();
    });
    return { r, onPick };
}
async function click(node: ReactTestInstance) {
    await act(async () => {
        node.props.onClick();
    });
}
async function type(r: ReactTestRenderer, value: string) {
    await act(async () => {
        input(r).props.onChange({ target: { value } });
    });
}

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.clear();
    m.contracts = {
        '2330': contract('2330', 'STK', { name: '台積電' }),
        '2317': contract('2317', 'STK', { name: '鴻海' }),
        '2454': contract('2454', 'STK', { name: '聯發科' }),
        TXFR1: contract('TXFR1', 'FUT', { name: '台指期近月', exchange: 'TAIFEX' }),
        TSE001: contract('TSE001', 'IND', { name: '加權指數' }),
    };
    m.lists = [list('a', '自選一', [['2330', 'STK'], ['2317', 'STK'], ['TSE001', 'IND']]), list('b', '自選二', [['2454', 'STK']])];
    m.suggestions = [];
    m.queries = [];
    m.ensure.mockReset();
});
afterEach(() => {
    vi.unstubAllGlobals();
});

describe('獨立視窗閃電下單的換商品', () => {
    it.each(['關閉', '重開改選', '直接改選'])('%s 後，第一筆較晚查到也不套用', async (mode) => {
        const { r, onPick } = await render('2330');
        let finish!: () => void;
        m.ensure.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
        await click(options(r)[1]!);
        expect(m.ensure).toHaveBeenCalledWith('2317', 'STK');
        if (mode !== '直接改選') await click(r.root.findByProps({ 'aria-label': '關閉' }));
        if (mode === '重開改選') await click(button(r, '換商品'));
        if (mode !== '關閉') await click(options(r)[0]!);
        await act(async () => { finish(); });
        expect(onPick.mock.calls).toEqual(mode === '關閉' ? [] : [['2330']]);
    });

    it('自選：列出主視窗目前那份清單（指數不列）、標出目前商品；點一檔才換，對話框關掉', async () => {
        localStorage.setItem('sj-pro-active-watchlist', 'a');
        const { r, onPick } = await render('2330');
        expect(dialogOpen(r)).toBe(true);
        expect(r.root.findAll((n) => n.props.role === 'tab' && n.props['aria-selected']).map(textOf)).toEqual(['自選']);
        expect(options(r).map(textOf)).toEqual(['2330台積電目前股票', '2317鴻海股票']);
        expect(onPick).not.toHaveBeenCalled();
        await click(options(r)[1]!);
        expect(m.ensure).toHaveBeenCalledWith('2317', 'STK');
        expect(onPick).toHaveBeenCalledWith('2317');
        expect(dialogOpen(r)).toBe(false);
    });

    it('自選有兩份以上：可以換清單（只換這個對話框看的，不改主視窗）', async () => {
        localStorage.setItem('sj-pro-active-watchlist', 'a');
        const { r } = await render('2330');
        const select = r.root.find((n) => n.type === 'select');
        await act(async () => {
            select.props.onChange({ target: { value: 'b' } });
        });
        expect(options(r).map(textOf)).toEqual(['2454聯發科股票']);
        expect(localStorage.getItem('sj-pro-active-watchlist')).toBe('a');
    });

    it('期貨：沒輸入時先列常用期貨；期貨商品打開就停在期貨', async () => {
        const { r, onPick } = await render('TXFR1');
        expect(r.root.findAll((n) => n.props.role === 'tab' && n.props['aria-selected']).map(textOf)).toEqual(['期貨']);
        expect(options(r).map((o) => textOf(o).slice(0, 5))).toEqual(['TXFR1', 'MXFR1', 'TMFR1', 'EXFR1', 'FXFR1']);
        await click(options(r)[0]!);
        expect(onPick).toHaveBeenCalledWith('TXFR1');
    });

    it('股票：搜尋結果只留這一類（美股、期貨不混進來）；Enter 選第一列', async () => {
        m.contracts['2603'] = contract('2603', 'STK', { name: '長榮' });
        m.suggestions = [suggestion('2603', 'STK'), suggestion('AAPL', 'STK', { region: 'US', key: 'US:AAPL' }), suggestion('TXFR1', 'FUT')];
        const { r, onPick } = await render('2330');
        await click(button(r, '股票'));
        await type(r, '26');
        expect(m.queries).toContain('26');
        expect(options(r).map((o) => textOf(o).slice(0, 4))).toEqual(['2603']);
        await act(async () => {
            input(r).props.onKeyDown({ key: 'Enter', keyCode: 13, nativeEvent: { isComposing: false }, preventDefault: () => undefined });
        });
        expect(onPick).toHaveBeenCalledWith('2603');
    });

    it('選到指數或查不到的商品：不換，留在對話框說明原因', async () => {
        m.suggestions = [suggestion('TSE001', 'STK'), suggestion('9999', 'STK')];
        const { r, onPick } = await render('2330');
        await click(button(r, '股票'));
        await type(r, 'x');
        await click(options(r)[0]!);
        expect(onPick).not.toHaveBeenCalled();
        expect(textOf(r.root)).toContain('指數不能下單');
        await click(options(r)[1]!);
        expect(onPick).not.toHaveBeenCalled();
        expect(textOf(r.root)).toContain('找不到 9999');
        expect(dialogOpen(r)).toBe(true);
    });

    it('打字組字中按 Enter 不選（注音、倉頡選字）', async () => {
        m.suggestions = [suggestion('2603', 'STK')];
        m.contracts['2603'] = contract('2603', 'STK');
        const { r, onPick } = await render('2330');
        await click(button(r, '股票'));
        await type(r, 'ㄔ');
        await act(async () => {
            input(r).props.onKeyDown({ key: 'Enter', keyCode: 229, nativeEvent: { isComposing: true }, preventDefault: () => undefined });
        });
        expect(onPick).not.toHaveBeenCalled();
    });
});
