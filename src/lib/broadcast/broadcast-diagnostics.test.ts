// src/lib/broadcast/broadcast-diagnostics.test.ts — 診斷層是選配：預設關、打開才轉送。
import { beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
    vi.resetModules();
});

it('預設關閉：診斷呼叫不轉送、不載入診斷層', async () => {
    const loaded = vi.fn();
    vi.doMock('./broadcast-debug', async (orig) => {
        loaded();
        return orig();
    });
    try {
        const diag = await import('./broadcast-diagnostics');
        expect(diag.isBroadcastDiagnosticsEnabled()).toBe(false);
        diag.debugDealEvent('kind=deal');
        diag.debugSpoke('台積電 1900', '2330');
        await new Promise((r) => setTimeout(r, 0));
        expect(loaded).not.toHaveBeenCalled();
    } finally {
        vi.doUnmock('./broadcast-debug');
    }
});

it('面板的一般提示（語音被擋、沒有報價）不靠診斷層', async () => {
    const diag = await import('./broadcast-diagnostics');
    diag.debugSpeakBlocked('not-allowed', 12);
    expect(diag.getBroadcastStatus().speechBlocked).toBe(true);
    diag.debugSpeakStart(30);
    expect(diag.getBroadcastStatus().speechBlocked).toBe(false);

    diag.debugNoQuote('TXFR1', '沒有即時報價');
    expect(diag.getBroadcastStatus().noQuote).toEqual(['TXFR1']);
    diag.debugQuoteArrived('TXFR1');
    expect(diag.getBroadcastStatus().noQuote).toEqual([]);
    diag.debugNoQuote('2330', '沒有即時報價');
    diag.forgetBroadcastTarget('2330');
    expect(diag.getBroadcastStatus().noQuote).toEqual([]);
});

it('打開才轉送；關掉停止；再打開又會記錄', async () => {
    const diag = await import('./broadcast-diagnostics');
    diag.setBroadcastDiagnosticsEnabled(true);
    const dbg = await diag.loadBroadcastDiagnostics();
    dbg.clearBroadcastTrace();
    diag.debugDealEvent('第一筆');
    expect(dbg.getBroadcastTrace().some((e) => e.text.includes('第一筆'))).toBe(true);

    diag.setBroadcastDiagnosticsEnabled(false);
    diag.debugDealEvent('第二筆');
    expect(dbg.getBroadcastTrace().some((e) => e.text.includes('第二筆'))).toBe(false);

    diag.setBroadcastDiagnosticsEnabled(true);
    diag.debugDealEvent('第三筆');
    expect(dbg.getBroadcastTrace().some((e) => e.text.includes('第三筆'))).toBe(true);
    diag.setBroadcastDiagnosticsEnabled(false);
    dbg.clearBroadcastTrace();
});
