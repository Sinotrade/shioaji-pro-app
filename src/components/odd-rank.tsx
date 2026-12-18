// src/components/odd-rank.tsx — 零股撿便宜排行榜：零股比整股便宜排行、股期與零股正價差排行（盤中零股），右邊是零股下單區
//
// 只排有訂閱的股票（自選、熱門零股、整股成交值前 200），不是全市場：Shioaji 沒有全市場零股快照，
// 零股五檔只能逐檔訂閱。資料與訂閱在 hooks/use-odd-rank-feed.ts，算法在 lib/odd-rank.ts，下單區在 odd-order-form.tsx。

import { Info, Pause } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useBoxSize } from '../hooks/use-box-size';
import { useOddRankFeed } from '../hooks/use-odd-rank-feed';
import {
    CHEAP_TABS,
    FRESH_MS,
    FUT_FRESH_MS,
    REFRESH_OPTIONS,
    TOP_OPTIONS,
    contractOf,
    normCapMin,
    normRefresh,
    normTop,
    phaseAt,
    refreshLabel,
    subCapFor,
    twClock,
    type CheapRow,
    type CheapTab,
} from '../lib/odd-rank';
import { fmtInt, fmtPct } from '../lib/utils/format';
import { formatToTick } from '../lib/utils/ticksize';
import { AsyncStatus } from './async-status';
import { OddOrderForm, type OddOrderTarget } from './odd-order-form';
import * as styles from './odd-rank.css';
import * as panel from './panel.css';
import { RefreshButton } from './refresh-button';

const PREF = 'sj-oddrank-';
function readPref(key: string): string | null {
    try {
        return localStorage.getItem(PREF + key);
    } catch {
        return null;
    }
}
function writePref(key: string, value: string) {
    try {
        localStorage.setItem(PREF + key, value);
    } catch {
        /* 記不住設定也沒關係 */
    }
}

/** 面板寬到這個寬度（px）以上，下單區放右邊；比較窄時按「下單」才從下面出來 */
const SIDE_MIN_PX = 560;

/** 兩個排行的表頭（第二欄、第四欄不一樣） */
const HEAD: Record<CheapTab, { ref: string; pct: string }> = {
    cheap: { ref: '整股現價', pct: '折價幅度' },
    futures: { ref: '股期現價', pct: '正價差幅度' },
};

/** 合規防呆：表格下面那一段 */
const COMPLIANCE: Record<CheapTab, string> = {
    cheap: '合規防呆：盤中零股每 5 秒集合競價、整股逐筆撮合，存在時間差與手續費成本；同步揭露委賣量深度避免流動性溢價。',
    futures:
        '合規防呆：個股期貨是期貨合約（有到期日、保證金與槓桿），價格含持有成本，正價差不代表零股一定比較划算；盤中零股每 5 秒集合競價，存在時間差與手續費成本；同步揭露委賣量深度避免流動性溢價。',
};

const HELP = [
    '零股比整股便宜：零股委賣一（現在掛著最便宜的零股賣單）比整股最新成交價低多少。折價幅度＝（零股委賣 − 整股現價）÷ 整股現價，只列負的（零股比較便宜），便宜越多越前面。整股要在 60 秒內有成交。',
    '股期與零股正價差：有個股期貨的股票，股期近月最新成交價比零股委賣一高多少。正價差幅度＝（股期現價 − 零股委賣）÷ 零股委賣，只列正的。股期要在 5 分鐘內有成交。',
    '委賣量：零股委賣一那一檔掛著的股數。',
    '下單：按了右邊的零股下單區就換成那一檔，買進、價格帶零股委賣一、股數帶預設（可設不超過委賣量）；要按兩次才送出。',
    '市值：只列收盤市值至少幾億元的股票（Sinotrade 公開資料，跟「公司資訊」同一份；ETF 不篩）。空白或 0＝不篩。',
    '更新：排行多久重排一次；看得很花可以放慢。',
    '前幾名：每個排行列幾檔，也決定最多訂閱幾檔行情（檔數 × 4；一檔訂零股五檔＋整股或股期兩個）。檔數越少訂閱越少，排行涵蓋的股票也越少。',
    '只排有訂閱的股票（自選、熱門零股、整股成交值前 200 名），不是全市場。滑鼠停在列表上時排序暫停，移開才重新排。',
].join('\n');

/** 價格照交易所的跳動點寫小數位（台積電 2,130、鴻海 228.0、永豐金 36.85）；股期的價格級距跟現貨一樣，用現貨合約算 */
const px = (r: CheapRow, v: number) => formatToTick(contractOf(r.code, r.exchange), v);

