// src/lib/chart-live-bars.ts — 即時成交併進 K 棒（K 線面板台股、美股共用）
//
// 規則：
// - 成交落在比尾端新的桶 → 開新的一根
// - 落在尾端那一桶 → 更新尾端
// - 落在比尾端舊的桶（亂序、晚到）→ 丟掉，尾端與舊 K 棒都不動。舊 K 棒
//   多半來自歷史、已含這筆成交，改它會改錯收盤、重複算量，指標也不會重算
// - 歷史載入期間收到的成交先暫存；歷史回來後先在記憶體併成 K 棒，再一次
//   畫出（不逐筆更新圖表）。暫存滿了就標 overflow，由呼叫端重抓歷史

import type { ChartTrade } from './chart-trade';
import type { Candle } from './types/market';

export type MergeResult = { kind: 'new' | 'tail'; bar: Candle } | null;

/** 只有只加量成交的 K 棒（價格是借前一根收盤的）；第一筆算價的成交到了就改用它的價格 */
const unpricedBars = new WeakSet<Candle>();

/**
 * bars 是畫在圖上的 K 棒（依時間排序，新開的一根會 push 進去）；tail 是
 * 目前最新一根。barTime 是成交所屬 K 棒的標籤。比 tail 舊回 null。
 */
export function mergeTradeIntoBars(
    bars: Candle[],
    tail: Candle | null,
    barTime: number,
    price: number,
    volume: number,
    volumeOnly = false,
): MergeResult {
    // 只加量的成交（美股零股等）：價格沿用最新一根的收盤；還沒有 K 棒就不畫
    if (volumeOnly) {
        if (!tail) return null;
        price = tail.close;
    }
    if (!Number.isFinite(barTime) || !Number.isFinite(price)) return null;
    if (!tail || barTime > tail.time) {
        const bar: Candle = { time: barTime, open: price, high: price, low: price, close: price, volume };
        // 只加量的成交開的這根先借前一根的收盤當價，還不是這一桶的價格
        if (volumeOnly) unpricedBars.add(bar);
        bars.push(bar);
        return { kind: 'new', bar };
    }
    if (barTime < tail.time) return null;
    if (!volumeOnly && unpricedBars.delete(tail)) {
        // 這一桶第一筆算價的成交：開高低收從它開始（伺服器 K 棒也是），借來的收盤不留在高低裡
        tail.open = tail.high = tail.low = tail.close = price;
        tail.volume += volume;
        return { kind: 'tail', bar: tail };
    }
    tail.high = Math.max(tail.high, price);
    tail.low = Math.min(tail.low, price);
    tail.close = price;
    tail.volume += volume;
    return { kind: 'tail', bar: tail };
}

export const PENDING_TRADE_LIMIT = 50_000;

/** 歷史載入期間暫存的成交；滿了標 overflow（之後的成交沒記到，要重抓歷史） */
export interface PendingTrades {
    key: string;
    trades: ChartTrade[];
    overflow: boolean;
}

export function emptyPending(key = ''): PendingTrades {
    return { key, trades: [], overflow: false };
}

/** 暫存一筆；超過上限回 false 並標 overflow */
export function pushPending(p: PendingTrades, trade: ChartTrade, limit = PENDING_TRADE_LIMIT): boolean {
    if (p.trades.length >= limit) {
        p.overflow = true;
        return false;
    }
    p.trades.push(trade);
    return true;
}

/**
 * 把暫存的成交併進 bars（只動記憶體，不碰圖表）。coveredLabel 是歷史最後
 * 一根 1 分 K 的標籤：1 分 K 標籤 ≤ 它的成交已含在歷史裡，跳過；沒有歷史
 * 時傳 -Infinity。minuteLabel、barTime 由呼叫端給（時段、聚合週期）；
 * barTime 回 null 表示這筆不入圖（例如只看日盤時的夜盤成交）。
 * 回傳最新一根（沒有就 null）。
 */
