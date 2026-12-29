import { canTrade } from '../lib/account-tradable';
// src/components/settings-dialog.tsx — 統一設定面板：外觀／音效與隱私／
// 帳號／風控／行情／Agent／版面。原本散在 header 的主題/帳號/版面 popover 全數
// 收斂到這裡；風控「規則」也在此（Kill Switch 留在 header，一鍵可達）。

import {
    Activity,
    Bot,
    Keyboard,
    KeyRound,
    LayoutGrid,
    Palette,
    RefreshCw,
    ShieldAlert,
    UserRound,
    Volume2,
    X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AsyncStatus } from './async-status';
import {
    ensureAccounts,
    refreshAccounts,
    selectAccount,
    useAccounts,
} from '../lib/account-store';
import {
    API_MANAGEMENT_URL,
    SIGNING_URLS,
    unsignedAccountLabel,
    unsignedAccountTitle,
} from '../lib/account-signing';
import { useServerInfo } from '../lib/server-info-store';
import {
    HEADER_ITEMS,
    setHeaderItem,
    useHeaderItems,
} from '../lib/header-items';
import {
    maskAccountId,
    maskMoney,
    maskName,
    setPrivacyMode,
    setPrivacyMoney,
    usePrivacyMode,
    usePrivacyMoney,
} from '../lib/privacy';
import {
    getDailyPnl,
    setRiskSettings,
    useRiskSettings,
} from '../lib/risk';
import { isTauri } from '../lib/runtime';
import { loadDesktopSettings } from '../lib/desktop-credentials';
import { onApplyGuideRequest, requestApplyGuide } from '../lib/apply-guide-reentry';
import { setUsPnlSession, useUsPnlSession, type UsPnlSession } from '../lib/us/us-pnl-prefs';
import { setUsTickDetail, useUsTickDetail, type UsTickDetail } from '../lib/us/us-tick-prefs';
import { setSoundEnabled, useSoundEnabled } from '../lib/sounds';
import {
    setThemeSettings,
    useThemeSettings,
    baseMode,
    type Convention,
    type FontScale,
    type ThemeMode,
} from '../lib/theme-store';
import {
    setToastScale,
    useToastScale,
    type ToastScale,
} from '../lib/toast-prefs';
import {
    setLimitStyle,
    useLimitStyle,
    type LimitStyle,
} from '../lib/limit-style-prefs';
import {
    setChartCrosshairFree,
    setChartHoverPricePick,
    useChartCrosshairFree,
    useChartHoverPricePick,
} from '../lib/chart-price-prefs';
import { setChartBucketAnchor, useChartBucketAnchor } from '../lib/chart-interval';
import { BUCKET_ANCHOR_HINT, BUCKET_ANCHOR_LABEL } from './chart-interval-picker';
import { setDepthClickFlash, useDepthClickFlash } from '../lib/depth-flash-prefs';
import {
    isAgentHarnessEnabled,
    setAgentHarnessEnabled,
} from '../lib/tauri';
import { CUSTOM_BASES } from '../lib/custom-theme';
import { CustomThemeEditor } from './custom-theme-editor';
import { BackgroundExecutionSetting } from './background-execution-setting';
import { ExternalLink } from './external-link';
import { icon } from './controls.css';
import { ShortcutSettings } from './shortcuts/shortcut-settings';
import { useDialogFocus } from '../hooks/use-dialog-focus';
import { keyboardHeld, onShortcutSettingsRequest } from '../lib/shortcuts/guards';
import { Orb } from './orb';
import * as hud from './hud-header.css';
import * as panel from './panel.css';
import * as styles from './settings-dialog.css';
import { fmtInt, fmtNum, fmtSigned } from '../lib/utils/format';
import { setNumberGrouping, useNumberGrouping } from '../lib/number-format-prefs';
import { Switch, Segmented } from '../ui';
import { ApprovalTimeSetting } from './approval-time-setting';
import { useWatchPrefs, writeWatchPrefs } from '../lib/watchlist-prefs';

const MODE_OPTIONS: { key: ThemeMode; label: string }[] = [
    { key: 'dark', label: '深色' },
    { key: 'light', label: '淺色' },
    { key: 'custom', label: '自訂' },
];

const CONVENTION_OPTIONS: { key: Convention; label: string }[] = [
    { key: 'tw', label: '紅漲綠跌' },
    { key: 'intl', label: '綠漲紅跌' },
];

