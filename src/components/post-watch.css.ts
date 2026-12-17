// src/components/post-watch.css.ts — 名人發文偵測：面板（最新貼文、追蹤名單）與頂欄標籤

import { createContainer, globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

// 平台的顏色：只用在小標籤上，淡底＋同色字
const FB = '#4c8bf5';
const IG = '#e0538a';
const TRUTH = '#7a6cf0'; // Truth Social 的紫藍色（淺色、深色底都看得清楚）

export const wrap = style({
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
    fontFamily: vars.font.body,
    color: vars.color.foreground,
    background: vars.color.panel,
});

// ── 第一列：狀態＋按鈕 ──
export const top = style({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: `5px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    fontSize: '0.66rem',
    flexShrink: 0,
});

const dotBase = style({ width: 7, height: 7, borderRadius: '50%', flexShrink: 0 });
export const dot = styleVariants({
    live: [dotBase, { background: vars.color.ok }],
    warn: [dotBase, { background: vars.color.warning }],
    bad: [dotBase, { background: vars.color.danger }],
    idle: [dotBase, { background: vars.color.mutedForeground, opacity: 0.6 }],
});

export const statusText = style({ fontWeight: 600, whiteSpace: 'nowrap' });
export const statusSub = style({ color: vars.color.mutedForeground, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 });
export const spacer = style({ flex: 1 });

export const btn = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontFamily: vars.font.body,
    fontSize: '0.64rem',
    color: vars.color.foreground,
    background: 'transparent',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '2px 8px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    ':hover': { borderColor: vars.color.borderBright, background: vars.color.muted },
    ':disabled': { opacity: 0.45, cursor: 'default', background: 'transparent' },
});

export const iconBtn = style([btn, { padding: '2px 5px' }]);

// ── 分頁 ──
export const tabs = style({
    display: 'flex',
    gap: 2,
    padding: `4px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

const tabBase = style({
    flex: 1,
    minWidth: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    fontFamily: vars.font.body,
    fontSize: '0.68rem',
    fontWeight: 500,
    padding: '4px 0',
    cursor: 'pointer',
    background: 'transparent',
    border: '1px solid transparent',
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    // 滑鼠點的不畫外框（用鍵盤移過來的照畫）
    ':focus': { outline: 'none' },
    ':focus-visible': { outline: `1px solid ${vars.color.accent}`, outlineOffset: -1 },
});
export const tab = styleVariants({
    off: [tabBase, { ':hover': { color: vars.color.foreground } }],
    on: [tabBase, { color: vars.color.foreground, background: vars.color.muted, fontWeight: 600 }],
});

export const count = style({
    fontFamily: vars.font.mono,
    fontSize: '0.6rem',
    fontWeight: 700,
    minWidth: '1.4em',
    padding: '0 5px',
    borderRadius: 999,
    color: '#fff',
    background: vars.color.danger,
    textAlign: 'center',
    lineHeight: 1.5,
});

export const countMuted = style({ fontFamily: vars.font.mono, fontSize: '0.6rem', color: vars.color.mutedForeground });

// 一行提示
export const notice = styleVariants({
    info: { padding: `4px ${vars.space.sm}`, fontSize: '0.64rem', lineHeight: 1.5, color: vars.color.mutedForeground, background: vars.color.inset, borderBottom: `1px solid ${vars.color.border}`, flexShrink: 0 },
    warn: { padding: `4px ${vars.space.sm}`, fontSize: '0.64rem', lineHeight: 1.5, color: vars.color.warning, background: vars.color.inset, borderBottom: `1px solid ${vars.color.border}`, flexShrink: 0 },
    bad: { padding: `4px ${vars.space.sm}`, fontSize: '0.64rem', lineHeight: 1.5, color: vars.color.danger, background: vars.color.inset, borderBottom: `1px solid ${vars.color.border}`, flexShrink: 0 },
});

// ── 篩選（只有好幾個人有貼文時才出現） ──
export const filters = style({
    display: 'flex',
    flexWrap: 'wrap',
    gap: 4,
    padding: `4px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

const chipBase = style({
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    padding: '1px 8px',
    borderRadius: 999,
    border: `1px solid ${vars.color.border}`,
    background: 'transparent',
    color: vars.color.mutedForeground,
    cursor: 'pointer',
});
export const filterChip = styleVariants({
    off: [chipBase, { ':hover': { color: vars.color.foreground } }],
    on: [chipBase, { color: vars.color.foreground, borderColor: vars.color.accent, background: vars.color.accentDim }],
});
// 篩選按鈕上的篇數
export const chipCount = style({ marginLeft: 4, fontFamily: vars.font.mono, fontSize: '0.58rem', opacity: 0.7 });

// ── 貼文列表 ──
const feedBox = createContainer();
export const scroll = style({
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    containerName: feedBox,
    containerType: 'inline-size',
});

export const card = style({
    padding: `8px ${vars.space.sm} 9px`,
    borderBottom: `1px solid ${vars.color.border}`,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
});
export const cardNew = style({ boxShadow: `inset 3px 0 0 ${vars.color.accent}`, background: `color-mix(in srgb, ${vars.color.accent} 5%, transparent)` });
export const cardOld = style({ opacity: 0.82 });

export const cardHead = style({ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 });

export const avatar = style({
    width: 22,
    height: 22,
    borderRadius: '50%',
    flexShrink: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '0.66rem',
    fontWeight: 700,
    color: '#fff',
});

export const who = style({ fontSize: '0.74rem', fontWeight: 700, whiteSpace: 'nowrap' });

const pfBase = style({
    display: 'inline-flex',
    alignItems: 'center',
    fontSize: '0.56rem',
    fontWeight: 600,
    lineHeight: 1.5,
    padding: '0 5px',
    borderRadius: vars.radius.sm,
    border: '1px solid currentColor',
    textDecoration: 'none',
    whiteSpace: 'nowrap',
    ':hover': { textDecoration: 'underline' },
});
export const pf = styleVariants({
    fb: [pfBase, { color: FB, background: `color-mix(in srgb, ${FB} 14%, transparent)` }],
    threads: [pfBase, { color: vars.color.foreground, background: vars.color.muted }],
    ig: [pfBase, { color: IG, background: `color-mix(in srgb, ${IG} 14%, transparent)` }],
    x: [pfBase, { color: vars.color.foreground, background: 'transparent', fontWeight: 700 }],
    truth: [pfBase, { color: TRUTH, background: `color-mix(in srgb, ${TRUTH} 14%, transparent)` }],
});
// 「也發在」的平台：外框、不填底
export const pfAlso = style({ background: 'transparent', opacity: 0.85 });

export const when = style({ marginLeft: 'auto', fontSize: '0.6rem', color: vars.color.mutedForeground, whiteSpace: 'nowrap', fontFamily: vars.font.mono, cursor: 'help' });

const badgeBase = style({ fontSize: '0.55rem', fontWeight: 700, padding: '0 5px', borderRadius: 999, lineHeight: 1.6, whiteSpace: 'nowrap' });
export const badge = styleVariants({
    fresh: [badgeBase, { color: '#fff', background: vars.color.accent }],
    before: [badgeBase, { color: vars.color.mutedForeground, border: `1px solid ${vars.color.border}`, fontWeight: 500 }],
});

// 貼文本文：0.78rem、行高 1.7，長篇比較好讀
export const text = style({
    fontSize: '0.78rem',
    lineHeight: 1.7,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
});
export const clamp = style({
    display: '-webkit-box',
    WebkitLineClamp: 8,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
});
// 翻好了的外文貼文：原文先收成 3 行
export const clampShort = style({
    display: '-webkit-box',
    WebkitLineClamp: 3,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
});
export const noText = style({ fontSize: '0.7rem', fontStyle: 'italic', color: vars.color.mutedForeground });

export const more = style({
    alignSelf: 'flex-start',
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    color: vars.color.accent,
    background: 'transparent',
    border: 'none',
    padding: 0,
    cursor: 'pointer',
    ':hover': { textDecoration: 'underline' },
});

export const media = style({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(72px, 1fr))',
    gap: 4,
    maxWidth: 360,
    '@container': { [`${feedBox} (min-width: 30rem)`]: { gridTemplateColumns: 'repeat(4, 1fr)' } },
});

export const thumb = style({
    position: 'relative',
    display: 'block',
    aspectRatio: '1 / 1',
    borderRadius: vars.radius.sm,
    overflow: 'hidden',
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
});
globalStyle(`${thumb} img`, { width: '100%', height: '100%', objectFit: 'cover', display: 'block' });

export const play = style({
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: '#fff',
    background: 'rgba(0,0,0,0.28)',
    fontSize: '0.6rem',
    fontWeight: 700,
    gap: 3,
});

export const videoChip = style({
    alignSelf: 'flex-start',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
    border: `1px dashed ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '1px 6px',
});

// 網址直接印出來（看得到網址本身）
// ── 貼文的 AI 解讀 ──
export const aiBox = style({
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    padding: '6px 8px',
    borderRadius: vars.radius.sm,
    border: `1px solid color-mix(in srgb, ${vars.color.accent} 35%, transparent)`,
    background: `color-mix(in srgb, ${vars.color.accent} 7%, transparent)`,
});
export const aiHead = style({ display: 'flex', alignItems: 'center', gap: 4, fontSize: '0.62rem', fontWeight: 700, color: vars.color.accent });
export const aiText = style({ fontSize: '0.74rem', lineHeight: 1.65, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });

// ── 貼文的 AI 翻譯（外文貼文）：灰底，跟 AI 解讀的強調色框分開 ──
export const trBox = style({
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    padding: '6px 8px',
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.border}`,
    background: vars.color.inset,
});
export const trHead = style({ display: 'flex', alignItems: 'center', gap: 4, fontSize: '0.62rem', fontWeight: 700, color: vars.color.mutedForeground });
export const trText = style({ fontSize: '0.78rem', lineHeight: 1.7, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });
// 「翻譯成中文」：像連結的小字按鈕，放在原文下面
export const trBtn = style({
    alignSelf: 'flex-start',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontFamily: vars.font.body,
    fontSize: '0.64rem',
    color: vars.color.accent,
    background: 'transparent',
    border: 'none',
    padding: 0,
    cursor: 'pointer',
    ':hover': { textDecoration: 'underline' },
});
// 還沒設定 AI：灰字，按了到設定
export const trBtnIdle = style([trBtn, { color: vars.color.mutedForeground, ':hover': { color: vars.color.accent, textDecoration: 'underline' } }]);
export const aiFoot = style({ fontSize: '0.56rem', color: vars.color.mutedForeground, overflowWrap: 'anywhere' });
export const aiPending = style({ fontSize: '0.64rem', color: vars.color.accent });
export const aiRow = style({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 });
export const aiErr = style({ fontSize: '0.62rem', color: vars.color.danger, overflowWrap: 'anywhere' });
export const aiBtn = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    color: vars.color.accent,
    background: 'transparent',
    border: `1px solid color-mix(in srgb, ${vars.color.accent} 45%, transparent)`,
    borderRadius: 999,
    padding: '1px 9px',
    cursor: 'pointer',
    ':hover': { background: `color-mix(in srgb, ${vars.color.accent} 10%, transparent)` },
});
// 還沒設定 AI 時的按鈕：灰的虛線框，按了到設定
export const aiBtnIdle = style([
    aiBtn,
    {
        color: vars.color.mutedForeground,
        border: `1px dashed ${vars.color.border}`,
        ':hover': { color: vars.color.accent, background: `color-mix(in srgb, ${vars.color.accent} 8%, transparent)` },
    },
]);

export const links = style({ display: 'flex', flexDirection: 'column', gap: 2 });
export const linkRow = style({ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0, fontSize: '0.62rem' });
export const linkLabel = style({ flexShrink: 0, width: '3.6em', color: vars.color.mutedForeground });
export const link = style({
    fontFamily: vars.font.mono,
    color: vars.color.accent,
    textDecoration: 'none',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    minWidth: 0,
    ':hover': { textDecoration: 'underline' },
});

export const empty = style({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 8,
    padding: '1.6rem 1rem',
    fontSize: '0.7rem',
    lineHeight: 1.7,
    color: vars.color.mutedForeground,
    textAlign: 'center',
});
export const emptyTitle = style({ fontSize: '0.76rem', fontWeight: 700, color: vars.color.foreground });

// ── 追蹤名單 ──
export const person = style({
    display: 'grid',
    gridTemplateColumns: 'auto auto 1fr',
    columnGap: 8,
    rowGap: 4,
    alignItems: 'center',
    padding: `9px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
});
export const personOff = style({ opacity: 0.75 });

export const check = style({ width: 15, height: 15, accentColor: vars.color.accent, cursor: 'pointer', margin: 0 });
export const personName = style({ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, fontSize: '0.76rem', fontWeight: 700 });
export const personNameText = style({ cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 });
export const tagCustom = style({
    flexShrink: 0,
    fontSize: '0.55rem',
    fontWeight: 500,
    color: vars.color.mutedForeground,
    border: `1px solid ${vars.color.border}`,
    borderRadius: 999,
    padding: '0 6px',
    lineHeight: 1.6,
    whiteSpace: 'nowrap',
});
export const personActions = style({ marginLeft: 'auto', display: 'flex', gap: 2, flexShrink: 0 });
export const textBtn = style({
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    fontWeight: 500,
    color: vars.color.mutedForeground,
    background: 'transparent',
    border: 'none',
    borderRadius: vars.radius.sm,
    padding: '1px 6px',
    cursor: 'pointer',
    ':hover': { color: vars.color.foreground, background: vars.color.muted },
    ':disabled': { opacity: 0.45, cursor: 'default', background: 'transparent' },
});
export const textBtnDanger = style([textBtn, { ':hover': { color: vars.color.danger, background: vars.color.muted } }]);
// AI 設定那一列的「設定AI API」：實心強調色，第一眼就找得到
export const aiSetBtn = style({
    fontFamily: vars.font.body,
    fontSize: '0.66rem',
    fontWeight: 700,
    color: '#fff',
    background: vars.color.accent,
    border: `1px solid ${vars.color.accent}`,
    borderRadius: vars.radius.sm,
    padding: '2px 10px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    ':hover': { filter: 'brightness(1.12)' },
});
export const confirm = style({
    gridColumn: '2 / 4',
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    fontSize: '0.64rem',
    lineHeight: 1.5,
    padding: '5px 8px',
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.danger}`,
    background: vars.color.inset,
});
export const dangerBtn = style([btn, { color: vars.color.danger, borderColor: vars.color.danger, ':hover': { background: vars.color.muted, borderColor: vars.color.danger } }]);
export const intro = style({ gridColumn: '3', fontSize: '0.64rem', color: vars.color.mutedForeground, lineHeight: 1.5 });

// ── 新增／修改追蹤的人 ──
export const addRow = style({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    padding: `8px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
});
export const addBtn = style([btn, { borderStyle: 'dashed', padding: '3px 10px', fontSize: '0.66rem' }]);
export const addNote = style({ fontSize: '0.62rem', lineHeight: 1.5, color: vars.color.warning });

export const form = style({
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: `9px ${vars.space.sm} 10px`,
    borderBottom: `1px solid ${vars.color.border}`,
    background: vars.color.inset,
});
export const formTitle = style({ fontSize: '0.72rem', fontWeight: 700 });
export const field = style({ display: 'grid', gridTemplateColumns: '4.4em minmax(0, 1fr)', alignItems: 'center', columnGap: 8, rowGap: 2, fontSize: '0.66rem' });
export const fieldLabel = style({ color: vars.color.mutedForeground });
export const input = style({
    width: '100%',
    minWidth: 0,
    boxSizing: 'border-box',
    fontFamily: vars.font.body,
    fontSize: '0.68rem',
    color: vars.color.foreground,
    background: vars.color.panel,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '4px 7px',
    ':focus': { outline: 'none', borderColor: vars.color.accent },
    '::placeholder': { color: vars.color.mutedForeground, opacity: 0.75 },
});
export const fieldErr = style({ gridColumn: '2', fontSize: '0.62rem', lineHeight: 1.5, color: vars.color.danger });
export const formErr = style({ fontSize: '0.64rem', lineHeight: 1.5, color: vars.color.danger });
export const formHelp = style({ fontSize: '0.6rem', lineHeight: 1.6, color: vars.color.mutedForeground });
export const formBtns = style({ display: 'flex', gap: 6, marginTop: 2 });
export const btnPrimary = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontFamily: vars.font.body,
    fontSize: '0.64rem',
    fontWeight: 600,
    color: '#fff',
    background: vars.color.accent,
    border: `1px solid ${vars.color.accent}`,
    borderRadius: vars.radius.sm,
    padding: '2px 10px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    ':hover': { filter: 'brightness(1.08)' },
    ':disabled': { opacity: 0.55, cursor: 'default', filter: 'none' },
});

