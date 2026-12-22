import { style, styleVariants } from '@vanilla-extract/css';
import { ROOT_PX, vars } from '../theme.css';
import { LOGO_PX } from '../lib/watchlist-layout';

const { color, fontSize } = vars;
const base = style({
    position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none',
    borderRadius: '50%', overflow: 'hidden', background: color.muted, color: color.foreground,
    // 細框：白底標誌在淺色主題、黑底標誌在深色主題也看得出圓的邊
    '::after': { content: '""', position: 'absolute', inset: 0, borderRadius: 'inherit', border: '1px solid currentColor', opacity: 0.16 },
});
const text = { small: fontSize[2], standard: fontSize[3], large: fontSize[5], big: fontSize[5] };
export type LogoSize = keyof typeof LOGO_PX;
export const logo = styleVariants(LOGO_PX, (px, size) => [base, {
    width: `${px / ROOT_PX}rem`, height: `${px / ROOT_PX}rem`, fontSize: text[size],
}]);
export const image = style({
    position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: 0,
    selectors: { '&[data-ready]': { opacity: 1 } },
});
