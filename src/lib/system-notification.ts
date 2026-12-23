// src/lib/system-notification.ts — OS notification for 到價警示 (#458) and for a
// stop / take that may not have gone out.
// Desktop only (macOS Notification Center / Windows toast through
// tauri-plugin-notification); every entry point is a no-op in the browser.
// No quantity, account or amount text ever goes here.

import { getConditionalSettings } from './conditional/settings';
import { isTauri } from './runtime';
import { fmtPrice } from './utils/format';

export type SystemNotifyPermission = 'granted' | 'denied' | 'default' | 'unsupported';

type NotificationPlugin = typeof import('@tauri-apps/plugin-notification');
let pluginModule: Promise<NotificationPlugin> | null = null;
const plugin = () => (pluginModule ??= import('@tauri-apps/plugin-notification'));

export function systemNotifySupported(): boolean {
    return isTauri;
}

/** Current OS permission. 'default' = never asked. */
export async function systemNotifyPermission(): Promise<SystemNotifyPermission> {
    if (!isTauri) return 'unsupported';
    try {
        const p = globalThis.Notification?.permission;
        if (p === 'granted' || p === 'denied') return p;
        const { isPermissionGranted } = await plugin();
        return (await isPermissionGranted()) ? 'granted' : 'default';
    } catch {
        return 'unsupported';
    }
}

/** Ask the OS (shows the macOS prompt the first time). */
export async function requestSystemNotifyPermission(): Promise<SystemNotifyPermission> {
    if (!isTauri) return 'unsupported';
    try {
        const { isPermissionGranted, requestPermission } = await plugin();
        if (await isPermissionGranted()) return 'granted';
        const p = await requestPermission();
        return p === 'granted' || p === 'denied' ? p : 'default';
    } catch {
        return 'unsupported';
    }
}

export interface PriceAlertNotice {
    code: string;
    condition: 'above' | 'below';
    price: number | string;
    lastPrice: number | string;
    at: number;
}

const two = (n: number) => String(n).padStart(2, '0');

/** Title = 商品 + 條件；body = 現價與時間。Nothing else. */
export function priceAlertNotification(n: PriceAlertNotice): { title: string; body: string } {
    const d = new Date(n.at);
    const clock = `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
    return {
        title: `到價警示 ${n.code} ${n.condition === 'below' ? '跌破' : '突破'} ${fmtPrice(n.price)}`,
        body: `現價 ${fmtPrice(n.lastPrice)}　${clock}`,
    };
}

export function sendPriceAlertSystemNotification(n: PriceAlertNotice): Promise<boolean> {
    return send(() => priceAlertNotification(n), () => getConditionalSettings().alertSystemNotify);
}

/** A stop / take (`word`) with an unknown result, or one that was not sent. Always:
 * the price alert switch does not turn it off. */
export function sendExitProblemSystemNotification(code: string, word: string, result: 'unknown' | 'not-sent'): Promise<boolean> {
    return send(() => ({
        title: `${code} ${word}${result === 'unknown' ? '可能沒有送出' : '未送出'}`,
        body: '部位可能沒有保護，請立刻開啟 Shioaji Pro 核對委託與持倉',
    }));
}

/** A stop / take or a close whose report leaves it open. Always, like the one above;
 * the caller leaves the broker's own words out (they may name an amount). */
export function sendUnconfirmedExitSystemNotification(text: { title: string; body: string }): Promise<boolean> {
    return send(() => text);
}

/** Fire-and-forget: `wanted` false, browser, no permission or any IPC error → nothing. */
async function send(options: () => { title: string; body: string }, wanted = () => true): Promise<boolean> {
    // everything inside the try: this runs from the trigger engine's firing
    // path, and nothing here may ever throw into it
    try {
        if (!isTauri || !wanted()) return false;
        const { isPermissionGranted } = await plugin();
        if (!(await isPermissionGranted())) return false;
        // the plugin's sendNotification() fires the IPC without awaiting it (an
        // IPC failure would be an unhandled rejection); call the same command
        // and await it so every failure lands in this catch
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('plugin:notification|notify', { options: options() });
        return true;
    } catch {
        return false;
    }
}
