// src/components/sparkline.tsx — tiny intraday trend line for list rows.
// Canvas-based: live ticks only repaint pixels (no DOM churn), draws are
// rAF-coalesced and DPR-aware. The latest session's 1-minute closes load once
// per product through a module-level cache, only for rows that stay on screen;
// then the live price extends the curve one point a minute. The reference price
// is drawn as a dashed baseline and sets the color.
// 美股只畫最近一個交易日的一般盤（同當日走勢面板）；盤前、盤後、夜盤的成交不接上去。

import { useEffect, useRef, useState } from 'react';
import { queueVisibleLoad, useOnScreen } from '../hooks/use-visible-load';
import { marketTime } from '../lib/display-book';
import { OPEN_GRACE_S, scheduleRetry } from '../lib/history-retry';
import { CLOSE_GRACE, futuresHoursOf, pickIntradayWindow, sessionKindOf, sessionNow, sessionWindowFor } from '../lib/intraday-session';
import { windowQuoteReference } from '../lib/limit-state';
import { getMarketSnapshot } from '../lib/market-snapshot-store';
import { checkQuoteQuota, onQuotaReset } from '../lib/quote-quota';
import { getApiBase } from '../lib/runtime';
import { fetchKbars } from '../lib/shioaji';
import { getQuote } from '../lib/stream';
import { useThemeSettings, themeKey as themeKeyOf } from '../lib/theme-store';
import { realTrade } from '../lib/trial-frame';
import type { ContractBase } from '../lib/types/contract';
import { fetchUsKbars, isUsHistoryUnavailable } from '../lib/us/us-history';
import { usMarketPhase } from '../lib/us/us-session-view';
import { dateStrOffset, nowWallClockUtc, wallClockToUtc } from '../lib/utils/kbars';
import { vars } from '../theme.css';

const MAX_POINTS = 90;
const CACHE_TTL = 5 * 60_000;
/** 一般假日查不到時最多往回找幾天（含春節連假） */
const LOOK_BACK_DAYS = 15;
/** 美股：隔這麼久的成交就是新的交易日 */
const NEW_SESSION_GAP = 6 * 3600;

/** 美股當天沒有資料（假日、剛開盤）時往回幾天：假日接週末也找得到前一個交易日 */
const US_LOOK_BACK_DAYS = 3;

/** 美股查詢失敗後隔多久再查一次；各列錯開，不進台股與 K 線共用的重查節流 */
const US_RETRY_MS = 60_000;

type Session = {
    closes: number[];
    end: number;
    /** 同一商品共用補查，不等前一晚就能先畫凌晨段 */
    head?: Promise<number[] | 'used'>;
    failed?: boolean;
    /** 這個伺服器沒有美股歷史 */
    unsupported?: boolean;
};
type CacheEntry = {
    at: number;
    /** 美股查的交易日；台股空字串 */
    day: string;
    session: Promise<Session>;
    /** final 已收盤且完整；holiday 當天休市。都留到下一個交易日 */
    kept?: 'final' | 'holiday';
    /** 收盤後查的，卻少了收盤那根 */
    short?: boolean;
};
const cache = new Map<string, CacheEntry>();

const isUs = (contract: ContractBase) => contract.region === 'US';
/** 商品所在市場現在的牆鐘秒（台股台北、美股紐約），與 K 棒時間同一種編碼 */
const wallNow = (contract: ContractBase) => sessionNow(sessionKindOf(contract));
/** 台股報價轉成與 K 棒相同的台北牆鐘秒數 */
const quoteTime = (date?: string, time?: string) => marketTime(date, time) / 1000 + 8 * 3600;
/** 串流會把成交另存成連續月別名，換月時別名可能還是舊月份。只讀實際合約。 */
function futuresTrade(contract: ContractBase) {
    if (contract.security_type === 'FUT' && /R[12]$/.test(contract.code) && !contract.target_code) return undefined;
    return realTrade(getQuote(contract.target_code || contract.code));
}

/** 台股 time 那個時段的起點，界線取在休市中間。期貨、選擇權的日盤與夜盤各一段，跨午夜的夜盤算前一天 */
function sessionFrom(contract: ContractBase, time: number): number {
    const midnight = time - (time % 86400);
    const hours = futuresHoursOf(sessionKindOf(contract));
    if (!hours) return midnight;
    const morning = midnight + 6 * 3600;
    const evening = midnight + (hours.dayClose + hours.nightOpen) * 30; // 分鐘，取中間
    return time < morning ? evening - 86400 : time < evening ? morning : evening;
}

