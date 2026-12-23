// src/lib/system-notification.test.ts — 到價警示系統通知 (#458): opt-in,
// desktop only, permission-gated, no account or amount text.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    tauri: true,
    on: true,
    granted: true,
    asked: 'granted' as string,
    send: vi.fn(),
    request: vi.fn(),
}));

vi.mock('./runtime', () => ({ get isTauri() { return m.tauri; } }));
vi.mock('./conditional/settings', () => ({ getConditionalSettings: () => ({ alertSystemNotify: m.on }) }));
vi.mock('@tauri-apps/plugin-notification', () => ({
    isPermissionGranted: async () => m.granted,
    requestPermission: async () => { m.request(); return m.asked; },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: async (cmd: string, args: { options: unknown }) => m.send(cmd, args.options) }));

const sn = await import('./system-notification');
const notice = { code: '2330', condition: 'below' as const, price: 1000, lastPrice: 995, at: new Date(2026, 11, 18, 9, 5, 7).getTime() };

beforeEach(() => {
    m.tauri = true; m.on = true; m.granted = true; m.asked = 'granted';
    m.send.mockReset(); m.request.mockReset();
});

describe('price alert system notification', () => {
    it('text: title = symbol + condition, body = last price + time only', () => {
        expect(sn.priceAlertNotification(notice)).toEqual({ title: '到價警示 2330 跌破 1,000', body: '現價 995　09:05:07' });
        expect(sn.priceAlertNotification({ ...notice, condition: 'above' }).title).toBe('到價警示 2330 突破 1,000');
    });

    it('sends when on, on desktop, with permission', async () => {
        expect(await sn.sendPriceAlertSystemNotification(notice)).toBe(true);
        expect(m.send).toHaveBeenCalledWith('plugin:notification|notify', { title: '到價警示 2330 跌破 1,000', body: '現價 995　09:05:07' });
    });

    it('a stop that may not have gone out: product and what to do, no quantity or account', async () => {
        expect(await sn.sendExitProblemSystemNotification('TXFR1', '停損', 'unknown')).toBe(true);
        expect(m.send).toHaveBeenLastCalledWith('plugin:notification|notify',
            { title: 'TXFR1 停損可能沒有送出', body: '部位可能沒有保護，請立刻開啟 Shioaji Pro 核對委託與持倉' });
        await sn.sendExitProblemSystemNotification('TXFR1', '停損', 'not-sent');
        expect(m.send.mock.lastCall![1].title).toBe('TXFR1 停損未送出');
        // the price alert switch does not turn it off; no permission does
        m.on = false; m.send.mockReset();
        expect(await sn.sendExitProblemSystemNotification('TXFR1', '停損', 'unknown')).toBe(true);
        m.granted = false; m.send.mockReset();
        expect(await sn.sendExitProblemSystemNotification('TXFR1', '停損', 'unknown')).toBe(false);
        expect(m.send).not.toHaveBeenCalled();
    });

    it('a stop whose report leaves it open: the given text, also with the price alert switch off', async () => {
        m.on = false;
        expect(await sn.sendUnconfirmedExitSystemNotification({ title: 't', body: 'b' })).toBe(true);
        expect(m.send).toHaveBeenLastCalledWith('plugin:notification|notify', { title: 't', body: 'b' });
    });

    it('setting off (default) → nothing', async () => {
        m.on = false;
        expect(await sn.sendPriceAlertSystemNotification(notice)).toBe(false);
        expect(m.send).not.toHaveBeenCalled();
    });

    it('web build → no-op, never asks', async () => {
        m.tauri = false;
        expect(sn.systemNotifySupported()).toBe(false);
        expect(await sn.sendPriceAlertSystemNotification(notice)).toBe(false);
        expect(await sn.requestSystemNotifyPermission()).toBe('unsupported');
        expect(await sn.systemNotifyPermission()).toBe('unsupported');
        expect(m.send).not.toHaveBeenCalled();
        expect(m.request).not.toHaveBeenCalled();
    });

    it('permission revoked → no send, never prompts from the alert path', async () => {
        m.granted = false;
        expect(await sn.sendPriceAlertSystemNotification(notice)).toBe(false);
        expect(m.send).not.toHaveBeenCalled();
        expect(m.request).not.toHaveBeenCalled();
    });

    it('a failing OS call (sync throw or rejected IPC) is swallowed', async () => {
        m.send.mockImplementation(() => { throw new Error('ipc'); });
        expect(await sn.sendPriceAlertSystemNotification(notice)).toBe(false);
        m.send.mockImplementation(async () => { throw new Error('ipc async'); });
        expect(await sn.sendPriceAlertSystemNotification(notice)).toBe(false);
    });

    it('request: already granted skips the prompt; denied is reported', async () => {
        expect(await sn.requestSystemNotifyPermission()).toBe('granted');
        expect(m.request).not.toHaveBeenCalled();
        m.granted = false; m.asked = 'denied';
        expect(await sn.requestSystemNotifyPermission()).toBe('denied');
        expect(m.request).toHaveBeenCalledTimes(1);
    });
});