export function mergePendingTrades(
    bars: Candle[],
    trades: readonly ChartTrade[],
    coveredLabel: number,
    minuteLabel: (t: number) => number,
    barTime: (label: number, t: number) => number | null,
): Candle | null {
    let tail = bars[bars.length - 1] ?? null;
    for (const tr of trades) {
        const label = minuteLabel(tr.time);
        if (!(label > coveredLabel)) continue;
        const bt = barTime(label, tr.time);
        if (bt === null) continue;
        const r = mergeTradeIntoBars(bars, tail, bt, tr.price, tr.volume, tr.volumeOnly);
        if (r) tail = r.bar;
    }
    return tail;
}

// ---- 即時 K 棒的量：累計量（total_volume）前後兩筆的差（#555） ----
//
// 逐筆加總會少算：台股 SSE 端落後時伺服器會丟掉成交（不另外通知）；美股預設訂的
// `Tick`（TICL）不含零股與特殊條件成交，量可以差到十幾倍。total_volume 是交易所的
// 完整累計量，這一筆和上一筆的差＝這段時間所有計量成交，與伺服器 1 分 K 的量同一個來源。
// 價格（開高低收）照舊逐筆。
//
// - 沒有累計量（0、缺）：用這一筆自己的量，下一筆重新記基準（晚到的回 null）
// - 第一筆、scope 換了（換盤別、換日、重新連線）、或離上一筆超過 LIVE_VOLUME_MAX_GAP_SEC：
//   先記基準，用自己的量 — 不把累計整包、斷線或很久以前的量算進這一根
// - 累計變大：用差
// - 累計沒變：重複送的 → 0
// - 累計變小、時間比上一筆新：換日或換盤歸零 → 重新記基準、用自己的量
// - 時間比上一筆舊、累計沒變大（亂序晚到，量已含在之前的差裡；別的盤別晚到的成交）：
//   回 null，這筆不入圖、基準不動
//
// 已知限制：差算進收到這一筆的那根 K 棒；中間沒收到的成交如果在前一分鐘，會算到這一分鐘
// （最多 LIVE_VOLUME_MAX_GAP_SEC 秒內的量），「更新歷史」會分回正確的分鐘。

/** 離上一筆超過這麼久就不用差（中間的量多半屬於更早的 K 棒） */
export const LIVE_VOLUME_MAX_GAP_SEC = 60;

export interface CumulativeVolume {
    total: number;
    /** 上一筆的時間（秒，只拿來比先後與間隔） */
    time: number;
    scope: string;
}

export function emptyCumulativeVolume(): CumulativeVolume {
    return { total: 0, time: -Infinity, scope: '' };
}

/** 這一筆成交要算進 K 棒的量（會更新 state）；null＝亂序晚到，這筆不入圖。time 單位是秒 */
export function liveTradeVolume(state: CumulativeVolume, total: number | undefined, volume: number, time: number, scope: string): number | null {
    const own = volume > 0 ? volume : 0;
    const late = time < state.time;
    if (total === undefined || !(total > 0) || !Number.isFinite(total)) {
        // 晚到的：量多半已含在之前的差裡。基準留著擋晚到的，下一筆重新記（scope 換成記號）
        if (late && state.total > 0) return null;
        if (state.total > 0) state.scope = REBASE;
        if (!late) state.time = time;
        return own;
    }
    if (state.total > 0) {
        if (late && total <= state.total) return null;
        if (state.scope === scope && !(total >= state.total && time - state.time > LIVE_VOLUME_MAX_GAP_SEC)) {
            if (total > state.total) {
                const delta = total - state.total;
                state.total = total;
                if (time > state.time) state.time = time;
                return delta;
            }
            if (total === state.total) {
                if (time > state.time) state.time = time;
                return 0;
            }
            if (!(time > state.time)) return null;
        } else if (late) return null;
    }
    state.total = total;
    state.time = time;
    state.scope = scope;
    return own;
}

/** 沒有累計量的一筆之後：下一筆重新記基準（不會是真的 scope） */
const REBASE = '\u0000rebase';
