// src/components/bottom-dock.css.ts

import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { select } from './controls.css';

export const dock = style({
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
});

// 分頁列＋篩選那一列（Tabs 的 headerClassName；橫排、換行由 Tabs 給）。控制項都是 sm 高（〈控制項高度〉）
export const tabBar = style({
    columnGap: vars.space[3],
    rowGap: vars.space[2],
    padding: `${vars.space[2]} ${vars.space[3]}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

// 分頁本身放不下時也換行
export const tabList = style({ flexWrap: 'wrap', rowGap: vars.space[2] });

// 選中的分頁：強調色外框＋淡底（和 Segmented 選中的外觀一樣，不滑動）。用 aria-selected 提高優先序，蓋過 tab({ on: true }) 的透明外框
export const tabOn = style({
    selectors: { '&[aria-selected="true"]': { borderColor: vars.color.accent, background: vars.color.accentDim } },
});

// 目前分頁的內容：摘要列、查詢錯誤與表格，撐滿剩下的高度
export const dockPanel = style({
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
});

export const tabSpacer = style({ flex: 1 });

export const accountSelect = style({
    alignSelf: 'center',
    fontFamily: vars.font.mono,
    fontSize: '0.66rem',
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '2px 4px',
    marginRight: '6px',
    outline: 'none',
    maxWidth: '11rem',
    ':focus': { borderColor: vars.color.accent },
});

// 帳戶範圍選單：共用的 select（工具列用 sm 高度，和市場篩選 chips 同高）
export const scopeSelect = style([select, {
    width: 'auto',
    maxWidth: '14rem',
    height: vars.controlHeight.sm,
    fontFamily: vars.font.mono,
    fontSize: vars.fontSize[2],
    marginRight: vars.space[3],
}]);

// 標題列的查詢狀態（即時估算／即時回報／帳務快照 · 查詢時間）
export const tabStatus = style({
    fontSize: vars.fontSize[1],
    whiteSpace: 'nowrap',
});

// 摘要列尾端的狀態說明（估算方式／美股查詢的問題），靠右、次要文字色
export const statusHint = style({
    marginLeft: 'auto',
    fontSize: vars.fontSize[1],
    color: vars.color.mutedForeground,
});

// 查詢錯誤列（分頁上方）
export const queryError = style({
    padding: `${vars.space[2]} ${vars.space[5]}`,
    fontSize: vars.fontSize[2],
});

export const clickableRow = style({
    cursor: 'pointer',
    ':hover': { background: vars.color.muted },
});

export const table = style({
    width: '100%',
    borderCollapse: 'collapse',
    fontFamily: vars.font.mono,
    fontSize: '0.72rem',
    fontVariantNumeric: 'tabular-nums',
});

export const th = style({
    position: 'sticky',
    top: 0,
    textAlign: 'right',
    padding: `4px ${vars.space.sm}`,
    fontFamily: vars.font.display,
    fontSize: '0.62rem',
    fontWeight: 500,
    letterSpacing: '0.04em',
    color: vars.color.mutedForeground,
    background: vars.color.panel,
    borderBottom: `1px solid ${vars.color.border}`,
    selectors: {
        '&:first-child': { textAlign: 'left' },
    },
});

export const td = style({
    textAlign: 'right',
    padding: `4px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    selectors: {
        '&:first-child': { textAlign: 'left' },
    },
});

// 持倉代碼欄：展開鈕固定在儲存格最左（每列、台股美股都對齊，同 30 日損益表的箭頭欄），
// 代碼照舊靠右；兩者至少隔 6px
export const codeWithToggle = style({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    width: '100%',
    whiteSpace: 'nowrap',
});

export const codeWithToggleCode = style({
    marginLeft: 'auto',
});

// quantity cells render mixed-unit stock amounts ("5張+10股") — CJK glyphs
// are line-break opportunities, so pin the whole quantity to one line
export const qtyCell = style({
    whiteSpace: 'nowrap',
});

const chipBase = style({
    display: 'inline-block',
    padding: '1px 8px',
    fontSize: '0.64rem',
    fontWeight: 500,
    borderRadius: '999px',
});

