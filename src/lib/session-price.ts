// src/lib/session-price.ts — 下單面板用的成交價：不把上一個時段的價當成現價（#674）
import { marketTime } from './display-book';
import { realTrade } from './trial-frame';
import type { Snapshot, SseTick } from './types/market';

type Quote = { tick?: SseTick; lastTrade?: SseTick; bidask?: { date: string; time: string; simtrade?: boolean } } | null | undefined;
type Dated = { date: string; time?: string } | undefined;

/** 開盤前這段時間內的報價（試撮）也表示今天有開盤 */
const LEAD_MS = 15 * 60_000;
const timeOf = (q: Dated) => (q ? marketTime(q.date, q.time) : NaN);
const snapshotTime = (s: Snapshot | undefined) => marketTime(s?.datetime);

/** 沒有日期的當成目前的 */
export const beforeOpen = (q: Dated, opened: number) => timeOf(q) < opened;

/** opened（照時鐘算的開盤）真的有開：收過那之後的報價或快照。國定假日、沒有夜盤的商品都不會有 */
export function sessionOpened(quote: Quote, snapshot: Snapshot | undefined, opened: number): boolean {
    return [timeOf(quote?.tick), timeOf(quote?.bidask), snapshotTime(snapshot)].some(t => t >= opened - LEAD_MS);
}

/**
 * last：最新的價（含試撮），給畫面置中與估值。traded：真正的成交價，給觸價方向與停損停利。
 * 依序用這個時段的即時價、這個時段的快照；都沒有而且已經開盤是 null，還沒開盤就用最近一個時段的。
 */
export function sessionPrices(quote: Quote, snapshot: Snapshot | undefined, opened: number): { last: number | null; traded: number | null } {
    const tick = quote?.tick;
    const real = realTrade(quote);
    const pick = (t: SseTick | undefined): number | null => {
        if (t && !beforeOpen(t, opened)) return Number(t.close) || null;
        if (snapshot && !(snapshotTime(snapshot) < opened)) return snapshot.close || null;
        if (sessionOpened(quote, snapshot, opened)) return null;
        return (snapshotTime(snapshot) > timeOf(t) ? snapshot?.close : Number(t?.close) || snapshot?.close) || null;
    };
    // 試撮中還沒有成交：沒有成交價
    return { last: pick(tick), traded: tick && !real && !beforeOpen(tick, opened) ? null : pick(real) };
}
