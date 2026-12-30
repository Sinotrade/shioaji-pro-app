// src/hooks/use-auto-refresh.ts — 盤中定時更新（排行榜用）。
// 上一次查詢回來後才排下一次（不疊加請求）；enabled 為 false（面板看不到、流量用完）與盤後不查。
// 恢復、開盤或換查詢（key）時，資料已超過一個間隔就立刻查一次；盤後才看到盤中的資料，補查一次就停。

import { useEffect, useRef } from 'react';
import { twQueryWindowState, type TwQueryWindow } from '../lib/tw-query-window';
import { useTwQueryWindow } from './use-tw-query-window';

// 台股盤中 09:00 起，到 13:35（多留 5 分鐘，收盤後取到最後一次撮合的排行）
const TW_MARKET_REFRESH_WINDOW: TwQueryWindow = { startMin: 9 * 60, endMin: 13 * 60 + 35 };

/** 只管名次；看得到的列價格由 Tick 訂閱更新 */
export const RANKING_REFRESH_MS = 60_000;

/** 盤中超過一個間隔算舊；盤後名次不會再變，查詢之後又開過盤或收過盤才算舊 */
export function isRankingStale(updatedAt: number, intervalMs = RANKING_REFRESH_MS, now = Date.now()): boolean {
    if (twQueryWindowState(now, TW_MARKET_REFRESH_WINDOW).open) return now - updatedAt >= intervalMs;
    // 時段結束前最後一個間隔內查的，已經是收盤名次：不讓所有面板在 13:35 一起再查
    return twQueryWindowState(updatedAt + intervalMs, TW_MARKET_REFRESH_WINDOW).nextChangeMs <= now;
}

export function useAutoRefresh(
    refresh: () => Promise<void>,
    intervalMs: number,
    updatedAt: number | null,
    key: string,
    enabled: boolean,
): void {
    const market = useTwQueryWindow(TW_MARKET_REFRESH_WINDOW);
    // 呼叫端每次 render 都可能給新的 refresh／updatedAt；放 ref，避免重排計時器
    const refreshRef = useRef(refresh);
    refreshRef.current = refresh;
    const updatedAtRef = useRef(updatedAt);
    updatedAtRef.current = updatedAt;

    const active = enabled && market.open;
    useEffect(() => {
        if (!active) return;
        let alive = true;
        let timer: ReturnType<typeof setTimeout>;
        const schedule = (delay: number) => {
            timer = setTimeout(() => {
                // 等待期間已有人更新過（手動，或另一個同榜面板）：從那一次重新起算
                const wait = (updatedAtRef.current ?? 0) + intervalMs - Date.now();
                if (wait > 0) return schedule(wait);
                void refreshRef.current().finally(() => { if (alive) schedule(intervalMs); });
            }, delay);
        };
        const last = updatedAtRef.current;
        schedule(last === null ? intervalMs : Math.max(0, last + intervalMs - Date.now()));
        return () => { alive = false; clearTimeout(timer); };
    }, [active, intervalMs, key]);

    const afterHours = enabled && !market.open;
    useEffect(() => {
        const last = updatedAtRef.current;
        if (afterHours && last !== null && isRankingStale(last, intervalMs)) void refreshRef.current();
    }, [afterHours, intervalMs, key]);
}