export const statusChip = styleVariants({
    ok: [
        chipBase,
        {
            // shadcn secondary：成功不是顏色（規格 1.6.1）
            color: vars.color.foreground,
            background: vars.color.muted,
        },
    ],
    pending: [
        chipBase,
        {
            color: vars.color.warningForeground,
            background: vars.color.warningBg,
        },
    ],
    bad: [
        chipBase,
        {
            color: vars.color.mutedForeground,
            background: vars.color.muted,
        },
    ],
});

export const cancelBtn = style({
    fontFamily: vars.font.display,
    fontSize: '0.64rem',
    fontWeight: 500,
    color: vars.color.danger,
    background: 'transparent',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '1px 8px',
    cursor: 'pointer',
    ':hover': {
        borderColor: vars.color.danger,
        background: vars.color.dangerDim,
    },
});

/** 不是刪單：中性色，和刪單隔開 */
export const releaseBtn = style([cancelBtn, {
    marginLeft: '20px',
    color: vars.color.foreground,
    ':hover': { borderColor: vars.color.borderBright, background: vars.color.muted },
}]);

export const qtyInline = style({
    width: '3.4rem',
    fontFamily: vars.font.mono,
    fontSize: '0.68rem',
    textAlign: 'right',
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.accent}`,
    borderRadius: vars.radius.sm,
    padding: '1px 4px',
    outline: 'none',
});

export const detailCell = style({
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
});

export const fillCell = style({
    display: 'inline-flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: '2.4rem',
});

export const fillTrack = style({
    display: 'block',
    height: '3px',
    borderRadius: '2px',
    background: vars.color.muted,
    overflow: 'hidden',
});

export const fillBar = style({
    display: 'block',
    height: '100%',
    background: vars.color.warning,
});

export const emptyState = style({
    padding: vars.space.lg,
    textAlign: 'center',
    color: vars.color.mutedForeground,
    fontFamily: vars.font.display,
    fontSize: '0.74rem',
});

export const accountGrid = style({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
    gap: vars.space.sm,
    padding: vars.space.md,
});

export const statCard = style({
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: `${vars.space.sm} ${vars.space.md}`,
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
});

export const statCardLabel = style({
    fontFamily: vars.font.display,
    fontSize: '0.62rem',
    fontWeight: 500,
    color: vars.color.mutedForeground,
});

export const statCardValue = style({
    fontFamily: vars.font.mono,
    fontSize: '1rem',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
});

export const pnlBar = style({
    height: '3px',
    marginTop: '3px',
    background: vars.color.muted,
    borderRadius: '2px',
    position: 'relative',
    overflow: 'hidden',
});

export const pnlFill = style({
    position: 'absolute',
    top: 0,
    bottom: 0,
    transition: 'width 0.3s',
});

// ---- 帳務/交割 tab：緊湊數字列＋分區小卡 ----

export const acctWrap = style({
    display: 'grid',
    gridTemplateColumns: '1fr',
    gap: vars.space.md,
    padding: vars.space.md,
    alignItems: 'start',
});

// 寬版兩欄：左=資金狀態＋交割行事曆＋交易額度、右=已實現損益＋預收
export const acctWrapWide = style({
    gridTemplateColumns: '1fr 1fr',
});

export const acctCol = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.md,
    minWidth: 0,
});

export const acctSection = style({
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: `${vars.space.sm} ${vars.space.md}`,
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    minWidth: 0,
});

export const acctTitle = style({
    display: 'flex',
    alignItems: 'baseline',
    gap: vars.space.sm,
    fontFamily: vars.font.display,
    fontSize: '0.62rem',
    fontWeight: 600,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    color: vars.color.mutedForeground,
});

export const acctTitleNote = style({
    fontFamily: vars.font.body,
    fontSize: '0.6rem',
    fontWeight: 400,
    letterSpacing: 'normal',
    textTransform: 'none',
    color: vars.color.mutedForeground,
    opacity: 0.8,
});

// 緊湊數字列：label 左、值右對齊
export const fundRow = style({
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: vars.space.sm,
    fontFamily: vars.font.mono,
    fontSize: '0.72rem',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 1.7,
});

export const fundLabel = style({
    fontFamily: vars.font.display,
    fontSize: '0.64rem',
    fontWeight: 500,
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
});

export const fundValue = style({
    fontWeight: 600,
    textAlign: 'right',
    whiteSpace: 'nowrap',
});

// 區內分組（證券｜期貨｜合計）分隔線
export const fundRule = style({
    borderTop: `1px solid ${vars.color.border}`,
    margin: '4px 0',
});

// 模擬環境/非交易時段的小字提示 — 取代一排 $0
export const acctHint = style({
    fontFamily: vars.font.body,
    fontSize: '0.64rem',
    color: vars.color.mutedForeground,
    lineHeight: 1.6,
});

export const acctError = style({
    justifyContent: 'flex-start',
    flexWrap: 'wrap',
    fontFamily: vars.font.body,
    fontSize: '0.64rem',
    color: vars.color.danger,
    lineHeight: 1.6,
});

export const acctRetry = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    fontFamily: vars.font.display,
    fontSize: '0.64rem',
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '1px 8px',
    cursor: 'pointer',
});

// ---- 風險指標色條 gauge ----

export const riskRow = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    lineHeight: 1.7,
});

export const riskTrack = style({
    flex: 1,
    height: '4px',
    borderRadius: '2px',
    background: vars.color.muted,
    overflow: 'hidden',
});

export const riskFill = style({
    height: '100%',
    borderRadius: '2px',
    transition: 'width 0.3s, background 0.3s',
});

// ---- 交割行事曆：T+0/T+1/T+2 三列 ----

export const settleRow = style({
    display: 'grid',
    gridTemplateColumns: '2.6rem 5.6rem 1fr',
    alignItems: 'baseline',
    columnGap: vars.space.sm,
    fontFamily: vars.font.mono,
    fontSize: '0.72rem',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 1.8,
});

export const settleTag = style({
    fontFamily: vars.font.display,
    fontSize: '0.6rem',
    fontWeight: 600,
    color: vars.color.mutedForeground,
});

export const settleDate = style({
    color: vars.color.mutedForeground,
    fontSize: '0.68rem',
});

export const settleAmount = style({
    textAlign: 'right',
    fontWeight: 600,
});

// ---- 已實現損益：總額列可展開明細 ----

export const pnlToggle = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    width: '100%',
    padding: '2px 0',
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    fontFamily: vars.font.mono,
    fontSize: '0.72rem',
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.foreground,
    textAlign: 'left',
    ':hover': { color: vars.color.accent },
});

export const pnlTotal = style({
    fontSize: '0.9rem',
    fontWeight: 700,
});

export const pnlCount = style({
    fontFamily: vars.font.display,
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
});

export const pnlDetailRow = style({
    display: 'grid',
    gridTemplateColumns: '4.4rem 1fr auto 5.6rem',
    alignItems: 'baseline',
    columnGap: vars.space.sm,
    fontFamily: vars.font.mono,
    fontSize: '0.7rem',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 1.8,
});

// 已實現損益：期貨／選擇權的手續費、期交稅、淨損益（#405）
export const pnlCostLine = style({
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    columnGap: vars.space.md,
    fontFamily: vars.font.mono,
    fontSize: '0.64rem',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 1.6,
    color: vars.color.mutedForeground,
});

// 逐筆列下方那行：再小一點、和上一列貼近
export const pnlCostLineRow = style({
    fontSize: '0.6rem',
    lineHeight: 1.4,
    marginTop: '-2px',
    marginBottom: '2px',
});

export const pnlCostNet = style({
    fontWeight: 600,
});

export const pnlDetailRowClickable = style({
    cursor: 'pointer',
    ':hover': { color: vars.color.accent },
});

export const pnlDetailCode = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '2px',
    whiteSpace: 'nowrap',
});

// 今日已實現損益每筆展開的沖銷明細：欄位多，窄欄時左右捲動
export const pnlCloseDetail = style({
    overflowX: 'auto',
    padding: '2px 0 6px 12px',
});

export const pnlDetailName = style({
    fontFamily: vars.font.body,
    fontSize: '0.64rem',
    color: vars.color.mutedForeground,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
});

export const pnlDetailQty = style({
    textAlign: 'right',
    color: vars.color.mutedForeground,
});

export const pnlDetailVal = style({
    textAlign: 'right',
    fontWeight: 600,
});

// ---- 預收券款/圈存 ----

export const rsvHead = style({
    fontFamily: vars.font.display,
    fontSize: '0.6rem',
    fontWeight: 600,
    letterSpacing: '0.04em',
    color: vars.color.mutedForeground,
    marginTop: '4px',
});

export const rsvRow = style({
    display: 'grid',
    gridTemplateColumns: '3.4rem 1fr auto',
    alignItems: 'baseline',
    columnGap: vars.space.sm,
    fontFamily: vars.font.mono,
    fontSize: '0.7rem',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 1.8,
});

export const rsvInfo = style({
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
});

export const rsvVal = style({
    textAlign: 'right',
    whiteSpace: 'nowrap',
});

// 載入列：Orb＋文字
export const loadingRow = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontFamily: vars.font.display,
    fontSize: '0.66rem',
    color: vars.color.mutedForeground,
    padding: '4px 0',
});

// ---- 委託分頁的狀態篩選 chips（有效／已成交／已取消，再點一次取消篩選）＋摘要列 ----

const ctrlOptBase = style({
    // 和帳戶範圍選單同高（controlHeight.sm）
    boxSizing: 'border-box',
    display: 'inline-flex',
    alignItems: 'center',
    height: vars.controlHeight.sm,
    fontFamily: vars.font.body,
    fontSize: '0.64rem',
    fontWeight: 500,
    padding: '2px 8px',
    cursor: 'pointer',
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
    transition: 'all 0.12s',
});

// hud-header opt 語彙
export const ctrlOpt = styleVariants({
    off: [ctrlOptBase, { ':hover': { color: vars.color.foreground } }],
    on: [
        ctrlOptBase,
        {
            color: vars.color.accent,
            borderColor: vars.color.accent,
            background: vars.color.accentDim,
            fontWeight: 600,
        },
    ],
});

export const summaryRow = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: vars.space.lg,
    rowGap: '2px',
    padding: `3px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

export const sumItem = style({
    display: 'flex',
    alignItems: 'baseline',
    gap: '5px',
    whiteSpace: 'nowrap',
});

export const sumLabel = style({
    fontFamily: vars.font.display,
    fontSize: '0.6rem',
    fontWeight: 500,
    color: vars.color.mutedForeground,
});

export const sumValue = style({
    fontFamily: vars.font.mono,
    fontSize: '0.72rem',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
});

export const sumSub = style({
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    fontVariantNumeric: 'tabular-nums',
});

// ---- pane 骨架：內部捲動區＋固定底部批次動作列 ----

export const dockBody = style({
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
});

export const paneScroll = style({
    flex: 1,
    minHeight: 0,
    overflow: 'auto',
});

export const batchBar = style({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: vars.space.sm,
    padding: `3px ${vars.space.sm}`,
    borderTop: `1px solid ${vars.color.border}`,
    background: vars.color.panel,
    fontFamily: vars.font.display,
    fontSize: '0.66rem',
    color: vars.color.mutedForeground,
    flexShrink: 0,
});

export const batchCount = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.foreground,
    fontWeight: 600,
});

