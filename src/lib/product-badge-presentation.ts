import type { ProductSuggestion } from './product-search';
import type { SecurityType } from './types/contract';

// Presentation only: these labels never establish a tradable identity.
// 分類色用固定的圖表系列色（chart1–6），不跟強調色：強調色預設是中性色，也可能被自訂成紅或綠
export const PRODUCT_BADGES = {
    STK: { label: '股票', tint: 'chart1' },
    ETF: { label: 'ETF', tint: 'chart2' },
    FUT: { label: '期貨', tint: 'chart3' },
    OPT: { label: '選擇權', tint: 'chart4' },
    WRT: { label: '權證', tint: 'chart5' },
    IND: { label: '指數', tint: 'mutedForeground' },
} as const;

export const PRODUCT_BADGE_ALPHA = { fill: 12, edge: 45 } as const;
export const PRODUCT_SEARCH_ACTIVE = { background: 'accentDim', color: 'foreground', indicator: 'accent' } as const;

export function productBadgeType(securityType: Exclude<SecurityType, null>, kind?: 'ETF'): keyof typeof PRODUCT_BADGES {
    return securityType === 'STK' && kind === 'ETF' ? 'ETF' : securityType;
}

export function productDetailText(detail: string, securityType: Exclude<SecurityType, null>, kind?: 'ETF'): string {
    const label = PRODUCT_BADGES[productBadgeType(securityType, kind)].label;
    if (detail === label) return '';
    const prefix = `${label} · `;
    return detail.startsWith(prefix) ? detail.slice(prefix.length) : detail;
}

/** 近月／次月（R1／R2 期貨）的實際月份，例 2027/01：窄版搜尋結果右側（含月份）被隱藏，
 *  改接在名稱後面（#544）。名稱已含月份、不是近月次月、沒有月份時回空字串 */
export function narrowMonthLabel(item: Pick<ProductSuggestion, 'code' | 'name' | 'contract'>): string {
    const month = item.contract?.delivery_month;
    if (item.contract?.security_type !== 'FUT' || !/R[12]$/.test(item.code) || !month || !/^\d{6}$/.test(month)) return '';
    const label = `${month.slice(0, 4)}/${month.slice(4)}`;
    return item.name.includes(month) || item.name.includes(label) ? '' : label;
}
