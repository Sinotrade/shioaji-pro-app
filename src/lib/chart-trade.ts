// src/lib/chart-trade.ts — 即時成交 → 圖表時間（K 線、走勢共用）
//
// 一筆成交進圖前要做的事都在這裡，兩種圖表用同一套入口：
// - 時間：牆鐘編碼秒數，保留小數秒（台股台北、美股紐約）
// - 時段：美股只收選定盤別的成交（看 session；一般盤＝一般盤＋收盤競價，見
//   us-chart-session usSessionAcceptsTrade）
// - 價格：美股只用一般成交（TICL）算開高低收；完整成交多出來的零股、特殊條件
//   成交只加量（volumeOnly），與伺服器 1 分 K 的定義一致
// - 分鐘標籤（K 棒結束時間）：
//   · 美股：close-label-right（ceil）；09:30 開盤那一刻歸 09:31，收盤後
//     CLOSE_GRACE 內（16:00:01 的 closing cross）歸 16:00。美股時段固定
//     09:30–16:00，收盤時間一定知道。其他盤別（全時段、盤前、盤後、夜盤）
//     見 usKindMinuteLabel
//   · 美股日 K：交易日在美東 21:00 換日，夜盤 21:00–24:00 歸下一個交易日
//   · 台股 K 線：沿用 main 的 [m, m+60) → m+60（kbars.ts 的慣例；與 21391
//     歷史比對，盤中整秒成交如 TXF 09:36:00.000000 歸 09:37）。不做收盤
//     夾回 — 期/選有日盤到 16:15 的商品（TGF、GDF、RHF…），SessionKind
//     不知道個別合約的收盤時間
//   · 台股走勢：沿用 main 的 tickBucket（在走勢元件內，依當段時段框架）
// - N 分 K／日 K：美股由分鐘標籤聚合（與 utils/kbars.aggregate 同一套）；
//   台股照 main（N 分 floor+N、日 K 依成交時間的日期）。
//   N 分 K 的起算點（整點對齊／從開盤起算，#421）由 anchorKind 決定，見 chart-bucket-anchor

import { anchoredBarTime } from './chart-bucket-anchor';
import { isUsSessionKind, sessionWindowFor, type SessionKind } from './intraday-session';
import { usSessionAcceptsTrade, type UsChartSession } from './us/us-chart-session';
import { isUsRegularTrade, isUsTiclTrade, nyWallClockSec, US_TRADING_DAY_SHIFT_SEC, usMinuteLabel, usSessionFrame, type UsTickMeta } from './us/us-quotes';
import { barTimeOfLabel, wallClockToUtcPrecise } from './utils/kbars';

export interface ChartTrade {
    /** 牆鐘編碼秒數（含小數秒） */
    time: number;
    price: number;
    volume: number;
    /** 只加量、不動開高低收（美股完整成交裡的零股、特殊條件成交；見 isUsTiclTrade） */
    volumeOnly?: boolean;
}

// 同一筆成交，每張收逐筆的 K 線都會換算一次時間（#555）：記住上一筆的結果
const lastTwTime = { date: '', time: '', t: NaN };

/** 台股（行情 store 的 tick／指數 quote）：date＋time 字串，time 可帶小數秒 */
export function twChartTrade(date: string, time: string, price: number, volume: number): ChartTrade | null {
    const m = lastTwTime;
    if (time !== m.time || date !== m.date) {
        m.t = wallClockToUtcPrecise(`${date}T${time}`);
        m.date = date;
        m.time = time;
    }
    const t = m.t;
    if (!Number.isFinite(t) || !Number.isFinite(price)) return null;
    return { time: t, price, volume: Number.isFinite(volume) ? volume : 0 };
}

/**
 * 美股逐筆：用 µs 時間。只收選定盤別的成交（看 session，見 usSessionAcceptsTrade）：
 * 一般盤圖只收一般盤＋收盤競價。其餘回 null
 */
