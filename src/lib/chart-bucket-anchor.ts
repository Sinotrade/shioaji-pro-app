// src/lib/chart-bucket-anchor.ts — N 分 K 的起算點（#421）：整點對齊或從開盤起算。
//
// 整點對齊（clock，預設）：每天 00:00 牆鐘起每 N 分切一根（utils/kbars barTimeOfLabel，#444）。
// 從開盤起算（session）：每個時段從開盤起每 N 分切一根，最後一根截到收盤：
//   - 期貨／選擇權：日盤 08:45、夜盤 15:00（跨午夜不重新起算，到 05:00）
//   - 股票、權證、指數：09:00（收盤定盤 13:31–13:33 併進最後一根）
//   - 美股：各盤別從自己的開盤起算 — 夜盤 21:00（到 04:00）、盤前 04:00、一般盤 09:30、盤後 16:00
// 日盤較長的期貨／選擇權（匯率、黃金、原油，08:45–16:15）時段表沒有正確時間，照整點對齊。
// 不在任何時段內的標籤也照整點對齊，不丟資料。1 分 K、日 K 不受影響。
// 偏好本身（全域 sj-pro-chart-bucket-anchor）在 chart-interval.ts，和其他 K 線全域偏好放一起。
//
// 標籤一律是 1 分 K 的收盤時間（close-label-right，牆鐘當 UTC 編碼）；N 分 K 的標籤也是收盤時間。

import {
    CLOSE_GRACE,
    hasNightSession,
    isUsSessionKind,
    sessionWindowFor,
    supportsSessionSplit,
    type SessionContractLike,
    type SessionKind,
} from './intraday-session';
import { usSessionFrame } from './us/us-quotes';
import { barTimeOfLabel } from './utils/kbars';

export type ChartBucketAnchor = 'clock' | 'session';

const H = 3600;
const DAY = 86400;

/**
 * 這張圖實際要用的「從開盤起算」時段種類；null＝整點對齊。
 * 偏好是 session 而商品沒有可靠的時段表（日盤較長的期貨／選擇權）時也回 null。
 */
export function bucketAnchorKind(
    anchor: ChartBucketAnchor,
    kind: SessionKind,
    contract: SessionContractLike,
): SessionKind | null {
    if (anchor !== 'session') return null;
    if (isUsSessionKind(kind)) return kind;
    if (hasNightSession(kind) && !supportsSessionSplit(contract)) return null;
    return kind;
}

interface Frame {
    start: number; // 開盤（標籤空間不含）
    end: number; // 收盤（最後一個標籤，含）
}

function usFrame(label: number): Frame | null {
    const tod = label - Math.floor(label / DAY) * DAY;
    if (tod > 4 * H && tod <= 9.5 * H) return usSessionFrame('PreMarket', label);
    if (tod > 9.5 * H && tod <= 16 * H) return usSessionFrame('Regular', label);
    // 盤後 16:00–20:00，收盤寬限內的標籤併進最後一根；之後到 21:00 是維護暫停，不在任何時段
    if (tod > 16 * H && tod <= 20 * H + CLOSE_GRACE) return usSessionFrame('AfterHours', label);
    if (tod > 20 * H && tod <= 21 * H) return null;
    return usSessionFrame('Overnight', label);
}

function twFrame(kind: SessionKind, label: number): Frame | null {
    const w = sessionWindowFor(kind, label);
    if (label > w.start && label <= w.end) return w;
    // 收盤後寬限內的標籤（定盤）併進剛收的時段
    const p = sessionWindowFor(kind, label - CLOSE_GRACE);
    if (label > p.end && label <= p.end + CLOSE_GRACE) return p;
    return null;
}

/**
 * 1 分 K 標籤 → N 分 K／日 K 的標籤。anchorKind 為 null 時同 barTimeOfLabel（整點對齊）；
 * 有值時 2–240 分 K 從該時段開盤起算：`開盤 + ceil((標籤 − 開盤) / N) × N`，不超過收盤。
 */
export function anchoredBarTime(
    anchorKind: SessionKind | null,
    label: number,
    minutes: number,
    dayShiftSec = 0,
): number {
    if (anchorKind === null || minutes <= 1 || minutes >= 1440) return barTimeOfLabel(label, minutes, dayShiftSec);
    const f = isUsSessionKind(anchorKind) ? usFrame(label) : twFrame(anchorKind, label);
    if (!f) return barTimeOfLabel(label, minutes, dayShiftSec);
    const bucketSec = minutes * 60;
    return Math.min(f.start + Math.ceil((label - f.start) / bucketSec) * bucketSec, f.end);
}