const LIMIT_STYLE_OPTIONS: { key: LimitStyle; label: string; title: string }[] = [
    { key: 'block', label: '數字區色塊', title: '成交到漲跌幅包成實心色塊、白字' },
    { key: 'tint', label: '淡底＋色條', title: '整列淡淡的漲跌色底，右緣一條實色色條' },
    { key: 'solid', label: '整列實心', title: '整列實心漲跌色、白字' },
    { key: 'none', label: '不標示', title: '到漲跌停不加任何標示' },
];

type SettingsTab =
    | 'appearance'
    | 'soundPrivacy'
    | 'accounts'
    | 'risk'
    | 'quotes'
    | 'shortcuts'
    | 'agent'
    | 'layout';

const US_PNL_SESSION_OPTIONS: { key: UsPnlSession; label: string; title: string }[] = [
    { key: 'all', label: '含盤前盤後', title: '盤前／盤中／盤後的成交都更新美股庫存損益（預設）' },
    { key: 'regular', label: '只用一般盤', title: '只用一般盤（09:30–16:00 美東）成交計價；延長時段不更新' },
];

const US_TICK_DETAIL_OPTIONS: { key: UsTickDetail; label: string; desc: string }[] = [
    { key: 'Tick', label: '一般成交（預設）', desc: '正規盤會更新最新價的成交，加上盤前、盤後、夜盤的整股成交。' },
    { key: 'TickFull', label: '完整成交', desc: '另外包含碎股與特殊條件成交的每一筆，資料量較大。' },
];

const TABS: { key: SettingsTab; label: string; icon: React.ReactNode }[] = [
    { key: 'appearance', label: '外觀', icon: <Palette size={13} /> },
    { key: 'soundPrivacy', label: '音效與隱私', icon: <Volume2 size={13} /> },
    { key: 'accounts', label: '帳號', icon: <UserRound size={13} /> },
    { key: 'risk', label: '風控', icon: <ShieldAlert size={13} /> },
    { key: 'quotes', label: '行情', icon: <Activity size={13} /> },
    { key: 'shortcuts', label: '快捷鍵', icon: <Keyboard className={icon.sm} /> },
    { key: 'agent', label: 'Agent', icon: <Bot size={13} /> },
    { key: 'layout', label: '版面', icon: <LayoutGrid size={13} /> },
];

// 數字千分位：純顯示設定，放在字級後面（兩者都會改變數字欄的寬度）。
// 預覽用 format.ts 的函式產生，關掉時立刻變成不分組
function NumberFormatSetting() {
    const grouping = useNumberGrouping();
    return (
        <>
            <span className={hud.settingLabel}>數字格式 Number Format</span>
            <div className={hud.switchRow}>
                <span className={hud.switchLabel}>數字千分位</span>
                <Switch checked={grouping} label='數字千分位' onChange={setNumberGrouping} />
            </div>
            <div className={hud.convPreview} data-testid='number-format-preview'>
                <span>{fmtInt(23456)}</span>
                <span>{fmtInt(1234567)} 股</span>
                <span className={panel.dirText.up}>{fmtSigned(1250, 0)}</span>
            </div>
            <span className={hud.emptyHint}>
                預設開啟。套用到所有面板的價格、指數、漲跌、量、金額與損益；輸入框、圖表價格軸與語音播報一律不加千分位。
            </span>
        </>
    );
}