export const batchSpacer = style({ flex: 1 });

const batchBtnBase = style({
    fontFamily: vars.font.display,
    fontSize: '0.64rem',
    fontWeight: 600,
    borderRadius: vars.radius.sm,
    padding: '2px 10px',
    cursor: 'pointer',
    transition: 'all 0.12s',
    ':disabled': { opacity: 0.4, cursor: 'not-allowed' },
});

// 兩段式確認：第一擊顯示筆數確認、第二擊執行（3 秒未確認自動復原）
export const batchExec = styleVariants({
    idle: [
        batchBtnBase,
        {
            color: vars.color.danger,
            background: 'transparent',
            border: `1px solid ${vars.color.border}`,
            selectors: {
                '&:hover:not(:disabled)': {
                    borderColor: vars.color.danger,
                },
            },
        },
    ],
    confirm: [
        batchBtnBase,
        {
            color: vars.color.dangerSolidForeground,
            background: vars.color.dangerSolid,
            border: `1px solid ${vars.color.dangerSolid}`,
        },
    ],
});

export const chk = style({
    width: '12px',
    height: '12px',
    margin: 0,
    accentColor: vars.color.accent,
    cursor: 'pointer',
    verticalAlign: 'middle',
    ':disabled': { cursor: 'not-allowed', opacity: 0.35 },
});

