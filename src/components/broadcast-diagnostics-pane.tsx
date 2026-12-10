// src/components/broadcast-diagnostics-pane.tsx — 語音播報面板的診斷頁（選配）。
//
// 只在使用者打開「診斷記錄」時才由 broadcast-panel 以 lazy() 載入；這個檔案與它引用的
// broadcast-debug.ts 都不會進主程式。內容與原本面板的診斷頁相同：
// 診斷工具（關閉、丟到 console、匯出 trace）、開關與佇列、計數、商品狀態。

import { TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
    downloadBroadcastTrace,
    dumpBroadcastDebug,
    getBroadcastTrace,
    TRACE_LIMIT,
    useBroadcastDebug,
} from '../lib/broadcast/broadcast-debug';
import { setBroadcastDiagnosticsEnabled } from '../lib/broadcast/broadcast-diagnostics';
import { syncBroadcastDebugSwitches } from '../lib/broadcast/broadcast-hub';
import { resolveBroadcastText } from '../lib/broadcast/broadcast-privacy';
import { usePrivacyMoney } from '../lib/privacy';
import * as c from './controls.css';
import * as styles from './broadcast-panel.css';

const onOff = (v: boolean) => (v ? '開' : '關');

export default function BroadcastDiagnosticsPane() {
    const debug = useBroadcastDebug();
    // 句子裡的金額跟著遮金額開關（帳號一律已遮）
    usePrivacyMoney();
    const [exportNote, setExportNote] = useState<string | null>(null);
    // 每一輪 render 讀一次長度即可：面板本身會隨 debug 快照更新而重繪
    const traceCount = getBroadcastTrace().length;

    // 診斷層剛載入時還沒有開關的值：補同步一次
    useEffect(() => {
        syncBroadcastDebugSwitches();
    }, []);

    return (
        <>
            <section className={styles.section} aria-label='診斷工具'>
                <h3 className={styles.sectionTitle}>診斷工具</h3>
                <div className={styles.actions}>
                    <button
                        type='button'
                        className={c.button({ tone: 'outline', size: 'sm' })}
                        onClick={() => setBroadcastDiagnosticsEnabled(false)}
                    >
                        關閉診斷記錄
                    </button>
                    <button
                        type='button'
                        className={c.button({ tone: 'neutral', size: 'sm' })}
                        onClick={() => dumpBroadcastDebug()}
                    >
                        診斷（丟到 console）
                    </button>
                    <button
                        type='button'
                        className={c.button({ tone: 'neutral', size: 'sm' })}
                        disabled={traceCount === 0}
                        onClick={() => {
                            // 匯出結果與錯誤顯示在按鈕下方（原本只寫 console，使用者看不到）
                            setExportNote(null);
                            void downloadBroadcastTrace()
                                .then((path) => {
                                    if (path) setExportNote(`已匯出：${path}`);
                                })
                                .catch((e: unknown) => {
                                    const msg = e instanceof Error ? e.message : String(e);
                                    console.warn('[broadcast] 匯出 trace 失敗', e);
                                    setExportNote(`匯出失敗：${msg}`);
                                });
                        }}
                    >
                        匯出 trace.txt
                    </button>
                </div>
                {exportNote && (
                    <p className={styles.hint} aria-live='polite'>
                        {exportNote}
                    </p>
                )}
                <p className={styles.hint}>
                    已記錄 {traceCount} 筆（上限 {TRACE_LIMIT}）。匯出的內容帳號一律遮蔽，金額依「遮金額」開關。
                </p>
            </section>

            <dl className={styles.facts}>
                <dt className={styles.factKey}>開關</dt>
                <dd className={styles.factValue}>
                    總={onOff(debug.switches.enabled)} · 行情={onOff(debug.switches.quote)} · 成交=
                    {onOff(debug.switches.deal)} · 通知={onOff(debug.switches.notice)}
                </dd>
                <dt className={styles.factKey}>佇列</dt>
                <dd className={styles.factValue}>
                    待播 {debug.queue.pending} ·{' '}
                    {debug.queue.speakingText
                        ? `正在念「${resolveBroadcastText(debug.queue.speakingText)}」`
                        : '閒置'}
                </dd>
            </dl>

            <section className={styles.section} aria-label='計數'>
                <h3 className={styles.sectionTitle}>計數</h3>
                <dl className={styles.counters}>
                    {[
                        { k: 'TICK', v: debug.counters.ticks },
                        { k: '判定', v: debug.counters.decisions },
                        { k: '已播', v: debug.counters.spoke },
                        { k: '一般報價', v: debug.counters.generalQuotes },
                        { k: '冷卻擋', v: debug.counters.blockedCooldown },
                        { k: '去重擋', v: debug.counters.duplicateSuppressed },
                        { k: '過時丟棄', v: debug.counters.droppedStale },
                        { k: '待播佇列', v: debug.queue.pending },
                    ].map((item) => (
                        <div className={styles.counter} key={item.k}>
                            <dt className={styles.counterKey}>{item.k}</dt>
                            <dd className={styles.counterValue}>{item.v}</dd>
                        </div>
                    ))}
                </dl>
            </section>

            <section className={styles.section} aria-label='商品狀態'>
                <h3 className={styles.sectionTitle}>商品狀態</h3>
                {Object.keys(debug.targets).length === 0 && (
                    <p className={styles.hint}>尚未加入要播報的商品。</p>
                )}
                {Object.values(debug.targets).map((t) => (
                    <div className={styles.targetDetail} key={t.code}>
                        <span>
                            <span className={styles.code}>{t.code}</span>{' '}
                            <span className={styles.name}>{t.name}</span>
                        </span>
                        <span className={styles.hint}>
                            合約=
                            {t.contractResolved
                                ? 'OK'
                                : `失敗${t.contractError ? `(${t.contractError})` : ''}`}{' '}
                            · 訂閱={t.subscribedTypes.join('/') || '無'} · tick={t.tickCount} · 價=
                            {t.lastPrice ?? '—'} · 判定={t.lastStatus ?? '—'} · 未播=
                            {t.lastSkipReason ?? '—'} · 已播=
                            {t.lastSpokeText ? resolveBroadcastText(t.lastSpokeText) : '—'}
                        </span>
                        {t.noQuote && (
                            <p className={styles.note.warning}>
                                <TriangleAlert className={c.icon.inline} aria-hidden />
                                <span>{t.noQuoteReason}</span>
                            </p>
                        )}
                    </div>
                ))}
            </section>
        </>
    );
}
