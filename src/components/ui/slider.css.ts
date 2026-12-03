// src/components/ui/slider.css.ts — 共用滑桿外觀（shadcn 風格、交易終端密度）。
// 細軌道＋強調色填滿段＋面板底色圓 thumb（強調色邊框），鍵盤焦點顯示 ring。
// 只用 theme vars，不寫死色碼（docs/DESIGN_SYSTEM.md）。

import { style } from '@vanilla-extract/css';
import { recipe, type RecipeVariants } from '@vanilla-extract/recipes';
import { vars } from '../../theme.css';

export const root = recipe({
    base: {
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        // 寬度、flex 一律由呼叫端 className 決定（這裡不設，避免和呼叫端的
        // 同權重 class 依 CSS 載入順序互蓋）；高度＝點擊區，軌道本身仍是細線
        touchAction: 'none',
        userSelect: 'none',
        cursor: 'pointer',
        selectors: {
            '&[data-disabled]': {
                cursor: 'not-allowed',
                opacity: 0.5,
            },
        },
    },
    variants: {
        size: {
            sm: { height: vars.controlHeight.sm },
            md: { height: vars.controlHeight.md },
        },
    },
    defaultVariants: { size: 'sm' },
});

export type SliderVariants = NonNullable<RecipeVariants<typeof root>>;

export const track = style({
    position: 'relative',
    flexGrow: 1,
    height: '4px',
    overflow: 'hidden',
    borderRadius: '9999px',
    background: vars.color.muted,
    // 深色底 muted 與面板很接近，加一圈 border 色讓軌道看得到
    boxShadow: `inset 0 0 0 1px ${vars.color.border}`,
});

export const range = style({
    position: 'absolute',
    height: '100%',
    background: vars.color.accent,
    selectors: {
        '&[data-disabled]': {
            background: vars.color.mutedForeground,
        },
    },
});

export const thumb = style({
    display: 'block',
    width: '12px',
    height: '12px',
    borderRadius: '9999px',
    background: vars.color.panel,
    border: `2px solid ${vars.color.accent}`,
    boxShadow: vars.shadow.sm,
    outline: 'none',
    transition: `box-shadow ${vars.motion.fast} ${vars.motion.easing}, transform ${vars.motion.fast} ${vars.motion.easing}`,
    ':hover': {
        boxShadow: `0 0 0 3px ${vars.color.ring}`,
    },
    ':focus-visible': {
        boxShadow: `0 0 0 3px ${vars.color.ring}`,
    },
    ':active': {
        transform: 'scale(1.1)',
    },
    selectors: {
        '&[data-disabled]': {
            borderColor: vars.color.mutedForeground,
            boxShadow: 'none',
            transform: 'none',
        },
    },
});
