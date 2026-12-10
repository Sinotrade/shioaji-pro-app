import { style, styleVariants } from '@vanilla-extract/css';
import { PRODUCT_BADGES, PRODUCT_BADGE_ALPHA } from '../lib/product-badge-presentation';
import { vars } from '../theme.css';

const badge = style({
    position: 'relative',
    isolation: 'isolate',
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    padding: '1px 5px',
    border: '1px solid transparent',
    background: 'transparent',
    color: vars.color.foreground,
    borderRadius: '3px',
    fontSize: '0.65rem',
    fontWeight: 600,
    lineHeight: 1.4,
    whiteSpace: 'nowrap',
});

// 色調是圖表系列色（chart1–5）與 mutedForeground；圖表色沒有 'r, g, b' 版本（tint() 不收），
// 所以淡底與外框各畫在一層蓋滿外框的底層上，用 opacity 做透明度（舊版 WKWebView 沒有 color-mix()）。
// 外框層疊在淡底層上：合成結果同「淡底疊在列底色上、外框再疊在淡底上」（product-badge.test.tsx 驗的順序）
const layer = {
    content: '""',
    position: 'absolute',
    inset: '-1px',
    zIndex: -1,
    borderRadius: 'inherit',
    pointerEvents: 'none',
} as const;

export const tone = styleVariants(PRODUCT_BADGES, presentation => {
    const color = vars.color[presentation.tint];
    return [badge, {
        '::before': { ...layer, background: color, opacity: PRODUCT_BADGE_ALPHA.fill / 100 },
        '::after': { ...layer, border: `1px solid ${color}`, opacity: PRODUCT_BADGE_ALPHA.edge / 100 },
    }];
});
