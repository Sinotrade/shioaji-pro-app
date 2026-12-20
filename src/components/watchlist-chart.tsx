import { RotateCcw } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { fetchChartHistory, nextChartHistoryRevision } from '../lib/chart-history';
import { contractLinkKey } from '../lib/contract-key';
import { hasNightSession, isUsChartTrade, sessionKindOf, supportsSessionSplit, type SessionKind } from '../lib/intraday-session';
import { getApiBase } from '../lib/runtime';
import type { ContractInfo } from '../lib/types/contract';
import type { Candle, SseIndexQuote, SseTick } from '../lib/types/market';
import { nyWallClockSec } from '../lib/us/us-quotes';
import { dateStrOffset, kbarsToCandles, wallClockToUtcPrecise } from '../lib/utils/kbars';
import { chartPoints, dailyBars, dayStart, fitAxis, liveMinute, nightEnd, timeAxis, sessionStart, type AxisLabel, type SessionPrices } from '../lib/watchlist-chart';
import { vars } from '../theme.css';
import { AsyncStatus } from './async-status';
import { Tool } from './watchlist-view';
import * as css from './watchlist.css';

// 一份觀察器批次處理捲動、分區與縮放。離開視窗就不畫，歷史與即時資料留著。
const targets = new Map<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;
function observeVisible() {
    for (const [node, set] of targets) {
        if (document.hidden) {
            observer?.unobserve(node);
            set(false);
        } else observer?.observe(node);
    }
}

type Live = { bars: Candle[]; sessions: SessionPrices[] };
const nothing: Live = { bars: [], sessions: [] };
// 前一個來源留下的成交；記在模組裡，切走再切回來也認得
const stale = new WeakSet<object>();
// 日 K 最多五天；期貨一個交易日 1140 分鐘，多留一天，畫得到的每一天才完整
const KEEP = 6 * 1140;
// 重試成功的查詢版本：切走再切回來沿用它，不會又拿到快取裡失敗的那次
const revisions = new Map<string, number>();

function tradeBar(trade: SseTick | SseIndexQuote, kind: SessionKind, longDay: boolean) {
    if (!trade.date || !trade.time || ('simtrade' in trade && trade.simtrade)) return;
    const us = 'us' in trade ? trade.us : undefined;
    // 美股的 time 只到秒，整分後幾毫秒的成交會算進前一分鐘：改用毫秒時間
    const t = us?.ts ? nyWallClockSec(us.ts) : wallClockToUtcPrecise(`${trade.date}T${trade.time}`);
    if (us && (!isUsChartTrade(us.session, t) || us.updatesLast === false)) return;
    const close = Number(trade.close);
    if (!Number.isFinite(t) || !(close > 0)) return;
    const time = liveMinute(kind, t, longDay);
    const value = (n: unknown) => Number(n) || 0;
    return time ? { time, close, open: value(trade.open), high: value(trade.high), low: value(trade.low) } : undefined;
}

type Props = {
    contract: ContractInfo;
    trade?: SseTick | SseIndexQuote;
    reference: number;
    /** 畫面上的漲跌：走勢線照它上色，不另外拿最後一根 K 比一次 */
    trend: 'up' | 'down' | 'flat';
    session: 'all' | 'day';
    daily: boolean;
    solid: boolean;
};

export function WatchChart(props: Props) {
    const host = useRef<HTMLDivElement>(null);
    const [visible, setVisible] = useState(false);
    // 換伺服器（或原本的位址被擋下、放行）就整個重來，不留前一個伺服器的走勢
    const [server, setServer] = useState(0);
    useEffect(() => {
        if (typeof window === 'undefined' || !window.addEventListener) return;
        const reset = () => setServer(n => n + 1);
        window.addEventListener('sj-pro-api-base-changed', reset);
        return () => window.removeEventListener('sj-pro-api-base-changed', reset);
    }, []);
    useEffect(() => {
        const node = host.current;
        if (!node || typeof IntersectionObserver === 'undefined') return;
        if (!observer) {
            observer = new IntersectionObserver(entries => {
                for (const entry of entries) targets.get(entry.target)?.(!document.hidden && entry.isIntersecting && entry.intersectionRatio > 0);
            }, { threshold: [0, 0.001] });
            document.addEventListener('visibilitychange', observeVisible);
        }
        targets.set(node, setVisible);
        if (!document.hidden) observer.observe(node);
        return () => {
            observer?.unobserve(node);
            targets.delete(node);
            if (!targets.size) {
                observer?.disconnect();
                observer = undefined;
                document.removeEventListener('visibilitychange', observeVisible);
            }
        };
    }, []);
    return <div className={css.chart} ref={host}><CardChart key={server} server={server} {...props} visible={visible} /></div>;
}

