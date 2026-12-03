// src/components/flash-protect.tsx — 閃電下單的「自動停損停利」列與設定（#216）。
// 列：目前設定、保護中數量、由誰執行；點開設定：開關、停損／停利（檔數或百分比）、
// 移動停損（檔數或百分比）。設定屬於這個面板（FlashOrderOpts.protect），換設定解除點價。

import { ChevronDown, ShieldCheck, ShieldOff, ShieldAlert } from 'lucide-react';
import { useState, type MutableRefObject } from 'react';
import { DEFAULT_PROTECT, flashProtectProblem, flashProtectText, PROTECT_MAX_TICKS, PROTECT_PCT_DECIMALS, type FlashProtect } from '../lib/flash-trigger';
import { pctToTicks } from '../lib/pct-ticks';
import { stepPrice } from '../lib/utils/ticksize';
import * as styles from './flash-order.css';

const numText = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));
const parse = (s: string): number | null => (s.trim() === '' ? null : Number(s.trim()));

/** 停損停利、移動停損的單位：檔數或百分比 */
export type ProtectUnit = 'tick' | 'pct';

/**
 * The draft as a setting, or why not. 單位選 % 的那一格填百分比（stopPct／takePct；移動停損 activatePct／distancePct），
 * 檔數那一格留著（換回檔數時用）。移動停損只有「獲利幾檔（%）後啟動、最高點拉回幾檔（%）出場」，
 * 每一跳動點都調整（stepTicks 一律 1）
 */
export function draftProtect(d: {
    on: boolean;
    stop: string;
    take: string;
    trail: boolean;
    activate: string;
    distance: string;
    stopUnit?: ProtectUnit;
    takeUnit?: ProtectUnit;
    stopPct?: string;
    takePct?: string;
    activateUnit?: ProtectUnit;
    distanceUnit?: ProtectUnit;
    activatePct?: string;
    distancePct?: string;
}): FlashProtect | string {
    const stop = parse(d.stop);
    const take = parse(d.take);
    const ints = (v: number | null, min: number) => v !== null && Number.isSafeInteger(v) && v >= min && v <= PROTECT_MAX_TICKS;
    const stopPctMode = d.stopUnit === 'pct';
    const takePctMode = d.takeUnit === 'pct';
    const sp = parse(d.stopPct ?? '');
    const tp = parse(d.takePct ?? '');
    if (stopPctMode && (sp === null || !Number.isFinite(sp))) return '停損百分比要填 0.01 以上的數字（例：1.5）';
    if (takePctMode && tp !== null && !Number.isFinite(tp)) return '停利百分比要填 0.01 以上的數字，或留空';
    if (!stopPctMode && !ints(stop, 1)) return `停損檔數須為 1～${PROTECT_MAX_TICKS} 的整數`;
    if (!takePctMode && take !== null && !ints(take, 1)) return `停利檔數須為 1～${PROTECT_MAX_TICKS} 的整數，或留空`;
    let trail: FlashProtect['trail'] = null;
    // 移動出場的啟動、回吐各選各的單位
    const actPct = d.trail && d.activateUnit === 'pct';
    const distPct = d.trail && d.distanceUnit === 'pct';
    const [ap, dp] = [parse(d.activatePct ?? ''), parse(d.distancePct ?? '')];
    if (d.trail) {
        const [a, dist] = [parse(d.activate), parse(d.distance)];
        if (actPct ? ap === null || !Number.isFinite(ap) : !ints(a, 0)) return `移動出場：啟動要填 0 以上的${actPct ? ' %' : '整數'}`;
        if (distPct ? dp === null || !Number.isFinite(dp) : !ints(dist, 1)) return `移動出場：回吐要填${distPct ? ' 0.01 以上的 %' : ' 1 以上的整數'}`;
        // 用 % 的那一格：檔數那一格留著換回檔數時用；不合法就先放最小的
        trail = { activateTicks: ints(a, 0) ? a! : 0, distanceTicks: ints(dist, 1) ? dist! : 1, stepTicks: 1 };
    }
    // 用百分比的那一格：檔數那一格不合法也沒關係（留著換回檔數時用；不合法就用預設）
    const p: FlashProtect = {
        on: d.on,
        stopTicks: ints(stop, 1) ? stop! : DEFAULT_PROTECT.stopTicks,
        takeTicks: take === null || ints(take, 1) ? take : DEFAULT_PROTECT.takeTicks,
        trail,
    };
    if (stopPctMode) {
        p.stopUnit = 'pct';
        p.stopPct = sp!;
    }
    if (takePctMode) {
        p.takeUnit = 'pct';
        p.takePct = tp;
    }
    if (actPct) {
        p.activateUnit = 'pct';
        p.activatePct = ap!;
    }
    if (distPct) {
        p.distanceUnit = 'pct';
        p.distancePct = dp!;
    }
    return flashProtectProblem(p) ?? p;
}