function rowTitle(r: CheapRow, tab: CheapTab): string {
    const lines = [
        `${r.code} ${r.name}${r.exchange === 'OTC' ? '（上櫃）' : ''}${r.etf ? '・ETF' : ''}`,
        `零股委賣一 ${px(r, r.ask.price)}，${fmtInt(r.ask.volume)} 股（${twClock(r.ask.at)}）`,
        tab === 'futures' ? `${r.futName ?? '股期'} 最新成交 ${px(r, r.ref.close)}（${twClock(r.ref.at)}）` : `整股最新成交 ${px(r, r.ref.close)}（${twClock(r.ref.at)}）`,
    ];
    const per100 = Math.round(Math.abs(r.ask.price - r.ref.close) * 100);
    lines.push(
        tab === 'futures'
            ? `股期比零股委賣高 ${fmtPct(r.pct)}（每 100 股約 ${per100} 元）`
            : `照零股委賣買 100 股，比照整股現價少付約 ${per100} 元（不含手續費）`,
    );
    return lines.join('\n');
}

/** 市值門檻：打完按 Enter 或離開格子才套用 */
function CapInput({ value, onSave }: { value: number; onSave: (v: number) => void }) {
    const [text, setText] = useState(value > 0 ? String(value) : '');
    useEffect(() => setText(value > 0 ? String(value) : ''), [value]);
    const save = () => {
        const v = normCapMin(text);
        onSave(v);
        setText(v > 0 ? String(v) : '');
    };
    return (
        <input
            id='oddrank-capmin'
            className={`${styles.capInput} ${value > 0 ? styles.capOn : ''}`}
            value={text}
            placeholder='不篩'
            inputMode='decimal'
            aria-label='市值至少幾億元'
            onChange={(e) => setText(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
                if (e.key === 'Enter') save();
            }}
        />
    );
}

