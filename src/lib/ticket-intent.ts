// src/lib/ticket-intent.ts — 別的面板把一檔「帶進下單匣」：換盤別（例如盤中零股）、帶價格與方向
//
// 只帶參數、不送單：下單匣換到同一檔時套用一次，之後照常由使用者在下單匣確認送出。
// 有效時間很短（下單匣通常幾百毫秒內就會換到那一檔），過期的不套用，
// 免得之後自己切到同一檔時，被很久以前按的價格蓋掉。

import { useSyncExternalStore } from 'react';
import type { StockOrderLot } from './types/order';

export interface TicketIntent {
    code: string;
    /** 盤別（股票才有；期貨、權證不換） */
    lot?: StockOrderLot;
    /** 限價；沒有就照下單匣自己的帶價 */
    price?: number;
    action?: 'Buy' | 'Sell';
    seq: number;
    /** 發出的時間（ms） */
    at: number;
}

export const TICKET_INTENT_TTL_MS = 5000;

let current: TicketIntent | null = null;
const listeners = new Set<() => void>();

/** 帶進下單匣（不送單） */
export function sendToTicket(intent: Omit<TicketIntent, 'seq' | 'at'>, now: number = Date.now()): void {
    current = { ...intent, seq: (current?.seq ?? 0) + 1, at: now };
    listeners.forEach((l) => l());
}

/** 下單匣看自己這一檔有沒有被帶東西進來 */
export function useTicketIntent(code: string | null): TicketIntent | null {
    return useSyncExternalStore(
        (l) => {
            listeners.add(l);
            return () => listeners.delete(l);
        },
        () => (current && code !== null && current.code === code ? current : null),
    );
}

/** 還在有效時間內 */
export function freshTicketIntent(intent: TicketIntent | null, now: number = Date.now()): intent is TicketIntent {
    return !!intent && now - intent.at >= 0 && now - intent.at <= TICKET_INTENT_TTL_MS;
}

/** 測試用 */
export function __resetTicketIntent(): void {
    current = null;
}
