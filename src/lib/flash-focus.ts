// src/lib/flash-focus.ts：五檔點價開這檔的閃電下單彈出視窗，價格梯對準點的價。
// 每檔一個視窗（來源 depth:代碼，重開沿用同一個視窗 id）。新開的價格帶在網址
// （price）；已開的視窗用 BroadcastChannel 通知移價，從面板或閃電全開重開則只帶商品，
// 訊息帶視窗 id（win），只有那個視窗套用。點價不送任何委託。
//
// 原生版的彈出視窗（例：彈出的五檔）不自己建立視窗：子視窗的 capability 不在
// 本 repo，無法確認有建立視窗的權限，改請主視窗代開（比照 broadcastSelectCode）。
// 網頁版的彈出視窗自己開：使用者手勢在這個視窗，主視窗代開會被瀏覽器的彈出視窗封鎖擋下。
//
// 鎖定時序：已啟用的閃電視窗被拉到最前面時，五檔連點的第二下可能直接落在梯子上。所以
// 1. 接收端在 BroadcastChannel 的 listener 裡同步鎖定（useFlashFocusLock 登記的函式），不等 React 的 effect；
// 2. 接收端鎖定後回 ack，開啟端收到 ack 才呼叫 openPopout 拉視窗。新開的視窗（還沒有人聽）等不到 ack，
//    逾時後照常開新視窗（新視窗本來就是鎖定的）；已開的視窗沒回 ack 就不拉到最前面，只移價。

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getDepthClickFlash } from './depth-flash-prefs';
import { flashPopoutParams, reseedPopoutFlashAccounts } from './flash-account';
import { mainFlashSelection } from './order-account';
import { isTauri } from './runtime';
import { openPopout } from './tauri';
import { isChildWindow } from './window-role';

export interface FlashFocus { code: string; price?: number; seq: number }

let seq = 0;
// 視窗 id → 最近一次要對準的價
const latest = new Map<string, FlashFocus>();
const listeners = new Set<() => void>();
// 視窗 id → 收到點價時要同步呼叫的鎖定（閃電下單面板登記）
const locks = new Map<string, Set<() => void>>();
// 開啟端等 ack：訊息 id → resolve
const pendingAcks = new Map<string, (locked: boolean) => void>();
/** 等接收端 ack 的上限；新開的視窗沒有人回 ack，逾時後照常開 */
export const FLASH_FOCUS_ACK_MS = 150;
let ackSeq = 0;
const ackPrefix = Math.random().toString(36).slice(2);

const focusChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sj-flash-focus') : null;
const openChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sj-flash-open') : null;

const isCode = (v: unknown): v is string => typeof v === 'string' && v !== '';
// 市價列沒有價格（NaN）：不開視窗
const isPrice = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** 先同步鎖定這個視窗的閃電下單，再通知移價；回傳有沒有面板鎖定 */
function apply(win: string, code: string, price?: number): boolean {
    const winLocks = locks.get(win);
    winLocks?.forEach((lock) => lock());
    latest.set(win, { code, price, seq: ++seq });
    listeners.forEach((l) => l());
    return !!winLocks && winLocks.size > 0;
}

focusChannel?.addEventListener('message', (e) => {
    const { win, code, price, id, ack, reopen } = (e.data ?? {}) as Record<string, unknown>;
    if (isCode(ack)) {
        pendingAcks.get(ack)?.(true);
        return;
    }
    if (!isCode(win) || !isCode(code)) return;
    if (!isPrice(price) && !(reopen === true && price === undefined)) return;
    // 鎖定之後才回 ack：開啟端收到才拉視窗
    if (apply(win, code, price) && isCode(id)) focusChannel.postMessage({ ack: id });
});

/** 新開的視窗：網址帶的價（price）；不是有效價格就沒有 */
export function flashFocusFromUrl(code: string | null, price: string | null): FlashFocus | undefined {
    const p = Number(price);
    return isCode(code) && isPrice(p) ? { code, price: p, seq: 0 } : undefined;
}

/**
 * 叫視窗 id 為 win 的閃電下單把價格梯移到 price（每次都是新的 seq，同價也重新對準）。
 * 收到的面板先同步鎖定。回傳的 promise 在面板鎖定（ack）後以 true 結束；
 * 沒有面板回 ack（新視窗還沒載入、沒有面板）時 FLASH_FOCUS_ACK_MS 後以 false 結束
 */
export function focusFlashPrice({ win, code, price }: { win: string; code: string; price: number }): Promise<boolean> {
    return requestFocus(win, code, price);
}

/** 重用面板或閃電全開視窗，不沿用上一次的點價。 */
export function reopenFlash(win: string, code: string): Promise<boolean> {
    return requestFocus(win, code);
}

function requestFocus(win: string, code: string, price?: number): Promise<boolean> {
    const lockedHere = apply(win, code, price);
    if (!focusChannel) return Promise.resolve(lockedHere);
    const id = `${ackPrefix}:${++ackSeq}`;
    return new Promise<boolean>((resolve) => {
        const done = (locked: boolean) => {
            clearTimeout(timer);
            pendingAcks.delete(id);
            resolve(locked);
        };
        const timer = setTimeout(() => done(lockedHere), FLASH_FOCUS_ACK_MS);
        pendingAcks.set(id, done);
        focusChannel.postMessage(price === undefined ? { win, code, reopen: true, id } : { win, code, price, id });
        if (lockedHere) done(true);
    });
}

/**
 * 閃電下單面板：這個視窗（win）收到五檔點價時同步呼叫 lock（在 BroadcastChannel 的 listener 裡，
 * 不等 React render 與 effect），鎖定後才回 ack 讓開啟端拉視窗
 */
export function useFlashFocusLock(win: string | null | undefined, lock: () => void) {
    const lockRef = useRef(lock);
    lockRef.current = lock;
    useEffect(() => {
        if (!win) return;
        const fn = () => lockRef.current();
        let set = locks.get(win);
        if (!set) locks.set(win, (set = new Set()));
        set.add(fn);
        return () => {
            set.delete(fn);
            if (set.size === 0) locks.delete(win);
        };
    }, [win]);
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
    // 已開的視窗：先送移價，等面板同步鎖定並回 ack 才拉到最前面，免得已啟用的梯子先接到五檔連點的第二下。
    // 新視窗還沒有人聽，等到逾時才開，價格由網址帶入（新視窗本來就是鎖定的）。
    // 逾時而視窗其實已開（面板忙、訊息延遲）：不拉到最前面，免得在鎖定前接到第二下
    const locked = await focusFlashPrice({ win, code, price });
    await openPopout('flash', code, { win, price: String(price) }, () => {
        reseedPopoutFlashAccounts(win, undefined, global);
    }, locked);
}

/**
 * 五檔點價（帶價之外）：設定「點價開閃電下單」開啟時才開這檔的閃電下單視窗；預設關閉，只帶價（同原本）。
 * 點的當下才讀設定，設定改了不必重畫五檔
 */
export function pickDepthPrice(code: string, price: number): void {
    if (getDepthClickFlash()) void openDepthFlash(code, price);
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
