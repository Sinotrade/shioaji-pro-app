// src/components/flash-protect.tsx — 閃電下單的「自動停損停利」列與設定（#216）。
// 列：目前設定、保護中數量、由誰執行；點開設定：開關、停損／停利（檔數或百分比）、
// 移動停損（檔數或百分比）。設定屬於這個面板（FlashOrderOpts.protect），換設定解除點價。

import { ChevronDown, ShieldCheck, ShieldOff, ShieldAlert } from 'lucide-react';
import { useState, type MutableRefObject } from 'react';
import { DEFAULT_PROTECT, flashProtectProblem, flashProtectText, PROTECT_MAX_TICKS, PROTECT_PCT_DECIMALS, type FlashProtect } from '../lib/flash-trigger';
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
    trailUnit?: ProtectUnit;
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
    const trailPctMode = d.trail && d.trailUnit === 'pct';
    const tps = [parse(d.activatePct ?? ''), parse(d.distancePct ?? '')] as const;
    if (d.trail) {
        const [a, dist] = [parse(d.activate), parse(d.distance)];
        if (trailPctMode) {
            if (tps[0] === null || !Number.isFinite(tps[0])) return '移動停損：啟動要填 0 以上的 %';
            if (tps[1] === null || !Number.isFinite(tps[1])) return '移動停損：拉回要填 0.01 以上的 %';
            // 檔數那兩格留著換回檔數時用；不合法就先放最小的
            trail = ints(a, 0) && ints(dist, 1) ? { activateTicks: a!, distanceTicks: dist!, stepTicks: 1 } : { activateTicks: 0, distanceTicks: 1, stepTicks: 1 };
        } else {
            if (!ints(a, 0)) return '移動停損：啟動要填 0 以上的整數';
            if (!ints(dist, 1)) return '移動停損：拉回要填 1 以上的整數';
            trail = { activateTicks: a!, distanceTicks: dist!, stepTicks: 1 };
        }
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
    if (trailPctMode) {
        p.trailUnit = 'pct';
        p.trailPct = { activate: tps[0]!, distance: tps[1]! };
    }
    return flashProtectProblem(p) ?? p;
}