/** 曲線最後一點（end）之後已經換了時段：不接在一起 */
const newSession = (contract: ContractBase, end: number, now: number) =>
    end > 0 && (isUs(contract) ? now - end > NEW_SESSION_GAP : sessionFrom(contract, end) !== sessionFrom(contract, now));

/** 美股最近一個已開盤的交易日；只查這一天，一列一次查詢約 390 根 */
function usSessionDay(): string {
    const { phase, date, lastPost } = usMarketPhase(Date.now());
    return phase === 'regular' || phase === 'post' ? date : lastPost;
}

async function fetchUsSession(contract: ContractBase, day: string, lookBack: boolean): Promise<Session> {
    const start = lookBack ? new Date(Date.parse(day) - US_LOOK_BACK_DAYS * 86_400_000).toISOString().slice(0, 10) : day;
    const bars = await fetchUsKbars(contract, start, day);
    const win = pickIntradayWindow('US', bars.map((b) => b.time), 'auto', wallNow(contract));
    const shown = bars.filter((b) => b.close && b.time > win.start && b.time <= win.end + CLOSE_GRACE);
    return { closes: shown.map((b) => b.close), end: shown.at(-1)?.time ?? 0 };
}

async function fetchLatestSession(contract: ContractBase, lookBack: boolean): Promise<Session> {
    // 從前一個平日到明天：涵蓋週末、週一開盤前與期貨夜盤
    const weekday = new Date(nowWallClockUtc() * 1000).getUTCDay();
    const days = lookBack ? LOOK_BACK_DAYS : weekday === 0 ? 2 : weekday === 1 ? 3 : 1;
    const since = dateStrOffset(days);
    const base = getApiBase();
    const k = await fetchKbars(contract, since, dateStrOffset(-1));
    const last = k.datetime[k.datetime.length - 1] ?? '';
    const end = last ? wallClockToUtc(last) : 0;
    const start = sessionFrom(contract, end);
    const closes = k.Close.filter((c, i) => c && wallClockToUtc(k.datetime[i]!) > start);
    // 平日休市時可能只查到前一晚的凌晨段。只補被起日截斷的最新夜盤，不重抓已查過的日期。
    const win = sessionWindowFor(sessionKindOf(contract), end - CLOSE_GRACE);
    if (!closes.length || !win.night || win.start >= wallClockToUtc(since)) return { closes, end };
    const first = wallClockToUtc(k.datetime[0]!);
    if (first < wallClockToUtc(since) || getApiBase() !== base) return { closes, end };
    const day = new Date(win.start * 1000).toISOString().slice(0, 10);
    // fetchKbars 內建退避重試，這裡只縮短單次逾時，不再排一般重查。
    const head = fetchKbars(contract, day, day, { timeoutMs: 2_000 }).catch(() => null).then(async (prev) => {
        if (!prev?.datetime.length) {
            if (getApiBase() === base && await checkQuoteQuota() === 'used') return 'used' as const;
            return [];
        }
        return prev.Close.filter((c, i) => {
            const t = wallClockToUtc(prev.datetime[i]!);
            return c && t > win.start && t < first;
        });
    });
    return { closes, end, head };
}

/** 同代碼的股票與指數、不同伺服器、換月後的連續月各是各的 */
const sourceOf = (contract: ContractBase) =>
    JSON.stringify([getApiBase(), contract.region, contract.security_type, contract.code, contract.target_code]);

const usWindow = (day: string) => sessionWindowFor('US', wallClockToUtc(`${day}T12:00:00`));
/** 確定有開盤的美股交易日（任一檔有當天的 K 棒或成交） */
let usTradedDay = '';

