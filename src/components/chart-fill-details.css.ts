import { globalStyle, style } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const tooltip = style({
    // right／maxWidth 讓開右邊的價格軸：價格軸寬度由圖表元件以 px 算，不跟字級設定縮放，所以這兩個值維持 px
    position: 'absolute', top: vars.space[4], right: 72, zIndex: 7, pointerEvents: 'none',
    width: 'max-content', maxWidth: 'calc(100% - 80px)', overflow: 'hidden', padding: `${vars.space[4]} ${vars.space[5]}`,
    background: vars.color.panelRaised, border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm, color: vars.color.foreground,
    fontSize: vars.fontSize[1], boxShadow: vars.shadow.popover,
});
// 窄面板：靠右貼邊、時間只留時分秒，內容才放得進框（框外的字會被圖表區裁掉）
export const tooltipCompact = style({ right: vars.space[4], maxWidth: `calc(100% - 2 * ${vars.space[4]})`, padding: `${vars.space[3]} ${vars.space[4]}` });
// 清單最高 7 列（rowHeight.base），但不超過這張圖（K 線元件）高度的 38%：面板矮時清單縮小並在內部捲動，
// 不會把圖表壓扁，也不會被面板邊界裁掉。
export const details = style({
    maxHeight: `min(calc(${vars.rowHeight.base} * 7), 38%)`, minHeight: `calc(${vars.controlHeight.sm} + 2 * ${vars.space[4]})`, flex: '0 1 auto', overflow: 'auto',
    borderTop: `1px solid ${vars.color.border}`, padding: `${vars.space[3]} ${vars.space[5]}`,
    color: vars.color.foreground, background: vars.color.panel,
    fontSize: vars.fontSize[2],
    // 可用鍵盤聚焦後捲動；外框往內畫，避免被外層 overflow 裁掉
    ':focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: -2 },
});
export const header = style({
    display: 'flex', alignItems: 'center', gap: vars.space[4], flexWrap: 'wrap', marginBottom: vars.space[2],
});
// 清單的標題列與「這根 K 棒」摘要行：同一個 sticky 區塊，捲動時一起黏在清單頂端，各佔自己的高度，列不會壓到它們。
// sticky 停在容器的內容框，top 抵掉清單的上內距 space[3]；負上邊距＋同量上內距讓區塊從容器內緣畫起，
// 黏住後上方不會露出捲上去的列（Chromium、WebKit 實測）
export const stickyTop = style({
    position: 'sticky', top: `calc(-1 * ${vars.space[3]})`, zIndex: 1, background: vars.color.panel,
    // flow-root：子元素的下邊距留在區塊裡（底色蓋住），不穿出去讓列從縫隙露出
    display: 'flow-root', marginTop: `calc(-1 * ${vars.space[3]})`, paddingTop: vars.space[3],
});
export const focusLine = style({
    display: 'flex', alignItems: 'center', gap: vars.space[4], flexWrap: 'wrap', marginBottom: vars.space[2],
});
// 標亮的列：全站的選取底色
export const focusRow = style({ background: vars.color.accentDim });
// 摘要行最右邊的「×」（iconButton）：靠右，負邊距讓摘要行高不變
export const focusClear = style({ marginLeft: 'auto', marginTop: `calc(-1 * ${vars.space[2]})`, marginBottom: `calc(-1 * ${vars.space[2]})` });
export const muted = style({ color: vars.color.mutedForeground, fontWeight: 400 });
export const table = style({ width: '100%', borderCollapse: 'collapse', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' });
export const cell = style({ padding: `${vars.space[2]} ${vars.space[4]} ${vars.space[2]} 0`, textAlign: 'left', fontWeight: 400 });
export const number = style([cell, { textAlign: 'right' }]);
export const tooltipMeta = style([cell, muted, { whiteSpace: 'normal' }]);
// 窄提示框的時間格：可以在日期和時間之間換行（表格是 nowrap，日 K 的「月-日 時:分:秒」會把數量欄擠出框外）
export const tooltipTime = style([cell, { whiteSpace: 'normal' }]);
export const empty = style({ padding: `${vars.space[2]} 0`, color: vars.color.mutedForeground });
// 工具列上的「成交待對帳／暫停」提示（成交來源未確認時標記整批隱藏，需要讓人看得出原因）
export const pendingNote = style({
    display: 'inline-flex', alignItems: 'center', padding: `0 ${vars.space[3]}`, whiteSpace: 'nowrap',
    fontSize: vars.fontSize[1], color: vars.color.warning,
});

// ── 圖例列與設定面板（圖例列「成交」或「指標」裡的「成交標記」打開） ──
// 圖例列的控制鈕一直顯示（指標列是滑鼠移上去才出現）：第一次用的人要看得到設定在哪
export const legendCtrls = style({ display: 'inline-flex', alignItems: 'center', gap: vars.space[1] });
// 圖例列裡的圖示按鈕（iconButton）：高度設成圖示加上下 space[1]，負邊距讓圖例列高不變（〈列高〉：放進列裡的控制項不撐高列）
// 寫成「legendCtrls 底下」提高權重，才蓋得過 iconButton 的 size 尺寸
const LEGEND_CTRL = `calc(${vars.iconSize.sm} + 2 * ${vars.space[1]})`;
export const legendCtrl = style({
    selectors: { [`${legendCtrls} > &`]: { width: LEGEND_CTRL, height: LEGEND_CTRL, margin: `calc(-1 * ${vars.space[1]}) 0` } },
});
export const legendName = style({ color: vars.color.foreground });
// 圖例列「成交」名稱鈕的鍵盤焦點：照 controls.css.ts 的 ring（3px ring 色光暈＋透明 outline），不用瀏覽器預設的藍色外框
export const legendFocus = style({
    borderRadius: vars.radius.sm,
    ':focus-visible': { outline: '2px solid transparent', outlineOffset: '2px', boxShadow: `0 0 0 3px ${vars.color.ring}` },
});
// 彈出層（畫圖工具的 Popover）內容不換行、寬度跟內容；這裡固定寬、窄視窗縮到放得下
export const settings = style({
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: vars.space[4], padding: vars.space[3],
    width: `min(21rem, calc(100vw - ${vars.space[8]}))`, whiteSpace: 'normal',
    fontFamily: vars.font.body, fontSize: vars.fontSize[3], lineHeight: 1.2, color: vars.color.foreground,
});
export const settingsHead = style({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: vars.space[4] });
export const settingsTitle = style({ fontSize: vars.fontSize[3], fontWeight: 600, whiteSpace: 'nowrap' });
export const settingsNote = style({ fontSize: vars.fontSize[2], color: vars.color.mutedForeground, whiteSpace: 'nowrap' });
// 一列：左邊欄位名稱（fieldLabel），右邊控制項；控制項第二行以後（說明、色盤、開關）都在第二欄
export const settingsRow = style({
    display: 'grid', gridTemplateColumns: '3.2rem minmax(0, 1fr)', alignItems: 'center', columnGap: vars.space[4], rowGap: vars.space[3],
});
export const settingsHint = style({ gridColumn: '2', fontSize: vars.fontSize[2], color: vars.color.mutedForeground, lineHeight: 1.5 });
export const preview = style({ display: 'inline-flex', alignItems: 'center', gap: vars.space[6], fontFamily: vars.font.mono, fontVariantNumeric: 'tabular-nums' });
export const previewItem = style({ display: 'inline-flex', alignItems: 'center', gap: vars.space[2] });
// 「買 ■」「賣 ■」的色塊
export const chip = style({
    display: 'inline-block', width: vars.iconSize.sm, height: vars.iconSize.sm, marginLeft: vars.space[1], borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.border}`,
});
export const caret = style({ color: vars.color.mutedForeground });
export const picker = style({ gridColumn: '2', display: 'flex', alignItems: 'center', gap: vars.space[3], flexWrap: 'wrap' });
// 開關＋名稱＋說明：整列是 <label>，點文字也會切換（觸控時可點範圍是整列，〈觸控〉）
export const switchLine = style({
    gridColumn: '2', display: 'flex', alignItems: 'center', columnGap: vars.space[3], flexWrap: 'wrap', cursor: 'pointer',
});
globalStyle(`${switchLine} > ${settingsHint}`, { flexBasis: '100%' });
// 帳戶那一列：名稱和開關對齊到開關那一行
export const scopeRow = style({ alignItems: 'start' });
globalStyle(`${scopeRow} > span:first-child`, { lineHeight: vars.controlHeight.sm });
// 從「指標」打開設定後雙擊間隔內的透明遮罩（點擊另在 window 攔下；層級只要蓋過面板內容）
export const clickShield = style({ position: 'fixed', inset: 0, zIndex: vars.z.confirm });

// 「指標」對話框裡的成交標記列：整列按鈕（打開設定）與「移除」並排；滑過整列一起換底色
export const dialogRow = style({
    display: 'flex', alignItems: 'center',
    ':hover': { background: vars.color.muted },
});
// 「移除」離右緣和清單列的左右內距一樣
export const dialogRemove = style({ flexShrink: 0, marginRight: vars.space[5] });