export function FlashProtectStrip({ protect, block, protectedQty, background, unit, onChange, compact = false, openRef, quote }: {
    /** 設定框的試算用：這個商品和現價（沒有就不顯示試算） */
    quote?: ProtectQuote;
    /** a small chip in the action bar (開／關＋保護中 N) instead of a row */
    compact?: boolean;
    /** lets the panel's settings open this editor */
    openRef?: MutableRefObject<(() => void) | null>;
    protect: FlashProtect | undefined;
    /** why the panel's current conditions cannot carry it (shown while on) */
    block: string | null;
    /** quantity under protection now (already masked when privacy is on) */
    protectedQty: string | null;
    background: boolean;
    unit: string;
    onChange: (next: FlashProtect) => void;
}) {
    const p = protect ?? DEFAULT_PROTECT;
    const [open, setOpen] = useState(false);
    const tone = !p.on ? 'off' : block ? 'bad' : 'on';
    const Icon = !p.on ? ShieldOff : block ? ShieldAlert : ShieldCheck;
    if (openRef) openRef.current = () => setOpen(true);
    const menu = open && <ProtectMenu protect={p} background={background} quote={quote} onClose={() => setOpen(false)} onSave={next => { onChange(next); setOpen(false); }} />;
    if (compact) {
        return (
            <span className={styles.protectChipAnchor}>
                <button
                    type='button'
                    className={styles.protectChip[tone]}
                    data-testid='flash-protect'
                    aria-haspopup='dialog'
                    aria-expanded={open}
                    title={p.on
                        ? `自動停損停利：${flashProtectText(p)}${block ? `\n${block}` : ''}${protectedQty ? `\n保護中 ${protectedQty} ${unit}` : ''}${background ? '\n由背景執行' : ''}\n點一下修改`
                        : '自動停損停利：關（點一下設定）'}
                    onClick={() => setOpen(!open)}
                >
                    <Icon size={11} aria-hidden />
                    <span className={styles.protectChipText}>停損停利{p.on ? (block ? '・不符' : protectedQty ? `・保護 ${protectedQty}` : '') : ''}</span>
                </button>
                {/* 不用進設定就能開關；設定不能用時（例：沒有停利也沒有移動停損）改成打開設定 */}
                <button
                    type='button'
                    role='switch'
                    aria-checked={p.on}
                    aria-label='自動停損停利開關'
                    title={p.on ? '關閉自動停損停利：之後的進場不附加，已掛的不受影響' : '開啟自動停損停利'}
                    className={styles.protectSwitch[p.on ? 'on' : 'off']}
                    onClick={() => { if (!p.on && flashProtectProblem(p)) setOpen(true); else onChange({ ...p, on: !p.on }); }}
                />
                {menu}
            </span>
        );
    }
    return (
        <div className={styles.protectAnchor}>
            <button
                type='button'
                className={styles.protectStrip[tone]}
                data-testid='flash-protect'
                aria-haspopup='dialog'
                aria-expanded={open}
                title={p.on ? (block ?? '每筆閃電進場成交後，依實際成交價自動掛停損停利；點一下修改') : '點一下設定自動停損停利'}
                onClick={() => setOpen(!open)}
            >
                <Icon size={11} aria-hidden />
                <span className={styles.protectLabel}>自動停損停利</span>
                <span className={styles.protectValue}>{p.on ? flashProtectText(p) : '關'}</span>
                {p.on && block && <span className={styles.protectWarn}>{block}</span>}
                {p.on && !block && protectedQty && <span className={styles.protectMeta}>保護中 {protectedQty} {unit}</span>}
                {p.on && !block && background && <span className={styles.protectMeta}>背景執行</span>}
                <ChevronDown size={9} aria-hidden className={styles.protectChevron} />
            </button>
            {menu}
        </div>
    );
}

/** 設定框用的商品與現價（換算 % 大約幾檔） */
export interface ProtectQuote {
    contract: Parameters<typeof stepPrice>[0] | null | undefined;
    price: number | null | undefined;
}

/**
 * 每一列最後的換算（照現價）：用 % 的寫大約幾檔、用檔數的寫大約幾 %。沒有報價、還沒填好就不顯示。
 * dir：+1 往上、−1 往下
 */