export const sources = style({ gridColumn: '2 / 4', display: 'flex', flexDirection: 'column', gap: 3, marginTop: 2 });
// 沒勾的人：只列平台的小標籤（點了開那個平台的頁面）
export const sourceChips = style({ gridColumn: '3', display: 'flex', flexWrap: 'wrap', gap: 4 });
export const chipLink = style({ textDecoration: 'none', cursor: 'pointer', ':hover': { textDecoration: 'underline' } });
// 名單分組的標題（台灣財經、國際、自己新增）
export const groupTitle = style({
    display: 'flex',
    alignItems: 'baseline',
    gap: 8,
    padding: `10px ${vars.space.sm} 5px`,
    fontSize: '0.66rem',
    fontWeight: 700,
    color: vars.color.mutedForeground,
    borderBottom: `1px solid ${vars.color.border}`,
});
export const groupCount = style({ fontSize: '0.6rem', fontWeight: 400 });
export const sourceRow = style({ display: 'grid', gridTemplateColumns: '4.4em 10px 1fr auto', alignItems: 'center', gap: 6, fontSize: '0.62rem', minWidth: 0 });

const sdotBase = style({ width: 7, height: 7, borderRadius: '50%' });
export const sdot = styleVariants({
    ok: [sdotBase, { background: vars.color.ok }],
    reading: [sdotBase, { background: vars.color.accent }],
    wait: [sdotBase, { border: `1px solid ${vars.color.mutedForeground}` }],
    err: [sdotBase, { background: vars.color.danger }],
    cool: [sdotBase, { background: vars.color.warning }],
    off: [sdotBase, { background: vars.color.border }],
    paused: [sdotBase, { background: vars.color.mutedForeground, opacity: 0.6 }],
});
export const sourceText = style({ color: vars.color.mutedForeground, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 });
export const sourceTextBad = style({ color: vars.color.danger });
export const open = style({ display: 'inline-flex', color: vars.color.mutedForeground, ':hover': { color: vars.color.accent } });