function AppearanceSection() {
    const settings = useThemeSettings();
    const limitStyle = useLimitStyle();
    const { flash } = useWatchPrefs('');
    const toastScale = useToastScale();
    const headerItems = useHeaderItems();
    return (
        <>
            <span className={hud.settingLabel}>主題 Theme</span>
            <div className={hud.settingGroup}>
                {MODE_OPTIONS.map((m) => (
                    <button
                        key={m.key}
                        className={hud.opt[settings.mode === m.key ? 'on' : 'off']}
                        onClick={() =>
                            setThemeSettings(
                                m.key === 'custom'
                                    ? { mode: 'custom', custom: settings.custom ?? CUSTOM_BASES[baseMode(settings)] }
                                    : { mode: m.key },
                            )
                        }
                    >
                        {m.label}
                    </button>
                ))}
            </div>
            {settings.mode === 'custom' && <CustomThemeEditor />}
            <span className={hud.settingLabel}>漲跌顏色 Price Colors</span>
            <div className={hud.settingGroup}>
                {CONVENTION_OPTIONS.map((c) => (
                    <button
                        key={c.key}
                        className={
                            hud.opt[settings.convention === c.key ? 'on' : 'off']
                        }
                        onClick={() => setThemeSettings({ convention: c.key })}
                    >
                        {c.label}
                    </button>
                ))}
            </div>
            <div className={hud.convPreview}>
                <span className={panel.dirText.up}>▲ +1.25 上漲</span>
                <span className={panel.dirText.down}>▼ -1.25 下跌</span>
            </div>
            <span className={hud.settingLabel} id='limit-style-label'>
                自選清單漲跌停 Limit Highlight
            </span>
            <div
                className={hud.settingGroup}
                role='group'
                aria-labelledby='limit-style-label'
            >
                {LIMIT_STYLE_OPTIONS.map((o) => (
                    <button
                        key={o.key}
                        className={hud.opt[limitStyle === o.key ? 'on' : 'off']}
                        title={o.title}
                        aria-pressed={limitStyle === o.key}
                        onClick={() => setLimitStyle(o.key)}
                    >
                        {o.label}
                    </button>
                ))}
            </div>
            <span className={hud.settingLabel}>自選清單閃動</span>
            <Segmented label="自選清單閃動" value={flash} onChange={value => writeWatchPrefs({ flash: value })}
                options={[{ value: 'row', label: '整列閃' }, { value: 'price', label: '只閃成交' }, { value: 'none', label: '不閃' }]} />
            <span className={hud.settingLabel}>字級 Font Size</span>
            <div className={hud.settingGroup}>
                {(
                    [
                        [1, '小'],
                        [1.15, '標準'],
                        [1.3, '大'],
                    ] as [FontScale, string][]
                ).map(([scale, label]) => (
                    <button
                        key={scale}
                        className={
                            hud.opt[settings.fontScale === scale ? 'on' : 'off']
                        }
                        onClick={() => setThemeSettings({ fontScale: scale })}
                    >
                        {label}
                    </button>
                ))}
            </div>
            <NumberFormatSetting />
            <span className={hud.settingLabel}>通知大小 Toast Size</span>
            <div className={hud.settingGroup}>
                {(
                    [
                        [0.9, '小'],
                        [1, '標準'],
                        [1.25, '大'],
                    ] as [ToastScale, string][]
                ).map(([scale, label]) => (
                    <button
                        key={scale}
                        className={hud.opt[toastScale === scale ? 'on' : 'off']}
                        onClick={() => setToastScale(scale)}
                    >
                        {label}
                    </button>
                ))}
            </div>
            <span className={hud.settingLabel}>頂欄顯示 Header Items</span>
            {HEADER_ITEMS.map((item) => (
                <div key={item.key} className={hud.switchRow}>
                    <span className={hud.switchLabel}>{item.label}</span>
                    <button
                        className={
                            hud.switchTrack[
                                headerItems[item.key] ? 'on' : 'off'
                            ]
                        }
                        title={
                            headerItems[item.key]
                                ? `隱藏頂欄「${item.label}」`
                                : `顯示頂欄「${item.label}」`
                        }
                        onClick={() =>
                            setHeaderItem(item.key, !headerItems[item.key])
                        }
                    />
                </div>
            ))}
            <span className={hud.emptyHint}>
                logo、環境徽章、伺服器、風控、新增面板與設定為固定項目，
                無法隱藏。
            </span>
        </>
    );
}

function SoundPrivacySection() {
    // 與語音播報面板共用同一個開關（lib/sounds.ts 的 store）
    const sound = useSoundEnabled();
    const priv = usePrivacyMode();
    const privMoney = usePrivacyMoney();
    return (
        <>
            <span className={hud.settingLabel}>音效 Sound</span>
            <div className={hud.switchRow}>
                <span className={hud.switchLabel}>成交/警示音效</span>
                <button
                    className={hud.switchTrack[sound ? 'on' : 'off']}
                    title={sound ? '關閉音效' : '開啟成交/警示音效'}
                    onClick={() => {
                        setSoundEnabled(!sound);
                    }}
                />
            </div>
            <span className={hud.settingLabel}>隱私 Privacy</span>
            <div className={hud.switchRow}>
                <span
                    className={hud.switchLabel}
                    title='截圖/分享畫面時遮蔽帳號號碼與姓名'
                >
                    帳號遮蔽
                </span>
                <button
                    className={hud.switchTrack[priv ? 'on' : 'off']}
                    title='截圖/分享畫面時遮蔽帳號號碼與姓名'
                    onClick={() => setPrivacyMode(!priv)}
                />
            </div>
            <div className={hud.switchRow}>
                <span
                    className={hud.switchLabel}
                    title='遮蔽水位/數量/損益/權益等金額（炫耀截圖用）'
                >
                    金額遮蔽
                </span>
                <button
                    className={hud.switchTrack[privMoney ? 'on' : 'off']}
                    title='遮蔽水位/數量/損益/權益等金額（炫耀截圖用）'
                    onClick={() => setPrivacyMoney(!privMoney)}
                />
            </div>
            <span className={hud.emptyHint}>
                遮蔽只影響畫面顯示，不影響下單與查詢。
            </span>
        </>
    );
}