// 和走勢牆用同一查詢範圍與快取。捲動途中排隊但已不在畫面上的商品不發出請求。
const waiting = new Set<() => Promise<void>>();
let pending = 0;
function drain() {
    while (pending < 4 && waiting.size) {
        const start = waiting.values().next().value!;
        waiting.delete(start);
        pending++;
        void start().finally(() => { pending--; drain(); });
    }
}

// 第一次看得到才查，之後捲走、捲回或切換視窗都不重查（分 K 每天的查詢次數有上限），畫面外的成交照樣接在後面。
const CardChart = memo(function CardChart({ contract, trade, visible, server, ...plot }: Props & { visible: boolean; server: number }) {
    const [history, setHistory] = useState<Candle[] | 'error'>();
    const [live, setLive] = useState<Live>(nothing);
    const [started, setStarted] = useState<string>();
    const [retries, setRetries] = useState(0);
    const asked = useRef<string | null>(null);
    const previous = useRef<string>(undefined);
    const latest = useRef({ contract, trade });
    latest.current = { contract, trade };
    // 卡片的 key 已經是商品身分，只有連續月換月會在同一張卡片換資料
    const target = contract.target_code ?? '';
    const request = `${target}|${retries}`;
    const kind = sessionKindOf(contract);
    const longDay = hasNightSession(kind) && !supportsSessionSplit(contract);
    useEffect(() => {
        // 行情 store 換伺服器、換月後還留著前一個來源的最後一筆，不能接到新的走勢上
        if (server || (previous.current !== undefined && previous.current !== target)) {
            if (latest.current.trade) stale.add(latest.current.trade);
        }
        previous.current = target;
        setHistory(undefined);
        setStarted(undefined);
        setLive(nothing);
        return () => { asked.current = null; };
    }, [server, target]);
    useEffect(() => {
        if (!visible || asked.current === request) return;
        const load = async () => {
            asked.current = request;
            setStarted(request);
            let result: Candle[] | 'error';
            try {
                const current = latest.current.contract;
                const key = JSON.stringify([getApiBase(), contractLinkKey(current), current.security_type, target]);
                if (retries) {
                    revisions.delete(key);
                    revisions.set(key, nextChartHistoryRevision());
                    if (revisions.size > 100) revisions.delete(revisions.keys().next().value!);
                }
                const revision = revisions.get(key);
                const opts = revision ? { revision } : undefined;
                const data = await fetchChartHistory(current, dateStrOffset(4), dateStrOffset(-1), opts);
                result = kbarsToCandles(data).filter(bar => bar.close > 0);
            } catch {
                result = 'error';
            }
            if (asked.current === request) setHistory(result);
        };
        // 快速捲過的不查：停留一下才排進去，不浪費每天的查詢次數
        const timer = setTimeout(() => { waiting.add(load); drain(); }, 150);
        return () => { clearTimeout(timer); waiting.delete(load); };
    }, [request, retries, target, visible]);

    useEffect(() => {
        // 開始查才累積：當下的最後一筆先接上，歷史回來前的成交也不漏
        if (started !== request || !trade || stale.has(trade)) return;
        const now = tradeBar(trade, kind, longDay);
        if (!now) return;
        const { time, close, open, high, low } = now;
        setLive(prev => {
            const last = prev.bars.at(-1);
            if (last && last.time > time) return prev;
            let { bars, sessions } = prev;
            const old = sessions.at(-1);
            if (!old || old.open !== open || old.high !== high || old.low !== low) {
                const same = old && sessionStart(kind, old.time, longDay) === sessionStart(kind, time, longDay);
                sessions = [...(same ? sessions.slice(0, -1) : sessions.slice(-11)), { time, open, high, low }];
            }
            if (last?.time !== time) bars = [...bars.slice(1 - KEEP), { time, open: close, high: close, low: close, close, volume: 0 }];
            else if (last.close !== close) bars = [...bars.slice(0, -1), { ...last, close, high: Math.max(last.high, close), low: Math.min(last.low, close) }];
            return bars === prev.bars && sessions === prev.sessions ? prev : { bars, sessions };
        });
    }, [trade, kind, longDay, request, started]);
    const bars = useMemo(() => {
        if (!visible) return [];
        const base = Array.isArray(history) ? history : [];
        const end = base.at(-1)?.time ?? 0;
        const tail = live.bars.filter(bar => bar.time >= end);
        if (tail[0]?.time !== end) return base.concat(tail);
        const last = base.at(-1)!;
        tail[0] = { ...tail[0], open: last.open, high: Math.max(last.high, tail[0].high), low: Math.min(last.low, tail[0].low) };
        return base.slice(0, -1).concat(tail);
    }, [history, live, visible]);

    if (!visible) return null;
    if (history === 'error') return <AsyncStatus phase="error" text="走勢讀取失敗"
        action={<Tool label="重試走勢" glyph={RotateCcw} onClick={event => {
            event.stopPropagation();
            setHistory(undefined);
            setRetries(n => n + 1);
        }} />} />;
    return <Plot {...plot} bars={bars} sessions={plot.daily ? live.sessions : nothing.sessions} kind={kind} longDay={longDay} loading={!history} />;
});