export const busyRow = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontFamily: vars.font.mono,
    fontSize: '0.66rem',
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.warning,
});

// ---- 分帳戶區段 header ----

export const groupHeader = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    width: '100%',
    padding: `3px ${vars.space.sm}`,
    background: vars.color.inset,
    border: 'none',
    borderBottom: `1px solid ${vars.color.border}`,
    fontFamily: vars.font.mono,
    fontSize: '0.68rem',
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.foreground,
    cursor: 'pointer',
    textAlign: 'left',
    ':hover': { background: vars.color.muted },
});

export const groupTitle = style({
    fontWeight: 600,
    whiteSpace: 'nowrap',
});

export const groupStat = style({
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
});

export const groupSpacer = style({ flex: 1 });

// ---- 委託：狀態篩選 chips 列 ----

export const filterRow = style({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '4px',
    padding: `4px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
});

// ---- 窄版兩行卡片式 row ----

export const cardRow = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: `4px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    cursor: 'pointer',
    ':hover': { background: vars.color.muted },
});

export const cardLine = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    fontFamily: vars.font.mono,
    fontSize: '0.72rem',
    fontVariantNumeric: 'tabular-nums',
    minWidth: 0,
});

export const cardCode = style({
    fontWeight: 600,
    color: vars.color.foreground,
    whiteSpace: 'nowrap',
});

