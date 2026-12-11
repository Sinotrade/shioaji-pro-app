// src/components/chart-fill-settings.tsx — 成交標記的設定面板（圖例列「成交」或「指標」裡的「成交標記」打開）：形狀、標籤、顏色、帳戶範圍
//
// 形狀、標籤、顏色與帳戶範圍是全域偏好，所有 K 線圖（含彈出視窗）一起換，點了就生效；這張圖要不要畫
// （顯示／隱藏／移除）在圖例列。外觀沿用圖表下單設定的列（chart-order-popover）與畫圖工具的色盤。

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronUp, Circle, Diamond, Triangle } from 'lucide-react';
import { DRAWING_PALETTE } from '../lib/chart-drawings';
import type { FillMarkShape, FillMarkStyle } from '../lib/chart-fill-marks';
import {
    CHART_FILL_SHAPES, setChartFillBuy, setChartFillColor, setChartFillScope, setChartFillSell, setChartFillShape, setChartFillStyle,
    type ChartFillColor, type ChartFillScope,
} from '../lib/chart-fill-prefs';
import * as drawStyles from './chart-drawing-tools.css';
import * as styles from './chart-fill-details.css';
import { button, fieldLabel, icon } from './controls.css';
import { Segmented, Switch } from '../ui';

/** 形狀的名稱（圖例列與設定面板共用） */
export const FILL_SHAPE_NAME: Record<FillMarkShape, string> = { triangle: '三角形', arrow: '箭頭', circle: '圓點', diamond: '菱形' };

/** 形狀的示意圖示（lucide，UI-KIT-1 不用符號字元）：買朝上、賣朝下；圓點、菱形沒有方向，賣畫空心（圖上也是） */
export function FillShapeIcon({ shape, side, color }: { shape: FillMarkShape; side: 'buy' | 'sell'; color: string }) {
    const style: CSSProperties = { color };
    const props = { 'aria-hidden': true, className: icon.inline, style, 'data-fill-shape': `${shape}-${side}` } as const;
    if (shape === 'arrow') return side === 'buy' ? <ArrowUp {...props} /> : <ArrowDown {...props} />;
    if (shape === 'triangle') return <Triangle {...props} fill='currentColor' style={side === 'sell' ? { ...style, transform: 'rotate(180deg)' } : style} />;
    const Shape = shape === 'circle' ? Circle : Diamond;
    return <Shape {...props} fill={side === 'buy' ? 'currentColor' : 'none'} />;
}
// [值, 名稱, 示意標籤, 說明]
const STYLES: readonly (readonly [FillMarkStyle, string, string, string])[] = [
    ['dot', '不標', '', '只畫標記，不標文字'],
    ['side', '買賣', '買', '標記旁標「買」「賣」與合計，例如「買 22口」'],
    ['price', '價格', '962', '標記旁標成交價；同一根有多個價位時標均價，例如「均 46,464.4 22口」'],
];
const SIDES = [['buy', '買'], ['sell', '賣']] as const;

