// src/components/odd-rank.tsx — 零股撿便宜排行榜：零股比整股便宜排行、股期與零股正價差排行（盤中零股）
//
// 只排有訂閱的股票（自選、熱門名單、整股成交值前 200），不是全市場：Shioaji 沒有全市場零股快照，
// 零股五檔只能逐檔訂閱，所以畫面寫清楚範圍。資料與訂閱在 hooks/use-odd-rank-feed.ts，算法在 lib/odd-rank.ts。
// 只看盤、不送單：點一列換主畫面的商品（onPick），下單面板跟著主畫面換。

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, Check, Pause, Settings2, TriangleAlert } from 'lucide-react';
import { useOddRankFeed, type OddRankFailed } from '../hooks/use-odd-rank-feed';
import {
    CHEAP_TABS,
    FEED_STALL_MS,
    FRESH_MS,
    FUT_FRESH_MS,
    HOT_MAX,
    HOT_ODD_CODES,
    ODD_FRESH_MS,
    REFRESH_OPTIONS,
    TOP_DEFAULT,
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
    twDate,
    type CheapRow,
    type CheapTab,
} from '../lib/odd-rank';
import { loadOddSpreadPrefs, type OddSpreadPrefs } from '../lib/odd-spread';
import { fmtNum } from '../lib/utils/format';
import { tickDecimals, tickSizeFor } from '../lib/utils/ticksize';
import { Dialog, HoverPopover, Switch, Tabs, Tooltip } from '../ui';
import { AsyncStatus, type AsyncPhase } from './async-status';
import * as c from './controls.css';
import * as s from './odd-rank.css';
import { Orb } from './orb';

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

/** 兩個排行的欄名：拿來比的價格、差幾 % */
const HEAD: Record<CheapTab, { ref: string; pct: string }> = {
    cheap: { ref: '整股現價', pct: '折價' },
    futures: { ref: '股期現價', pct: '正價差' },
};

/** 風險提醒：表格下面固定顯示的一句，接在範圍（scopeLine）後面；完整的「合規防呆」在說明裡（HELP） */
const RISK: Record<CheapTab, string> = {
    cheap: '盤中零股每 5 秒撮合一次，看到的價差不一定成交得到，折價也還沒扣手續費。',
    futures: '個股期貨有到期日、保證金與槓桿，正價差不代表零股比較划算。',
};

/** 買零賣整怎麼算：費用用「整零價差」面板的設定 */
const roundTripHelp = (p: OddSpreadPrefs) => {
    const discount = p.discount === 1 ? '沒有打折' : `${fmtNum(p.discount * 10, { max: 2 })} 折`;
    const tax = p.taxRate === null ? '照商品' : `${fmtNum(p.taxRate * 100, { max: 3 })}%`;
    return `零股照委賣一買 1,000 股、再當整股照現價賣 1 張，扣兩邊手續費與賣出證交稅後，賺或賠幾 %。單純想買的人看「折價」就好。目前手續費${discount}、每筆最低整股 ${p.minFeeRound} 元與零股 ${p.minFeeOdd} 元、證交稅${tax}，在「整零價差」面板改。面板太窄時不顯示這一欄，拉寬就會出現。`;
};

/** 買零賣整的損益：寫「賺」「賠」不用正負號，免得看成當日漲跌（netCheapPct 負的＝還有折價＝賺） */
const netLabel = (net: number) => {
    const v = Math.round(-net * 100) / 100;
    return (
        <>
            {v !== 0 && <span className={s.word}>{v > 0 ? '賺 ' : '賠 '}</span>}
            {`${fmtNum(Math.abs(v), { min: 2, max: 2 })}%`}
        </>
    );
};

/** 詞＋解釋；寫了 tab 的只在那個排行顯示 */
type HelpItem = { term: string; text: string | ((p: OddSpreadPrefs) => string); tab?: CheapTab };

