// src/components/flash-protect.tsx — 閃電下單的「自動停損停利」列與設定（#216）。
// 列：目前設定、保護中數量、由誰執行；點開設定：開關、停損／停利（檔數或百分比）、
// 移動停損（檔數或百分比）。設定屬於這個面板（FlashOrderOpts.protect），換設定解除點價。

import { ChevronDown, ShieldCheck, ShieldOff, ShieldAlert, TriangleAlert } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useEscClose } from '../hooks/use-esc-close';
import { protectWarnings, summarizeWarnings, type ProtectQuote, type ProtectRow } from '../lib/flash-protect-ticks';
import { DEFAULT_PROTECT, DEFAULT_TRAIL, flashProtectProblem, flashProtectText, PROTECT_MAX_TICKS, PROTECT_PCT_DECIMALS, protectTrailPartUsesPct, type FlashProtect } from '../lib/flash-trigger';
import { pctToTicks } from '../lib/pct-ticks';
import { stepPrice } from '../lib/utils/ticksize';
import { icon } from './controls.css';
import * as styles from './flash-order.css';

const numText = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));
const parse = (s: string): number | null => (s.trim() === '' ? null : Number(s.trim()));

/** 停損停利、移動停損的單位：檔數或百分比 */
export type ProtectUnit = 'tick' | 'pct';
/** 移動停損的調整方式：每跳動點（stepTicks 1）或每 N 檔移動 */
export type StepMode = 'tick' | 'n';

/**
 * The draft as a setting, or why not. 單位選 % 的那一格填百分比（stopPct／takePct；移動停損 activatePct／distancePct），
 * 檔數那一格留著（換回檔數時用）。移動停損：「獲利幾檔（%）後啟動、最高點拉回幾檔（%）出場」，
 * 調整方式 stepMode：每跳動點（stepTicks 1）或每 N 檔移動（step）
 */
