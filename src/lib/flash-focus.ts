// src/lib/flash-focus.ts：五檔點價開這檔的閃電下單彈出視窗，價格梯對準點的價。
// 每檔一個視窗（來源 depth:代碼，重開沿用同一個視窗 id）。新開的價格帶在網址
// （price）；已開的視窗 openPopout 只會聚焦，改用 BroadcastChannel 通知移價，
// 訊息帶視窗 id（win），只有那個視窗套用。點價不送任何委託。
//
// 原生版的彈出視窗（例：彈出的五檔）不自己建立視窗：子視窗的 capability 不在
// 本 repo，無法確認有建立視窗的權限，改請主視窗代開（比照 broadcastSelectCode）。
// 網頁版的彈出視窗自己開：使用者手勢在這個視窗，主視窗代開會被瀏覽器的彈出視窗封鎖擋下。

import { useSyncExternalStore } from 'react';
import { flashPopoutParams, reseedPopoutFlashAccounts } from './flash-account';
import { mainFlashSelection } from './order-account';
import { isTauri } from './runtime';
import { openPopout } from './tauri';
import { isChildWindow } from './window-role';

export interface FlashFocus { code: string; price: number; seq: number }

let seq = 0;
// 視窗 id → 最近一次要對準的價
const latest = new Map<string, FlashFocus>();
const listeners = new Set<() => void>();

const focusChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sj-flash-focus') : null;
const openChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sj-flash-open') : null;

const isCode = (v: unknown): v is string => typeof v === 'string' && v !== '';
// 市價列沒有價格（NaN）：不開視窗
const isPrice = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

function apply(win: string, code: string, price: number) {
    latest.set(win, { code, price, seq: ++seq });
    listeners.forEach((l) => l());
}

focusChannel?.addEventListener('message', (e) => {
    const { win, code, price } = (e.data ?? {}) as Record<string, unknown>;
    if (isCode(win) && isCode(code) && isPrice(price)) apply(win, code, price);
});

/** 新開的視窗：網址帶的價（price）；不是有效價格就沒有 */
export function flashFocusFromUrl(code: string | null, price: string | null): FlashFocus | undefined {
    const p = Number(price);
    return isCode(code) && isPrice(p) ? { code, price: p, seq: 0 } : undefined;
}

/** 叫視窗 id 為 win 的閃電下單把價格梯移到 price（每次都是新的 seq，同價也重新對準） */
export function focusFlashPrice({ win, code, price }: { win: string; code: string; price: number }) {
    apply(win, code, price);
    focusChannel?.postMessage({ win, code, price });
}

/** 閃電下單彈出視窗：送給自己（win）的最近一次對準價，沒有則 null */
export function useFlashFocus(win: string | null): FlashFocus | null {
    return useSyncExternalStore(
        (l) => {
            listeners.add(l);
            return () => listeners.delete(l);
        },
        () => (win ? latest.get(win) ?? null : null),
    );
}

/** 五檔點價：開（或重用）這檔的閃電下單視窗，價格梯對準 price */
export async function openDepthFlash(code: string, price: number): Promise<void> {
    if (!isCode(code) || !isPrice(price)) return;
    if (isTauri && isChildWindow()) {
        openChannel?.postMessage({ code, price });
        return;
    }
    // 沒有對應的閃電面板：同閃電全開的小視窗，帳戶固定為此刻選的帳戶，單位等用預設
    const global = mainFlashSelection();
    const { win } = flashPopoutParams(undefined, global, `depth:${code}`);
    // 已開的視窗：先送移價（收到時先鎖定）再拉到最前面，免得已啟用的梯子先接到五檔連點的第二下。
    // 新視窗還沒有人聽，這筆訊息沒有作用，價格由網址帶入
    focusFlashPrice({ win, code, price });
    await openPopout('flash', code, { win, price: String(price) }, () => {
        reseedPopoutFlashAccounts(win, undefined, global);
    });
}

/** 主視窗：接原生彈出視窗請代開的五檔點價 */
export function onDepthFlashRequest(handler: (code: string, price: number) => void): () => void {
    if (!openChannel) return () => undefined;
    const fn = (e: MessageEvent) => {
        const { code, price } = (e.data ?? {}) as Record<string, unknown>;
        if (isCode(code) && isPrice(price)) handler(code, price);
    };
    openChannel.addEventListener('message', fn);
    return () => openChannel.removeEventListener('message', fn);
}