const Plot = memo(function Plot({ bars, sessions, kind, longDay, session, reference, trend, daily, solid, loading }: Omit<Props, 'contract' | 'trade'> & {
    bars: Candle[]; sessions: SessionPrices[]; kind: ReturnType<typeof sessionKindOf>; longDay: boolean; loading: boolean;
}) {
    const { day, night, full } = chartPoints(kind, daily ? [] : bars, session, longDay);
    const candles = daily ? dailyBars(kind, bars, session, longDay, sessions).slice(-5) : [];
    const prices = daily ? candles.flatMap(b => [b.low, b.high]) : [...night, ...day].map(p => p.close);
    if (!prices.length) return loading ? <AsyncStatus phase="loading" text="載入走勢…" /> : <AsyncStatus phase="empty" text={daily && bars.length ? '日 K 資料不足' : '尚無成交'} />;
    const last = prices[prices.length - 1]!;
    const low = Math.min(...prices, reference || last);
    const high = Math.max(...prices, reference || last);
    const y = (v: number) => high === low ? 50 : 94 - (v - low) / (high - low) * 88;
    const tone = (delta: number) => solid ? 'currentColor' : delta > 0 ? vars.color.up : delta < 0 ? vars.color.down : vars.color.flat;
    const stroke = solid ? 'currentColor' : vars.color[trend];
    const axis: AxisLabel[] = daily ? candles.map((b, i) => [new Date(b.time * 1000).toISOString().slice(5, 10),
        (i + 0.5) / candles.length, 0.5, i === 0 || i === candles.length - 1 ? 0 : i * 2 === candles.length - 1 ? 1 : 2])
        : timeAxis(kind, session, longDay);
    return <>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={css.plot} aria-label={daily ? '日 K' : '當日分時'}>
            {full && !daily && <rect x={nightEnd * 100} width={(dayStart - nightEnd) * 100} height="100" fill="currentColor" opacity=".12" />}
            {reference > 0 && <line x2="100" y1={y(reference)} y2={y(reference)} stroke="currentColor" strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />}
            {daily ? candles.map((b, i) => {
                const x = (i + 0.5) * 100 / candles.length;
                const color = tone(b.close - b.open);
                return <g key={b.time} fill={solid && b.close < b.open ? 'none' : color} stroke={color}>
                    <line x1={x} x2={x} y1={y(b.high)} y2={y(b.low)} vectorEffect="non-scaling-stroke" />
                    <rect x={x - 5} width="10" y={y(Math.max(b.open, b.close))} height={Math.max(1, Math.abs(y(b.close) - y(b.open)))} />
                </g>;
            }) : [night, day].map((points, i) => points.length === 1
                ? <circle key={i} cx={points[0]!.x * 100} cy={y(points[0]!.close)} r="1" fill={stroke} />
                : points.length > 0 && <polyline key={i} fill="none" stroke={stroke}
                strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"
                points={points.map(p => `${(p.x * 100).toFixed(2)},${y(p.close).toFixed(2)}`).join(' ')} />)}
        </svg>
        <Axis labels={axis} />
    </>;
});

function Axis({ labels }: { labels: AxisLabel[] }) {
    const ref = useRef<HTMLDivElement>(null);
    const [em, setEm] = useState(0);
    useLayoutEffect(() => {
        const node = ref.current;
        if (!node || typeof ResizeObserver === 'undefined') return;
        const measure = () => setEm(node.clientWidth / (parseFloat(getComputedStyle(node).fontSize) || 12));
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, []);
    return <div className={css.axis} ref={ref}>{fitAxis(labels, em).map(([label, x, anchor]) =>
        <span key={label} style={{ left: `${x * 100}%`, transform: `translateX(-${anchor * 100}%)` }}>{label}</span>)}</div>;
}