/** 說明：表格上的數字與按鈕 */
const HELP: HelpItem[] = [
    {
        term: '折價',
        tab: 'cheap',
        text: `零股現在最便宜的賣價（委賣一）比整股現價低幾 %。只列比較便宜的，折價越多越前面；整股 ${FRESH_MS / 1000} 秒內要有成交，零股委賣要是 ${ODD_FRESH_MS / 1000} 秒內的。`,
    },
    {
        term: '正價差',
        tab: 'futures',
        text: `股期近月現價比零股現在最便宜的賣價（委賣一）高幾 %。只列比較高的，差越多越前面；股期 ${FUT_FRESH_MS / 60_000} 分鐘內要有成交，零股委賣要是 ${ODD_FRESH_MS / 1000} 秒內的。`,
    },
    { term: '點一列', text: '主畫面換成那一檔，下單面板也跟著換。下單面板預設是整股，要買零股請先選「盤中零股」，價格會跟著換成零股行情。' },
    { term: '合規防呆', tab: 'cheap', text: '盤中零股每 5 秒集合競價、整股逐筆撮合，存在時間差與手續費成本；掛賣的股數可能很少，想買的量不一定都買得到。' },
    {
        term: '合規防呆',
        tab: 'futures',
        text: '個股期貨是期貨合約（有到期日、保證金與槓桿），價格含持有成本，正價差不代表零股一定比較划算；盤中零股每 5 秒集合競價，存在時間差與手續費成本；掛賣的股數可能很少，想買的量不一定都買得到。',
    },
];

/** 設定的說明：放在設定裡 */
const SETTINGS_HELP: HelpItem[] = [
    { term: '買零賣整', tab: 'cheap', text: roundTripHelp },
    { term: '前幾名', text: '每個排行列幾檔，也決定最多訂閱幾檔行情（檔數 × 4；一檔訂零股五檔＋整股或股期兩個）。檔數越少訂閱越少，排行涵蓋的股票也越少。' },
    { term: '市值', text: '只列收盤市值至少幾億元的股票（Sinotrade 公開資料，跟「公司資訊」同一份；ETF 不篩）。空白或 0＝不篩。' },
    { term: '更新', text: '排行多久重排一次；看得很花可以放慢。滑鼠停在列表上時排序暫停，列不移動，不再符合條件的寫「—」；移開才重新排。' },
    { term: '熱門名單', text: '自選以外，另外要排的股票；用空白、逗號或換行分開，「還原預設」回到內建那份。' },
    { term: '重選名單', text: '重新讀一次自選清單、整股成交值前 200 名、個股期貨清單與市值，再挑要排的股票。' },
];

const helpItems = (items: HelpItem[], prefs: OddSpreadPrefs) =>
    items.map((h) => (
        <p key={h.term} className={s.helpText}>
            <strong className={s.helpTitle}>{h.term}</strong> {typeof h.text === 'string' ? h.text : h.text(prefs)}
        </p>
    ));

/** 小數位數照現貨的跳動點（台積電 2,130、鴻海 228.0、永豐金 36.85），數字照實寫：千元以上的股期每 1 元一檔，湊成現貨的 5 元一檔會寫錯 */
const px = (r: CheapRow, v: number) => {
    const digits = tickDecimals(tickSizeFor(contractOf(r.code, r.exchange), v));
    return fmtNum(v, { min: digits, max: digits });
};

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

/** 熱門名單：自己改（空白、逗號、換行分開），按「套用」才換；help 放在按鈕那一列的左邊 */
function HotEditor({ text, onText, onSave, help }: { text: string; onText: (text: string) => void; onSave: (codes: string[]) => void; help: ReactNode }) {
    const [saved, setSaved] = useState(false);
    // 「已套用」1.4 秒後換回「套用」（ui-design-system.md〈動態〉）
    useEffect(() => {
        if (!saved) return;
        const id = setTimeout(() => setSaved(false), 1400);
        return () => clearTimeout(id);
    }, [saved]);
    const parsed = useMemo(() => parseHotCodes(text), [text]);
    const edit = (v: string) => {
        onText(v);
        setSaved(false);
    };
    return (
        <>
            <textarea
                id='oddrank-hot'
                className={s.hotText}
                value={text}
                rows={7}
                spellCheck={false}
                aria-label='熱門名單：股票代號，用空白、逗號或換行分開'
                placeholder='股票代號，用空白、逗號或換行分開（例：0050 2330 2890）'
                onChange={(e) => edit(e.target.value)}
            />
            <p className={s.hint}>{`${parsed.length} 檔（最多 ${HOT_MAX}）；自選清單的股票會自動排進來，不用再加`}</p>
            <div className={s.hotActions}>
                {help}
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
                    {saved ? (
                        <span key='done' className={c.swapIn}>
                            <Check className={`${c.icon.md} ${c.drawnCheck}`} aria-hidden='true' />
                            已套用
                        </span>
                    ) : (
                        '套用'
                    )}
                </button>
            </div>
        </>
    );
}