export function ChartFillSettings({ shape, style, color, scope, colors, custom, account, returnTo }: {
    shape: FillMarkShape;
    style: FillMarkStyle;
    color: ChartFillColor;
    scope: ChartFillScope;
    /** 圖上現在用的買／賣色（自選色、依主題的預設色，或 K 棒的漲跌色） */
    colors: { buy: string; sell: string };
    /** 自選的買／賣色（空字串＝預設色） */
    custom: { buy: string; sell: string };
    /** 這張圖的帳戶名稱（已套隱私遮罩） */
    account: string;
    /** 打開時焦點不在任何元素上（例如剛關掉「指標」對話框），關閉時就把焦點還給這裡的第一顆鈕（圖例列「成交」） */
    returnTo?: HTMLElement | null;
}) {
    // 正在換哪一邊的顏色（色盤展開在顏色列下面）
    const [picking, setPicking] = useState<'buy' | 'sell' | null>(null);
    // 打開時焦點移到選中的形狀，只用鍵盤也進得來（彈出層第一次渲染還是隱藏的，等一幀）。
    // 關閉時焦點若跟著面板消失（例如按 Esc）就還給原本的地方；點了圖表等別處就留在那裡
    const rootRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (typeof requestAnimationFrame !== 'function') return; // 測試環境（沒有 DOM）
        const doc = rootRef.current?.ownerDocument;
        const active = doc?.activeElement as HTMLElement | null | undefined;
        const back = active && active !== doc?.body ? active : returnTo?.querySelector?.<HTMLElement>('button');
        const raf = requestAnimationFrame(() => rootRef.current?.querySelector?.<HTMLElement>('[aria-pressed="true"]')?.focus?.({ preventScroll: true }));
        return () => {
            cancelAnimationFrame(raf);
            if (!doc?.activeElement || doc.activeElement === doc.body) back?.focus?.({ preventScroll: true });
        };
    }, []);
    // 換色就是要用自己的買賣色：原本是同 K 棒也一併切回來
    const pick = (c: string) => {
        (picking === 'buy' ? setChartFillBuy : setChartFillSell)(c);
        if (color !== 'distinct') setChartFillColor('distinct');
    };
    const tip = STYLES.find(([v]) => v === style)?.[3] ?? '';
    return (
        <div ref={rootRef} className={styles.settings}>
            <div className={styles.settingsHead}>
                <span className={styles.settingsTitle}>成交標記</span>
                <span className={styles.settingsNote}>所有 K 線圖共用</span>
            </div>
            {/* 預覽：圖上現在的形狀、標籤與買賣色（分段切換只放文字，示意圖示集中在這裡） */}
            <div className={styles.settingsRow}>
                <span className={fieldLabel}>預覽</span>
                <span className={styles.preview} data-fill-preview=''>
                    {SIDES.map(([side, text]) => (
                        <span key={side} className={styles.previewItem}>
                            <FillShapeIcon shape={shape} side={side} color={colors[side]} />
                            {style === 'side' ? `${text} 2口` : style === 'price' ? (side === 'buy' ? '962' : '965') : text}
                        </span>
                    ))}
                </span>
            </div>
            <div className={styles.settingsRow}>
                <span className={fieldLabel} aria-hidden>形狀</span>
                <Segmented label='形狀' value={shape} onChange={setChartFillShape}
                    options={CHART_FILL_SHAPES.map((v) => ({ value: v, label: FILL_SHAPE_NAME[v] }))} />
            </div>
            <div className={styles.settingsRow}>
                <span className={fieldLabel} aria-hidden>標籤</span>
                <Segmented label='標籤' value={style} onChange={setChartFillStyle}
                    options={STYLES.map(([v, text]) => ({ value: v, label: text }))} />
                <span className={styles.settingsHint}>{tip}</span>
            </div>
            <div className={styles.settingsRow}>
                <span className={fieldLabel}>顏色</span>
                {/* 買、賣各一顆色鈕（點了展開色盤）；跟 K 棒同色是立即生效的開關（ui-design-system.md〈元件選用〉） */}
                <div className={styles.picker} role='group' aria-label='顏色'>
                    {SIDES.map(([side, text]) => (
                        <button key={side} type='button' className={button({ tone: 'outline', size: 'md' })}
                            aria-label={`${text}的顏色`} aria-expanded={picking === side}
                            onClick={() => setPicking(picking === side ? null : side)}>
                            {text}<span aria-hidden className={styles.chip} style={{ background: colors[side] }} />
                            {picking === side
                                ? <ChevronUp aria-hidden className={`${icon.md} ${styles.caret}`} />
                                : <ChevronDown aria-hidden className={`${icon.md} ${styles.caret}`} />}
                        </button>
                    ))}
                </div>
                {picking && (
                    <div className={styles.picker} role='group' aria-label={`${picking === 'buy' ? '買' : '賣'}的顏色`}>
                        <span className={fieldLabel}>{picking === 'buy' ? '買' : '賣'}</span>
                        <span className={drawStyles.palette}>
                            {DRAWING_PALETTE.map((c) => (
                                <button key={c} type='button' aria-label={`顏色 ${c}`} style={{ background: c }}
                                    aria-pressed={color === 'distinct' && custom[picking] === c}
                                    className={drawStyles.swatch[color === 'distinct' && custom[picking] === c ? 'active' : 'normal']}
                                    onClick={() => pick(c)} />
                            ))}
                        </span>
                        <button type='button' className={button({ tone: 'outline', size: 'md' })}
                            aria-pressed={color === 'distinct' && !custom[picking]}
                            onClick={() => pick('')}>
                            {color === 'distinct' && !custom[picking] && <Check aria-hidden className={icon.md} />}
                            預設色
                        </button>
                    </div>
                )}
                <label className={styles.switchLine}>
                    <Switch label='跟 K 棒同色' checked={color === 'candle'}
                        onChange={(on) => { setPicking(null); setChartFillColor(on ? 'candle' : 'distinct'); }} />
                    <span>跟 K 棒同色</span>
                    <span className={styles.settingsHint}>買用漲色、賣用跌色</span>
                </label>
            </div>
            <div className={`${styles.settingsRow} ${styles.scopeRow}`}>
                <span className={fieldLabel}>帳戶</span>
                <label className={styles.switchLine}>
                    <Switch label='全部帳戶' checked={scope === 'all'} onChange={(on) => setChartFillScope(on ? 'all' : 'active')} />
                    <span>全部帳戶</span>
                    <span className={styles.settingsHint}>{scope === 'all' ? '合併同一市場所有帳戶；明細逐筆列出帳戶' : `目前：${account}`}</span>
                </label>
            </div>
        </div>
    );
}
