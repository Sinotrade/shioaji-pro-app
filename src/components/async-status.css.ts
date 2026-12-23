import { globalStyle, style } from '@vanilla-extract/css';

export const status = style({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '6px',
    verticalAlign: 'middle',
    minWidth: 0,
});

// 說明文字長、面板窄時，按鈕的字不拆成兩行
globalStyle(`${status} > button`, { flexShrink: 0, whiteSpace: 'nowrap' });
