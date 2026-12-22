// 帳號前的分公司代號：預設顯示分公司中文名稱，設定可改回代號；其他視窗靠 storage 事件同步
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (e: Partial<StorageEvent>) => void;
let handlers: Handler[] = [];
const store = new Map<string, string>();

beforeEach(() => {
    vi.resetModules();
    handlers = [];
    store.clear();
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
    });
    vi.stubGlobal('window', { addEventListener: (type: string, h: Handler) => { if (type === 'storage') handlers.push(h); } });
});
afterEach(() => { vi.unstubAllGlobals(); });

const fire = (key: string | null) => handlers.forEach(h => h({ key }));

describe('brokerLabel', () => {
    it('查得到的代號顯示分公司名稱；大小寫不同是不同分公司；查不到維持代號', async () => {
        const { brokerLabel } = await import('./broker-branch');
        expect(brokerLabel('9A92', true)).toBe('萬盛');
        expect(brokerLabel('9A9J', true)).toBe('板新');
        expect(brokerLabel('9A9j', true)).toBe('嘉義');
        expect(brokerLabel('9A00', true)).toBe('總公司');
        expect(brokerLabel('F002000', true)).toBe('永豐期貨');
        expect(brokerLabel('9A95', true)).toBe('9A95');
        expect(brokerLabel('constructor', true)).toBe('constructor');
    });

    it('設定關閉時一律顯示代號', async () => {
        const { brokerLabel } = await import('./broker-branch');
        expect(brokerLabel('9A92', false)).toBe('9A92');
        expect(brokerLabel('F002000', false)).toBe('F002000');
    });
});

describe('分公司名稱設定', () => {
    it('預設開；只有存 0 才算關', async () => {
        expect((await import('./broker-branch')).getBranchNames()).toBe(true);
        for (const [stored, on] of [['0', false], ['1', true], ['', true]] as const) {
            vi.resetModules();
            store.set('sj-pro-branch-names', stored);
            expect((await import('./broker-branch')).getBranchNames()).toBe(on);
        }
    });

    it('localStorage 讀不到時當開，切換仍在這個視窗有效', async () => {
        vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
        const prefs = await import('./broker-branch');
        expect(prefs.getBranchNames()).toBe(true);
        prefs.setBranchNames(false);
        expect(prefs.getBranchNames()).toBe(false);
    });

    it('已開著的畫面跟著換：本視窗切換會存檔，其他視窗改了靠 storage 事件同步', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const prefs = await import('./broker-branch');
        const Label = () => prefs.brokerLabel('9A92', prefs.useBranchNames());
        let view!: ReactTestRenderer;
        await act(async () => { view = create(createElement(Label)); });
        expect(view.toJSON()).toBe('萬盛');

        await act(async () => { prefs.setBranchNames(false); });
        expect(view.toJSON()).toBe('9A92');
        expect(store.get('sj-pro-branch-names')).toBe('0');

        store.set('sj-pro-branch-names', '1');
        await act(async () => { fire('other-key'); });
        expect(view.toJSON()).toBe('9A92');
        await act(async () => { fire('sj-pro-branch-names'); });
        expect(view.toJSON()).toBe('萬盛');

        store.set('sj-pro-branch-names', '0');
        await act(async () => { fire('sj-pro-branch-names'); });
        expect(view.toJSON()).toBe('9A92');
        store.clear();
        await act(async () => { fire(null); }); // 其他視窗 localStorage.clear()
        expect(view.toJSON()).toBe('萬盛');
        await act(async () => { view.unmount(); });
    });
});
