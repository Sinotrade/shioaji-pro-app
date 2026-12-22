// src/lib/auto-send-mode.ts — 會自動開倉的功能（鋪單動態跟隨、組合單到價監控）綁定啟動時的
// 伺服器與模式：模式未知時暫停，確認是同一個模式就自己繼續，換成另一個就永久停止。
// 停損停利不經過這裡（見 protection-env）。

import { getApiBase } from './runtime';
import { knownServerInfo, lastConfirmedMode, subscribeServerInfo } from './server-info-store';
import { fetchInfo } from './shioaji';
import { getStreamStatus } from './stream';

export type AutoSendMode = 'same' | 'unknown' | 'changed';
export const AUTO_SEND_MODE_CHANGED = '伺服器或模擬／正式模式已變更，沒有再送單；確認後請重新啟動';
/** 模式未知時多久再問一次 /info */
export const MODE_ASK_MS = 2_500;

export interface AutoSendModePin {
    state(): AutoSendMode;
    /** 模式未知時馬上問一次 /info（已在問就不重複） */
    ask(): void;
    stop(): void;
}

/** 啟動時呼叫。`onChange` 在狀態改變時通知；`changed` 之後不會再變回來。
 * 啟動時模式未知：以這個位址最後一次確認的為準，從來沒確認過就只接受模擬。 */
export function pinAutoSendMode(onChange?: (state: AutoSendMode) => void): AutoSendModePin {
    const base = getApiBase();
    const pinned = knownServerInfo()?.simulation ?? lastConfirmedMode() ?? true;
    let current: AutoSendMode = 'same';
    let asking = false;
    const state = () => {
        if (current === 'changed') return current;
        const now = getApiBase() === base ? knownServerInfo()?.simulation : !pinned;
        current = typeof now !== 'boolean' ? 'unknown' : now === pinned ? 'same' : 'changed';
        return current;
    };
    const check = () => {
        const before = current;
        if (state() !== before) onChange?.(current);
    };
    const ask = () => {
        // 串流斷線時舊的伺服器可能還會回答，等重新連上才問
        if (asking || state() !== 'unknown' || getStreamStatus() !== 'live') return;
        asking = true;
        void (async () => { await fetchInfo(); })().catch(() => undefined).finally(() => { asking = false; });
    };
    state();
    const unsubscribe = subscribeServerInfo(check);
    const timer = setInterval(ask, MODE_ASK_MS);
    return { state, ask, stop: () => { unsubscribe(); clearInterval(timer); } };
}