export function draftProtect(d: {
    on: boolean;
    stop: string;
    take: string;
    trail: boolean;
    activate: string;
    distance: string;
    /** 每 N 檔移動的 N；stepMode 'tick'（每跳動點）時不用 */
    step?: string;
    stepMode?: StepMode;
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
    if (stopPctMode && (sp === null || !Number.isFinite(sp))) return '停損百分比要填 0.01～99.99 的數字（例：1.5）';
    if (takePctMode && tp !== null && !Number.isFinite(tp)) return '停利百分比要填 0.01～99.99 的數字';
    if (!stopPctMode && !ints(stop, 1)) return `停損檔數須為 1～${PROTECT_MAX_TICKS} 的整數`;
    if (!takePctMode && take !== null && !ints(take, 1)) return `停利檔數須為 1～${PROTECT_MAX_TICKS} 的整數，或留空`;
    let trail: FlashProtect['trail'] = null;
    // 移動停損的啟動、回吐各選各的單位
    const actPct = d.trail && d.activateUnit === 'pct';
    const distPct = d.trail && d.distanceUnit === 'pct';
    const [ap, dp] = [parse(d.activatePct ?? ''), parse(d.distancePct ?? '')];
    if (d.trail) {
        const [a, dist] = [parse(d.activate), parse(d.distance)];
        if (actPct ? ap === null || !Number.isFinite(ap) : !ints(a, 0)) return `移動停損：啟動要填 0 以上的${actPct ? ' %' : '整數'}`;
        if (distPct ? dp === null || !Number.isFinite(dp) : !ints(dist, 1)) return `移動停損：回吐要填${distPct ? ' 0.01～99.99 的 %' : ' 1 以上的整數'}`;
        const st = d.stepMode === 'n' ? parse(d.step ?? '') : 1;
        if (!ints(st, 1)) return `移動停損：每 N 檔移動要填 1～${PROTECT_MAX_TICKS} 的整數`;
        // 用 % 的那一格：檔數那一格留著換回檔數時用；不合法就先放最小的
        trail = { activateTicks: ints(a, 0) ? a! : 0, distanceTicks: ints(dist, 1) ? dist! : 1, stepTicks: st! };
    }
    // 用百分比的那一格：檔數那一格不合法也沒關係（留著換回檔數時用；不合法就用預設）
    const p: FlashProtect = {
        on: d.on,
        stopTicks: ints(stop, 1) ? stop! : DEFAULT_PROTECT.stopTicks,
        takeTicks: take === null || ints(take, 1) ? take : DEFAULT_PROTECT.takeTicks,
        trail,
    };
    // 用檔數的那一格：填過的合法 % 也留著（之後換回 % 還在；只有單位選 % 才會用）
    const keep = (v: number | null): v is number => v !== null && Number.isFinite(v) && v > 0 && v < 100;
    if (stopPctMode) {
        p.stopUnit = 'pct';
        p.stopPct = sp!;
    } else if (keep(sp)) p.stopPct = sp;
    if (takePctMode) {
        p.takeUnit = 'pct';
        p.takePct = tp;
    } else if (keep(tp)) p.takePct = tp;
    if (actPct) {
        p.activateUnit = 'pct';
        p.activatePct = ap!;
    } else if (d.trail && keep(ap)) p.activatePct = ap;
    if (distPct) {
        p.distanceUnit = 'pct';
        p.distancePct = dp!;
    } else if (d.trail && keep(dp)) p.distancePct = dp;
    return flashProtectProblem(p) ?? p;
}

export const BACKGROUND_PULLBACK_PCT = '背景執行時，移動停損的回吐只能用檔數（背景不會在創新高後重算 %），請改選「檔」';

export function FlashProtectStrip({ protect, block: blockIn, protectedQty, background, unit, onChange, compact = false, openRef, quote }: {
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
    // 背景執行只收檔數：回吐用 % 的設定在背景不送（送單時 panel-bracket 也會擋）
    const block = blockIn ?? (background && protectTrailPartUsesPct(p, 'distance') ? BACKGROUND_PULLBACK_PCT : null);
    const [open, setOpen] = useState(false);
    // 從外層開關按「開」、但設定不能用時打開設定框：框裡的開關先開著（使用者要的是開）
    const [turnOn, setTurnOn] = useState(false);
    const tone = !p.on ? 'off' : block ? 'bad' : 'on';
    const Icon = !p.on ? ShieldOff : block ? ShieldAlert : ShieldCheck;
    if (openRef) openRef.current = () => setOpen(true);
    const close = () => { setOpen(false); setTurnOn(false); };
    const menu = open && <ProtectMenu protect={turnOn ? { ...p, on: true } : p} background={background} quote={quote} onClose={close} onSave={next => { onChange(next); close(); }} />;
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
                    title={p.on ? '關閉自動停損停利：之後的進場不附加，已掛的不受影響；並解除點價即下單' : '開啟自動停損停利；並解除點價即下單'}
                    className={styles.protectSwitch[p.on ? 'on' : 'off']}
                    onClick={() => { if (!p.on && (flashProtectProblem(p) || (background && protectTrailPartUsesPct(p, 'distance')))) { setTurnOn(true); setOpen(true); } else onChange({ ...p, on: !p.on }); }}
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


/**
 * 每一列最後的換算（照現價）：用 % 的寫大約幾檔、用檔數的寫大約幾 %，只寫一個數。
 * dir＝買進時這一格往哪走（停損、回吐往下 -1；停利、啟動往上 1），算不出來才換另一邊；
 * 賣出方向相反，跨價格級距時會不一樣，所以寫「≈」。沒有報價、還沒填好、超過上限就不顯示（亂打的大數字不會拖慢面板）
 */
export function unitHint(quote: ProtectQuote | undefined, unit: ProtectUnit, value: string, dir: 1 | -1): string {
    const v = Number(value);
    const c = quote?.contract;
    const price = quote?.price;
    if (!c || !(typeof price === 'number' && price > 0) || !(v > 0) || (unit === 'pct' ? v >= 100 : v > PROTECT_MAX_TICKS)) return '';
    const conv = (d: 1 | -1) => {
        if (unit === 'pct') return pctToTicks(c, price, v, d);
        const to = stepPrice(c, price, d * v);
        if (!(to > 0)) return null;
        const pct = (Math.abs(to - price) / price) * 100;
        return Number(pct.toFixed(pct < 0.01 ? 3 : 2)); // 不到 0.01% 多留一位，不要寫成 0%
    };
    const n = conv(dir) ?? conv(dir === 1 ? -1 : 1);
    if (n === null) return '';
    return unit === 'pct' ? `≈${n.toLocaleString('en-US')} 檔` : `≈${n}%`;
}

function ProtectMenu({ protect, background, quote, onClose, onSave }: { protect: FlashProtect; background: boolean; quote?: ProtectQuote; onClose: () => void; onSave: (p: FlashProtect) => void }) {
    // Esc 關掉設定框（共用的 modal Esc：先攔下，閃電面板不會當成「Esc 解除點價」）
    useEscClose(onClose);
    // 打開時焦點移進來；Tab 只在框裡轉（不會跳到後面的開關、下單鍵）；關掉時焦點回到原本的地方
    const dialogRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const node = dialogRef.current;
        if (!node?.addEventListener || typeof document === 'undefined') return;
        const previous = document.activeElement as HTMLElement | null;
        node.focus?.();
        const keydown = (e: KeyboardEvent) => {
            if (e.key !== 'Tab') return;
            const nodes = Array.from(node.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), summary')).filter(el => el.getClientRects().length);
            const first = nodes[0];
            const last = nodes.at(-1);
            if (!first || !last) { e.preventDefault(); node.focus(); return; }
            if (e.shiftKey && (document.activeElement === first || document.activeElement === node)) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && (document.activeElement === last || document.activeElement === node)) { e.preventDefault(); first.focus(); }
        };
        node.addEventListener('keydown', keydown);
        return () => { node.removeEventListener('keydown', keydown); if (previous?.isConnected) previous.focus(); };
    }, []);
    // 換算提示、亮燈照打開時的報價算，不跟每一筆行情重算（提示本來就寫「≈」）；面板換了商品就換成新商品的報價
    const [q, setQ] = useState(quote);
    if (quote?.contract?.code !== q?.contract?.code) setQ(quote);
    // 停損、停利、移動停損各選各的單位（檔或 %）；停利、移動停損用勾選決定要不要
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
        // 調整方式：存的 stepTicks 大於 1 是「每 N 檔移動」，1（或還沒設）是每跳動點
        stepMode: (protect.trail && protect.trail.stepTicks > 1 ? 'n' : 'tick') as StepMode,
        step: numText(protect.trail && protect.trail.stepTicks > 1 ? protect.trail.stepTicks : null),
        activateUnit: (protect.activateUnit === 'pct' ? 'pct' : 'tick') as ProtectUnit,
        distanceUnit: (protect.distanceUnit === 'pct' ? 'pct' : 'tick') as ProtectUnit,
        activatePct: numText(protect.activatePct ?? 0),
        distancePct: numText(protect.distancePct),
    });
    // 設定、檢查、換算只在打字（d）或換商品（q）時重算：面板每一筆行情都會重畫，這裡不跟著算
    const { result, warnings, lines, hints } = useMemo(() => {
        const takeBlank = d.takeOn && (d.takeUnit === 'pct' ? d.takePct : d.take).trim() === '';
        const result = !d.takeOn && !d.trail ? '停利和移動停損至少要勾一個（不然只有停損、沒有出場獲利的方式）'
            : takeBlank ? '停利要填數字，不設停利就取消勾選'
            // 背景引擎只收檔數，送出後不會跟著新高重算 %：背景執行時回吐只能用檔數
            : background && d.trail && d.distanceUnit === 'pct' ? BACKGROUND_PULLBACK_PCT
            : d.trail && d.stepMode === 'n' && d.step.trim() === '' ? '移動停損：每 N 檔移動要填檔數，或改選每跳動點'
            : draftProtect({ ...d, take: d.takeOn ? d.take : '', takePct: d.takeOn ? d.takePct : '' });
        // 照現價檢查：到 0 以下（紅）、超出今天的漲跌停（黃），那一格亮起來；下面一格一行，滑到那一格看各方向的價位
        const warnings = typeof result === 'string' ? [] : protectWarnings(result, q);
        // 每一列最後的換算（% 寫幾檔、檔寫幾 %），照買進時那一格的方向算
        const hint = (unit: ProtectUnit, pctValue: string, tickValue: string, dir: 1 | -1) => unitHint(q, unit, unit === 'pct' ? pctValue : tickValue, dir);
        return { result, warnings, lines: summarizeWarnings(warnings), hints: {
            stop: hint(d.stopUnit, d.stopPct, d.stop, -1),
            take: d.takeOn ? hint(d.takeUnit, d.takePct, d.take, 1) : '',
            activate: d.trail ? hint(d.activateUnit, d.activatePct, d.activate, 1) : '',
            distance: d.trail ? hint(d.distanceUnit, d.distancePct, d.distance, -1) : '',
        } };
    }, [d, q, background]);
    const problem = typeof result === 'string' ? result : null;
    const flag = (row: ProtectRow) => {
        const mine = warnings.filter(w => w.row === row);
        if (!mine.length) return { className: styles.protectInput };
        const level = mine.some(w => w.level === 'bad') ? 'bad' : 'warn';
        return { className: `${styles.protectInput} ${styles.protectInputFlag[level]}`, title: mine.map(w => w.text).join('；') };
    };
    const field = (key: 'stop' | 'take' | 'activate' | 'distance' | 'step', label: string, disabled = false) => (
        <input
            {...(key === 'step' ? { className: styles.protectInput } : flag(key))}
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
            {...flag(key.replace('Pct', '') as ProtectRow)}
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
    const seg = <T extends string>(label: string, value: T, options: readonly (readonly [T, string, string, boolean?])[], onPick: (v: T) => void, disabled = false) => (
        <span role='radiogroup' aria-label={label} aria-disabled={disabled || undefined} className={styles.protectUnitGroup}>
            {options.map(([v, text, title, off]) => (
                <button key={v} type='button' role='radio' aria-checked={value === v} title={title} disabled={disabled || (off && value !== v)}
                    className={styles.protectUnit[value === v ? 'on' : 'off']} onClick={() => onPick(v)}>
                    {text}
                </button>
            ))}
        </span>
    );
    type UnitKey = 'stopUnit' | 'takeUnit' | 'activateUnit' | 'distanceUnit';
    const unitSeg = (key: UnitKey, label: string, disabled = false) => seg(`${label}單位`, d[key], [
        ['tick', '檔', '用檔數：幾個跳動點'],
        key === 'distanceUnit'
            ? ['pct', '%', background ? '背景執行時回吐只能用檔數（背景不會在創新高後重算 %）'
                : '用百分比：買進是最高價、賣出是最低價的幾 %，每次創新高（新低）重算', background]
            : ['pct', '%', '用百分比：下單時照當時價格換成檔數，成交後從成交價算'],
    ] as const, v => setD({ ...d, [key]: v }), disabled);
    const pctOf = (key: UnitKey) => d[key] === 'pct';
    return (
        <>
            <div className={styles.menuBackdrop} onClick={onClose} />
            <div className={styles.protectMenu} role='dialog' aria-label='自動停損停利設定' ref={dialogRef} tabIndex={-1}>
                <div className={styles.protectHead}>
                    <span>自動停損停利 <span className={styles.protectHint}>觸發後以市價出場</span></span>
                    <button
                        type='button'
                        role='switch'
                        aria-checked={d.on}
                        aria-label='自動停損停利（按套用才生效）'
                        className={styles.protectSwitch[d.on ? 'on' : 'off']}
                        onClick={() => setD({ ...d, on: !d.on })}
                    />
                </div>
                <div className={styles.protectGrid}>
                    <span className={styles.protectNoCheck}>停損</span>
                    {pctOf('stopUnit') ? pctField('stopPct', '停損百分比') : field('stop', '停損檔數')}
                    {unitSeg('stopUnit', '停損')}
                    <span className={styles.protectRowHint}>{hints.stop}</span>

                    <label className={styles.protectCheck}>
                        <input type='checkbox' aria-label='停利' checked={d.takeOn}
                            onChange={e => setD({ ...d, takeOn: e.target.checked, ...(e.target.checked && !d.take.trim() ? { take: numText(DEFAULT_PROTECT.takeTicks) } : {}) })} />
                        停利
                    </label>
                    {pctOf('takeUnit') ? pctField('takePct', '停利百分比', !d.takeOn) : field('take', '停利檔數', !d.takeOn)}
                    {unitSeg('takeUnit', '停利', !d.takeOn)}
                    <span className={styles.protectRowHint}>{hints.take}</span>

                    <label className={`${styles.protectCheck} ${styles.protectFullRow}`}>
                        <input type='checkbox' aria-label='移動停損' checked={d.trail}
                            onChange={e => setD({ ...d, trail: e.target.checked, ...(e.target.checked && !d.distance.trim()
                                ? { activate: numText(DEFAULT_TRAIL.activateTicks), distance: numText(DEFAULT_TRAIL.distanceTicks) } : {}) })} />
                        移動停損
                    </label>
                    <span className={styles.protectLead}>啟動<span className={styles.protectLeadExtra}>時機</span>：獲利<span className={styles.protectLeadExtra}>達</span></span>
                    {pctOf('activateUnit') ? pctField('activatePct', '啟動百分比', !d.trail) : field('activate', '啟動檔數', !d.trail)}
                    {unitSeg('activateUnit', '啟動', !d.trail)}
                    <span className={styles.protectRowHint}>{hints.activate}</span>

                    <span className={styles.protectLead}><span className={styles.protectLeadExtra}>從最大</span>獲利回吐</span>
                    {pctOf('distanceUnit') ? pctField('distancePct', '回吐百分比', !d.trail) : field('distance', '回吐檔數', !d.trail)}
                    {unitSeg('distanceUnit', '回吐', !d.trail)}
                    <span className={styles.protectRowHint}>{hints.distance}</span>

                    <span className={styles.protectLead}>調整</span>
                    <span className={styles.protectSpan2}>
                        {seg('移動停損調整方式', d.stepMode, [
                            ['tick', '每跳動點', '最高（賣出：最低）價每多一個跳動點，停損就跟著調整'],
                            ['n', '每 N 檔', '最高（賣出：最低）價每多 N 檔才調整一次'],
                        ] as const, v => setD({ ...d, stepMode: v }), !d.trail)}
                    </span>
                    <span />
                    {d.stepMode === 'n' && (
                        <>
                            <span className={styles.protectLead}>每</span>
                            {field('step', '每 N 檔移動的檔數', !d.trail)}
                            <span className={styles.protectLead}>檔移動</span>
                            <span />
                        </>
                    )}
                </div>
                {problem && <div className={styles.protectError} role='alert'>{problem}</div>}
                {lines.length > 0 && (
                    <div role='status' data-testid='flash-protect-warnings'>
                        {lines.slice(0, 2).map(w => <div key={w.text} className={styles.protectNotice[w.level]}><TriangleAlert aria-hidden className={`${icon.inline} ${styles.protectNoticeIcon[w.level]}`} /> {w.text}</div>)}
                        {lines.length > 2 && <div className={styles.protectNotice.warn}>還有 {lines.length - 2} 項，看亮起來的欄位</div>}
                    </div>
                )}
                <details className={styles.menuNote}>
                    <summary>說明</summary>
                    {/* 標籤｜一句：左邊對齊好掃，每句短到窄面板也一行 */}
                    <div className={styles.protectNoteGrid}>
                        {([
                            ['出場', '先到價的市價出場，另一個取消'],
                            ['保護', '只保護那一筆，照成交價算'],
                            ['移動停損', '獲利達啟動後，停損跟著獲利移'],
                            ['超出漲跌停', '今天不觸發，之後仍有效'],
                            // 回吐 % 怎麼重算寫在 % 按鈕的滑鼠提示裡
                            (pctOf('stopUnit') || pctOf('takeUnit') || (d.trail && (pctOf('activateUnit') || pctOf('distanceUnit'))))
                                && ['%', '下單時照當時價換成檔數'],
                            ['減倉／反手', '減倉不附加；反手不送'],
                            ['平倉／全刪', '先取消停損停利'],
                            ['執行', background ? '背景執行' : '本視窗'],
                        ] as (readonly [string, string] | false)[]).filter((r): r is readonly [string, string] => !!r).map(([k, v]) => (
                            <Fragment key={k}><span className={styles.protectNoteLabel}>{k}</span><span>{v}</span></Fragment>
                        ))}
                    </div>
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