export const cardName = style({
    fontFamily: vars.font.body,
    fontSize: '0.66rem',
    color: vars.color.mutedForeground,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
});

export const cardSpacer = style({ flex: 1 });

const dirBadgeBase = style({
    fontFamily: vars.font.display,
    fontSize: '0.6rem',
    fontWeight: 600,
    padding: '0 5px',
    borderRadius: vars.radius.sm,
    whiteSpace: 'nowrap',
});

export const dirBadge = styleVariants({
    up: [dirBadgeBase, { color: vars.color.up, background: vars.color.upDim }],
    down: [
        dirBadgeBase,
        { color: vars.color.down, background: vars.color.downDim },
    ],
});

// 現價/均價 疊排（窄版第二行）
export const priceStack = style({
    display: 'flex',
    flexDirection: 'column',
    lineHeight: 1.25,
    fontSize: '0.64rem',
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.foreground,
});

export const priceStackLabel = style({
    color: vars.color.mutedForeground,
    marginRight: '4px',
    fontSize: '0.58rem',
    fontFamily: vars.font.display,
});

// ---- 委託：價格雙行（委託價／成交均價）與成交進度圈 ----

export const priceDual = style({
    display: 'inline-flex',
    flexDirection: 'column',
    lineHeight: 1.25,
    alignItems: 'flex-end',
});

export const priceDualSub = style({
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
});

export const ringWrap = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    whiteSpace: 'nowrap',
});

// ---- 美股（H 帳戶）列：代碼格標記、逐筆操作、狀態提示 ----

export const usTag = style({
    display: 'inline-block',
    marginLeft: '4px',
    padding: '0 4px',
    fontSize: '0.58rem',
    fontWeight: 600,
    lineHeight: 1.4,
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    border: `1px solid ${vars.color.border}`,
    whiteSpace: 'nowrap',
    verticalAlign: 'middle',
});

export const usUnit = style({
    marginLeft: '2px',
    fontSize: '0.58rem',
    color: vars.color.mutedForeground,
});

export const usActions = style({
    display: 'inline-flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '4px',
});

export const usNote = style({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '3px 10px',
    fontSize: '0.66rem',
    color: vars.color.mutedForeground,
});
