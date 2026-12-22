// src/components/chart-interval-picker.tsx — K 線工具列的週期選單（#444）。
// 預設只有一顆「5分 ▾」；常用週期（全域 sj-pro-chart-intervals）列在選單「常用」，
// 預設週期裡沒放進常用的列在「其他」，另有「自訂分鐘…」與「管理常用週期…」。
// 「工具列直接顯示幾個」（sj-pro-chart-interval-chips，預設 0）> 0 時，前幾個常用週期直接是按鈕。
// 設計：pm/drafts/pro-kline-interval-picker.md（方案 A，B 做成設定）
// 「N 分 K 從開盤起算」（全域 sj-pro-chart-bucket-anchor，#421）放在管理常用週期對話框，設定 › 行情也有同一個開關

import { ArrowDown, ArrowUp, ChevronDown, Clock, Settings2, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import {
    CHART_FAVORITES_MAX,
    CHART_INTERVAL_CHIPS_MAX,
    CHART_INTERVAL_MAX_MINUTES,
    CHART_INTERVALS,
    customMinutesInterval,
    intervalLabel,
    isPresetInterval,
    resetChartFavorites,
    setChartBucketAnchor,
    setChartFavorites,
    setChartIntervalChips,
    useChartBucketAnchor,
    useChartFavorites,
    useChartIntervalChips,
    type ChartInterval,
} from '../lib/chart-interval';
import { Dialog, Menu, Switch } from '../ui';
import * as styles from './candle-chart.css';
import * as css from './chart-interval-picker.css';
import { button, checkbox, fieldError, fieldLabel, icon, iconButton, input, segment, select } from './controls.css';

const SUGGESTED_MINUTES = [2, 3, 10, 20, 30, 45, 90, 120] as const;

/** N 分 K 起算點開關的名稱與說明（管理常用週期對話框、設定 › 行情共用） */
export const BUCKET_ANCHOR_LABEL = 'N 分 K 從開盤起算';
export const BUCKET_ANCHOR_HINT =
    '開啟：每個時段從開盤起每 N 分切一根，最後一根到收盤為止 — 台指期 60 分 K 日盤 08:45–09:45 … 12:45–13:45、夜盤從 15:00 起；'
    + '股票從 09:00；美股各盤別從開盤起（一般盤 09:30）。關閉（預設）：每天從 00:00 起切，台指期 60 分 K 日盤第一根是 08:45–09:00。'
    + '匯率、黃金、原油期貨與選擇權一律從 00:00 起切；1 分 K、日 K 不受影響；策略回測與 Agent 查詢的 K 線仍從 00:00 起切。所有 K 線圖共用。';

/** 「N 分 K 從開盤起算」開關列（管理常用週期對話框） */
function BucketAnchorSetting() {
    const anchor = useChartBucketAnchor();
    return (
        <>
            <div className={css.switchRow}>
                <span>{BUCKET_ANCHOR_LABEL}</span>
                <Switch checked={anchor === 'session'} label={BUCKET_ANCHOR_LABEL} onChange={(on) => setChartBucketAnchor(on ? 'session' : 'clock')} />
            </div>
            <div className={css.hint}>{BUCKET_ANCHOR_HINT}</div>
        </>
    );
}

export function ChartIntervalPicker({ value, onChange }: { value: ChartInterval; onChange: (id: ChartInterval) => void }) {
    const favorites = useChartFavorites();
    const chipCount = useChartIntervalChips();
    const [dialog, setDialog] = useState<'custom' | 'manage' | null>(null);
    const chips = favorites.slice(0, chipCount);
    const inChips = chips.includes(value);
    const menuFavs = favorites.filter((f) => !chips.includes(f));
    const others = CHART_INTERVALS.filter((p) => !favorites.includes(p) && !chips.includes(p));
    const orphan = !favorites.includes(value) && !isPresetInterval(value);
    const pick = (v: string) => onChange(v as ChartInterval);
    const radio = (id: ChartInterval) => ({ value: id, label: intervalLabel(id), ...(isPresetInterval(id) ? {} : { description: '自訂' }) });
    return (
        <>
            {chips.map((c) => (
                <button key={c} type='button' className={styles.tfBtn[c === value ? 'active' : 'normal']} aria-pressed={c === value} onClick={() => onChange(c)}>
                    {intervalLabel(c)}
                </button>
            ))}
            <Menu
                label='K 線週期'
                triggerLabel={`K 線週期：${intervalLabel(value)}`}
                triggerClassName={styles.tfBtn[inChips ? 'normal' : 'active']}
                trigger={
                    <span className={css.triggerInner}>
                        {inChips ? '更多' : intervalLabel(value)}
                        <ChevronDown className={icon.inline} aria-hidden />
                    </span>
                }
                groups={[
                    ...(orphan ? [{ label: '目前', value, onChange: pick, radios: [{ value, label: intervalLabel(value), description: '自訂，未加入常用' }] }] : []),
                    ...(menuFavs.length ? [{ label: '常用', value, onChange: pick, radios: menuFavs.map(radio) }] : []),
                    ...(others.length ? [{ label: '其他', value, onChange: pick, radios: others.map(radio) }] : []),
                    {
                        items: [
                            { key: 'custom', label: '自訂分鐘…', icon: <Clock className={icon.sm} />, onSelect: () => setDialog('custom') },
                            { key: 'manage', label: '管理常用週期…', icon: <Settings2 className={icon.sm} />, onSelect: () => setDialog('manage') },
                        ],
                    },
                ]}
            />
            {dialog === 'custom' && (
                <CustomIntervalDialog
                    favorites={favorites}
                    onClose={() => setDialog(null)}
                    onApply={(id, addToFavorites) => {
                        if (addToFavorites && !favorites.includes(id) && !isPresetInterval(id)) setChartFavorites([...favorites, id]);
                        onChange(id);
                        setDialog(null);
                    }}
                />
            )}
            {dialog === 'manage' && <ChartIntervalsDialog onClose={() => setDialog(null)} onCustom={() => setDialog('custom')} />}
        </>
    );
}

export function CustomIntervalDialog({ favorites, onApply, onClose }: {
    favorites: readonly ChartInterval[];
    onApply: (id: ChartInterval, addToFavorites: boolean) => void;
    onClose: () => void;
}) {
    const uid = useId();
    const anchor = useChartBucketAnchor();
    const [text, setText] = useState('');
    const [add, setAdd] = useState(true);
    const id = customMinutesInterval(text);
    const bad = text.trim() !== '' && !id;
    const known = !!id && (favorites.includes(id) || isPresetInterval(id));
    const full = favorites.length >= CHART_FAVORITES_MAX;
    const n = id ? parseInt(id, 10) : null;
    const apply = () => {
        if (id) onApply(id, add && !full);
    };
    return (
        <Dialog open onClose={onClose} title='自訂分鐘週期'
            actions={<>
                <button type='button' className={button({ tone: 'ghost' })} onClick={onClose}>取消</button>
                <button type='button' className={button({ tone: 'primary' })} disabled={!id} onClick={apply}>
                    {id ? `套用 ${n} 分 K` : '套用'}
                </button>
            </>}>
            <div className={css.body}>
                <label className={fieldLabel} htmlFor={`${uid}-n`}>每根 K 棒幾分鐘（1–{CHART_INTERVAL_MAX_MINUTES} 的整數）</label>
                <div className={css.row}>
                    <input id={`${uid}-n`} className={`${input({ numeric: true })} ${css.minutesInput}`} inputMode='numeric' autoComplete='off' autoFocus
                        value={text} aria-invalid={bad || undefined} aria-describedby={`${uid}-err`}
                        onChange={(e) => setText(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                apply();
                            }
                        }} />
                    <span>分</span>
                </div>
                <span id={`${uid}-err`} className={fieldError} aria-live='polite' data-on={bad || undefined}>
                    {bad ? `請輸入 1–${CHART_INTERVAL_MAX_MINUTES} 的整數，例如 3、10、45` : ''}
                </span>
                <div className={css.row}>
                    <span className={fieldLabel}>常見：</span>
                    {SUGGESTED_MINUTES.map((m) => (
                        <button key={m} type='button' className={`${segment({ size: 'sm', active: n === m })} ${css.suggestion}`} aria-pressed={n === m} onClick={() => setText(String(m))}>{m}分</button>
                    ))}
                </div>
                {!known && (
                    <label className={css.checkRow}>
                        <input type='checkbox' className={checkbox} checked={add && !full} disabled={full} onChange={(e) => setAdd(e.target.checked)} />
                        {full ? `常用週期已滿 ${CHART_FAVORITES_MAX} 個，只套用在這張圖（可在管理常用週期移除）` : '加入常用週期（每張 K 線圖的週期選單都看得到）'}
                    </label>
                )}
                <div className={css.hint}>
                    由 1 分 K 聚合，和 5／15／60 分相同：{anchor === 'session' ? '從每個時段開盤起（匯率、黃金、原油期貨與選擇權仍從 00:00 起）' : '每天從 00:00 起'}每 {n ?? 'N'} 分切一根；
                    {anchor === 'session' ? '最後一根到收盤為止，可能不足' : '遇到開盤、收盤或跨日時，那一根可能不足'} {n ?? 'N'} 分（起算方式在「管理常用週期」切換）。只改這張圖，其他圖維持原週期。
                </div>
            </div>
        </Dialog>
    );
}