/**
 * 還沒有正式帳號（桌面版）：在帳號清單旁提供「申請正式 API Key」的捷徑，打開 App 裡的申請導覽。
 * 讀不到本機設定（網頁版、子視窗）時不顯示。
 */
export function useHasProductionProfile(): boolean | null {
    const [value, setValue] = useState<boolean | null>(null);
    useEffect(() => {
        if (!isTauri) return;
        let active = true;
        loadDesktopSettings()
            .then((settings) => { if (active) setValue(settings.profiles.some((p) => p.environment === 'production')); })
            .catch(() => undefined);
        return () => { active = false; };
    }, []);
    return value;
}

export function ProductionKeyShortcut() {
    const hasProduction = useHasProductionProfile();
    if (hasProduction !== false) return null;
    return (
        <div className={styles.prodShortcut}>
            <span className={hud.emptyHint}>
                目前只有模擬帳號。要用真實資金交易，先申請正式環境的 API Key 並下載 CA 憑證。
            </span>
            <button className={hud.updateBtn} onClick={() => requestApplyGuide('production')}>
                <KeyRound size={13} />
                申請正式 API Key
            </button>
        </div>
    );
}

export function AccountsSection() {
    const { accounts, selectedStock, selectedFutures, selectedIntl, loaded, loadError } = useAccounts();
    const simulation = useServerInfo()?.simulation === true;
    const priv = usePrivacyMode();
    const [refreshing, setRefreshing] = useState(false);
    useEffect(ensureAccounts, []);
    const unsignedTypes = (['S', 'F', 'H'] as const).filter((t) =>
        accounts.some((a) => a.account_type === t && !a.signed),
    );
    const groups: { label: string; type: 'S' | 'F' | 'H'; selected: string }[] = [
        {
            label: '證券帳戶',
            type: 'S',
            selected: selectedStock
                ? `${selectedStock.broker_id}-${selectedStock.account_id}`
                : '',
        },
        {
            label: '期貨帳戶',
            type: 'F',
            selected: selectedFutures
                ? `${selectedFutures.broker_id}-${selectedFutures.account_id}`
                : '',
        },
        {
            // 複委託（美股）：只用在美股下單面板與美股委託
            label: '複委託帳戶（美股）',
            type: 'H',
            selected: selectedIntl
                ? `${selectedIntl.broker_id}-${selectedIntl.account_id}`
                : '',
        },
    ];
    return (
        <>
            {groups.map((g) => {
                const list = accounts.filter(
                    (a) => a.account_type === g.type,
                );
                if (list.length === 0) return null;
                return (
                    <div key={g.type}>
                        <span className={hud.settingLabel}>{g.label}</span>
                        {list.map((a) => {
                            const key = `${a.broker_id}-${a.account_id}`;
                            return (
                                <button
                                    key={key}
                                    className={`${
                                        hud.opt[
                                            g.selected === key ? 'on' : 'off'
                                        ]
                                    } ${canTrade(a) ? '' : styles.acctUnsigned}`}
                                    style={{ width: '100%', marginTop: 4 }}
                                    disabled={!canTrade(a)}
                                    title={
                                        a.signed
                                            ? undefined
                                            : unsignedAccountTitle(simulation)
                                    }
                                    onClick={() => selectAccount(a)}
                                >
                                    {a.broker_id}-
                                    {maskAccountId(a.account_id, priv)}（
                                    {maskName(a.username, priv)}）
                                    {!a.signed && (
                                        <span className={styles.unsignedTag}>
                                            {unsignedAccountLabel(simulation)}
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                );
            })}
            {loaded && accounts.length === 0 && (
                <span className={hud.emptyHint}>
                    <AsyncStatus phase={loadError ? 'error' : 'idle'}
                        text={loadError
                            ? '帳號讀取失敗 — 請確認伺服器連線後按下方「重新整理帳號」。'
                            : '尚未取得帳號 — 伺服器就緒後按下方「重新整理帳號」。'} />
                </span>
            )}
            {!loaded && (
                <span className={hud.emptyHint}><AsyncStatus phase='loading' text='載入帳號中…' /></span>
            )}
            <span className={hud.emptyHint}>
                下單與帳務查詢都使用選定的帳號；
                {simulation
                    ? unsignedAccountLabel(true)
                    : '尚未完成 API 約定書簽署或模擬測試的帳戶會列出但無法選為下單帳戶。'}
                {unsignedTypes.length > 0 && (
                    <>
                        請到永豐 API 管理頁查看原因並完成：
                        <span className={styles.signLinks}>
                            <ExternalLink
                                href={API_MANAGEMENT_URL}
                                className={styles.signLink}
                            >
                                API 管理頁
                            </ExternalLink>
                            {unsignedTypes.map((t) => (
                                <ExternalLink
                                    key={t}
                                    href={SIGNING_URLS[t].url}
                                    className={styles.signLink}
                                >
                                    {SIGNING_URLS[t].label}
                                </ExternalLink>
                            ))}
                        </span>
                    </>
                )}
            </span>
            <ProductionKeyShortcut />
            <button
                className={hud.updateBtn}
                disabled={refreshing}
                onClick={() => {
                    setRefreshing(true);
                    void refreshAccounts().finally(() =>
                        setRefreshing(false),
                    );
                }}
            >
                {refreshing ? (
                    <Orb size={12} variant='ring' />
                ) : (
                    <RefreshCw size={13} />
                )}
                {refreshing ? '重新整理中…' : '重新整理帳號'}
            </button>
        </>
    );
}

function RiskSection() {
    const risk = useRiskSettings();
    const hoverPricePick = useChartHoverPricePick();
    const crosshairFree = useChartCrosshairFree();
    const depthClickFlash = useDepthClickFlash();
    const usPnlSession = useUsPnlSession();
    const dailyPnl = getDailyPnl();
    // 金額遮蔽也要蓋住這裡的損益估算 — 隱私開關不該在設定 dialog 裡漏底
    const privMoney = usePrivacyMoney();
    return (
        <>
            <span className={hud.settingLabel}>風控規則 Rules</span>
            <div className={hud.switchRow}>
                <span className={hud.switchLabel}>啟用風控規則</span>
                <button
                    className={hud.switchTrack[risk.enabled ? 'on' : 'off']}
                    onClick={() =>
                        setRiskSettings({ enabled: !risk.enabled })
                    }
                />
            </div>
            <div className={hud.saveRow}>
                <span className={hud.riskLabel}>單筆上限</span>
                <input
                    className={hud.saveInput}
                    inputMode='numeric'
                    value={risk.maxQty || ''}
                    placeholder='不限'
                    onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isInteger(v) && v >= 0) {
                            setRiskSettings({ maxQty: v });
                        }
                    }}
                />
            </div>
            <div className={hud.saveRow}>
                <span className={hud.riskLabel}>日虧上限</span>
                <input
                    className={hud.saveInput}
                    inputMode='numeric'
                    value={risk.maxDailyLoss || ''}
                    placeholder='不限 (TWD)'
                    onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isInteger(v) && v >= 0) {
                            setRiskSettings({ maxDailyLoss: v });
                        }
                    }}
                />
            </div>
            <span className={hud.emptyHint}>
                目前當日損益估算：
                {maskMoney(fmtNum(Math.round(dailyPnl)), privMoney)}
                （持倉未實現＋期貨平倉）
                <br />
                停損/停利觸價單不受風控封鎖。
                <br />
                美股（複委託）只受 Kill Switch 封鎖，單筆上限與日虧上限只算台股／期貨。
                <br />
                Kill Switch（鎖定下單）在畫面右上角「風控」鈕，一鍵鎖定/解鎖。
            </span>
            <span className={hud.settingLabel}>下單確認</span>
            <div className={hud.switchRow}>
                <span
                    className={hud.switchLabel}
                    title='手動下單前顯示可視化委託確認（方向/商品/價格/數量）；停損停利等自動觸發單不受影響'
                >
                    手動下單確認
                </span>
                <button
                    className={
                        hud.switchTrack[
                            risk.confirmManualOrders ? 'on' : 'off'
                        ]
                    }
                    title={
                        risk.confirmManualOrders
                            ? '關閉手動下單確認'
                            : '啟用手動下單確認'
                    }
                    onClick={() =>
                        setRiskSettings({
                            confirmManualOrders: !risk.confirmManualOrders,
                        })
                    }
                />
            </div>
            <span className={hud.emptyHint}>
                預設關閉（維持快速下單）。開啟後閃電下單、下單面板、
                圖表點價、平倉與鋪單都會先跳委託確認；停損/停利等
                自動觸發單與 Agent 下單不經過此確認。
            </span>
            {isTauri && <BackgroundExecutionSetting />}
            <span className={hud.settingLabel}>圖表帶價 Chart Price</span>
            <div className={hud.switchRow}>
                <span
                    className={hud.switchLabel}
                    title='在 K 線圖上移動游標時，把十字線價位即時帶入同商品的下單面板'
                >
                    游標移動帶價
                </span>
                <button
                    className={hud.switchTrack[hoverPricePick ? 'on' : 'off']}
                    aria-label='游標移動帶價'
                    aria-pressed={hoverPricePick}
                    title={
                        hoverPricePick
                            ? '關閉游標移動帶價（只在點擊圖表時帶價）'
                            : '啟用游標移動帶價'
                    }
                    onClick={() => setChartHoverPricePick(!hoverPricePick)}
                />
            </div>
            <span className={hud.emptyHint}>
                {'預設關閉，避免游標掃過圖表時改寫已填好的委託價；關閉時仍可點擊 K 線圖或五檔帶價。'}
            </span>
            <div className={hud.switchRow}>
                <span
                    className={hud.switchLabel}
                    title='K 線圖十字線的橫線與價格標籤停在游標所在價位，不吸到 K 棒收盤價'
                >
                    十字線自由移動
                </span>
                <Switch checked={crosshairFree} label='十字線自由移動' onChange={setChartCrosshairFree} />
            </div>
            <span className={hud.emptyHint}>
                {'預設關閉：十字線橫線吸到 K 棒收盤價。開啟後停在游標所在價位，價格標籤依跳動點顯示，就是點下去帶入的價格。'}
            </span>
            <span className={hud.settingLabel}>五檔點價 Depth Price</span>
            <div className={hud.switchRow}>
                <span
                    className={hud.switchLabel}
                    title='點五檔價格時，另外開（或沿用）這檔的閃電下單視窗並對準該價'
                >
                    點價開閃電下單
                </span>
                <button
                    className={hud.switchTrack[depthClickFlash ? 'on' : 'off']}
                    aria-label='點價開閃電下單'
                    aria-pressed={depthClickFlash}
                    title={
                        depthClickFlash
                            ? '關閉點價開閃電下單（只帶價到下單匣）'
                            : '啟用點價開閃電下單'
                    }
                    onClick={() => setDepthClickFlash(!depthClickFlash)}
                />
            </div>
            <span className={hud.emptyHint}>
                {'預設關閉：點五檔價格只帶價到下單匣。開啟後同時開（或沿用）這檔的閃電下單視窗並對準該價；視窗收到點價會先鎖定，不會送單。'}
            </span>
            <span className={hud.settingLabel} id='us-pnl-session-label'>美股損益計價 US P&amp;L Price</span>
            <div
                className={hud.settingGroup}
                role='group'
                aria-labelledby='us-pnl-session-label'
            >
                {US_PNL_SESSION_OPTIONS.map((o) => (
                    <button
                        key={o.key}
                        className={hud.opt[usPnlSession === o.key ? 'on' : 'off']}
                        title={o.title}
                        aria-pressed={usPnlSession === o.key}
                        onClick={() => setUsPnlSession(o.key)}
                    >
                        {o.label}
                    </button>
                ))}
            </div>
            <span className={hud.emptyHint}>
                美股庫存的現價與未實現損益隨即時成交更新。預設含盤前／盤後成交；選「只用一般盤」時忽略延長時段，
                以今天最後一筆一般盤成交計價，今天還沒有一般盤成交時用前一個一般盤收盤。
            </span>
            <span className={hud.settingLabel}>快捷鍵 Hotkeys</span>
            <div className={hud.switchRow}>
                <span
                    className={hud.switchLabel}
                    title='0.6 秒內連按兩次 Esc 撤銷所有未成交委託'
                >
                    雙擊 Esc 全部刪單
                </span>
                <button
                    className={
                        hud.switchTrack[risk.escCancelAll ? 'on' : 'off']
                    }
                    title={
                        risk.escCancelAll
                            ? '關閉雙擊 Esc 全部刪單'
                            : '啟用雙擊 Esc 全部刪單'
                    }
                    onClick={() =>
                        setRiskSettings({ escCancelAll: !risk.escCancelAll })
                    }
                />
            </div>
            <span className={hud.emptyHint}>
                預設關閉，避免誤觸；開啟後在非輸入狀態下 0.6 秒內連按兩次
                Esc 會撤銷全部未成交委託（第一下會先跳提示）。
            </span>
        </>
    );
}

