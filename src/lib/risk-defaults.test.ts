// src/lib/risk-defaults.test.ts — 開啟後會多出刪單能力的設定預設關閉（UX-TRADE-10，docs/design/README.md〈介面規範〉）
import { beforeEach, expect, it, vi } from 'vitest';

vi.stubGlobal('window', new EventTarget());
const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });

beforeEach(() => {
    store.clear();
    // 設定在載入模組時讀一次，每個情況都重新載入
    vi.resetModules();
});

it('UX-TRADE-10：沒有存過設定時，「雙擊 Esc 全部刪單」預設關閉', async () => {
    const { getRiskSettings } = await import('./risk');
    expect(getRiskSettings().escCancelAll, 'UX-TRADE-10：src/lib/risk.ts 的 escCancelAll 預設值要是 false').toBe(false);
});

it('UX-TRADE-10：存過的設定沒有這一項時，「雙擊 Esc 全部刪單」仍是關閉', async () => {
    store.set('sj-pro-risk', JSON.stringify({ enabled: true, maxQty: 5 }));
    const { getRiskSettings } = await import('./risk');
    expect(getRiskSettings().escCancelAll, 'UX-TRADE-10：存過的設定缺 escCancelAll 時要當成 false').toBe(false);
});
