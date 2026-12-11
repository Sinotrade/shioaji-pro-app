// 設定「數字千分位」：預設開、只有存 '0' 才算關、其他視窗靠 storage 事件同步，
// 以及 format.ts 的格式器跟著設定（設定關時一律不分組）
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

describe('數字千分位設定', () => {
    it('預設開；只有存 0 才算關，其他值都當開', async () => {
        expect((await import('./number-format-prefs')).getNumberGrouping()).toBe(true);
        for (const [stored, on] of [['0', false], ['1', true], ['false', true], ['', true]] as const) {
            vi.resetModules();
            store.set('sj-pro-number-grouping', stored);
            expect((await import('./number-format-prefs')).getNumberGrouping()).toBe(on);
        }
    });

    it('切換時存檔並通知訂閱者；其他視窗改了靠 storage 事件同步', async () => {
        const prefs = await import('./number-format-prefs');
        prefs.setNumberGrouping(false);
        expect(store.get('sj-pro-number-grouping')).toBe('0');
        prefs.setNumberGrouping(true);
        expect(store.get('sj-pro-number-grouping')).toBe('1');

        store.set('sj-pro-number-grouping', '0');
        fire('unrelated');
        expect(prefs.getNumberGrouping()).toBe(true);
        fire('sj-pro-number-grouping');
        expect(prefs.getNumberGrouping()).toBe(false);
        store.clear();
        fire(null); // 其他視窗 localStorage.clear()
        expect(prefs.getNumberGrouping()).toBe(true);
    });

    it('format.ts 跟著設定：開 23,456、關 23456；明確不分組的不受設定影響', async () => {
        const prefs = await import('./number-format-prefs');
        const f = await import('./utils/format');
        const { formatToTick } = await import('./utils/ticksize');
        const txf = { security_type: 'FUT', code: 'TXFL6', tick: 1 } as unknown as Parameters<typeof formatToTick>[0];

        expect(f.fmtPrice(23456)).toBe('23,456');
        expect(f.fmtInt(1234567)).toBe('1,234,567');
        expect(f.fmtSigned(1250, 0)).toBe('+1,250');
        expect(f.fmtMoney(1234567)).toBe('$1,234,567');
        expect(f.fmtCompactInt(9999)).toBe('9,999');
        expect(f.fmtStockLots(1234010)).toBe('1,234張+10股');
        expect(f.fmtNum(1234.5678, { max: 2 })).toBe('1,234.57');
        expect(formatToTick(txf, 48692.4)).toBe('48,692');

        prefs.setNumberGrouping(false);
        expect(f.fmtPrice(23456)).toBe('23456');
        expect(f.fmtInt(1234567)).toBe('1234567');
        expect(f.fmtSigned(1250, 0)).toBe('+1250');
        expect(f.fmtMoney(1234567)).toBe('$1234567');
        expect(f.fmtCompactInt(9999)).toBe('9999');
        expect(f.fmtStockLots(5010)).toBe('5張+10股');
        expect(f.fmtStockLots(1234010)).toBe('1234張+10股');
        expect(f.fmtNum(1234.5678, { max: 2 })).toBe('1234.57');
        expect(formatToTick(txf, 48692.4)).toBe('48692');

        // 明確指定的（輸入框、圖表軸不分組）不受設定影響
        prefs.setNumberGrouping(true);
        expect(formatToTick(txf, 48692.4, { grouping: false })).toBe('48692');
        expect(f.fmtNum(48692, { grouping: false })).toBe('48692');
        expect(f.fmtNum(undefined)).toBe('—');
        expect(f.fmtNum(Number.NaN)).toBe('—');
    });
});