export function ChartIntervalsDialog({ onClose, onCustom }: { onClose: () => void; onCustom: () => void }) {
    const uid = useId();
    const favorites = useChartFavorites();
    const chips = useChartIntervalChips();
    const rows: { id: ChartInterval; on: boolean }[] = [
        ...favorites.map((id) => ({ id, on: true })),
        ...CHART_INTERVALS.filter((p) => !favorites.includes(p)).map((id) => ({ id, on: false })),
    ];
    const move = (i: number, d: -1 | 1) => {
        const next = [...favorites];
        const j = i + d;
        if (j < 0 || j >= next.length) return;
        [next[i], next[j]] = [next[j]!, next[i]!];
        setChartFavorites(next);
    };
    const toggle = (id: ChartInterval, on: boolean) => {
        if (on) setChartFavorites([...favorites, id]);
        else setChartFavorites(favorites.filter((f) => f !== id));
    };
    const full = favorites.length >= CHART_FAVORITES_MAX;
    return (
        <Dialog open onClose={onClose} title='常用 K 線週期'
            actions={<>
                <button type='button' className={button({ tone: 'ghost' })} onClick={resetChartFavorites}>還原預設</button>
                <button type='button' className={button({ tone: 'primary' })} onClick={onClose}>完成</button>
            </>}>
            <div className={css.body}>
                <div className={fieldLabel}>勾選的週期列在選單「常用」，順序同下；所有 K 線圖共用</div>
                {rows.map((r, i) => {
                    const custom = !isPresetInterval(r.id);
                    const last = r.on && favorites.length <= 1;
                    return (
                        <div key={r.id} className={css.favRow}>
                            <label className={css.favLabel}>
                                <input type='checkbox' className={checkbox} checked={r.on} disabled={last || (!r.on && full)}
                                    onChange={(e) => toggle(r.id, e.target.checked)} />
                                <span className={css.favName}>{intervalLabel(r.id)}</span>
                                {custom && <span className={css.hint}>自訂</span>}
                            </label>
                            <button type='button' className={iconButton({ size: 'sm' })} aria-label={`${intervalLabel(r.id)} 上移`} disabled={!r.on || i === 0} onClick={() => move(i, -1)}>
                                <ArrowUp className={icon.sm} aria-hidden />
                            </button>
                            <button type='button' className={iconButton({ size: 'sm' })} aria-label={`${intervalLabel(r.id)} 下移`} disabled={!r.on || i >= favorites.length - 1} onClick={() => move(i, 1)}>
                                <ArrowDown className={icon.sm} aria-hidden />
                            </button>
                            <button type='button' className={iconButton({ size: 'sm' })} aria-label={`刪除 ${intervalLabel(r.id)}`} disabled={!custom || last}
                                style={{ visibility: custom ? 'visible' : 'hidden' }} onClick={() => toggle(r.id, false)}>
                                <Trash2 className={icon.sm} aria-hidden />
                            </button>
                        </div>
                    );
                })}
                <div className={css.row}>
                    <button type='button' className={button({ tone: 'outline', size: 'sm' })} disabled={full} onClick={onCustom}>
                        <Clock className={icon.sm} aria-hidden />新增自訂分鐘…
                    </button>
                    {full && <span className={css.hint}>常用週期最多 {CHART_FAVORITES_MAX} 個</span>}
                </div>
                <div className={css.separator} />
                <label className={fieldLabel} htmlFor={`${uid}-chips`}>工具列直接顯示幾個常用週期（其餘收在選單）</label>
                <select id={`${uid}-chips`} className={`${select} ${css.chipsSelect}`} value={chips} onChange={(e) => setChartIntervalChips(Number(e.target.value))}>
                    {Array.from({ length: CHART_INTERVAL_CHIPS_MAX + 1 }, (_, n) => (
                        <option key={n} value={n}>{n === 0 ? '0（只用選單）' : `${n} 個`}</option>
                    ))}
                </select>
                <div className={css.separator} />
                <BucketAnchorSetting />
            </div>
        </Dialog>
    );
}