export function QuotesSection() {
    const detail = useUsTickDetail();
    const bucketAnchor = useChartBucketAnchor();
    return (
        <>
            <span className={hud.settingLabel}>K 線 Candles</span>
            <div className={hud.switchRow}>
                <span className={hud.switchLabel}>{BUCKET_ANCHOR_LABEL}</span>
                <Switch checked={bucketAnchor === 'session'} label={BUCKET_ANCHOR_LABEL} onChange={(on) => setChartBucketAnchor(on ? 'session' : 'clock')} />
            </div>
            <span className={hud.emptyHint}>{BUCKET_ANCHOR_HINT}（K 線週期選單的「管理常用週期…」是同一個設定。）</span>
            <span className={hud.settingLabel} id='us-tick-detail-label'>美股成交資料</span>
            <div className={styles.radioList} role='radiogroup' aria-labelledby='us-tick-detail-label'>
                {US_TICK_DETAIL_OPTIONS.map((o) => (
                    <button
                        key={o.key}
                        type='button'
                        role='radio'
                        aria-checked={detail === o.key}
                        className={styles.radioItem[detail === o.key ? 'on' : 'off']}
                        onClick={() => setUsTickDetail(o.key)}
                    >
                        <span className={styles.radioDot[detail === o.key ? 'on' : 'off']} aria-hidden />
                        <span className={styles.radioTitle}>{o.label}</span>
                        <span className={styles.radioDesc}>{o.desc}</span>
                    </button>
                ))}
            </div>
            <span className={hud.emptyHint}>
                切換後立即套用到目前訂閱中的美股，不必重新啟動；成交明細面板標題列的漏斗鈕是同一個設定（亮著＝一般成交）。
            </span>
        </>
    );
}

