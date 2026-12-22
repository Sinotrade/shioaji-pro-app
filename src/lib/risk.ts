// src/lib/risk.ts — kill-switch risk controls. Every order path calls
// checkOrderAllowed() before sending; the manual lock blocks every order,
// the daily-loss limit blocks new entries (a close of what is held still
// goes out, #478).

import { useSyncExternalStore } from 'react';
import { isOddLot, riskLots } from './odd-lot';
import { secretMoney } from './privacy';
import type { ManualExitCheck } from './conditional/exit-intent';
import type { StockOrderLot } from './types/order';

export interface RiskSettings {
    enabled: boolean; // master switch for the rules below
    maxQty: number; // per-order quantity cap (0 = unlimited)
    maxDailyLoss: number; // positive number, TWD (0 = unlimited)
    locked: boolean; // manual kill switch — blocks ALL orders
    escCancelAll: boolean; // Esc×2 cancels all working orders — opt-in
    confirmManualOrders: boolean; // 手動下單前跳可視化委託確認 — opt-in
    orderLineLock: boolean; // 圖上委託線鎖定：不能拖曳改價 — opt-in
}

const STORAGE_KEY = 'sj-pro-risk';

function load(): RiskSettings {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            const s = JSON.parse(raw) as Partial<RiskSettings>;
            return {
                enabled: !!s.enabled,
                maxQty: Number(s.maxQty) || 0,
                maxDailyLoss: Number(s.maxDailyLoss) || 0,
                locked: !!s.locked,
                escCancelAll: !!s.escCancelAll,
                confirmManualOrders: !!s.confirmManualOrders,
                orderLineLock: !!s.orderLineLock,
            };
        }
    } catch {
        // defaults
    }
    return {
        enabled: false,
        maxQty: 0,
        maxDailyLoss: 0,
        locked: false,
        escCancelAll: false,
        confirmManualOrders: false,
        orderLineLock: false,
    };
}

let settings = load();
let dailyPnl = 0; // fed by App from position/margin polling
let dailyPnlKnown = false; // the App has read positions and margin at least once
const listeners = new Set<() => void>();

// cross-window sync — popouts share localStorage but not module state;
// without this, toggling the kill switch or the Esc-Esc hotkey in one
// window never reaches already-open popout windows.
window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
        settings = load();
        emit();
    }
});

function emit() {
    listeners.forEach((l) => l());
}

export function setRiskSettings(next: Partial<RiskSettings>) {
    settings = { ...settings, ...next };
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
        // 配額滿時本視窗照樣生效，只是重開後不保留。
    }
    emit();
}

/** `known`: computed from positions and margin the App has actually read (0 before that is not a PnL). */
export function reportDailyPnl(pnl: number, known = true) {
    if (pnl !== dailyPnl || known !== dailyPnlKnown) {
        dailyPnl = pnl;
        dailyPnlKnown = known;
        emit();
    }
}

export function getDailyPnlKnown(): boolean {
    return dailyPnlKnown;
}

/** Every change of the settings or the daily PnL (also from other windows). */
export function subscribeRiskSettings(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function getRiskSettings(): RiskSettings {
    return settings;
}

export function getDailyPnl(): number {
    return dailyPnl;
}

export function useRiskSettings(): RiskSettings {
    return useSyncExternalStore(subscribeRiskSettings, getRiskSettings);
}

/** The daily-loss limit is reached: entries are blocked (closes still go out, #478). */
export function dailyLossLimitReached(): boolean {
    return settings.enabled && settings.maxDailyLoss > 0 && dailyPnl <= -settings.maxDailyLoss;
}

/** #478 How a position can still be closed while the daily-loss limit blocks entries. */
export const LOSS_LIMIT_EXIT_HOW = '平倉不受此限：期貨反向或平倉、賣出持有的現股、買進回補今日當沖先賣，數量不超過可平倉量即可送出';

function dailyLossText(quantity: number, exit: ManualExitCheck | null | undefined): string {
    // 這段文字會進 toast 與通知中心：開啟遮金額時不顯示金額，之後才開也會重遮（#268）
    const head = `當日虧損 ${secretMoney(Math.round(dailyPnl))} 已達上限 -${secretMoney(settings.maxDailyLoss)}，新倉下單封鎖`;
    if (!exit) return `${head}。${LOSS_LIMIT_EXIT_HOW}（請用下單面板、閃電下單或持倉的平倉鈕）`;
    const u = exit.unit;
    const q = (n: number) => secretMoney(`${n} ${u}`);
    switch (exit.reason) {
        case 'unknown':
            return `${head}。持倉或委託尚未確認，無法判斷這筆是否為平倉，暫不放行；請等持倉與委託更新完成後再送。${LOSS_LIMIT_EXIT_HOW}`;
        case 'credit':
            return `${head}。這裡的融資、融券與當沖先賣不算平倉；融資、融券持倉請用持倉的「平」。${LOSS_LIMIT_EXIT_HOW}`;
        case 'octype':
            return `${head}。期貨倉別「新倉」「當沖」不算平倉，平倉請把倉別改成自動或平倉`;
        case 'mixed':
            return `${head}。這檔持倉含信用部位或多空並存，無法判斷為平倉。${LOSS_LIMIT_EXIT_HOW}`;
        case 'over': {
            const room = exit.room ?? 0;
            const working = exit.working ?? 0;
            if (room <= 0 && working > 0) {
                return `${head}。可平倉量已被在場上同方向的委託（${q(working)}）佔用，這筆整筆視為新倉；要平倉請先刪除或減量那些委託`;
            }
            const taken = working > 0 ? `（已扣掉在場上同方向委託 ${q(working)}）` : '';
            return `${head}。本筆 ${q(quantity)} 超過可平倉量 ${q(room)}${taken}，整筆視為新倉；把數量改成 ${q(room)} 以內即可平倉`;
        }
        default:
            return `${head}。這筆沒有可平掉的部位，屬於新倉。${LOSS_LIMIT_EXIT_HOW}`;
    }
}

// returns an error message when the order must be blocked, null when OK.
// maxQty is set in 張／口; odd lots (股) are compared as a fraction of 張.
// `exit` (#478): whether the order only closes what is held (exit-intent
// `manualExitCheck`), read only when the daily-loss limit is reached; the
// limit lets a close through. Without it the order is an entry.
export function checkOrderAllowed(quantity: number, orderLot?: StockOrderLot | string | null,
    exit?: () => ManualExitCheck | null): string | null {
    if (settings.locked) {
        return '風控鎖啟動中 — 所有下單已封鎖';
    }
    if (!settings.enabled) return null;
    if (settings.maxQty > 0 && riskLots(quantity, orderLot) > settings.maxQty) {
        return isOddLot(orderLot)
            ? `超過單筆上限 ${settings.maxQty} 張（本筆 ${quantity} 股）`
            : `超過單筆上限 ${settings.maxQty}（本筆 ${quantity}）`;
    }
    if (dailyLossLimitReached()) {
        const check = exit?.() ?? null;
        if (check?.role === 'exit') return null;
        return dailyLossText(quantity, check);
    }
    return null;
}

/**
 * 美股（H 帳戶）下單的風控：只套用風控鎖（Kill Switch）。
 * 單筆上限以張／口設定、日虧上限以 TWD 台股損益計算，幣別與單位都不同，
 * 不套用到美股（設定頁有註明）。
 */
export function checkUsOrderAllowed(): string | null {
    if (settings.locked) return '風控鎖啟動中 — 所有下單已封鎖';
    return null;
}
