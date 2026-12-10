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