function AgentSection() {
    const [enabled, setEnabled] = useState(isAgentHarnessEnabled());
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const [note, setNote] = useState('');
    const toggle = async () => {
        const next = !enabled;
        setBusy(true);
        setError('');
        setNote('');
        try {
            const res = await setAgentHarnessEnabled(next);
            setEnabled(next);
            if (res.restarted) {
                // 撿到孤兒 sidecar（上次 app 異常退出）— 已透過 native
                // spawn 重啟以取得 harness 所有權
                setNote('伺服器已自動重啟以建立 Agent Harness 所有權');
            }
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <span className={hud.settingLabel}>Agent Harness</span>
            <div className={hud.switchRow}>
                <span className={hud.switchLabel}>保護 Agent 下單操作</span>
                <button
                    className={hud.switchTrack[enabled ? 'on' : 'off']}
                    disabled={busy}
                    title={enabled ? '關閉 Agent Harness' : '開啟 Agent Harness'}
                    onClick={() => void toggle()}
                />
            </div>
            <span className={hud.emptyHint}>
                關閉時，一般 UI 下單走原本的直接 HTTP 路徑；開啟後，Agent
                與 UI 的每筆交易異動都需要一次性授權。切換立即生效，
                不需重啟伺服器。
            </span>
            <div className={hud.switchRow}>
                <span
                    className={hud.switchLabel}
                    title='Agent 在正式環境的每筆交易都需由獨立核可視窗確認'
                >
                    正式環境逐筆核可
                </span>
                <button
                    className={hud.switchTrack.on}
                    disabled
                    title='Phase 1 安全基線：正式環境固定開啟'
                />
            </div>
            <span className={hud.emptyHint}>
                正式環境的逐筆確認固定由獨立的原生核可視窗確認，無法關閉；
                正式環境每次啟動 Agent，第一筆 Auto 委託都要在確認視窗按核准；
                Agent 停止、連線中斷、切換環境或帳戶後要再按一次。每次 App 重啟都會恢復為「逐筆確認」。此安全邊界與
                「手動下單確認」（設定 → 風控）互相獨立。
            </span>
            <ApprovalTimeSetting />
            {busy && (
                <span className={hud.emptyHint}>
                    切換中…（若需重啟伺服器約 10–60 秒）
                </span>
            )}
            {note && <span className={hud.emptyHint}>{note}</span>}
            {error && <span className={styles.errorText}>{error}</span>}
        </>
    );
}

export interface LayoutSectionProps {
    onResetWorkspace: () => void;
    // 開版面庫（presets/save/load/rename/delete 全在版面庫 dialog）
    onOpenLayoutLibrary: () => void;
}

function LayoutSection({
    onResetWorkspace,
    onOpenLayoutLibrary,
    onClose,
}: LayoutSectionProps & { onClose: () => void }) {
    return (
        <>
            <span className={hud.settingLabel}>版面 Layouts</span>
            <button
                className={hud.updateBtn}
                onClick={() => {
                    onClose();
                    onOpenLayoutLibrary();
                }}
            >
                <LayoutGrid size={13} /> 開啟版面庫…
            </button>
            <span className={hud.emptyHint}>
                預設版面、儲存/切換/改名/刪除自訂版面都在版面庫；
                頂欄的「版面」鈕可直接開啟。
            </span>
            <button
                className={hud.menuItem}
                onClick={() => {
                    onResetWorkspace();
                    onClose();
                }}
            >
                ↺ 重設為預設版面
            </button>
        </>
    );
}

export function SettingsDialog({
    open,
    onClose,
    ...layoutProps
}: LayoutSectionProps & {
    open: boolean;
    onClose: () => void;
}) {
    const [tab, setTab] = useState<SettingsTab>('appearance');
    // 打開申請導覽時讓出畫面（導覽面板在主畫面左側）
    const closeRef = useRef(onClose);
    closeRef.current = onClose;
    useEffect(() => onApplyGuideRequest(() => closeRef.current()), []);
    useEffect(() => onShortcutSettingsRequest(() => setTab('shortcuts')), []);
    const dialogRef = useRef<HTMLDivElement>(null);
    useDialogFocus(dialogRef, open);

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            // 正在錄製新按鍵：這一下 Esc 是取消錄製，不關設定
            if (e.key === 'Escape' && !keyboardHeld()) {
                // capture + preventDefault so the global Esc-Esc cancel-all
                // hotkey ignores the press that closes this dialog
                e.preventDefault();
                onClose();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [open, onClose]);

    if (!open) return null;

    return (
        <>
            <div className={styles.backdrop} onClick={onClose} />
            <div ref={dialogRef} className={styles.dialog} role='dialog' aria-modal='true' aria-label='設定' tabIndex={-1} data-blocks-shortcuts>
                <div className={hud.srvDialogTitle}>
                    設定
                    <button
                        className={hud.profileDelete}
                        title='關閉（Esc）'
                        onClick={onClose}
                    >
                        <X size={12} />
                    </button>
                </div>
                <div className={styles.body}>
                    <div className={styles.nav}>
                        {TABS.map((t) => (
                            <button
                                key={t.key}
                                className={
                                    styles.navItem[tab === t.key ? 'on' : 'off']
                                }
                                onClick={() => setTab(t.key)}
                            >
                                {t.icon}
                                {t.label}
                            </button>
                        ))}
                    </div>
                    <div className={styles.content}>
                        {tab === 'appearance' && <AppearanceSection />}
                        {tab === 'soundPrivacy' && <SoundPrivacySection />}
                        {tab === 'accounts' && <AccountsSection />}
                        {tab === 'risk' && <RiskSection />}
                        {tab === 'quotes' && <QuotesSection />}
                        {tab === 'shortcuts' && <ShortcutSettings />}
                        {tab === 'agent' && <AgentSection />}
                        {tab === 'layout' && (
                            <LayoutSection {...layoutProps} onClose={onClose} />
                        )}
                    </div>
                </div>
            </div>
        </>
    );
}