// ── 設定（追蹤名單最上面）：偵測間隔、跳出提示 ──
export const settings = style({
    display: 'flex',
    flexDirection: 'column',
    gap: 5,
    padding: `8px ${vars.space.sm} 9px`,
    borderBottom: `1px solid ${vars.color.border}`,
});
export const setRow = style({ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.66rem', minWidth: 0 });
export const setLabel = style({ fontWeight: 600, whiteSpace: 'nowrap' });
export const select = style({
    minWidth: 0,
    maxWidth: '100%',
    fontFamily: vars.font.body,
    fontSize: '0.66rem',
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '2px 6px',
    cursor: 'pointer',
    ':focus': { outline: 'none', borderColor: vars.color.accent },
    ':disabled': { opacity: 0.55, cursor: 'default' },
});
export const setNote = style({ fontSize: '0.62rem', lineHeight: 1.6, color: vars.color.mutedForeground });
export const setWarn = style({ fontSize: '0.62rem', lineHeight: 1.6, color: vars.color.warning });
export const setCheck = style({ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2, fontSize: '0.66rem', cursor: 'pointer' });

export const help = style({ padding: `8px ${vars.space.sm} 12px`, fontSize: '0.62rem', lineHeight: 1.7, color: vars.color.mutedForeground });

// ── 頁尾 ──
export const foot = style({
    padding: `4px ${vars.space.sm}`,
    fontSize: '0.58rem',
    color: vars.color.mutedForeground,
    borderTop: `1px solid ${vars.color.border}`,
    flexShrink: 0,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
});

// ── 頂欄標籤 ──
export const chip = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontFamily: vars.font.body,
    fontSize: '0.7rem',
    padding: '3px 8px',
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.border}`,
    background: vars.color.panel,
    color: vars.color.foreground,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    ':hover': { borderColor: vars.color.borderBright },
});
export const chipWarn = style({ color: vars.color.warning, borderColor: vars.color.warning });