export function OddRankPanel({ onPick }: { onPick: (code: string) => void }) {
    const [tab, setTab] = useState<CheapTab>(() => (readPref('tab') === 'futures' ? 'futures' : 'cheap'));
    // 每個排行列幾檔：也決定最多訂閱幾檔（避免訂閱太多，擠掉其他面板）
    const [top, setTop] = useState<number>(() => normTop(readPref('top')));
    const [capMin, setCapMin] = useState<number>(() => normCapMin(readPref('capmin')));
    const [refreshSec, setRefreshSec] = useState<number>(() => normRefresh(readPref('refresh')));
    const feed = useOddRankFeed(tab, top, { capMin, refreshSec });
    const [picked, setPicked] = useState<string | null>(null);
    const [frozen, setFrozen] = useState<string[] | null>(null);
    const [order, setOrder] = useState<OddOrderTarget | null>(null);
    const [sideOpen, setSideOpen] = useState(false);
    const box = useBoxSize<HTMLDivElement>();
    // 還沒量到寬度（剛打開、測試）先當寬的
    const wide = box.size.width === 0 || box.size.width >= SIDE_MIN_PX;
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 15_000);
        return () => clearInterval(id);
    }, []);
    const phase = phaseAt(now);

    // 換排行、換檔數時，暫停中的排序也跟著換
    useEffect(() => {
        setFrozen((f) => (f ? feed.rows.map((r) => r.code) : f));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab, top]);
    const byCode = useMemo(() => new Map(feed.rows.map((r) => [r.code, r])), [feed.rows]);
    const shown = frozen ? frozen.flatMap((c) => byCode.get(c) ?? []) : feed.rows;

    const openOrder = (r: CheapRow) => {
        setPicked(r.code);
        onPick(r.code);
        setOrder((o) => ({ code: r.code, name: r.name, exchange: r.exchange, ask: r.ask.price, askVolume: r.ask.volume, nonce: (o?.nonce ?? 0) + 1 }));
        setSideOpen(true);
    };

    const timeLabel = feed.date ? `${feed.date.slice(5).replace('-', '/')} ${twClock(feed.clock)}` : '—';
    const capLine =
        capMin <= 0
            ? null
            : feed.capState === 'ok'
              ? `市值至少 ${capMin} 億：候選 ${feed.beforeCap} 檔留 ${feed.candidates} 檔（${feed.capAsOf || '最近'} 收盤市值，Sinotrade 公開資料；ETF 不篩）。`
              : feed.capState === 'error'
                ? '市值資料讀不到，這次先不篩。'
                : '讀取市值資料中，讀好才篩。';
    const coverTitle = [
        `只排有訂閱的 ${feed.subscribed} 檔（候選 ${feed.candidates} 檔${tab === 'futures' ? '，候選裡有個股期貨的' : '：自選、熱門零股、整股成交值前 200 名'}；訂閱額度不夠時從後面減）。`,
        ...(capLine ? [capLine] : []),
        `每榜前 ${top} 名：最多訂 ${feed.cap} 個行情（零股五檔＋${tab === 'futures' ? '股期近月' : '整股'}，一檔兩個），其他面板用掉的會再讓出來。`,
        'Shioaji 沒有全市場零股快照，零股行情只能逐檔訂閱，一個連線最多 200 個訂閱，所以這不是全市場排行。',
        `時間是最新一筆委賣或成交的時間（${feed.date || '還沒有資料'}）；排行${refreshSec === 1 ? '一有新行情就更新（每秒）' : `每 ${refreshSec} 秒更新一次`}。`,
    ].join('\n');

    let notice: { tone: 'info' | 'warn'; text: string } | null = null;
    if (tab === 'cheap' && phase === 'auction') notice = { tone: 'warn', text: '整股收盤集合競價中（13:25～13:30），整股現價 13:30 收盤後再更新。' };
    else if (phase === 'closed' && feed.rows.length > 0) notice = { tone: 'info', text: `收盤了：顯示 ${timeLabel} 最後看到的委賣與成交。` };

    let empty: { phase: 'loading' | 'empty' | 'error'; text: string } | null = null;
    if (shown.length === 0) {
        if (feed.error && feed.candidates === 0) empty = { phase: 'error', text: `候選名單載入失敗：${feed.error}` };
        else if (feed.loading && feed.candidates === 0) empty = { phase: 'loading', text: '挑選零股名單…' };
        else if (tab === 'futures' && feed.futLoading) empty = { phase: 'loading', text: '讀取個股期貨清單…' };
        else if (capMin > 0 && feed.capState === 'ok' && feed.candidates === 0 && feed.beforeCap > 0)
            empty = { phase: 'empty', text: `候選名單裡沒有市值至少 ${capMin} 億的${tab === 'futures' ? '有個股期貨的' : ''}股票（候選是自選、熱門零股、整股成交值前 200 名）。` };
        else if (tab === 'futures' && feed.candidates === 0) empty = { phase: 'empty', text: '候選名單裡沒有個股期貨的股票。' };
        else if (feed.withAsk === 0) {
            empty = phase === 'pre'
                ? { phase: 'empty', text: '盤中零股 9:00 開始撮合（8:30～9:00 是試算），開始後才有委賣。' }
                : phase === 'closed'
                    ? { phase: 'empty', text: '收盤了，沒有零股委賣。盤中（9:00～13:30）開著這個面板才看得到。' }
                    : { phase: 'loading', text: `已訂閱 ${feed.subscribed} 檔零股五檔，等待委賣…` };
        } else if (tab === 'cheap') {
            empty = { phase: 'empty', text: `目前沒有零股委賣比整股現價便宜的股票（整股要在 ${FRESH_MS / 1000} 秒內有成交）。` };
        } else {
            empty = { phase: 'empty', text: `目前沒有股期比零股委賣高的股票（股期要在 ${FUT_FRESH_MS / 60_000} 分鐘內有成交）。` };
        }
    }

    return (
        <div className={styles.shell[wide ? 'wide' : 'narrow']} ref={box.ref}>
            <div className={styles.wrap}>
                <div className={styles.topRow}>
                    <span className={styles.hint}>點擊下方切換「零股折價／股期零股正價差」</span>
                    <span className={styles.spacer} />
                    <span className={styles.coverage} title={coverTitle}>
                        依 <span className={styles.strong}>{feed.subscribed}</span> 檔・<span className={styles.strong}>{timeLabel}</span>
                    </span>
                    <label className={styles.topPick} title={`每個排行列幾檔；也決定最多訂閱幾檔行情（檔數 × 4）。現在：前 ${top} 名，最多訂 ${subCapFor(top)} 個`}>
                        前
                        <select
                            id='oddrank-top'
                            className={styles.topSelect}
                            value={top}
                            onChange={(e) => {
                                const v = normTop(e.target.value);
                                setTop(v);
                                writePref('top', String(v));
                            }}
                        >
                            {TOP_OPTIONS.map((n) => (
                                <option key={n} value={n}>
                                    {n}
                                </option>
                            ))}
                        </select>
                        名
                    </label>
                    <RefreshButton label='重選名單' loading={feed.loading} onClick={feed.reload} />
                    <span className={styles.help} title={HELP}>
                        <Info size={12} />
                    </span>
                </div>
                <div className={styles.filterRow}>
                    <label className={styles.topPick} title='只列收盤市值至少幾億元的股票（Sinotrade 公開資料，跟「公司資訊」同一份；ETF 不篩）。空白或 0＝不篩；打完按 Enter'>
                        市值 ≥
                        <CapInput
                            value={capMin}
                            onSave={(v) => {
                                setCapMin(v);
                                writePref('capmin', String(v));
                            }}
                        />
                        億
                    </label>
                    {capMin > 0 && feed.capState === 'loading' && <span>讀取市值…</span>}
                    {capMin > 0 && feed.capState === 'error' && <span className={styles.warnText}>市值讀不到，先不篩</span>}
                    {capMin > 0 && feed.capState === 'ok' && (
                        <span title={capLine ?? ''}>
                            留 {feed.candidates}／{feed.beforeCap} 檔
                        </span>
                    )}
                    <span className={styles.spacer} />
                    <label className={styles.topPick} title='排行多久重排一次；看得很花可以放慢（滑鼠停在列表上時一樣會暫停排序）'>
                        更新
                        <select
                            id='oddrank-refresh'
                            className={styles.topSelect}
                            value={refreshSec}
                            onChange={(e) => {
                                const v = normRefresh(e.target.value);
                                setRefreshSec(v);
                                writePref('refresh', String(v));
                            }}
                        >
                            {REFRESH_OPTIONS.map((n) => (
                                <option key={n} value={n}>
                                    {refreshLabel(n)}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
                <div className={styles.tabs} role='tablist'>
                    {CHEAP_TABS.map((t) => (
                        <button
                            key={t.key}
                            type='button'
                            role='tab'
                            aria-selected={tab === t.key}
                            title={t.title}
                            className={styles.tab[tab === t.key ? 'on' : 'off']}
                            onClick={() => {
                                setTab(t.key);
                                writePref('tab', t.key);
                            }}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>
                {notice && <div className={styles.notice[notice.tone]}>{notice.text}</div>}
                <div className={styles.listWrap}>
                    <div className={styles.head}>
                        <span className={styles.sym}>
                            標的
                            {frozen && (
                                <span className={styles.paused} title='滑鼠在列表上，排序暫停'>
                                    <Pause size={9} />
                                </span>
                            )}
                        </span>
                        <span className={styles.num}>{HEAD[tab].ref}</span>
                        <span className={styles.num}>零股委賣</span>
                        <span className={styles.num}>{HEAD[tab].pct}</span>
                        <span className={styles.num}>委賣量(股)</span>
                        <span className={styles.orderCell}>下單</span>
                    </div>
                    <div className={panel.panelBody} onMouseEnter={() => setFrozen(feed.rows.map((r) => r.code))} onMouseLeave={() => setFrozen(null)}>
                        {empty && (
                            <div className={styles.emptyBox}>
                                <AsyncStatus phase={empty.phase} text={empty.text} />
                                {empty.phase === 'error' && (
                                    <button type='button' className={styles.retryBtn} onClick={feed.reload}>
                                        重試
                                    </button>
                                )}
                            </div>
                        )}
                        {shown.map((r) => (
                            <div
                                key={r.code}
                                className={`${styles.row} ${picked === r.code ? styles.rowPicked : ''}`}
                                title={rowTitle(r, tab)}
                                onClick={() => {
                                    setPicked(r.code);
                                    onPick(r.code);
                                }}
                            >
                                <span className={styles.sym}>
                                    <span className={styles.code}>{r.code}</span>
                                    <span className={styles.name}>{r.name}</span>
                                </span>
                                <span className={styles.num}>{px(r, r.ref.close)}</span>
                                <span className={`${styles.num} ${styles.ask}`}>{px(r, r.ask.price)}</span>
                                <span className={styles.num}>
                                    <span className={styles.pill}>{fmtPct(r.pct)}</span>
                                </span>
                                <span className={styles.num}>{fmtInt(r.ask.volume)}</span>
                                <span className={styles.orderCell}>
                                    <button
                                        type='button'
                                        className={styles.orderBtn}
                                        title={`${r.code} ${r.name}：右邊的零股下單帶入委賣 ${px(r, r.ask.price)}`}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            openOrder(r);
                                        }}
                                    >
                                        下單
                                    </button>
                                </span>
                            </div>
                        ))}
                    </div>
                </div>
                <div className={styles.compliance}>{COMPLIANCE[tab]}</div>
            </div>
            {(wide || sideOpen) && (
                <aside className={wide ? styles.sideWide : styles.sideNarrow} aria-label='零股下單'>
                    <OddOrderForm target={order} onClose={wide ? undefined : () => setSideOpen(false)} />
                </aside>
            )}
        </div>
    );
}