/** 重試：讀取中寫 aria-busy、按了沒反應（ui-design-system.md〈動態〉的處理中） */
function RetryButton({ busy, onRetry }: { busy: boolean; onRetry: () => void }) {
    return (
        <button type='button' className={c.button({ tone: 'outline', size: 'sm' })} aria-busy={busy} aria-disabled={busy} onClick={() => !busy && onRetry()}>
            <span key={busy ? 'busy' : 'idle'} className={c.swapIn}>
                {busy && <Orb size={12} variant='ring' />}
                重試
            </span>
        </button>
    );
}

/** 自選清單、成交值排行讀不到時，表格下面寫哪一份讀不到、這次少排了什麼；都讀到了回 null */
function listsNotice(failed: OddRankFailed): string | null {
    if (failed.watch && failed.scan) return '自選清單、成交值排行讀不到，這次只排熱門名單。';
    if (failed.watch) return '自選清單讀不到，這次沒排自選的股票。';
    if (failed.scan) return '成交值排行讀不到，這次沒排成交值前 200 名。';
    return null;
}

type ShownRow = CheapRow & { gone?: boolean };

export function OddRankPanel({ onPick }: { onPick: (code: string) => void }) {
    const [tab, setTab] = useState<CheapTab>(() => (readPref('tab') === 'futures' ? 'futures' : 'cheap'));
    // 每個排行列幾檔：也決定最多訂閱幾檔（避免訂閱太多，擠掉其他面板）
    const [top, setTop] = useState<number>(() => normTop(readPref('top')));
    const [capMin, setCapMin] = useState<number>(() => normCapMin(readPref('capmin')));
    const [refreshSec, setRefreshSec] = useState<number>(() => normRefresh(readPref('refresh')));
    const [hot, setHot] = useState<string[]>(() => loadHotCodes());
    const [settings, setSettings] = useState(false);
    // 熱門名單打到一半的字：關掉設定再打開還在
    const [hotText, setHotText] = useState(() => hot.join(' '));
    // 「買零賣整」給做價差的人看，預設收起來
    const [showNet, setShowNet] = useState(() => readPref('net') === '1');
    const feed = useOddRankFeed(tab, top, { capMin, refreshSec, hot });
    const [picked, setPicked] = useState<string | null>(null);
    const topRows = useMemo(() => feed.rows.slice(0, top), [feed.rows, top]);
    // 滑鼠停在列表上時排序暫停：留著當下的那幾列（不消失、不移位，點到的就是看到的那一檔）
    const [frozen, setFrozen] = useState<CheapRow[] | null>(null);
    const hovering = useRef(false);
    const hold = () => setFrozen((f) => f ?? topRows);
    // 買零賣整的費用設定跟整零價差面板同一份（那邊改了，下次重排就用新的）
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const spreadPrefs = useMemo(() => loadOddSpreadPrefs(), [feed.rows]);
    // 時段（盤中、收盤…）每 15 秒看一次；視窗藏起來時停掉，回到前景馬上看一次（UX-PERF-1）
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!feed.visible) return;
        setNow(Date.now());
        const id = setInterval(() => setNow(Date.now()), 15_000);
        return () => clearInterval(id);
    }, [feed.visible]);
    const phase = phaseAt(now);
    // 這個排行的時段：股期交易到 13:45
    const tabPhase = phaseAt(now, tab);

    // 沒有可以比的行情：還沒到、停住了，或收盤後才切過來
    const noQuotes = feed.stale !== null || feed.withAsk === 0 || feed.withRef === 0;
    // 換排行、換檔數、沒有行情了：暫停中的那一份作廢，重算好的新排行進來時（滑鼠還在列表上）再接著暫停
    useEffect(() => {
        setFrozen(null);
    }, [tab, top, noQuotes]);
    useEffect(() => {
        // 列清掉了：滑鼠底下沒東西，移開時不一定收得到「離開」，不再當成停著（不然回來後會一直暫停）
        if (topRows.length === 0) hovering.current = false;
        else if (hovering.current) hold();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [topRows]);
    const byCode = useMemo(() => new Map(feed.rows.map((r) => [r.code, r])), [feed.rows]);
    // 暫停中：還符合條件的換成最新的數字（被擠出前幾名的也是）；不再便宜、行情舊了的留著那一列，數字寫「—」
    const shown: ShownRow[] = frozen ? frozen.map((r) => byCode.get(r.code) ?? { ...r, gone: true }) : topRows;

    const pick = (r: CheapRow) => {
        setPicked(r.code);
        onPick(r.code);
    };

    // 盤中寫到秒；收盤後停在最後一筆，寫「已收盤」和幾點。不是今天的寫日期
    const isToday = feed.date === twDate(now);
    const clock = twClock(feed.clock);
    const day = feed.date.slice(5).replace('-', '/');
    const timeLabel = !feed.date ? '—' : tabPhase === 'closed' ? `已收盤 ${isToday ? clock.slice(0, 5) : day}` : isToday ? clock : `${day} ${clock.slice(0, 5)}`;
    // 市值門檻：表格下面寫短的（label），「說明」寫整句（help）
    const cap =
        capMin <= 0
            ? null
            : feed.capState === 'ok'
              ? {
                    label: `市值 ≥ ${capMin} 億`,
                    help: `市值至少 ${capMin} 億：候選 ${feed.beforeCap} 檔留 ${feed.candidates} 檔（${feed.capAsOf || '最近'} 收盤市值，Sinotrade 公開資料；ETF 不篩）。`,
                }
              : feed.capState === 'error'
                ? { label: '市值讀不到，先不篩', help: '市值資料讀不到，這次先不篩。' }
                : { label: '讀取市值…', help: '讀取市值資料中，讀好才篩。' };
    const sources = [
        { name: '自選', n: feed.scope.watch },
        { name: '熱門', n: feed.scope.hot },
        { name: '成交值', n: feed.scope.scan },
    ].filter((x) => x.n > 0);
    // 這次排的是哪些股票：固定寫在表格下面；各來源幾檔寫在「說明」
    const scopeLine =
        feed.subscribed > 0
            ? `只排${sources.map((x) => x.name).join('、')}${cap ? `（${cap.label}）` : ''}共 ${feed.subscribed} 檔，不是全市場。`
            : '只排自選、熱門名單與成交值前 200 名，不是全市場。';
    const scopeHelp = [
        `只排有訂閱的 ${feed.subscribed} 檔${sources.length ? `（${sources.map((x) => `${x.name} ${x.n}`).join('＋')}）` : ''}，不是全市場：Shioaji 沒有全市場零股快照，零股行情只能逐檔訂閱，一個連線最多 200 個訂閱。`,
        `候選 ${feed.candidates} 檔${tab === 'futures' ? '（候選裡有個股期貨的）' : '：自選 → 熱門名單 → 整股成交值前 200 名'}，訂閱額度不夠時從後面減。`,
        ...(cap ? [cap.help] : []),
        `每榜前 ${top} 名：最多訂 ${feed.cap} 個行情（零股五檔＋${tab === 'futures' ? '股期近月' : '整股'}，一檔兩個），其他面板用掉的會再讓出來。`,
        `時間是最新一筆行情的時間（${feed.date || '還沒有資料'}），收盤後停在最後一筆；13:25 以前超過 ${FEED_STALL_MS / 60_000} 分鐘（照電腦時間）沒有新行情時，排行先不列。排行${refreshSec === 1 ? '一有新行情就更新（每秒）' : `每 ${refreshSec} 秒更新一次`}。`,
    ];

    // 表格是空的時候寫為什麼：讀取中、讀不到（寫哪一份，給重試）、行情是舊的、還在等行情、真的沒有
    const refName = tab === 'futures' ? '股期' : '整股';
    let empty: { phase: AsyncPhase; text: string; action?: ReactNode } | null = null;
    if (shown.length === 0) {
        if (feed.failed.catalog) empty = { phase: 'error', text: '股票目錄讀不到，排不出候選名單。', action: <RetryButton busy={feed.loading} onRetry={feed.reload} /> };
        else if (feed.loading && feed.candidates === 0) empty = { phase: 'loading', text: '挑選零股名單…' };
        else if (tab === 'futures' && feed.futLoading) empty = { phase: 'loading', text: '讀取個股期貨清單…' };
        else if (tab === 'futures' && feed.failed.futures)
            empty = { phase: 'error', text: '個股期貨清單讀不到，排不出股期正價差。', action: <RetryButton busy={feed.futLoading} onRetry={feed.reload} /> };
        // 自選、成交值排行讀不到時，表格下面另外寫哪一份讀不到、給重試
        else if (feed.poolSize === 0) empty = { phase: 'empty', text: '候選名單是空的：自選、熱門名單、成交值排行裡沒有能排的股票。' };
        else if (capMin > 0 && feed.capState === 'ok' && feed.candidates === 0 && feed.beforeCap > 0)
            empty = { phase: 'empty', text: `候選名單裡沒有市值至少 ${capMin} 億的${tab === 'futures' ? '有個股期貨的' : ''}股票（候選是自選、熱門名單、整股成交值前 200 名）。` };
        else if (tab === 'futures' && feed.candidates === 0) empty = { phase: 'empty', text: '候選名單裡沒有個股期貨的股票。' };
        else if (phase === 'pre') empty = { phase: 'empty', text: '盤中零股 9:00 開始撮合（8:30～9:00 是試算），開始後才有排行。' };
        else if (feed.withAsk === 0 || feed.stale) {
            empty = phase === 'closed'
                ? { phase: 'empty', text: '收盤了，沒有零股行情。盤中（9:00～13:30）開著這個面板才看得到。' }
                : !feed.idle
                    ? { phase: 'loading', text: `已訂閱 ${feed.subscribed} 檔，等待${feed.stale === 'old' ? '今天的' : ''}零股行情…` }
                    : feed.stale === 'quiet'
                        ? { phase: 'error', text: `行情超過 ${FEED_STALL_MS / 60_000} 分鐘沒有更新${clock && `（最後一筆 ${clock}）`}，先不排；有新行情會自動重排。` }
                        : { phase: 'empty', text: '今天還沒有行情，可能是休市或行情中斷；有行情會自動重排。' };
        } else if (feed.withRef === 0) {
            // 剛切過來，夠新的成交還沒到（切走時退訂了，手上的是舊的），不是「目前沒有」；收盤後就不會來了
            empty = tabPhase === 'closed'
                ? { phase: 'empty', text: `收盤了，沒有夠新的${refName}成交可以比。盤中才看得到。` }
                : { phase: 'loading', text: `已訂閱 ${feed.sideSubscribed} 檔${refName}，等待${refName}成交…` };
        } else if (tab === 'cheap') {
            empty = { phase: 'empty', text: `目前沒有零股比整股便宜的股票（整股 ${FRESH_MS / 1000} 秒內要有成交，零股委賣要是 ${ODD_FRESH_MS / 1000} 秒內的）。` };
        } else {
            empty = { phase: 'empty', text: `目前沒有股期比零股貴的股票（股期 ${FUT_FRESH_MS / 60_000} 分鐘內要有成交，零股委賣要是 ${ODD_FRESH_MS / 1000} 秒內的）。` };
        }
    }
    // 股票目錄讀得到、自選或成交值排行讀不到：排行照樣排其他的，表格下面寫少了哪一份、給重試
    const listsText = feed.failed.catalog ? null : listsNotice(feed.failed);
    const netOn = tab === 'cheap' && showNet;
    const hotDefault = sameCodes(hot, HOT_ODD_CODES);
    // 設定鈕只有圖示：滑過和螢幕閱讀器讀得到改過哪些
    const settingsLabel = ['排行設定', top !== TOP_DEFAULT && `前 ${top} 名`, cap?.label, refreshSec > 1 && refreshLabel(refreshSec), !hotDefault && '熱門名單改過'].filter(Boolean).join('・');

    return (
        <div className={s.shell}>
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
                // 不用滑動的 indicatorClassName：面板跟著報價每秒重畫，指示線每次 render 都會量版面（UX-PERF-1）；選中的外框與淡底由 tabOn 畫
                tabClassName={(on) => `${c.tab({ on, size: 'sm' })} ${s.tabOn}`}
                panelClassName={s.tabPanel}
                headerClassName={s.tabsHeader}
                actions={
                    <div className={s.status}>
                        {timeLabel}
                        <Tooltip label={settingsLabel}>
                            <button type='button' className={`${c.iconButton()} ${s.settingsButton}`} aria-label={settingsLabel} aria-haspopup='dialog' onClick={() => setSettings(true)}>
                                <Settings2 className={c.icon.sm} aria-hidden='true' />
                            </button>
                        </Tooltip>
                    </div>
                }
            >
                <div className={s.tableWrap}>
                    <table className={`${c.table} ${s.table}`}>
                        <thead>
                            <tr>
                                <th className={`${c.th} ${s.stickyHead} ${s.symCell}`}>標的</th>
                                <th className={`${c.th} ${s.stickyHead} ${s.right}`}>{HEAD[tab].ref}</th>
                                {netOn && <th className={`${c.th} ${s.stickyHead} ${s.right} ${s.net.head}`}>買零賣整</th>}
                                <th className={`${c.th} ${s.stickyHead} ${s.right} ${s.pctCell}`} aria-sort='descending'>
                                    <span className={s.sorted}>
                                        {HEAD[tab].pct}
                                        {/* 滑鼠停在列表上時排序暫停：箭頭換成暫停，大小一樣，字不會移位 */}
                                        {frozen ? <Pause className={c.icon.sm} aria-label='排序暫停' /> : <ArrowDown className={c.icon.sm} aria-hidden='true' />}
                                    </span>
                                </th>
                            </tr>
                        </thead>
                        <tbody
                            // 用 pointer 事件：觸控點一下，手指放開就算離開
                            onPointerEnter={() => {
                                hovering.current = true;
                                hold();
                            }}
                            onPointerLeave={() => {
                                hovering.current = false;
                                setFrozen(null);
                            }}
                        >
                            {shown.map((r) => {
                                const net = netOn && !r.gone ? netCheapPct(r, spreadPrefs) : null;
                                return (
                                    <tr key={r.code} data-code={r.code} className={`${c.tr} ${s.row}`} aria-selected={picked === r.code} onClick={() => pick(r)}>
                                        <td className={`${c.td} ${s.symCell}`}>
                                            <button
                                                type='button'
                                                className={`${c.button({ tone: 'ghost', size: 'sm' })} ${s.symButton}`}
                                                aria-label={`${r.code} ${r.name}${r.exchange === 'OTC' ? '（上櫃）' : ''}${r.etf ? '（ETF）' : ''}：換主畫面的商品`}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    pick(r);
                                                }}
                                            >
                                                <span className={s.sym}>
                                                    <span className={s.name} title={r.name}>
                                                        {r.name}
                                                    </span>
                                                    <span className={s.code}>{r.code}</span>
                                                </span>
                                            </button>
                                        </td>
                                        <td className={`${c.td} ${s.num}`}>{r.gone ? '—' : px(r, r.ref.close)}</td>
                                        {netOn && <td className={`${c.td} ${s.num} ${net !== null && net < 0 ? s.net.gain : s.net.loss}`}>{net === null ? '—' : netLabel(net)}</td>}
                                        <td className={`${c.td} ${s.num} ${s.pctCell}`}>
                                            {/* 折價、正價差不是漲跌：不帶正負號、不用漲跌色 */}
                                            <span className={s.pct}>{r.gone ? '—' : `${fmtNum(Math.abs(r.pct), { min: 2, max: 2 })}%`}</span>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    {empty && (
                        <div className={s.empty}>
                            <AsyncStatus phase={empty.phase} text={empty.text} action={empty.action} />
                        </div>
                    )}
                </div>
            </Tabs>
            {/* 放在表格下面：出現、收起時表格的列不位移。在分頁外面，表格才會照剩下的高度取整列 */}
            {listsText && (
                <div className={`${s.notice} ${s.retryNotice}`} role='alert'>
                    <span>
                        <TriangleAlert className={c.icon.inline} aria-hidden='true' /> {listsText}
                    </span>
                    <RetryButton busy={feed.loading} onRetry={feed.reload} />
                </div>
            )}
            {tab === 'cheap' && phase === 'auction' && shown.length > 0 && (
                <div className={s.notice} aria-live='polite'>
                    <TriangleAlert className={c.icon.inline} aria-hidden='true' /> 整股收盤集合競價中（13:25～13:30），整股現價 13:30 收盤後再更新。
                </div>
            )}
            <p className={s.footnote}>
                {/* 空格換成 \u00a0：換行只斷在標點 */}
                {(scopeLine + RISK[tab]).replace(/ /g, '\u00a0')}{' '}
                <HoverPopover label='說明'>
                    <div className={s.help}>
                        {helpItems(HELP.filter((h) => !h.tab || h.tab === tab), spreadPrefs)}
                        <span className={s.helpTitle}>這次排的範圍</span>
                        {scopeHelp.map((t) => (
                            <p key={t} className={s.helpText}>
                                {t}
                            </p>
                        ))}
                    </div>
                </HoverPopover>
            </p>
            <Dialog title='排行設定' open={settings} onClose={() => setSettings(false)}>
                <label className={s.setting}>
                    前幾名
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
                            <option key={n} value={n}>{`前 ${n} 名`}</option>
                        ))}
                    </select>
                </label>
                <label className={s.setting}>
                    市值
                    <span className={s.control}>
                        ≥
                        <CapInput
                            value={capMin}
                            onSave={(v) => {
                                setCapMin(v);
                                writePref('capmin', String(v));
                            }}
                        />
                        億
                    </span>
                </label>
                <label className={s.setting}>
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
                {tab === 'cheap' && (
                    <label className={s.setting}>
                        買零賣整
                        <Switch
                            checked={showNet}
                            label='顯示買零賣整'
                            onChange={(v) => {
                                setShowNet(v);
                                writePref('net', v ? '1' : '0');
                            }}
                        />
                    </label>
                )}
                <div className={s.setting}>
                    {`熱門名單 ${hot.length} 檔${hotDefault ? '（預設）' : '（改過）'}`}
                    <button
                        type='button'
                        className={c.button({ tone: 'outline', size: 'sm' })}
                        aria-busy={feed.loading}
                        aria-disabled={feed.loading}
                        onClick={() => !feed.loading && feed.reload()}
                    >
                        <span key={feed.loading ? 'busy' : 'idle'} className={c.swapIn}>
                            {feed.loading && <Orb size={12} variant='ring' />}
                            重選名單
                        </span>
                    </button>
                </div>
                <div className={s.hot}>
                    <HotEditor
                        text={hotText}
                        onText={setHotText}
                        onSave={(codes) => {
                            setHot(codes);
                            saveHotCodes(codes);
                        }}
                        help={
                            <HoverPopover label='設定說明'>
                                <div className={s.help}>{helpItems(SETTINGS_HELP.filter((h) => !h.tab || h.tab === tab), spreadPrefs)}</div>
                            </HoverPopover>
                        }
                    />
                </div>
            </Dialog>
        </div>
    );
}
