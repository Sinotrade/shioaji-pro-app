// src/lib/broadcast/broadcast-diagnostics.ts — 語音播報診斷層的開關與轉接（選配，預設關）。
//
// 診斷層（broadcast-debug.ts：計數、商品狀態、trace 時間軸、匯出）是查「為什麼沒聲音」
// 用的工具，平常不需要。這個檔案讓它變成選配：
//   - 預設關：broadcast-debug.ts 不會被載入（不打包進主程式，動態 import 才載）
//   - 打開時才載入，之後 hub／queue 的診斷呼叫才轉給它；關掉就停止轉送（零成本）
//   - 開關存在 localStorage（沿用原本 trace 開關的 key），跨視窗同步
//
// 只有兩個「使用者看得到」的狀態留在這裡、不靠診斷層：
//   - 瀏覽器尚未允許語音（面板要提示「先點一下畫面」）
//   - 已訂閱但沒有即時報價的商品
// 這兩個是播報面板的一般提示，不是診斷工具，所以診斷關著也要有。

import { useSyncExternalStore } from 'react';

type DebugModule = typeof import('./broadcast-debug');

// 與 broadcast-debug.ts 的 TRACE_STORAGE_KEY 相同：載入後兩邊讀到同一個值
const STORAGE_KEY = 'shioaji-pro.broadcast.trace-enabled';

function readEnabled(): boolean {
    try {
        return globalThis.localStorage?.getItem(STORAGE_KEY) === '1';
    } catch {
        return false;
    }
}

let enabled = readEnabled();
let sink: DebugModule | null = null;
let loading: Promise<DebugModule> | null = null;
const enabledListeners = new Set<() => void>();

/** 載入診斷層（只載一次）。面板的診斷頁與測試用 */
export function loadBroadcastDiagnostics(): Promise<DebugModule> {
    if (!loading) {
        loading = import('./broadcast-debug').then((m) => {
            sink = m;
            m.setBroadcastTraceEnabled(enabled);
            return m;
        });
    }
    return loading;
}

export function isBroadcastDiagnosticsEnabled(): boolean {
    return enabled;
}

export function setBroadcastDiagnosticsEnabled(on: boolean) {
    enabled = on;
    try {
        globalThis.localStorage?.setItem(STORAGE_KEY, on ? '1' : '0');
    } catch {
        // 存不起來不影響本次 session
    }
    // 已載入時直接切換；還沒載入時，載入完成會套用當下的開關
    sink?.setBroadcastTraceEnabled(on);
    if (on) void loadBroadcastDiagnostics();
    enabledListeners.forEach((l) => l());
}

export function useBroadcastDiagnosticsEnabled(): boolean {
    return useSyncExternalStore(
        (l) => {
            enabledListeners.add(l);
            return () => {
                enabledListeners.delete(l);
            };
        },
        isBroadcastDiagnosticsEnabled,
        isBroadcastDiagnosticsEnabled,
    );
}

// 其他視窗切換開關：這個視窗跟著開／關（popout 的 trace 要轉送給主視窗）
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (e: StorageEvent) => {
        if (e.key !== STORAGE_KEY && e.key !== null) return;
        const next = readEnabled();
        if (next === enabled) return;
        enabled = next;
        // broadcast-debug 自己也聽 storage 事件更新 trace 開關；這裡只負責載入
        if (next) void loadBroadcastDiagnostics();
        enabledListeners.forEach((l) => l());
    });
}

if (enabled) void loadBroadcastDiagnostics();

// ---- 面板一般提示（不靠診斷層）----

export interface BroadcastStatus {
    /** 瀏覽器尚未允許語音（頁面還沒有互動） */
    speechBlocked: boolean;
    /** 已訂閱但沒有即時報價的商品（面板代號） */
    noQuote: readonly string[];
}

let status: BroadcastStatus = { speechBlocked: false, noQuote: [] };
const statusListeners = new Set<() => void>();

function setStatus(next: BroadcastStatus) {
    if (
        next.speechBlocked === status.speechBlocked &&
        next.noQuote.length === status.noQuote.length &&
        next.noQuote.every((c, i) => c === status.noQuote[i])
    ) {
        return;
    }
    status = next;
    statusListeners.forEach((l) => l());
}

export function getBroadcastStatus(): BroadcastStatus {
    return status;
}

export function useBroadcastStatus(): BroadcastStatus {
    return useSyncExternalStore(
        (l) => {
            statusListeners.add(l);
            return () => {
                statusListeners.delete(l);
            };
        },
        getBroadcastStatus,
        getBroadcastStatus,
    );
}

/** 商品移出播報清單：拿掉它的「沒有即時報價」提示 */
export function forgetBroadcastTarget(code: string) {
    if (status.noQuote.includes(code)) {
        setStatus({ ...status, noQuote: status.noQuote.filter((c) => c !== code) });
    }
}

// ---- 轉接：hub／queue 呼叫這些，診斷開著才轉給 broadcast-debug ----

type Fn<K extends keyof DebugModule> = DebugModule[K] extends (...args: infer A) => unknown
    ? (...args: A) => void
    : never;

function forward<K extends keyof DebugModule>(name: K): Fn<K> {
    return ((...args: unknown[]) => {
        if (!enabled || !sink) return;
        (sink[name] as (...a: unknown[]) => unknown)(...args);
    }) as Fn<K>;
}

export const debugSwitches = forward('debugSwitches');
export const debugContract = forward('debugContract');
export const debugSubscribed = forward('debugSubscribed');
export const debugTick = forward('debugTick');
export const debugDecision = forward('debugDecision');
export const debugSpoke = forward('debugSpoke');
export const debugSpeakingDone = forward('debugSpeakingDone');
export const debugSpeakCall = forward('debugSpeakCall');
const debugSpeakNoStartTrace = forward('debugSpeakNoStart');
export const debugQueuePending = forward('debugQueuePending');
export const debugQueued = forward('debugQueued');
export const debugSpeakFailed = forward('debugSpeakFailed');
export const debugDroppedStale = forward('debugDroppedStale');
export const debugDuplicateSuppressed = forward('debugDuplicateSuppressed');
export const debugUrgentSuppressed = forward('debugUrgentSuppressed');
export const debugDealEvent = forward('debugDealEvent');
export const debugNoticeEvent = forward('debugNoticeEvent');
export const debugInterrupted = forward('debugInterrupted');
export const debugTestAnnouncement = forward('debugTestAnnouncement');

const traceSpeakStart = forward('debugSpeakStart');
const traceSpeakBlocked = forward('debugSpeakBlocked');
const traceNoQuote = forward('debugNoQuote');
const traceQuoteArrived = forward('debugQuoteArrived');

export function debugSpeakStart(latencyMs: number) {
    setStatus({ ...status, speechBlocked: false });
    traceSpeakStart(latencyMs);
}

export function debugSpeakNoStart(waitedMs: number) {
    setStatus({ ...status, speechBlocked: true });
    debugSpeakNoStartTrace(waitedMs);
}

export function debugSpeakBlocked(reason: string, latencyMs: number) {
    setStatus({ ...status, speechBlocked: true });
    traceSpeakBlocked(reason, latencyMs);
}

export function debugNoQuote(code: string, reason: string) {
    if (!status.noQuote.includes(code)) setStatus({ ...status, noQuote: [...status.noQuote, code] });
    traceNoQuote(code, reason);
}

export function debugQuoteArrived(code: string) {
    forgetBroadcastTarget(code);
    traceQuoteArrived(code);
}