export function unitHint(quote: ProtectQuote | undefined, unit: ProtectUnit, value: string, dir: 1 | -1): string {
    const v = Number(value);
    const price = quote?.price;
    if (!quote?.contract || !(typeof price === 'number' && price > 0) || !(v > 0)) return '';
    if (unit === 'pct') {
        const n = pctToTicks(quote.contract, price, v, dir);
        return n === null ? '' : `≈${n.toLocaleString('en-US')} 檔`;
    }
    const to = stepPrice(quote.contract, price, dir * v);
    if (!(to > 0)) return '';
    const pct = (Math.abs(to - price) / price) * 100;
    // 不到 0.01% 多留一位，不要寫成 0%
    return `≈${Number(pct.toFixed(pct < 0.01 ? 3 : 2))}%`;
}

function ProtectMenu({ protect, background, quote, onClose, onSave }: { protect: FlashProtect; background: boolean; quote?: ProtectQuote; onClose: () => void; onSave: (p: FlashProtect) => void }) {
    // 停損、停利、移動出場各選各的單位（檔或 %）；停利、移動出場用勾選決定要不要
    const [d, setD] = useState({
        on: protect.on,
        stop: numText(protect.stopTicks),
        take: numText(protect.takeTicks),
        takeOn: protect.takeUnit === 'pct' ? protect.takePct != null : protect.takeTicks !== null,
        stopUnit: (protect.stopUnit === 'pct' ? 'pct' : 'tick') as ProtectUnit,
        takeUnit: (protect.takeUnit === 'pct' ? 'pct' : 'tick') as ProtectUnit,
        stopPct: numText(protect.stopPct),
        takePct: numText(protect.takePct),
        trail: !!protect.trail,
        activate: numText(protect.trail?.activateTicks ?? 0),
        distance: numText(protect.trail?.distanceTicks),
        activateUnit: (protect.activateUnit === 'pct' ? 'pct' : 'tick') as ProtectUnit,
        distanceUnit: (protect.distanceUnit === 'pct' ? 'pct' : 'tick') as ProtectUnit,
        activatePct: numText(protect.activatePct ?? 0),
        distancePct: numText(protect.distancePct),
    });
    const takeBlank = d.takeOn && (d.takeUnit === 'pct' ? d.takePct : d.take).trim() === '';
    const result = !d.takeOn && !d.trail ? '停利和移動出場至少要勾一個（不然只有停損、沒有出場獲利的方式）'
        : takeBlank ? '停利要填數字，不設停利就取消勾選'
        : draftProtect({ ...d, take: d.takeOn ? d.take : '', takePct: d.takeOn ? d.takePct : '' });
    const problem = typeof result === 'string' ? result : null;
    const field = (key: 'stop' | 'take' | 'activate' | 'distance', label: string, disabled = false) => (
        <input
            className={styles.protectInput}
            aria-label={label}
            value={d[key]}
            inputMode='numeric'
            disabled={disabled}
            onChange={e => setD({ ...d, [key]: e.target.value.replace(/[^\d]/g, '') })}
        />
    );
    // 百分比：數字和一個小數點，小數最多 PROTECT_PCT_DECIMALS 位
    const pctField = (key: 'stopPct' | 'takePct' | 'activatePct' | 'distancePct', label: string, disabled = false) => (
        <input
            className={styles.protectInput}
            aria-label={label}
            value={d[key]}
            inputMode='decimal'
            disabled={disabled}
            onChange={e => {
                const raw = e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
                const [i, f] = raw.split('.');
                setD({ ...d, [key]: f === undefined ? raw : `${i}.${f.slice(0, PROTECT_PCT_DECIMALS)}` });
            }}
        />
    );
    const seg = <T extends string>(label: string, value: T, options: readonly (readonly [T, string, string])[], onPick: (v: T) => void) => (
        <span role='radiogroup' aria-label={label} className={styles.protectUnitGroup}>
            {options.map(([v, text, title]) => (
                <button key={v} type='button' role='radio' aria-checked={value === v} title={title}
                    className={styles.protectUnit[value === v ? 'on' : 'off']} onClick={() => onPick(v)}>
                    {text}
                </button>
            ))}
        </span>
    );
    type UnitKey = 'stopUnit' | 'takeUnit' | 'activateUnit' | 'distanceUnit';
    const unitSeg = (key: UnitKey, label: string) => seg(`${label}單位`, d[key], [
        ['tick', '檔', '用檔數：幾個跳動點'],
        ['pct', '%', key === 'distanceUnit'
            ? '用百分比：最高獲利價（買進是最高價、賣出是最低價）的幾 %，每次創新高（新低）重算'
            : '用百分比：成交價的幾 %，送單時換成最接近的合法價位'],
    ] as const, v => setD({ ...d, [key]: v }));
    const pctOf = (key: UnitKey) => d[key] === 'pct';
    // 每一列最後的換算：停損、回吐往下算，停利、啟動往上算（買進的方向）
    const hint = (key: UnitKey, pctValue: string, tickValue: string, dir: 1 | -1) => unitHint(quote, d[key], pctOf(key) ? pctValue : tickValue, dir);
    return (
        <>
            <div className={styles.menuBackdrop} onClick={onClose} />
            <div className={styles.protectMenu} role='dialog' aria-label='自動停損停利設定'>
                <div className={styles.protectHead}>
                    <span>自動停損停利 <span className={styles.protectHint}>觸發後以市價出場</span></span>
                    <button
                        type='button'
                        role='switch'
                        aria-checked={d.on}
                        aria-label='自動停損停利開關'
                        className={styles.protectSwitch[d.on ? 'on' : 'off']}
                        onClick={() => setD({ ...d, on: !d.on })}
                    />
                </div>
                <div className={styles.protectGrid}>
                    <span className={styles.protectNoCheck}>停損</span>
                    {pctOf('stopUnit') ? pctField('stopPct', '停損百分比') : field('stop', '停損檔數')}
                    {unitSeg('stopUnit', '停損')}
                    <span className={styles.protectHint}>{hint('stopUnit', d.stopPct, d.stop, -1)}</span>

                    <label className={styles.protectCheck}>
                        <input type='checkbox' aria-label='停利' checked={d.takeOn} onChange={e => setD({ ...d, takeOn: e.target.checked })} />
                        停利
                    </label>
                    {pctOf('takeUnit') ? pctField('takePct', '停利百分比', !d.takeOn) : field('take', '停利檔數', !d.takeOn)}
                    {unitSeg('takeUnit', '停利')}
                    <span className={styles.protectHint}>{d.takeOn && hint('takeUnit', d.takePct, d.take, 1)}</span>

                    <label className={`${styles.protectCheck} ${styles.protectFullRow}`}>
                        <input type='checkbox' aria-label='移動出場' checked={d.trail} onChange={e => setD({ ...d, trail: e.target.checked })} />
                        移動出場
                    </label>
                    <span className={styles.protectLead}>啟動<span className={styles.protectLeadExtra}>時機</span>：獲利<span className={styles.protectLeadExtra}>達</span></span>
                    {pctOf('activateUnit') ? pctField('activatePct', '啟動百分比', !d.trail) : field('activate', '啟動檔數', !d.trail)}
                    {unitSeg('activateUnit', '啟動')}
                    <span className={styles.protectHint}>{d.trail && hint('activateUnit', d.activatePct, d.activate, 1)}</span>

                    <span className={styles.protectLead}><span className={styles.protectLeadExtra}>從</span>最高<span className={styles.protectLeadExtra}>獲利</span>價回吐</span>
                    {pctOf('distanceUnit') ? pctField('distancePct', '拉回百分比', !d.trail) : field('distance', '拉回檔數', !d.trail)}
                    {unitSeg('distanceUnit', '回吐')}
                    <span className={styles.protectHint}>{d.trail && hint('distanceUnit', d.distancePct, d.distance, -1)}</span>
                </div>
                {problem && <div className={styles.protectError} role='alert'>{problem}</div>}
                <details className={styles.menuNote}>
                    <summary>說明</summary>
                    成交後依實際成交價掛，只保護那一筆；價格到了就用市價單出場。減倉不附加、反手不送；按平倉或全刪會先取消停損停利。
                    移動出場：獲利達到啟動條件後，停損跟著最高獲利價（買進是最高價、賣出是最低價）走，每一跳動點都調整，只往有利的方向移；從那個價回吐到設定的幅度就市價出場。
                    {background ? '由背景執行。' : '由本視窗執行。'}
                    {(pctOf('stopUnit') || pctOf('takeUnit') || (d.trail && (pctOf('activateUnit') || pctOf('distanceUnit'))))
                        && `%：送出時照參考價換成最接近的合法價位；移動出場的回吐 % 是最高價（空單：最低價）的幾 %，每次創新高（新低）重算${background && d.trail && pctOf('distanceUnit') ? '（背景執行時在送出那一刻換成固定檔數）' : ''}。`}
                </details>
                <div className={styles.protectActions}>
                    <span className={styles.protectActionsNote}>套用後解除「點價即下單」</span>
                    <button type='button' className={styles.menuSegBtn.off} onClick={onClose}>取消</button>
                    <button type='button' className={styles.menuSegBtn.on} disabled={!!problem} onClick={() => { if (typeof result !== 'string') onSave(result); }}>套用</button>
                </div>
            </div>
        </>
    );
}
