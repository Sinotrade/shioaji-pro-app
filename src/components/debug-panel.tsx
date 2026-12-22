// src/components/debug-panel.tsx — 診斷面板: connection/runtime internals
// for figuring out "why is nothing updating" without opening devtools.

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePoll } from '../hooks/use-poll';
import { useStreamStatus } from '../hooks/use-stream';
import { getApiBase } from '../lib/runtime';
import { fetchHealth, fetchInfo } from '../lib/shioaji';
import { useServerInfo } from '../lib/server-info-store';
import {
    getLastHeartbeat,
    getStreamWatchdog,
    getSubscriptionCount,
    onAnyTick,
    onOrderEvent,
} from '../lib/stream';
import { analyticsEnabled } from '../lib/analytics';
import { useTier } from '../lib/features';
import type { OrderEventReport } from '../lib/order-report';
import { appVersion } from '../lib/tauri';
import * as dockStyles from './bottom-dock.css';
import * as styles from './debug-panel.css';
import { STREAM_CODE } from '../lib/connection-indicator';
import { ServerMonitor } from './server-monitor';
import { fmtNum } from '../lib/utils/format';


export function DebugPanel() {
    const stream = useStreamStatus();
    const [, tick] = useState(0);
    // ticks/sec over a sliding 5s window
    const tickTimes = useRef<number[]>([]);
    const [events, setEvents] = useState<
        { ts: number; data: OrderEventReport }[]
    >([]);
    const [ver, setVer] = useState('');

    useEffect(() => {
        appVersion().then(setVer);
    }, []);

    useEffect(() => {
        const offTick = onAnyTick(() => {
            tickTimes.current.push(Date.now());
        });
        const offEv = onOrderEvent((data) => {
            setEvents((prev) => [...prev.slice(-4), { ts: Date.now(), data }]);
        });
        const t = setInterval(() => {
            const cutoff = Date.now() - 5000;
            tickTimes.current = tickTimes.current.filter(
                (ts) => ts > cutoff,
            );
            tick((v) => v + 1); // refresh heartbeat age + rate display
        }, 1000);
        return () => {
            offTick();
            offEv();
            clearInterval(t);
        };
    }, []);

    const { data: health } = usePoll(
        useCallback(() => fetchHealth().catch(() => null), []),
        15000,
    );
    // refreshes the shared store; the row shows the store, so a mode change
    // is not hidden until the next poll
    usePoll(
        useCallback(() => fetchInfo().catch(() => null), []),
        60000,
    );
    const info = useServerInfo();

    const tier = useTier();
    const hb = getLastHeartbeat();
    const hbAge = hb ? Math.round((Date.now() - hb) / 1000) : null;
    const watchdog = getStreamWatchdog();
    const rate = (tickTimes.current.length / 5).toFixed(1);
    const tokenSeconds = health?.token_expires_in_seconds;
    const contractCount = health?.contract_count;

    const rows: { label: string; value: string; warn?: boolean }[] = [
        { label: 'App 版本', value: ver || '—' },
        { label: '方案', value: tier === 'vip' ? 'VIP' : 'Free' },
        {
            label: 'GA 即時',
            value: analyticsEnabled() ? '已啟用' : '未設定',
        },
        {
            label: 'SSE 行情流',
            value: STREAM_CODE[stream],
            warn: stream !== 'live',
        },
        {
            label: '心跳（約 30s 一次）',
            value: hbAge === null ? '—' : `${hbAge}s 前`,
            warn: hbAge !== null && hbAge > 60,
        },
        {
            label: '心跳 watchdog',
            value: watchdog.silentConnections > 0
                ? `連續 ${watchdog.silentConnections} 次連線未收到心跳；重試間隔 ${Math.round(watchdog.retryDelayMs / 1000)}s`
                : `${Math.round(watchdog.staleAfterMs / 1000)}s 無事件視為 STALE`,
            warn: watchdog.silentConnections > 0,
        },
        { label: 'App 成交 Tick 更新', value: `${rate} 筆/秒（不含 Quote／五檔）` },
        { label: 'App 訂閱登記', value: String(getSubscriptionCount()) },
        { label: 'API Base', value: getApiBase() || '(同源)' },
        {
            label: '伺服器版本',
            value: info ? `${info.version}${info.simulation ? '（模擬）' : '（⚠ 正式）'}` : '—',
        },
        {
            label: 'Token 有效',
            value: typeof tokenSeconds === 'number'
                ? `${Math.round(tokenSeconds / 3600)}h`
                : '—',
            warn: typeof tokenSeconds === 'number' && tokenSeconds < 3600,
        },
        {
            label: '合約數',
            value:
                typeof contractCount === 'number'
                    ? fmtNum(contractCount)
                    : '—',
        },
    ];

    return (
        <div className={styles.wrap}>
            <div className={styles.connection}><strong>SSE {STREAM_CODE[stream]}</strong><span>心跳 {hbAge === null ? '未知' : `${hbAge}s 前`}（約 30s 一次）· 成交更新 {rate} 筆/秒</span></div>
            <ServerMonitor />
            <details className={styles.details}><summary>App 與連線診斷</summary>
            <div className={styles.grid}>
                {rows.map((r) => (
                    <div key={r.label} className={styles.row}>
                        <span className={styles.label}>{r.label}</span>
                        <span
                            className={r.warn ? styles.valueWarn : styles.value}
                        >
                            {r.value}
                        </span>
                    </div>
                ))}
            </div>
            </details>
            <details className={styles.details}><summary>最近委託事件 · {events.length} 筆</summary>
            {events.length === 0 && (
                <span className={dockStyles.emptyState}>尚無事件</span>
            )}
            {[...events].reverse().map((e) => (
                <pre key={e.ts} className={styles.eventDump}>
                    {new Date(e.ts).toLocaleTimeString('en-GB')}{' '}
                    {JSON.stringify(e.data.raw ?? e.data).slice(0, 220)}
                </pre>
            ))}
            </details>
        </div>
    );
}
