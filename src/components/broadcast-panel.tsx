// src/components/broadcast-panel.tsx — 語音播報面板（全域設定中心）。
//
// 這是「語音播報」功能的設定入口，**全 app 只有一個**（singleton）：
//   - 全域設定：總開關 / 三類事件的開關 / 語速 / 冷卻 / 語音
//   - 行情類要播報哪些商品（存在 block 上，隨版面存檔）
//   - 最近播報紀錄（方便確認真的有在念）
//
// 為什麼是 singleton：事件來源（成交、條件單、通知）是**全域**的，
// 多個面板各有一份設定會互相衝突——哪一份生效？規則會變得不可預期。
//
// 診斷頁是選配：預設關，打開才載入診斷層（broadcast-debug.ts）與診斷頁元件。
// 外觀照 docs/design/README.md〈介面規範〉：開關、分頁用 src/ui；按鈕、輸入框、下拉選單、
// 標籤、圖示用 controls.css.ts；圖示只用 lucide（UI-KIT-1）。

import { CircleCheck, TriangleAlert, Volume2, X } from 'lucide-react';
import { Fragment, lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { setSoundEnabled, useSoundEnabled } from '../lib/sounds';
import { useContract } from '../lib/contracts-cache';
import { useQuote } from '../hooks/use-stream';
import {
    broadcastUrgent,
    clearBroadcastQuoteCodes,
    setBroadcastQuoteCodes,
    syncBroadcastDebugSwitches,
    useBroadcastLog,
} from '../lib/broadcast/broadcast-hub';
import {
    setBroadcastDiagnosticsEnabled,
    useBroadcastDiagnosticsEnabled,
    useBroadcastStatus,
} from '../lib/broadcast/broadcast-diagnostics';
import { resolveBroadcastText } from '../lib/broadcast/broadcast-privacy';
import {
    COOLDOWN_MAX,
    COOLDOWN_MIN,
    RATE_MAX,
    RATE_MIN,
    setBroadcastSettings,
    useBroadcastSettings,
} from '../lib/broadcast/broadcast-settings';
import { usePrivacyMoney } from '../lib/privacy';
import { searchProducts, type ProductSuggestion } from '../lib/product-search';
import { getTtsEngine } from '../lib/tts';
import type { TtsProbe, TtsVoice } from '../lib/tts';
import { fmtPrice } from '../lib/utils/format';
import { Switch, Tabs } from '../ui';
import * as c from './controls.css';
import * as styles from './broadcast-panel.css';

// 診斷頁（含 broadcast-debug.ts）只在打開診斷時才載入
const BroadcastDiagnosticsPane = lazy(() => import('./broadcast-diagnostics-pane'));

function clockOf(at: number) {
    const d = new Date(at);
    return `${String(d.getHours()).padStart(2, '0')}:${String(
        d.getMinutes(),
    ).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export interface BroadcastPanelProps {
    /** 行情類要播報的商品代碼（隨版面存檔） */
    codes: string[];
    onCodesChange: (codes: string[]) => void;
}

/**
 * 「行情狀態」底下的子選項：沒有狀態詞的一般報價（預設關）與它的冷卻。
 * 冷卻只對一般報價生效，所以只在一般報價打開時出現。
 */
function QuotePlainRows({
    quoteOn,
    plainOn,
    cooldownSec,
}: {
    quoteOn: boolean;
    plainOn: boolean;
    cooldownSec: number;
}) {
    return (
        <div className={styles.subRows}>
            <label className={styles.row}>
                <span className={styles.rowText}>
                    <span className={styles.rowLabel}>一般報價</span>
                    <span className={styles.hint}>
                        沒有狀態詞時也念現價（例如「台積電 1900」），每檔每隔冷卻秒數最多一次
                    </span>
                </span>
                <Switch
                    label='一般報價'
                    checked={plainOn}
                    disabled={!quoteOn}
                    onChange={(on) => setBroadcastSettings({ quotePlainEnabled: on })}
                />
            </label>
            {quoteOn && plainOn && (
                <div className={styles.fieldRowNested}>
                    <label className={styles.rowLabel} htmlFor='broadcast-cooldown'>
                        冷卻
                    </label>
                    <input
                        id='broadcast-cooldown'
                        className={styles.slider}
                        type='range'
                        min={COOLDOWN_MIN}
                        max={COOLDOWN_MAX}
                        step={1}
                        value={cooldownSec}
                        onChange={(e) =>
                            setBroadcastSettings({ cooldownSec: Number(e.target.value) })
                        }
                    />
                    <span className={styles.value}>{cooldownSec} 秒</span>
                </div>
            )}
        </div>
    );
}

/** 三類事件：名稱 / 說明 / 設定欄位 */
const EVENT_ROWS = [
    {
        key: 'quoteEnabled' as const,
        label: '行情狀態',
        hint: '只念創新高／破新低／漲跌停等狀態（需在下方指定商品）',
    },
    {
        key: 'dealEnabled' as const,
        label: '成交／委託',
        hint: '委託成功、成交、撤單、改價、委託失敗',
    },
    {
        key: 'noticeEnabled' as const,
        label: '通知／條件單',
        hint: '條件單觸發、委託待確認、收盤平倉提醒',
    },
];

type PanelTab = 'settings' | 'diag';
const TAB_ITEMS: { value: PanelTab; label: string }[] = [
    { value: 'settings', label: '設定' },
    { value: 'diag', label: '診斷' },
];

function Warning({ children }: { children: ReactNode }) {
    return (
        <p className={styles.note.warning}>
            <TriangleAlert className={c.icon.inline} aria-hidden />
            <span>{children}</span>
        </p>
    );
}

export function BroadcastPanel({ codes, onCodesChange }: BroadcastPanelProps) {
    const settings = useBroadcastSettings();
    const log = useBroadcastLog();
    const status = useBroadcastStatus();
    const diagOn = useBroadcastDiagnosticsEnabled();
    // 「最近播報」的金額跟著遮金額開關（帳號一律已遮）
    usePrivacyMoney();
    const engine = getTtsEngine();
    const [input, setInput] = useState('');
    // 兩個分頁：日常調設定、查問題才進診斷
    const [tab, setTab] = useState<PanelTab>('settings');
    const [suggestions, setSuggestions] = useState<ProductSuggestion[]>([]);
    const [probe, setProbe] = useState<TtsProbe | null>(null);


    // 把開關的實際值同步到診斷層（診斷開著時；沒有 tick 時也要看得到）
    useEffect(() => {
        syncBroadcastDebugSwitches();
    }, [
        settings.enabled,
        settings.quoteEnabled,
        settings.dealEnabled,
        settings.noticeEnabled,
        diagOn,
    ]);

    // 把行情播報清單給中樞（面板關閉時清掉）
    // 用「代號內容」當依賴而不是陣列參考值：block.broadcastCodes 沒設定時
    // `?? []` 每次 render 都是新參考值，會讓 effect 每個 render 重跑一次，
    // 造成訂閱被取消又重新訂閱（多打 API）。
    const codesKey = codes.join('|');
    useEffect(() => {
        setBroadcastQuoteCodes(codesKey ? codesKey.split('|') : []);
    }, [codesKey]);

    // 「清空」只能在面板卸載時做。若把它當成上面那個 effect 的 cleanup，
    // 每次新增／移除商品都會先清空再重設 → 所有商品被退訂重訂，
    // 播報狀態（高低點基準、冷卻計時）全部歸零。
    useEffect(() => () => clearBroadcastQuoteCodes(), []);

    // 搜尋建議（沿用自選清單的 debounce 寫法）
    useEffect(() => {
        const query = input.trim();
        if (!query) {
            setSuggestions([]);
            return;
        }
        let active = true;
        const timer = setTimeout(() => {
            void searchProducts(query, 8)
                .then((results) => {
                    if (active) setSuggestions(results);
                })
                .catch(() => {
                    if (active) setSuggestions([]);
                });
        }, 250);
        return () => {
            active = false;
            clearTimeout(timer);
        };
    }, [input]);

    const addCode = useCallback(
        (code: string) => {
            const normalized = code.trim().toUpperCase();
            setInput('');
            setSuggestions([]);
            if (!normalized || codes.includes(normalized)) return;
            onCodesChange([...codes, normalized]);
        },
        [codes, onCodesChange],
    );

    const removeCode = useCallback(
        (code: string) => {
            onCodesChange(codes.filter((x) => x !== code));
        },
        [codes, onCodesChange],
    );

    // 語音清單在 Chromium（含桌面版 WebView2）首次取用時是空的，之後才透過
    // voiceschanged 事件補上；因此不能只讀一次就固定，必須訂閱後續更新。
    // 清單只有本機語音（雲端語音會把播報內容送出，引擎層已排除）。
    const [voices, setVoices] = useState<TtsVoice[]>(() => engine.listVoices());
    useEffect(
        () =>
            engine.subscribeVoices?.((list) => {
                setVoices(list);
            }),
        [engine],
    );
    // 只有一種語音時不顯示選擇器（選了也沒得選）
    const showVoicePicker = voices.length > 1;

    // 引擎的「實際能不能用」是非同步才知道的（原生引擎要看模型在不在；
    // Web Speech 要等本機語音清單載入），所以清單變動時重新 probe。
    useEffect(() => {
        let active = true;
        void engine.probe().then((result) => {
            if (active) setProbe(result);
        });
        return () => {
            active = false;
        };
    }, [engine, voices.length]);
    // 音效與語音播報是兩套獨立機制（音效＝lib/sounds.ts 的即時合成音；播報＝本面板的句子）。
    // 有些使用者只要「叮」一聲就夠，所以同一頁也放這個開關。
    const soundOn = useSoundEnabled();

    const usable = probe ? probe.available : engine.available;
    const unusableReason = probe?.reason ?? engine.reason;

    return (
        <div className={styles.wrap}>
            <div className={styles.header}>
                {/* 狀態是一般文字＋圖示，不用標籤框（角落不放帶底色的元件；成功不是顏色）。不可用的原因寫在下方提示 */}
                <span className={styles.status[probe !== null && !usable ? 'bad' : 'ok']} aria-live='polite'>
                    {probe === null ? (
                        '檢查中…'
                    ) : usable ? (
                        <>
                            <CircleCheck className={c.icon.inline} aria-hidden />
                            語音可用
                        </>
                    ) : (
                        <>
                            <TriangleAlert className={c.icon.inline} aria-hidden />
                            語音不可用
                        </>
                    )}
                </span>
                <span className={styles.spacer} />
                <label className={styles.switchLabel}>
                    {settings.enabled ? '播報中' : '已關閉'}
                    <Switch
                        label='語音播報總開關'
                        checked={settings.enabled}
                        onChange={(enabled) => setBroadcastSettings({ enabled })}
                    />
                </label>
            </div>

            <Tabs
                label='語音播報'
                orientation='horizontal'
                activateOnFocus
                value={tab}
                onChange={setTab}
                items={TAB_ITEMS}
                className={styles.tabs}
                listClassName={`${c.tabList} ${styles.tabList}`}
                tabClassName={(on) => c.tab({ on })}
                indicatorClassName={c.tabIndicator}
                panelClassName={styles.pane}
            >
                {tab === 'settings' ? (
                    <>
                        <section className={styles.section} aria-label='播報控制'>
                            <h3 className={styles.sectionTitle}>播報控制</h3>

                            {!usable && unusableReason && (
                                <p className={styles.note.danger}>
                                    <TriangleAlert className={c.icon.inline} aria-hidden />
                                    <span>{unusableReason}</span>
                                </p>
                            )}
                            {!settings.enabled && (
                                <Warning>
                                    {'語音播報目前是關閉的，打開右上角的開關才會播報。' +
                                        '「測試語音」不受這個開關影響，測試有聲不代表播報有開。'}
                                </Warning>
                            )}
                            {status.speechBlocked && (
                                <Warning>
                                    {'瀏覽器尚未允許語音，常見原因是頁面還沒有任何互動。' +
                                        '點一下畫面任一處（或下方「測試語音」）之後就會正常播報。'}
                                </Warning>
                            )}
                            {settings.enabled &&
                                !settings.quoteEnabled &&
                                !settings.dealEnabled &&
                                !settings.noticeEnabled && (
                                    <Warning>總開關已開，但三種事件都沒打開：打開想聽的那一種。</Warning>
                                )}

                            {EVENT_ROWS.map((row) => (
                                <Fragment key={row.key}>
                                    <label className={styles.row}>
                                        <span className={styles.rowText}>
                                            <span className={styles.rowLabel}>{row.label}</span>
                                            <span className={styles.hint}>{row.hint}</span>
                                        </span>
                                        <Switch
                                            label={row.label}
                                            checked={settings[row.key]}
                                            onChange={(on) => setBroadcastSettings({ [row.key]: on })}
                                        />
                                    </label>
                                    {row.key === 'quoteEnabled' && (
                                        <QuotePlainRows
                                            quoteOn={settings.quoteEnabled}
                                            plainOn={settings.quotePlainEnabled}
                                            cooldownSec={settings.cooldownSec}
                                        />
                                    )}
                                </Fragment>
                            ))}

                            <div className={styles.fieldRow}>
                                <label className={styles.rowLabel} htmlFor='broadcast-rate'>
                                    語速
                                </label>
                                <input
                                    id='broadcast-rate'
                                    className={styles.slider}
                                    type='range'
                                    min={RATE_MIN}
                                    max={RATE_MAX}
                                    step={1}
                                    value={settings.rate}
                                    onChange={(e) =>
                                        setBroadcastSettings({ rate: Number(e.target.value) })
                                    }
                                />
                                <span className={styles.value}>{settings.rate}</span>
                            </div>


                            <label className={styles.row}>
                                <span className={styles.rowText}>
                                    <span className={styles.rowLabel}>成交／警示音效</span>
                                    <span className={styles.hint}>
                                        {soundOn
                                            ? '成交／警示會先響一聲短音，再（若播報也開著）念出句子。與「設定 → 音效與隱私」是同一個開關。'
                                            : '音效已關；播報仍然會念句子，兩者互不影響。'}
                                    </span>
                                </span>
                                <Switch
                                    label='成交／警示音效'
                                    checked={soundOn}
                                    onChange={setSoundEnabled}
                                />
                            </label>

                            {showVoicePicker && (
                                <div className={styles.fieldRowSelect}>
                                    <label className={styles.rowLabel} htmlFor='broadcast-voice'>
                                        語音
                                    </label>
                                    <span>
                                        <select
                                            id='broadcast-voice'
                                            className={`${c.select} ${styles.selectFull}`}
                                            value={settings.voiceUri}
                                            onChange={(e) =>
                                                setBroadcastSettings({ voiceUri: e.target.value })
                                            }
                                        >
                                            <option value=''>自動挑選中文語音</option>
                                            {voices.map((v) => (
                                                <option key={v.uri} value={v.uri}>
                                                    {v.name}（{v.lang}）
                                                </option>
                                            ))}
                                        </select>
                                    </span>
                                </div>
                            )}

                            <div className={styles.actions}>
                                <button
                                    type='button'
                                    className={c.button({ tone: 'neutral', size: 'md' })}
                                    onClick={() =>
                                        broadcastUrgent(`語音測試，目前語速 ${settings.rate}`)
                                    }
                                >
                                    <Volume2 className={c.icon.md} aria-hidden />
                                    測試語音
                                </button>
                                <span className={styles.hint}>不受總開關影響：驗的是發聲管道，不是播報規則</span>
                            </div>
                        </section>

                        <section className={styles.section} aria-label='播報商品'>
                            <h3 className={styles.sectionTitle}>播報商品（{codes.length}）</h3>
                            {codes.length === 0 ? (
                                <p className={styles.hint}>
                                    尚未指定商品。加入商品後，該商品創新高／破新低／漲跌停時會語音播報。
                                </p>
                            ) : (
                                <ul className={styles.list}>
                                    {codes.map((code) => (
                                        <TargetRow
                                            key={code}
                                            code={code}
                                            onRemove={() => removeCode(code)}
                                        />
                                    ))}
                                </ul>
                            )}

                            {status.noQuote.length > 0 && (
                                <Warning>
                                    {status.noQuote.join('、')} 已訂閱但沒有即時報價：可能是當下沒有成交，或不在交易時段
                                    （台股盤中 09:00–13:30、盤後定價 14:00–14:30；期貨另有夜盤）。
                                </Warning>
                            )}

                            <div className={styles.addRow}>
                                <input
                                    className={c.input({ size: 'md' })}
                                    aria-label='加入播報商品'
                                    placeholder='加入商品（如：2330、CDFR1）'
                                    value={input}
                                    onChange={(e) => setInput(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') addCode(input);
                                        if (e.key === 'Escape' && suggestions.length > 0) {
                                            // 只關建議清單；這一下 Esc 已被用掉，不算進雙擊 Esc 刪單（UX-KEY-1）
                                            e.preventDefault();
                                            setSuggestions([]);
                                        }
                                    }}
                                />
                                {suggestions.length > 0 && (
                                    <div className={styles.suggestBox}>
                                        {suggestions.map((s) => (
                                            <button
                                                type='button'
                                                key={`${s.security_type}:${s.code}`}
                                                className={styles.suggestRow}
                                                onClick={() => addCode(s.code)}
                                            >
                                                <span className={styles.code}>{s.code}</span>
                                                <span className={styles.name}>{s.name}</span>
                                                <span className={styles.suggestDetail}>{s.detail}</span>
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </section>

                        <section className={styles.section} aria-label='最近播報'>
                            <h3 className={styles.sectionTitle}>最近播報</h3>
                            {log.length === 0 && <p className={styles.hint}>還沒有播報紀錄。</p>}
                            {log.slice(0, 8).map((entry) => (
                                <div className={styles.logRow} key={`${entry.code}-${entry.at}`}>
                                    <span className={styles.logTime}>{clockOf(entry.at)}</span>
                                    <span className={styles.logText}>
                                        {resolveBroadcastText(entry.text)}
                                    </span>
                                </div>
                            ))}
                        </section>
                    </>
                ) : (
                    <>
                        <section className={styles.section} aria-label='診斷記錄'>
                            <label className={styles.row}>
                                <span className={styles.rowText}>
                                    <span className={styles.rowLabel}>診斷記錄</span>
                                    <span className={styles.hint}>
                                        {'查「為什麼沒聲音」時才需要：記錄播報的時間軸與每個商品的狀態，可匯出成文字檔。' +
                                            '平常關著不載入、不記錄。匯出的內容帳號一律遮蔽。'}
                                    </span>
                                </span>
                                <Switch
                                    label='診斷記錄'
                                    checked={diagOn}
                                    onChange={(on) => setBroadcastDiagnosticsEnabled(on)}
                                />
                            </label>
                        </section>
                        {diagOn && (
                            <Suspense fallback={<p className={styles.hint}>載入診斷工具…</p>}>
                                <BroadcastDiagnosticsPane />
                            </Suspense>
                        )}
                    </>
                )}
            </Tabs>
        </div>
    );
}

function TargetRow({ code, onRemove }: { code: string; onRemove: () => void }) {
    const contract = useContract(code);
    const quote = useQuote(code);
    const close = quote?.tick?.close ?? quote?.index?.close;
    return (
        <li className={styles.targetRow}>
            <span className={styles.code}>{code}</span>
            <span className={styles.name}>{contract?.name ?? '解析中…'}</span>
            <span className={styles.price}>
                {close !== undefined ? fmtPrice(Number(close)) : '—'}
            </span>
            <button
                type='button'
                className={c.iconButton({ size: 'sm' })}
                aria-label={`移除 ${code}`}
                title={`移除 ${code}`}
                onClick={onRemove}
            >
                <X className={c.icon.sm} aria-hidden />
            </button>
        </li>
    );
}