function loadSession(contract: ContractBase, lookBack: boolean): Promise<Session> {
    const source = sourceOf(contract);
    const key = `${source}|${lookBack}`;
    const day = isUs(contract) ? usSessionDay() : '';
    const hit = cache.get(key);
    if (hit && hit.day === day) {
        if (hit.kept === 'holiday' && usTradedDay !== day) return lookBack ? hit.session : loadSession(contract, true);
        if (hit.kept === 'final' || Date.now() - hit.at < CACHE_TTL) return hit.session;
    }
    const session = (day ? fetchUsSession(contract, day, lookBack) : fetchLatestSession(contract, lookBack))
        .catch((e: unknown): Session => ({ closes: [], end: 0, failed: true, unsupported: isUsHistoryUnavailable(e) }));
    const entry: CacheEntry = { at: Date.now(), day, session };
    cache.set(key, entry);
    if (!day) {
        void session.then(({ head }) => head?.then(result => {
            if (result === 'used' && cache.get(key) === entry) cache.delete(key);
        }));
        return session;
    }
    // 已收盤的一般盤不會再變：留到下一個交易日，切換清單不重查
    const win = usWindow(day);
    const closed = wallNow(contract) > win.end + CLOSE_GRACE;
    void session.then(({ closes, end }) => {
        if (!closes.length) return;
        if (end <= win.start) {
            if (cache.get(`${source}|false`)?.kept === 'holiday') entry.kept = 'holiday';
            return;
        }
        usTradedDay = day;
        if (!closed) return;
        // 少了收盤那根：可能還沒發布，晚點再查一次；還是沒有就是提早收盤或沒有成交
        if (end >= win.end || (hit?.day === day && hit.short)) entry.kept = 'final';
        else entry.short = true;
    });
    return session;
}

/** 流量還有、當天卻沒有資料：過了開盤寬限就當休市記住，當天切換清單不重查 */
function keepUsHoliday(contract: ContractBase) {
    const day = usSessionDay();
    const entry = cache.get(`${sourceOf(contract)}|false`);
    if (entry?.day === day && wallNow(contract) > usWindow(day).start + OPEN_GRACE_S) entry.kept = 'holiday';
}

// resolve a vanilla-extract `var(--x)` reference to a concrete color
function cssColor(el: HTMLElement, varRef: string): string {
    if (!varRef.startsWith('var(')) return varRef;
    const name = varRef.slice(4, -1);
    return getComputedStyle(el).getPropertyValue(name).trim() || '#888';
}

