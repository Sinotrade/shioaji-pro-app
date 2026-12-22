// src/lib/trial-frame.ts：試撮（交易所模擬撮合的揭示）不是成交。整股與零股是兩個市場，各自拿自己的行情來問。
// 盤中零股從 2026-12-07 起 08:30～09:00 每 5 秒試撮一次（證交所公告）。
// 只看交易所的旗標（simtrade），不看時鐘：延後開盤的股票 09:00 之後還在試撮（實際記錄 09:02:03 才第一筆成交）。

import type { SseTick } from './types/market';

type Frame = { simtrade?: boolean; date?: string; time?: string };
/** stream 的 QuoteState 相容；測試與鋪單基準價只給用得到的欄位 */
interface TrialQuote<T extends Frame> { tick?: T; lastTrade?: T; bidask?: Frame }

export function isTrialFrame(frame: Frame | null | undefined): boolean {
    return !!frame?.simtrade;
}

/** 最後一筆真正的成交；現在是試撮就用同一天稍早的成交，沒有就是 undefined */
export function realTrade<T extends Frame = SseTick>(quote: TrialQuote<T> | null | undefined): T | undefined {
    const tick = quote?.tick;
    if (!tick || !isTrialFrame(tick)) return tick;
    const last = quote?.lastTrade;
    return last && last.date === tick.date ? last : undefined;
}

/** 正在試撮時的試撮揭示；五檔已經是試撮之後的真行情（開盤後還沒有成交）就不算 */
export function trialTick<T extends Frame = SseTick>(quote: TrialQuote<T> | null | undefined): T | undefined {
    const tick = quote?.tick;
    if (!tick || !isTrialFrame(tick)) return undefined;
    const book = quote?.bidask;
    const at = (f: Frame) => `${f.date ?? ''} ${f.time ?? ''}`;
    return book && !isTrialFrame(book) && at(book) > at(tick) ? undefined : tick;
}
