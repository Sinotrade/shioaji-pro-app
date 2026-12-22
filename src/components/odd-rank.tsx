// src/components/odd-rank.tsx — 零股撿便宜排行榜：零股比整股便宜排行、股期與零股正價差排行（盤中零股）
//
// 只排有訂閱的股票（自選、熱門名單、整股成交值前 200），不是全市場：Shioaji 沒有全市場零股快照，
// 零股五檔只能逐檔訂閱，所以畫面寫清楚範圍。資料與訂閱在 hooks/use-odd-rank-feed.ts，算法在 lib/odd-rank.ts。
// 排行面板只看盤、不自己送單：每一列的「下單」把那一檔帶進既有的下單匣（盤中零股、買進、價格帶零股委賣一），
// 數量與送出在下單匣確認（lib/ticket-intent.ts）。

import { RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useOddRankFeed } from '../hooks/use-odd-rank-feed';
import {
    CHEAP_TABS,
    FRESH_MS,
    FUT_FRESH_MS,
    HOT_MAX,
    HOT_ODD_CODES,
    REFRESH_OPTIONS,
    TOP_OPTIONS,
    contractOf,
    loadHotCodes,
    netCheapPct,
    normCapMin,
    normRefresh,
    normTop,
    parseHotCodes,
    phaseAt,
    refreshLabel,
    sameCodes,
    saveHotCodes,
    subCapFor,
    twClock,
    type CheapRow,
    type CheapTab,
} from '../lib/odd-rank';
import { loadOddSpreadPrefs } from '../lib/odd-spread';
import { sendToTicket } from '../lib/ticket-intent';
import { fmtInt, fmtPct } from '../lib/utils/format';
import { formatToTick } from '../lib/utils/ticksize';
import { Collapsible, HoverPopover, Tabs, Tooltip } from '../ui';
import { AsyncStatus } from './async-status';
import * as c from './controls.css';
import * as s from './odd-rank.css';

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
    '零股比整股便宜：零股委賣一（現在掛著最便宜的零股賣單）比整股最新成交價低多少。折價幅度＝（零股委賣 - 整股現價）÷ 整股現價，只列負的（零股比較便宜），便宜越多越前面。整股要在 60 秒內有成交。',
    '股期與零股正價差：有個股期貨的股票，股期近月最新成交價比零股委賣一高多少。正價差幅度＝（股期現價 - 零股委賣）÷ 零股委賣，只列正的。股期要在 5 分鐘內有成交。',
    '扣費後：跟「整零價差」同一套算法與費用設定（手續費折數、每筆最低手續費、證交稅）：零股照委賣一買 1,000 股、整股照現價賣 1 張，扣兩邊手續費與賣出證交稅後還剩的折價。負的＝扣完還是比較便宜；正的＝費用吃掉了折價。',
    '委賣量：零股委賣一那一檔掛著的股數。',
    '下單：把那一檔帶進「下單匣」（切到盤中零股、買進、價格帶零股委賣一），數量與送出在下單匣確認；排行面板不送單。下單匣要跟著主畫面的商品才收得到。點一列只換主畫面的商品。',
    '熱門名單：自選以外，另外要排的股票；展開「熱門名單」可以自己改（空白、逗號或換行分開），「還原預設」回到內建那份。',
    '市值：只列收盤市值至少幾億元的股票（Sinotrade 公開資料，跟「公司資訊」同一份；ETF 不篩）。空白或 0＝不篩。',
    '更新：排行多久重排一次；看得很花可以放慢。滑鼠停在列表上時排序暫停，移開才重新排。',
    '前幾名：每個排行列幾檔，也決定最多訂閱幾檔行情（檔數 × 4；一檔訂零股五檔＋整股或股期兩個）。檔數越少訂閱越少，排行涵蓋的股票也越少。',
];

/** 價格照交易所的跳動點寫小數位（台積電 2,130、鴻海 228.0、永豐金 36.85）；股期的價格級距跟現貨一樣，用現貨合約算 */
const px = (r: CheapRow, v: number) => formatToTick(contractOf(r.code, r.exchange), v);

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
            className={`${c.input({ numeric: true })} ${s.capInput}`}
            value={text}
            placeholder='不篩'
            inputMode='decimal'
            aria-label='市值至少幾億元（空白＝不篩）'
            onChange={(e) => setText(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
                if (e.key === 'Enter') save();
            }}
        />
    );
}

