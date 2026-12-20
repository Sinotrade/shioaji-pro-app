import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { fetchChartHistory } from '../lib/chart-history';
import { hasNightSession, isUsChartTrade, sessionKindOf, supportsSessionSplit } from '../lib/intraday-session';
import type { ContractInfo } from '../lib/types/contract';
import type { Candle, SseIndexQuote, SseTick } from '../lib/types/market';
import { dateStrOffset, kbarsToCandles, wallClockToUtcPrecise } from '../lib/utils/kbars';
import { chartPoints, dailyBars, dayStart, liveMinute, nightEnd } from '../lib/watchlist-chart';
import { vars } from '../theme.css';
import { AsyncStatus } from './async-status';
import * as css from './watchlist.css';

// 一份觀察器批次處理捲動、分區與縮放。離開視窗就卸下歷史與即時線圖。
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

type Props = {
    contract: ContractInfo;
    trade?: SseTick | SseIndexQuote;
    reference: number;
    session: 'all' | 'day';
    daily: boolean;
    solid: boolean;
};

export function WatchChart(props: Props) {
    const host = useRef<HTMLDivElement>(null);
    const [visible, setVisible] = useState(false);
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
    return <div className={css.chart} ref={host}>{visible && <VisibleChart {...props} />}</div>;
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

const VisibleChart = memo(function VisibleChart({ contract, trade, reference, session, daily, solid }: Props) {
    const [history, setHistory] = useState<Candle[] | 'error'>();
    const [live, setLive] = useState<Candle[]>([]);
    const kind = sessionKindOf(contract);
    const longDay = hasNightSession(kind) && !supportsSessionSplit(contract);
    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            try {
                const data = await fetchChartHistory(contract, dateStrOffset(4), dateStrOffset(-1));
                if (!cancelled) setHistory(kbarsToCandles(data).filter(bar => bar.close > 0));
            } catch {
                if (!cancelled) setHistory('error');
            }
        };
        waiting.add(load);
        drain();
        return () => { cancelled = true; waiting.delete(load); };
    }, [contract]);

    useEffect(() => {
        if (!trade?.date || !trade.time || ('simtrade' in trade && trade.simtrade)) return;
        const t = wallClockToUtcPrecise(`${trade.date}T${trade.time}`);
        const us = 'us' in trade ? trade.us : undefined;
        if (us && (!isUsChartTrade(us.session, t) || us.updatesLast === false)) return;
        const close = Number(trade.close);
        if (!Number.isFinite(t) || !(close > 0)) return;
        const time = liveMinute(kind, t, longDay);
        if (!time) return;
        setLive(prev => {
            const last = prev.at(-1);
            if (last && (last.time > time || (last.time === time && last.close === close))) return prev;
            if (last?.time === time) return [...prev.slice(0, -1), { ...last, close, high: Math.max(last.high, close), low: Math.min(last.low, close) }];
            return [...prev.slice(-2879), { time, open: close, high: close, low: close, close, volume: 0 }];
        });
    }, [trade, kind, longDay]);
    const bars = useMemo(() => {
        const base = Array.isArray(history) ? history : [];
        const end = base.at(-1)?.time ?? 0;
        const tail = live.filter(bar => bar.time >= end);
        if (tail[0]?.time !== end) return base.concat(tail);
        const last = base.at(-1)!;
        tail[0] = { ...tail[0], open: last.open, high: Math.max(last.high, tail[0].high), low: Math.min(last.low, tail[0].low) };
        return base.slice(0, -1).concat(tail);
    }, [history, live]);

    return <Plot bars={bars} kind={kind} longDay={longDay} session={session} reference={reference} daily={daily}
        solid={solid} phase={history === 'error' ? 'error' : history ? 'empty' : 'loading'} />;
});

const Plot = memo(function Plot({ bars, kind, longDay, session, reference, daily, solid, phase }: Omit<Props, 'contract' | 'trade'> & {
    bars: Candle[]; kind: ReturnType<typeof sessionKindOf>; longDay: boolean; phase: 'loading' | 'empty' | 'error';
}) {
    const { day, night, full } = chartPoints(kind, daily ? [] : bars, session, longDay);
    const candles = daily ? dailyBars(kind, bars, session, longDay).slice(-5) : [];
    const prices = daily ? candles.flatMap(b => [b.low, b.high]) : [...night, ...day].map(p => p.close);
    if (!prices.length) {
        if (phase === 'loading') return <AsyncStatus phase="loading" text="載入走勢…" />;
        return phase === 'error' ? <AsyncStatus phase="error" text="走勢讀取失敗" /> : <AsyncStatus phase="empty" text="尚無成交" />;
    }
    const last = prices[prices.length - 1]!;
    const low = Math.min(...prices, reference || last);
    const high = Math.max(...prices, reference || last);
    const y = (v: number) => high === low ? 50 : 94 - (v - low) / (high - low) * 88;
    const tone = (delta: number) => solid ? 'currentColor' : delta > 0 ? vars.color.up : delta < 0 ? vars.color.down : vars.color.flat;
    const stroke = tone(last - (reference || prices[0]!));
    // 時間刻度要對上價格線。全盤的兩個內側時間分別貼在休市帶左右。
    const axis: [string, number, number][] = daily ? candles.map((b, i) => {
        const x = (i + 0.5) / candles.length;
        return [new Date(b.time * 1000).toISOString().slice(5, 10), x, 0.5];
    }) : full ? [[longDay ? '17:15' : '15:00', 0, 0], ['05:00', nightEnd, 1], ['08:45', dayStart, 0], [longDay ? '16:15' : '13:45', 1, 1]]
        : kind === 'US' ? [['09:30', 0, 0], ['12', 2.5 / 6.5, 0.5], ['14', 4.5 / 6.5, 0.5], ['16:00', 1, 1]]
        : longDay ? [['08:45', 0, 0], ['11', 0.3, 0.5], ['14', 0.7, 0.5], ['16:15', 1, 1]]
        : hasNightSession(kind) ? [['08:45', 0, 0], ['10', 0.25, 0.5], ['12', 0.65, 0.5], ['13:45', 1, 1]]
        : [['09', 0, 0], ['10', 1 / 4.5, 0.5], ['11', 2 / 4.5, 0.5], ['12', 3 / 4.5, 0.5], ['13:30', 1, 1]];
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
        <div className={css.axis} data-daily={daily || undefined} data-full={full || undefined}>{axis.map(([label, x, anchor]) =>
            <span key={label} style={{ left: `${x * 100}%`, transform: `translateX(-${anchor * 100}%)` }}>{label}</span>)}</div>
    </>;
});
