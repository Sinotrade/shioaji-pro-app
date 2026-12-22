// src/lib/exchange-clock.ts — 交易所時間：用即時行情量出電腦時鐘差多少
//
// 行情帶交易所時間，收到時一定已經過了那一刻，所以「行情時間 − 電腦時間」只會
// 比真正的差距小（差在傳輸時間）。取最近一分鐘最大的值，就最接近真正的差距。
// 電腦慢：一筆就能確定；但一筆比目前量到的快超過 5 分鐘，可能是那筆的時間錯了，
// 也要連續三秒都一樣。電腦快：一筆舊行情看起來也是這樣，要連續三秒的行情
// 都差一樣多才採用。還沒量到時照電腦時間。

/** 行情與回報上的台北時間 */
export interface QuoteTime { date?: string; time?: string }

const WINDOW_MS = 60_000, BUCKET_MS = 1_000, SPAN_MS = 3_000, AGREE_MS = 1_500, SAMPLE_MS = 200;
/** 一筆就採用時，最多往前調這麼多 */
const JUMP_MS = 5 * 60_000;
/** 差更多的不是時鐘問題（日期不同、重播） */
const MAX_OFFSET_MS = 6 * 3600_000;

let offset = 0;
let sampledAt = 0;
let buckets: { at: number; best: number }[] = [];

/** 行情的交易所時間（epoch ms）；沒有完整日期與時間 → null */
export function quoteTimeMs(q: QuoteTime | null | undefined): number | null {
    const m = /^(\d{4})[-/]?(\d\d)[-/]?(\d\d) (\d\d):(\d\d):(\d\d)(?:\.(\d{1,3}))?/.exec(`${q?.date} ${q?.time}`);
    return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]! - 8, +m[5]!, +m[6]!, +(m[7] ?? '0').padEnd(3, '0')) : null;
}

/** 收到一筆即時台股、期貨行情（每筆都會呼叫，0.2 秒最多算一次）。 */
export function noteQuoteTime(q: QuoteTime, now = Date.now()): void {
    if (now >= sampledAt && now - sampledAt < SAMPLE_MS) return;
    const at = quoteTimeMs(q);
    if (at === null || Math.abs(at - now) > MAX_OFFSET_MS) return;
    sampledAt = now;
    const sample = at - now;
    buckets = buckets.filter(b => b.at <= now && now - b.at < WINDOW_MS);
    const last = buckets.at(-1);
    if (last && now - last.at < BUCKET_MS) last.best = Math.max(last.best, sample);
    else buckets.push({ at: now, best: sample });
    const agreed = (best: number) => {
        const agree = buckets.filter(b => Math.abs(best - b.best) <= AGREE_MS);
        return agree.length >= 3 && agree.at(-1)!.at - agree[0]!.at >= SPAN_MS;
    };
    const usable = buckets.map(b => b.best).filter(best => best - offset <= JUMP_MS || agreed(best));
    if (!usable.length) return;
    const best = Math.max(...usable);
    if (best >= offset || agreed(best)) offset = best;
}

/** 現在的交易所時間（epoch ms） */
export const exchangeNow = (): number => Date.now() + offset;