/** 熱門名單：自己改（空白、逗號、換行分開），按「套用」才換 */
function HotEditor({ codes, onSave }: { codes: readonly string[]; onSave: (codes: string[]) => void }) {
    const [text, setText] = useState(() => codes.join(' '));
    const [saved, setSaved] = useState(false);
    const parsed = useMemo(() => parseHotCodes(text), [text]);
    const edit = (v: string) => {
        setText(v);
        setSaved(false);
    };
    return (
        <>
            <textarea
                id='oddrank-hot'
                className={s.hotText}
                value={text}
                rows={3}
                spellCheck={false}
                aria-label='熱門名單：股票代號，用空白、逗號或換行分開'
                placeholder='股票代號，用空白、逗號或換行分開（例：0050 2330 2890）'
                onChange={(e) => edit(e.target.value)}
            />
            <div className={s.hotActions}>
                <span>{`${parsed.length} 檔（最多 ${HOT_MAX}）；自選清單的股票會自動排進來，不用再加`}</span>
                <span className={s.spacer} />
                <button type='button' className={c.button({ tone: 'ghost' })} onClick={() => edit(HOT_ODD_CODES.join(' '))}>
                    還原預設
                </button>
                <button
                    type='button'
                    className={c.button({ tone: 'primary' })}
                    data-done={saved || undefined}
                    onClick={() => {
                        onSave(parsed);
                        setSaved(true);
                    }}
                >
                    {saved ? '已套用' : '套用'}
                </button>
            </div>
        </>
    );
}

