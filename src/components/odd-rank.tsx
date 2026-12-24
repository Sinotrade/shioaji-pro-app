// src/components/odd-rank.tsx — 零股撿便宜排行榜：零股比整股便宜排行、股期與零股正價差排行（盤中零股）
//
// 只排有訂閱的股票（自選、熱門名單、整股成交值前 200），不是全市場：Shioaji 沒有全市場零股快照，
// 零股五檔只能逐檔訂閱，所以畫面寫清楚範圍。資料與訂閱在 hooks/use-odd-rank-feed.ts，算法在 lib/odd-rank.ts。
// 排行面板只看盤、不自己送單：每一列的「帶入」把那一檔帶入既有的下單匣（盤中零股、買進、價格帶零股委賣一），
// 數量與送出在下單匣確認（lib/ticket-intent.ts）。

import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, Check, TriangleAlert } from 'lucide-react';
import { useOddRankFeed } from '../hooks/use-odd-rank-feed';
import {
    CHEAP_TABS,
    FRESH_MS,
    FUT_FRESH_MS,
    HOT_MAX,
    HOT_ODD_CODES,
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
import { sendToTicket } from '../lib/ticket-intent';
import { fmtInt, fmtNum } from '../lib/utils/format';
import { formatToTick } from '../lib/utils/ticksize';
import { Collapsible, HoverPopover, Switch, Tabs } from '../ui';
import { AsyncStatus } from './async-status';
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

/** 兩個排行的表頭（第二欄、第四欄不一樣） */
const HEAD: Record<CheapTab, { ref: string; refShort: string; pct: string }> = {
    cheap: { ref: '整股現價', refShort: '整股', pct: '折價' },
    futures: { ref: '股期現價', refShort: '股期', pct: '正價差' },
};

/** 風險提醒：表格下面固定顯示的一句；完整的「合規防呆」在說明裡（HELP） */
const RISK: Record<CheapTab, string> = {
    cheap: '盤中零股每 5 秒撮合一次，看到的價差不一定成交得到，折價也還沒扣手續費。',
    futures: '個股期貨有到期日、保證金與槓桿，正價差不代表零股比較划算。',
};

/** 買零賣整怎麼算：費用用「整零價差」面板的設定 */
const roundTripHelp = (p: OddSpreadPrefs) => {
    const discount = p.discount === 1 ? '沒有打折' : `${fmtNum(p.discount * 10, { max: 2 })} 折`;
    const tax = p.taxRate === null ? '照商品' : `${fmtNum(p.taxRate * 100, { max: 3 })}%`;
    return `零股照委賣一買 1,000 股、再當整股照現價賣 1 張（面板窄時寫「轉賣」），扣兩邊手續費與賣出證交稅後，賺或賠幾 %。單純想買的人看「折價」就好。目前手續費${discount}、每筆最低整股 ${p.minFeeRound} 元與零股 ${p.minFeeOdd} 元、證交稅${tax}，在「整零價差」面板改。`;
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
    { term: '折價', tab: 'cheap', text: '零股委賣一（現在掛著最便宜的零股賣單）比整股現價低多少，除以整股現價。只列比較低的，折價越多越前面；整股 60 秒內要有成交。' },
    { term: '正價差', tab: 'futures', text: '股期近月現價比零股委賣一高多少，除以零股委賣一。只列比較高的，差越多越前面；股期 5 分鐘內要有成交。' },
    { term: '委賣量', text: '零股委賣一那一檔掛著的股數。' },
    { term: '帶入', text: '把那一檔帶入「下單面板」（切到盤中零股、買進、價格帶零股委賣一），數量與送出在下單面板確認；排行面板不送單。下單面板要跟著主畫面的商品才收得到。點一列只換主畫面的商品。' },
    { term: '合規防呆', tab: 'cheap', text: '盤中零股每 5 秒集合競價、整股逐筆撮合，存在時間差與手續費成本；同步揭露委賣量深度避免流動性溢價。' },
    {
        term: '合規防呆',
        tab: 'futures',
        text: '個股期貨是期貨合約（有到期日、保證金與槓桿），價格含持有成本，正價差不代表零股一定比較划算；盤中零股每 5 秒集合競價，存在時間差與手續費成本；同步揭露委賣量深度避免流動性溢價。',
    },
];

/** 設定的說明：放在設定裡 */
const SETTINGS_HELP: HelpItem[] = [
    { term: '買零賣整', tab: 'cheap', text: roundTripHelp },
    { term: '前幾名', text: '每個排行列幾檔，也決定最多訂閱幾檔行情（檔數 × 4；一檔訂零股五檔＋整股或股期兩個）。檔數越少訂閱越少，排行涵蓋的股票也越少。' },
    { term: '市值', text: '只列收盤市值至少幾億元的股票（Sinotrade 公開資料，跟「公司資訊」同一份；ETF 不篩）。空白或 0＝不篩。' },
    { term: '更新', text: '排行多久重排一次；看得很花可以放慢。滑鼠停在列表上時排序暫停，移開才重新排。' },
    { term: '熱門名單', text: '自選以外，另外要排的股票；用空白、逗號或換行分開，「還原預設」回到內建那份。' },
    { term: '重選名單', text: '重新讀一次自選清單與整股成交值前 200 名，再挑要排的股票。' },
];

const helpItems = (items: HelpItem[], prefs: OddSpreadPrefs) =>
    items.map((h) => (
        <p key={h.term} className={s.helpText}>
            <strong className={s.helpTitle}>{h.term}</strong> {typeof h.text === 'string' ? h.text : h.text(prefs)}
        </p>
    ));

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
    // 「已套用」1.4 秒後換回「套用」（ui-design-system.md〈動態〉）
    useEffect(() => {
        if (!saved) return;
        const id = setTimeout(() => setSaved(false), 1400);
        return () => clearTimeout(id);
    }, [saved]);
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

export function OddRankPanel({ onPick }: { onPick: (code: string) => void }) {
    const [tab, setTab] = useState<CheapTab>(() => (readPref('tab') === 'futures' ? 'futures' : 'cheap'));
    // 每個排行列幾檔：也決定最多訂閱幾檔（避免訂閱太多，擠掉其他面板）
    const [top, setTop] = useState<number>(() => normTop(readPref('top')));
    const [capMin, setCapMin] = useState<number>(() => normCapMin(readPref('capmin')));
    const [refreshSec, setRefreshSec] = useState<number>(() => normRefresh(readPref('refresh')));
    const [hot, setHot] = useState<string[]>(() => loadHotCodes());
    // 「買零賣整」給做價差的人看，預設收起來
    const [showNet, setShowNet] = useState(() => readPref('net') === '1');
    const feed = useOddRankFeed(tab, top, { capMin, refreshSec, hot });
    const [picked, setPicked] = useState<string | null>(null);
    const [frozen, setFrozen] = useState<string[] | null>(null);
    // 按了「帶入」：寫一行帶了什麼進下單匣（幾秒後收起來）
    const [sent, setSent] = useState<{ text: string; seq: number } | null>(null);
    useEffect(() => {
        if (!sent) return;
        const id = setTimeout(() => setSent(null), 8000);
        return () => clearTimeout(id);
    }, [sent]);
    // 買零賣整的費用設定跟整零價差面板同一份（那邊改了，下次重排就用新的）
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
    // 帶入下單匣：換主畫面的商品（下單匣跟著換），再請下單匣切盤中零股、買進、價格帶零股委賣一；不送單
    const toTicket = (r: CheapRow) => {
        pick(r);
        sendToTicket({ code: r.code, lot: 'IntradayOdd', action: 'Buy', price: r.ask.price });
        setSent((o) => ({
            seq: (o?.seq ?? 0) + 1,
            text: `已帶入下單面板：${r.code} ${r.name}，盤中零股、買進、限價 ${px(r, r.ask.price)}。數量與送出請在下單面板確認。`,
        }));
    };

    // 今天的只寫時間；不是今天的（收盤後、假日）才加日期
    const timeLabel = !feed.date ? '—' : feed.date === twDate(now) ? twClock(feed.clock) : `${feed.date.slice(5).replace('-', '/')} ${twClock(feed.clock)}`;
    // 市值門檻：設定鈕寫短的（label），「說明」寫整句（help）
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
    // 畫面上只寫來源與總檔數；各來源幾檔、不是全市場寫在「說明」
    const sources = [
        { name: '自選', n: feed.scope.watch },
        { name: '熱門', n: feed.scope.hot },
        { name: '成交值', n: feed.scope.scan },
    ].filter((x) => x.n > 0);
    const scopeLabel = sources.map((x) => x.name).join('＋') || '自選＋熱門';
    const scopeHelp = [
        `只排有訂閱的 ${feed.subscribed} 檔${sources.length ? `（${sources.map((x) => `${x.name} ${x.n}`).join('＋')}）` : ''}，不是全市場：Shioaji 沒有全市場零股快照，零股行情只能逐檔訂閱，一個連線最多 200 個訂閱。`,
        `候選 ${feed.candidates} 檔${tab === 'futures' ? '（候選裡有個股期貨的）' : '：自選 → 熱門名單 → 整股成交值前 200 名'}，訂閱額度不夠時從後面減。`,
        ...(cap ? [cap.help] : []),
        `每榜前 ${top} 名：最多訂 ${feed.cap} 個行情（零股五檔＋${tab === 'futures' ? '股期近月' : '整股'}，一檔兩個），其他面板用掉的會再讓出來。`,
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
    const netOn = tab === 'cheap' && showNet;
    const cells = netOn ? `${s.cells} ${s.withNet}` : s.cells;
    const hotDefault = sameCodes(hot, HOT_ODD_CODES);
    // 收起來時只寫改過的設定
    const settingsLabel = ['設定', top !== TOP_DEFAULT && `前 ${top} 名`, cap?.label, refreshSec > 1 && refreshLabel(refreshSec), !hotDefault && '熱門名單改過'].filter(Boolean).join('・');

    return (
        <div className={s.shell}>
            <Tabs
                value={tab}
                onChange={(t) => {
                    setTab(t);
                    setSent(null); // 提示寫的是上一個排行帶的單，換排行就收起來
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
                    <>
                        <span className={s.scope}>
                            {/* 位置先留著：滑鼠進出列表時不推動別的字 */}
                            <span className={s.paused} data-on={frozen ? '' : undefined}>
                                排序暫停
                            </span>
                            <span>
                                {scopeLabel} <span className={s.strong}>{feed.subscribed}</span> 檔
                            </span>
                            <span className={s.nowrap}>{timeLabel}</span>
                        </span>
                        <HoverPopover label='說明' modal>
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
                        <Collapsible
                            inRow
                            label={<span className={s.settingsText} title={settingsLabel}>{settingsLabel}</span>}
                            triggerClassName={`${c.button({ tone: 'ghost', size: 'sm' })} ${s.settingsTrigger}`}
                            panelClassName={s.settingsPanel}
                        >
                            <div className={s.toolbar}>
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
                                {tab === 'cheap' && (
                                    <label className={s.field}>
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
                                <HoverPopover label='設定說明' modal>
                                    <div className={s.help}>{helpItems(SETTINGS_HELP.filter((h) => !h.tab || h.tab === tab), spreadPrefs)}</div>
                                </HoverPopover>
                            </div>
                            <div className={s.hotHead}>
                                <span className={c.fieldLabel}>{`熱門名單 ${hot.length} 檔${hotDefault ? '（預設）' : '（改過）'}`}</span>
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
                            <HotEditor
                                codes={hot}
                                onSave={(codes) => {
                                    setHot(codes);
                                    saveHotCodes(codes);
                                }}
                            />
                        </Collapsible>
                    </>
                }
            >
                <div className={s.tableWrap}>
                    <table className={`${c.table} ${s.table}`}>
                        <thead className={s.head}>
                            <tr className={cells}>
                                <th className={`${c.th} ${s.stickyHead} ${s.cell.sym}`}>標的</th>
                                <th className={`${c.th} ${s.stickyHead} ${s.right} ${s.cell.ref} ${s.wideHead}`}>{HEAD[tab].ref}</th>
                                <th className={`${c.th} ${s.stickyHead} ${s.right} ${s.cell.ask}`}>零股委賣</th>
                                <th className={`${c.th} ${s.stickyHead} ${s.right} ${s.cell.pct}`} aria-sort='descending'>
                                    <span className={s.sorted}>
                                        {HEAD[tab].pct}
                                        <ArrowDown className={c.icon.sm} aria-hidden='true' />
                                    </span>
                                </th>
                                <th className={`${c.th} ${s.stickyHead} ${s.right} ${s.cell.vol} ${s.wideHead}`}>委賣量(股)</th>
                                {netOn && <th className={`${c.th} ${s.stickyHead} ${s.right} ${s.cell.net} ${s.wideHead}`}>買零賣整</th>}
                                <th className={`${c.th} ${s.stickyHead} ${s.cell.act}`}>
                                    下單面板
                                </th>
                            </tr>
                        </thead>
                        <tbody className={s.body} onMouseEnter={() => setFrozen(feed.rows.map((r) => r.code))} onMouseLeave={() => setFrozen(null)}>
                            {shown.map((r) => {
                                const net = netOn ? netCheapPct(r, spreadPrefs) : null;
                                return (
                                    <tr key={r.code} data-code={r.code} className={`${c.tr} ${s.row} ${cells}`} aria-selected={picked === r.code} onClick={() => pick(r)}>
                                        <td className={`${c.td} ${s.cell.sym}`}>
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
                                                    <span className={s.code}>{r.code}</span>
                                                    <span className={s.name} title={r.name}>
                                                        {r.name}
                                                    </span>
                                                </span>
                                            </button>
                                        </td>
                                        <td className={`${c.td} ${c.numCell} ${s.cell.ref}`} data-before={HEAD[tab].refShort}>{px(r, r.ref.close)}</td>
                                        <td className={`${c.td} ${c.numCell} ${s.cell.ask}`}>{px(r, r.ask.price)}</td>
                                        <td className={`${c.td} ${c.numCell} ${s.cell.pct}`}>
                                            {/* 折價、正價差不是漲跌：不帶正負號、不用漲跌色 */}
                                            <span className={s.pct}>{`${fmtNum(Math.abs(r.pct), { min: 2, max: 2 })}%`}</span>
                                        </td>
                                        <td className={`${c.td} ${c.numCell} ${s.cell.vol}`} data-before='掛賣' data-after='股'>{fmtInt(r.ask.volume)}</td>
                                        {netOn && (
                                            <td className={`${c.td} ${c.numCell} ${s.cell.net} ${net !== null && net < 0 ? s.net.gain : s.net.loss}`} data-before='轉賣'>{net === null ? '—' : netLabel(net)}</td>
                                        )}
                                        <td className={`${c.td} ${s.cell.act}`}>
                                            <button
                                                type='button'
                                                className={c.button({ tone: 'ghost', size: 'sm' })}
                                                aria-label={`${r.code} ${r.name}：帶入下單面板（盤中零股、買進、限價 ${px(r, r.ask.price)}），在下單面板確認送出`}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    toTicket(r);
                                                }}
                                            >
                                                帶入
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
                {/* 放在表格下面：出現、收起時表格的列不位移，連按「帶入」不會按到別檔 */}
                {notice && (
                    <div className={s.notice[notice.tone]} aria-live='polite'>
                        {notice.tone === 'warn' && <TriangleAlert className={c.icon.inline} aria-hidden='true' />} {notice.text}
                    </div>
                )}
            </Tabs>
            <p className={s.risk}>{RISK[tab]}</p>
        </div>
    );
}