export function FlashProtectStrip({ protect, block, protectedQty, background, unit, onChange, compact = false, openRef }: {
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
    const menu = open && <ProtectMenu protect={p} background={background} onClose={() => setOpen(false)} onSave={next => { onChange(next); setOpen(false); }} />;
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
                    <span className={styles.protectChipText}>停損停利{p.on ? (block ? '・不符' : protectedQty ? `・保護 ${protectedQty}` : '・開') : '・關'}</span>
                </button>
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

function ProtectMenu({ protect, background, onClose, onSave }: { protect: FlashProtect; background: boolean; onClose: () => void; onSave: (p: FlashProtect) => void }) {
    const [d, setD] = useState({
        on: protect.on,
        stop: numText(protect.stopTicks),
        take: numText(protect.takeTicks),
        stopUnit: (protect.stopUnit === 'pct' ? 'pct' : 'tick') as ProtectUnit,
        takeUnit: (protect.takeUnit === 'pct' ? 'pct' : 'tick') as ProtectUnit,
        stopPct: numText(protect.stopPct),
        takePct: numText(protect.takePct),
        trail: !!protect.trail,
        activate: numText(protect.trail?.activateTicks ?? 0),
        distance: numText(protect.trail?.distanceTicks),
        trailUnit: (protect.trailUnit === 'pct' ? 'pct' : 'tick') as ProtectUnit,
        activatePct: numText(protect.trailPct?.activate ?? 0),
        distancePct: numText(protect.trailPct?.distance),
    });
    const result = draftProtect(d);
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
    const pctField = (key: 'stopPct' | 'takePct' | 'activatePct' | 'distancePct', label: string) => (
        <input
            className={styles.protectInput}
            aria-label={label}
            value={d[key]}
            inputMode='decimal'
            onChange={e => {
                const raw = e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
                const [i, f] = raw.split('.');
                setD({ ...d, [key]: f === undefined ? raw : `${i}.${f.slice(0, PROTECT_PCT_DECIMALS)}` });
            }}
        />
    );
    const unitSeg = (key: 'stopUnit' | 'takeUnit' | 'trailUnit', label: string) => (
        <span role='radiogroup' aria-label={`${label}單位`} className={styles.protectUnitGroup}>
            {(['tick', 'pct'] as const).map(u => (
                <button
                    key={u}
                    type='button'
                    role='radio'
                    aria-checked={d[key] === u}
                    className={styles.protectUnit[d[key] === u ? 'on' : 'off']}
                    title={key === 'trailUnit'
                        ? (u === 'tick' ? '移動停損用檔數：最高點（空單：最低點）拉回幾檔出場' : '移動停損用百分比：最高點（空單：最低點）拉回幾 % 出場，每次創新高（新低）用那個價重算')
                        : u === 'tick' ? '用檔數：成交價往不利（停損）／有利（停利）方向幾檔' : '用百分比：成交價的幾 %，送單時換成最接近的合法跳動點'}
                    onClick={() => setD({ ...d, [key]: u })}
                >
                    {u === 'tick' ? '檔' : '%'}
                </button>
            ))}
        </span>
    );
    return (
        <>
            <div className={styles.menuBackdrop} onClick={onClose} />
            <div className={styles.protectMenu} role='dialog' aria-label='自動停損停利設定'>
                <div className={styles.protectHead}>
                    <span>自動停損停利</span>
                    <button
                        type='button'
                        role='switch'
                        aria-checked={d.on}
                        aria-label='自動停損停利開關'
                        className={styles.menuSegBtn[d.on ? 'on' : 'off']}
                        onClick={() => setD({ ...d, on: !d.on })}
                    >
                        {d.on ? '開' : '關'}
                    </button>
                </div>
                <div className={styles.protectRow}>
                    <span className={styles.menuSegLabel}>停損</span>成交價{' '}{d.stopUnit === 'pct' ? pctField('stopPct', '停損百分比') : field('stop', '停損檔數')}
                    {unitSeg('stopUnit', '停損')}
                </div>
                <div className={styles.protectRow}>
                    <span className={styles.menuSegLabel}>停利</span>成交價{' '}{d.takeUnit === 'pct' ? pctField('takePct', '停利百分比') : field('take', '停利檔數')}
                    {unitSeg('takeUnit', '停利')}
                    <span className={styles.menuDesc}>留空＝不設</span>
                </div>
                {/* 單位鈕放在「移動停損」這一行（不會被擠到下一行），啟動、拉回兩格各一行 */}
                <div className={styles.protectRow}>
                    <label className={styles.protectCheck}>
                        <input type='checkbox' checked={d.trail} onChange={e => setD({ ...d, trail: e.target.checked })} />
                        移動停損
                    </label>
                    {d.trail && unitSeg('trailUnit', '移動停損')}
                    {d.trail && <span className={styles.menuDesc}>每一跳動點都調整，空單看最低點</span>}
                </div>
                {d.trail && (
                    <div className={styles.protectSub}>
                        <span>獲利</span>
                        {d.trailUnit === 'pct' ? pctField('activatePct', '啟動百分比') : field('activate', '啟動檔數')}
                        <span>{d.trailUnit === 'pct' ? '%' : '檔'}後啟動</span>
                        <span>最高點拉回</span>
                        {d.trailUnit === 'pct' ? pctField('distancePct', '拉回百分比') : field('distance', '拉回檔數')}
                        <span>{d.trailUnit === 'pct' ? '%' : '檔'}出場</span>
                    </div>
                )}
                <div className={styles.menuNote}>
                    成交後依實際成交價掛，只保護那一筆；觸發後市價平倉。減倉不附加、反手不送；按平倉或全刪會先取消停損停利。
                    {background ? '由背景執行。' : '由本視窗執行。'}
                </div>
                {(d.stopUnit === 'pct' || d.takeUnit === 'pct' || (d.trail && d.trailUnit === 'pct')) && (
                    <div className={styles.menuNote}>
                        %：送出時照參考價換成最接近的合法價位；移動停損的拉回 % 每次創新高重算
                        {background && d.trail && d.trailUnit === 'pct' ? '（背景執行時在送出那一刻換成固定檔數）' : ''}。
                    </div>
                )}
                {problem && <div className={styles.protectError} role='alert'>{problem}</div>}
                <div className={styles.protectActions}>
                    <button type='button' className={styles.menuSegBtn.off} onClick={onClose}>取消</button>
                    <button type='button' className={styles.menuSegBtn.on} disabled={!!problem} onClick={() => { if (typeof result !== 'string') onSave(result); }}>套用</button>
                </div>
                <div className={styles.menuNote}>套用後解除「點價即下單」。</div>
            </div>
        </>
    );
}
