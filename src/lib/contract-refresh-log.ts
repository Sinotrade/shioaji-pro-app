// src/lib/contract-refresh-log.ts — 最近幾次重讀商品失敗的原因，附在「複製診斷資訊」（#660）
//
// 只留在記憶體。每個視窗各自重讀，而診斷資訊在主視窗複製：各視窗互相告知。
// 不含商品代碼與帳號。

import { currentWindowLabel, isChildWindow } from './window-role';

const MAX = 10;
const lines: string[] = [];

function keep(line: string) {
    lines.push(line);
    if (lines.length > MAX) lines.shift();
}

let channel: BroadcastChannel | null = null;
try {
    channel = new BroadcastChannel('sj-contract-refresh-log');
    channel.addEventListener('message', (event: MessageEvent) => { if (typeof event.data === 'string') keep(event.data); });
} catch { /* 沒有 BroadcastChannel：只有這個視窗自己的 */ }

function windowName(): string {
    try { return currentWindowLabel() ?? (isChildWindow() ? 'popout' : 'main'); } catch { return 'unknown'; }
}

export function noteContractRefreshFailure(cause: string) {
    console.warn(`[contracts] refresh failed: ${cause}`);
    const line = `${new Date().toISOString()} window=${windowName()} ${cause}`;
    keep(line);
    try { channel?.postMessage(line); } catch { /* best effort */ }
}

/** 沒有失敗過就是空的 */
export function contractRefreshDiagnostics(): string {
    return lines.length ? `--- Contract refresh failures (last ${lines.length}) ---\n${lines.join('\n')}` : '';
}