export function Sparkline({
    contract,
    last,
    reference,
    width = 64,
    height = 18,
    inheritColor = false,
    stretch = false, // fill the container width
}: {
    contract: ContractBase;
    last?: number; // live price — appended to the series
    reference?: number; // baseline (昨收/參考價)
    width?: number;
    height?: number;
    stretch?: boolean;
    inheritColor?: boolean;
}) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [pts, setPts] = useState<number[]>([]);
    const [resizeSeq, setResizeSeq] = useState(0);
    const theme = useThemeSettings();
    const themeKey = themeKeyOf(theme);
    const lastRef = useRef(last);
    lastRef.current = last;
    const visible = useOnScreen(canvasRef);
    const apiBase = getApiBase();
    const asked = useRef<{ contract: ContractBase } | null>(null);
    /** 曲線最後一點的時間（商品所在市場的牆鐘秒） */
    const end = useRef(0);
    const source = useRef<string>(undefined);
    /** 換月或換伺服器後還留在行情 store 的前一個價格，不畫在新的走勢上 */
    const held = useRef<number>(undefined);
    /** 畫面上那個時段的參考價與最後報價，換時段後還要用 */
    const own = useRef<{ from: number; reference: number; last?: number }>({ from: 0, reference: 0 });

    useEffect(() => {
        setPts([]);
        end.current = 0;
        const next = sourceOf(contract);
        if (source.current !== undefined && source.current !== next) held.current = lastRef.current;
        source.current = next;
        own.current = { from: 0, reference: 0 };
        // extend the curve from live ticks, one close a minute: kbars count against Shioaji's 270/day intraday cap
        let seen = lastRef.current;
        const t = setInterval(() => {
            const v = lastRef.current;
            if (v === undefined || v === seen) return;
            // 第一個價格可能只是晚到的快照，不能當成開盤
            const previous = seen;
            const traded = previous !== undefined;
            seen = v;
            const now = wallNow(contract);
            // 美股只接一般盤：盤前盤後價格變動（換日、快照更新）不是這一段的成交
            if (isUs(contract)) {
                const win = sessionWindowFor('US', now);
                if (now <= win.start || now > win.end + CLOSE_GRACE) return;
                if (traded) usTradedDay = usSessionDay();
            }
            // 開著 App 換了時段（過一夜、週末、期貨日夜盤）：重新畫，不接在上一段後面
            const gap = newSession(contract, end.current, now);
            if (gap && !traded) return;
            const kind = sessionKindOf(contract);
            if (gap && futuresHoursOf(kind)) {
                // 分段界線在休市中間。新盤尚未開，或只是補到開盤前的成交，都不能清掉上一段。
                const win = sessionWindowFor(kind, now);
                // 被擋的價格下分鐘要再判斷，夜盤第一筆可能同價。
                if (now < win.start) { seen = previous; return; }
                const tick = futuresTrade(contract);
                const snapshot = getMarketSnapshot(contract);
                const at = tick && Number(tick.close) === v ? quoteTime(tick.date, tick.time)
                    : snapshot?.close === v ? quoteTime(snapshot.datetime) : NaN;
                if (at < win.start) { seen = previous; return; }
            }
            if (traded) end.current = now;
            setPts((p) => (gap ? [v] : [...p, v]));
        }, 60_000);
        return () => {
            asked.current = null;
            clearInterval(t);
        };
    }, [contract, apiBase]);

    // 第一次看得到才查；之後捲走、捲回都不重查。流量用完沒查到的，恢復後再查一次（#650）
    const [retrySeq, setRetrySeq] = useState(0);
    // 往回多查幾天：連假後第一次查的範圍裡沒有交易日
    const lookBack = useRef(false);
    const stopReset = useRef(() => {});
    useEffect(() => () => { stopReset.current(); lookBack.current = false; }, [contract, apiBase]);
    useEffect(() => {
        if (!visible || asked.current?.contract === contract) return;
        return queueVisibleLoad(async () => {
            // 切走又切回同一商品會共用補查，只有最後一次載入可以接上前段。
            const request = { contract };
            asked.current = request;
            const current = () => asked.current === request && getApiBase() === apiBase;
            const { closes, end: loaded, head, failed, unsupported } = await loadSession(contract, lookBack.current);
            // 沒有資料時留著已經接上的成交
            if (!current()) return;
            const again = () => {
                asked.current = null;
                setRetrySeq((n) => n + 1);
            };
            const afterReset = () => { stopReset.current = onQuotaReset(again); };
            if (!closes.length) {
                if (unsupported) return;
                const quota = await checkQuoteQuota();
                if (!current()) return;
                stopReset.current();
                if (quota === 'used') afterReset();
                else if (lookBack.current) return;
                else if (quota === 'left' && !failed) {
                    // 流量還有，空的就是真的沒有（連假）：直接往回查，不去排 K 線也在用的重查節流
                    if (isUs(contract)) keepUsHoliday(contract);
                    lookBack.current = true;
                    again();
                } else if (isUs(contract)) {
                    const timer = setTimeout(() => { lookBack.current = true; again(); }, US_RETRY_MS * (1 + Math.random()));
                    stopReset.current = () => clearTimeout(timer);
                } else {
                    stopReset.current = scheduleRetry(`spark|${sourceOf(contract)}`, () => { lookBack.current = true; again(); }, afterReset);
                }
                return;
            }
            end.current = loaded;
            setPts(closes);
            // 先釋放可見列的查詢名額。補查回來時不能覆蓋換盤後的新線。
            void head?.then(result => {
                if (!current() || end.current !== loaded) return;
                if (result === 'used') afterReset();
                else if (result.length) setPts(p => result.concat(p));
            });
        }, contract.region);
    }, [contract, apiBase, visible, retrySeq]);

    // stretch mode follows the container width
    useEffect(() => {
        if (!stretch) return;
        const cv = canvasRef.current;
        if (!cv) return;
        const ro = new ResizeObserver(() => setResizeSeq((v) => v + 1));
        ro.observe(cv);
        return () => ro.disconnect();
    }, [stretch]);

    // rAF-coalesced repaint on data / live price / theme / size change
    useEffect(() => {
        const cv = canvasRef.current;
        if (!cv) return;
        if (last !== held.current) held.current = undefined;
        const raf = requestAnimationFrame(() => {
            const stale = newSession(contract, end.current, wallNow(contract));
            // 線還是上一個時段的，傳進來的參考價卻可能已經換新（試撮時）：用那個時段自己的，不知道就不畫參考線
            let base = reference;
            let tail = !stale && Number.isFinite(last) && last !== held.current ? last : undefined;
            if (!isUs(contract) && end.current > 0) {
                const from = sessionFrom(contract, end.current);
                if (!stale) own.current = { from, reference: reference ?? 0, last: tail };
                else {
                    const kind = sessionKindOf(contract);
                    const win = sessionWindowFor(kind, end.current - CLOSE_GRACE);
                    const snapshot = getMarketSnapshot(contract);
                    const saved = own.current.from === from ? own.current : undefined;
                    const tick = futuresHoursOf(kind) ? futuresTrade(contract) : undefined;
                    base = windowQuoteReference(contract, win, { snapshot, tick }) ?? (saved?.reference || undefined);
                    // 收盤那根還沒發布：保留線尾，或用同一盤比 K 棒更新的最後成交補上。
                    if (futuresHoursOf(kind) && end.current < win.end) {
                        tail = saved?.last;
                        let newest = end.current;
                        const at = quoteTime(snapshot?.datetime);
                        if (snapshot?.close && at > newest && at <= win.end + CLOSE_GRACE) {
                            tail = snapshot.close;
                            newest = at;
                        }
                        const traded = quoteTime(tick?.date, tick?.time);
                        if (tick && traded >= newest && traded > end.current && traded <= win.end + CLOSE_GRACE) tail = Number(tick.close);
                        if (!Number.isFinite(tail) || tail === pts.at(-1) || tail === held.current) tail = undefined;
                    }
                }
            }
            const all = tail !== undefined ? [...pts, tail] : pts;
            // downsample at draw time so loaded and appended points stay evenly spaced
            const step = Math.max(1, all.length / MAX_POINTS);
            const data = all.filter((_, i) => i === all.length - 1 || i % step < 1);
            // 這個時段只成交過一筆：畫成平線
            if (data.length === 1 && pts.length) data.push(data[0]!);
            const cssW = stretch ? cv.clientWidth || width : width;
            const cssH = height;
            const dpr = window.devicePixelRatio || 1;
            const pw = Math.max(1, Math.round(cssW * dpr));
            const ph = Math.max(1, Math.round(cssH * dpr));
            if (cv.width !== pw) cv.width = pw;
            if (cv.height !== ph) cv.height = ph;
            const ctx = cv.getContext('2d');
            if (!ctx) return;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, cssW, cssH);
            if (data.length < 2) return;

            let min = Math.min(...data);
            let max = Math.max(...data);
            if (base) {
                min = Math.min(min, base);
                max = Math.max(max, base);
            }
            if (max === min) {
                max += 1;
                min -= 1;
            }
            const pad = (max - min) * 0.08;
            min -= pad;
            max += pad;
            const x = (i: number) => (i / (data.length - 1)) * cssW;
            const y = (v: number) =>
                cssH - ((v - min) / (max - min)) * (cssH - 2) - 1;

            const foreground = inheritColor ? getComputedStyle(cv).color : undefined;
            if (base !== undefined && base > 0) {
                ctx.strokeStyle = foreground ?? cssColor(cv, vars.color.mutedForeground);
                ctx.globalAlpha = 0.55;
                ctx.lineWidth = 0.6;
                ctx.setLineDash([2, 2]);
                ctx.beginPath();
                ctx.moveTo(0, y(base));
                ctx.lineTo(cssW, y(base));
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.globalAlpha = 1;
            }

            // 美股開盤前那一列是昨收、線停在上一個交易日：顏色仍照列上的價格
            const lastV = isUs(contract) && last !== undefined ? last : data[data.length - 1]!;
            const d = lastV - (base || data[0]!);
            ctx.strokeStyle = foreground ?? cssColor(
                cv,
                d > 0 ? vars.color.up : d < 0 ? vars.color.down : vars.color.flat,
            );
            ctx.lineWidth = 1.1;
            ctx.lineJoin = 'round';
            ctx.beginPath();
            data.forEach((v, i) => {
                if (i === 0) ctx.moveTo(x(0), y(v));
                else ctx.lineTo(x(i), y(v));
            });
            ctx.stroke();
        });
        return () => cancelAnimationFrame(raf);
    }, [contract, pts, last, reference, stretch, width, height, themeKey, resizeSeq, inheritColor]);

    return (
        <canvas
            ref={canvasRef}
            style={{
                width: stretch ? '100%' : width,
                height,
                display: 'block',
                flexShrink: stretch ? 1 : 0,
                minWidth: 0,
            }}
        />
    );
}