export function OddRankPanel({ onPick }: { onPick: (code: string) => void }) {
    const [tab, setTab] = useState<CheapTab>(() => (readPref('tab') === 'futures' ? 'futures' : 'cheap'));
    // 每個排行列幾檔：也決定最多訂閱幾檔（避免訂閱太多，擠掉其他面板）
    const [top, setTop] = useState<number>(() => normTop(readPref('top')));
    const [capMin, setCapMin] = useState<number>(() => normCapMin(readPref('capmin')));
    const [refreshSec, setRefreshSec] = useState<number>(() => normRefresh(readPref('refresh')));
    const [hot, setHot] = useState<string[]>(() => loadHotCodes());
    const feed = useOddRankFeed(tab, top, { capMin, refreshSec, hot });
    const [picked, setPicked] = useState<string | null>(null);
    const [frozen, setFrozen] = useState<string[] | null>(null);
    // 按了「下單」：寫一行帶了什麼進下單匣（幾秒後收起來）
    const [sent, setSent] = useState<{ text: string; seq: number } | null>(null);
    useEffect(() => {
        if (!sent) return;
        const id = setTimeout(() => setSent(null), 8000);
        return () => clearTimeout(id);
    }, [sent]);
    // 扣費後折價的費用設定跟整零價差面板同一份（那邊改了，下次重排就用新的）
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const spreadPrefs = useMemo(() => loadOddSpreadPrefs(), [feed.rows]);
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
    const shown = frozen ? frozen.flatMap((code) => byCode.get(code) ?? []) : feed.rows;

    const pick = (r: CheapRow) => {
        setPicked(r.code);
        onPick(r.code);
    };
    // 帶進下單匣：換主畫面的商品（下單匣跟著換），再請下單匣切盤中零股、買進、價格帶零股委賣一；不送單
    const toTicket = (r: CheapRow) => {
        pick(r);
        sendToTicket({ code: r.code, lot: 'IntradayOdd', action: 'Buy', price: r.ask.price });
        setSent((o) => ({
            seq: (o?.seq ?? 0) + 1,
            text: `已帶進下單匣：${r.code} ${r.name}，盤中零股、買進、限價 ${px(r, r.ask.price)}（零股委賣一）。數量與送出請在下單匣確認。`,
        }));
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
    const scopeParts = [
        feed.scope.watch > 0 ? `自選 ${feed.scope.watch}` : null,
        feed.scope.hot > 0 ? `熱門 ${feed.scope.hot}` : null,
        feed.scope.scan > 0 ? `成交值 ${feed.scope.scan}` : null,
    ].filter(Boolean);
    const scopeLabel = scopeParts.length ? scopeParts.join('＋') : '自選＋熱門';
    const scopeHelp = [
        `只排有訂閱的 ${feed.subscribed} 檔${scopeParts.length ? `（${scopeParts.join('、')} 檔）` : ''}，不是全市場。`,
        `候選 ${feed.candidates} 檔${tab === 'futures' ? '（候選裡有個股期貨的）' : '：自選 → 熱門名單 → 整股成交值前 200 名'}，訂閱額度不夠時從後面減。`,
        ...(capLine ? [capLine] : []),
        `每榜前 ${top} 名：最多訂 ${feed.cap} 個行情（零股五檔＋${tab === 'futures' ? '股期近月' : '整股'}，一檔兩個），其他面板用掉的會再讓出來。`,
        'Shioaji 沒有全市場零股快照，零股行情只能逐檔訂閱，一個連線最多 200 個訂閱，所以這不是全市場排行。',
        `時間是最新一筆委賣或成交的時間（${feed.date || '還沒有資料'}）；排行${refreshSec === 1 ? '一有新行情就更新（每秒）' : `每 ${refreshSec} 秒更新一次`}。`,
    ];

    let notice: { tone: 'info' | 'warn'; text: string } | null = null;
    if (sent) notice = { tone: 'info', text: sent.text };
    else if (tab === 'cheap' && phase === 'auction') notice = { tone: 'warn', text: '整股收盤集合競價中（13:25～13:30），整股現價 13:30 收盤後再更新。' };
    else if (phase === 'closed' && feed.rows.length > 0) notice = { tone: 'info', text: `收盤了：顯示 ${timeLabel} 最後看到的委賣與成交。` };

    let empty: { phase: 'loading' | 'empty' | 'error'; text: string } | null = null;
    if (shown.length === 0) {
        if (feed.error && feed.candidates === 0) empty = { phase: 'error', text: `候選名單載入失敗：${feed.error}` };
        else if (feed.loading && feed.candidates === 0) empty = { phase: 'loading', text: '挑選零股名單…' };
        else if (tab === 'futures' && feed.futLoading) empty = { phase: 'loading', text: '讀取個股期貨清單…' };
        else if (capMin > 0 && feed.capState === 'ok' && feed.candidates === 0 && feed.beforeCap > 0)
            empty = { phase: 'empty', text: `候選名單裡沒有市值至少 ${capMin} 億的${tab === 'futures' ? '有個股期貨的' : ''}股票（候選是自選、熱門名單、整股成交值前 200 名）。` };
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
    const hotDefault = sameCodes(hot, HOT_ODD_CODES);

    return (
        <div className={s.shell}>
            <div className={s.toolbar}>
                <span className={s.scope}>
                    範圍 {scopeLabel} 共 <span className={s.strong}>{feed.subscribed}</span> 檔・<span className={s.strong}>{timeLabel}</span>
                </span>
                <span className={s.spacer} />
                <label className={s.field}>
                    前
                    <select
                        id='oddrank-top'
                        className={`${c.select} ${s.fitSelect}`}
                        value={top}
                        aria-label={`每個排行列幾名（也決定最多訂閱幾個行情；前 ${top} 名最多訂 ${subCapFor(top)} 個）`}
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
                <Tooltip label='重選名單'>
                    <button type='button' className={c.iconButton({ size: 'md' })} aria-label='重選名單' aria-busy={feed.loading} onClick={() => !feed.loading && feed.reload()}>
                        <RefreshCw className={c.icon.sm} aria-hidden />
                    </button>
                </Tooltip>
                <HoverPopover label='說明'>
                    <div className={s.help}>
                        {HELP.map((t) => (
                            <p key={t} className={s.helpText}>
                                {t}
                            </p>
                        ))}
                        <span className={s.helpTitle}>這次排的範圍</span>
                        {scopeHelp.map((t) => (
                            <p key={t} className={s.helpText}>
                                {t}
                            </p>
                        ))}
                    </div>
                </HoverPopover>
            </div>
            <div className={s.toolbar}>
                <label className={s.field}>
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
                {capMin > 0 && feed.capState === 'loading' && <span className={s.muted}>讀取市值…</span>}
                {capMin > 0 && feed.capState === 'error' && <span className={s.warnText}>市值讀不到，先不篩</span>}
                {capMin > 0 && feed.capState === 'ok' && (
                    <span className={s.muted}>
                        留 {feed.candidates}／{feed.beforeCap} 檔
                    </span>
                )}
                <span className={s.spacer} />
                <label className={s.field}>
                    更新
                    <select
                        id='oddrank-refresh'
                        className={`${c.select} ${s.fitSelect}`}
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
            <Collapsible
                label={`熱門名單 ${hot.length} 檔${hotDefault ? '（預設）' : '（改過）'}`}
                triggerClassName={c.button({ tone: 'outline' })}
                panelClassName={s.hotPanel}
            >
                <HotEditor
                    codes={hot}
                    onSave={(codes) => {
                        setHot(codes);
                        saveHotCodes(codes);
                    }}
                />
            </Collapsible>
            <Tabs
                value={tab}
                onChange={(t) => {
                    setTab(t);
                    writePref('tab', t);
                }}
                items={CHEAP_TABS.map((t) => ({ value: t.key, label: t.label }))}
                label='排行'
                orientation='horizontal'
                slide={false}
                className={s.tabs}
                listClassName={c.tabList}
                tabClassName={(on) => c.tab({ on, size: 'sm' })}
                panelClassName={s.tabPanel}
                actions={frozen ? <span className={c.tag()}>滑鼠在列表上，排序暫停</span> : undefined}
            >
                {notice && (
                    <div className={s.notice[notice.tone]} aria-live='polite'>
                        {notice.text}
                    </div>
                )}
                <div className={s.tableWrap}>
                    <table className={c.table}>
                        <thead>
                            <tr>
                                <th className={`${c.th} ${s.stickyHead}`}>標的</th>
                                <th className={`${c.th} ${s.stickyHead} ${s.right}`}>{HEAD[tab].ref}</th>
                                <th className={`${c.th} ${s.stickyHead} ${s.right}`}>零股委賣</th>
                                <th className={`${c.th} ${s.stickyHead} ${s.right}`}>{HEAD[tab].pct}</th>
                                {tab === 'cheap' && <th className={`${c.th} ${s.stickyHead} ${s.right}`}>扣費後</th>}
                                <th className={`${c.th} ${s.stickyHead} ${s.right}`}>委賣量(股)</th>
                                <th className={`${c.th} ${s.stickyHead}`}>
                                    <span className={s.muted}>帶進下單匣</span>
                                </th>
                            </tr>
                        </thead>
                        <tbody onMouseEnter={() => setFrozen(feed.rows.map((r) => r.code))} onMouseLeave={() => setFrozen(null)}>
                            {shown.map((r) => {
                                const net = tab === 'cheap' ? netCheapPct(r, spreadPrefs) : null;
                                return (
                                    <tr key={r.code} data-code={r.code} className={`${c.tr} ${s.row}`} aria-selected={picked === r.code} onClick={() => pick(r)}>
                                        <td className={c.td}>
                                            <button
                                                type='button'
                                                className={c.button({ tone: 'ghost', size: 'sm' })}
                                                aria-label={`${r.code} ${r.name}${r.exchange === 'OTC' ? '（上櫃）' : ''}${r.etf ? '（ETF）' : ''}：換主畫面的商品`}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    pick(r);
                                                }}
                                            >
                                                <span className={s.sym}>
                                                    <span className={s.code}>{r.code}</span>
                                                    <span className={s.name}>{r.name}</span>
                                                </span>
                                            </button>
                                        </td>
                                        <td className={`${c.td} ${c.numCell}`}>{px(r, r.ref.close)}</td>
                                        <td className={`${c.td} ${c.numCell} ${s.ask}`}>{px(r, r.ask.price)}</td>
                                        <td className={`${c.td} ${c.numCell}`}>
                                            <span className={c.tag({ tone: r.pct < 0 ? 'down' : 'up' })}>{fmtPct(r.pct)}</span>
                                        </td>
                                        {tab === 'cheap' && (
                                            <td className={`${c.td} ${c.numCell} ${net !== null && net < 0 ? s.net.cheaper : s.net.gone}`}>{net === null ? '—' : fmtPct(net)}</td>
                                        )}
                                        <td className={`${c.td} ${c.numCell}`}>{fmtInt(r.ask.volume)}</td>
                                        <td className={c.td}>
                                            <button
                                                type='button'
                                                className={c.button({ tone: 'outline', size: 'sm' })}
                                                aria-label={`${r.code} ${r.name}：帶進下單匣（盤中零股、買進、限價 ${px(r, r.ask.price)}），在下單匣確認送出`}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    toTicket(r);
                                                }}
                                            >
                                                下單
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    {empty && (
                        <div className={s.empty}>
                            <AsyncStatus
                                phase={empty.phase}
                                text={empty.text}
                                action={
                                    empty.phase === 'error' ? (
                                        <button type='button' className={c.button({ tone: 'outline', size: 'sm' })} onClick={feed.reload}>
                                            重試
                                        </button>
                                    ) : undefined
                                }
                            />
                        </div>
                    )}
                </div>
            </Tabs>
            <p className={s.compliance}>{COMPLIANCE[tab]}</p>
        </div>
    );
}