export function usChartTrade(meta: Pick<UsTickMeta, 'ts' | 'tsUs' | 'session' | 'price' | 'volume' | 'updatesLast' | 'oddLot'>, pick: UsChartSession = 'regular'): ChartTrade | null {
    const t = nyWallClockSec(meta.tsUs !== undefined ? meta.tsUs / 1000 : meta.ts);
    const price = Number(meta.price);
    if (!Number.isFinite(t) || !Number.isFinite(price) || !(meta.volume > 0)) return null;
    if (!usSessionAcceptsTrade(pick, meta.session, t)) return null;
    // 延長時段的成交夾進自己盤別的框架：界線上晚到／早到的成交（夜盤 04:00:05、
    // 盤前 09:30:00.5）在全時段也歸自己盤別的最後／第一根，和單一盤別的框架
    // 同一個標籤。一般盤與收盤競價照 usMinuteLabel
    if (pick !== 'regular' && !isUsRegularTrade(meta.session, t)
        && (meta.session === 'Overnight' || meta.session === 'PreMarket' || meta.session === 'AfterHours')) {
        const f = usSessionFrame(meta.session, t);
        const clamped = Math.min(Math.max(t, f.start), f.end - 0.001);
        if (clamped !== t) return usTrade(meta, clamped, price);
    }
    return usTrade(meta, t, price);
}

function usTrade(meta: Pick<UsTickMeta, 'session' | 'volume' | 'updatesLast' | 'oddLot'>, t: number, price: number): ChartTrade {
    // 與伺服器 1 分 K 同定義：價格只看一般成交（TICL），零股與特殊條件成交只加量
    return isUsTiclTrade(meta) ? { time: t, price, volume: meta.volume } : { time: t, price, volume: meta.volume, volumeOnly: true };
}

/**
 * 美股成交在這種時段框架的 1 分 K 標籤（含開盤／收盤夾回）：一般盤照
 * usMinuteLabel；全時段是連續的框架，照延長時段的規則；盤前、盤後、夜盤
 * 再夾進自己的框架（開盤那一刻歸第一根，收盤寬限內的晚到成交歸最後一根）
 */
export function usKindMinuteLabel(kind: SessionKind, t: number): number {
    if (kind === 'US') return usMinuteLabel(t, false);
    const label = usMinuteLabel(t, true);
    if (kind === 'US_ALL') return label;
    const w = sessionWindowFor(kind, t);
    return Math.min(Math.max(label, w.start + 60), w.end);
}

/** 台股 K 線的 1 分 K 標籤（main 慣例：[m, m+60) → m+60） */
export function twCandleMinuteLabel(t: number): number {
    return Math.floor(t / 60) * 60 + 60;
}

/** K 線：成交所屬的 1 分 K 標籤（「僅日盤」判斷、載入期間的涵蓋判斷用） */
export function candleMinuteLabel(kind: SessionKind, t: number): number {
    if (isUsSessionKind(kind)) return usKindMinuteLabel(kind, t);
    return twCandleMinuteLabel(t);
}

/** 1 分 K 標籤 → N 分 K／日 K 的標籤（與 aggregate 相同；定義在 utils/kbars） */
export { barTimeOfLabel };

/**
 * K 線：成交所屬的 K 棒標籤。anchorKind：從開盤起算時的時段種類（chart-bucket-anchor 的
 * bucketAnchorKind），null／不給＝整點對齊；歷史 aggregate 要傳同一個值，兩邊才對得起來
 */
export function candleBarTime(kind: SessionKind, t: number, minutes: number, anchorKind: SessionKind | null = null): number {
    if (isUsSessionKind(kind)) return anchoredBarTime(anchorKind, usKindMinuteLabel(kind, t), minutes, US_TRADING_DAY_SHIFT_SEC);
    // 台股：日 K 依成交時間的日期；N 分 K 用成交所屬的 1 分 K 標籤分桶（與 aggregate 同一個函式，自訂 N 也對得起來）
    if (minutes >= 1440) return Math.floor(t / 86400) * 86400;
    return anchoredBarTime(anchorKind, twCandleMinuteLabel(t), minutes);
}
