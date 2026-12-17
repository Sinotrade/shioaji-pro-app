// src/components/post-watch.css.ts — 名人發文偵測：面板（最新貼文、追蹤名單）與頂欄標籤

import { createContainer, globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { tint } from '../ui/tint';

// 平台的顏色：只用在小標籤上，淡底＋同色字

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
    gap: vars.space[3],
    padding: `${vars.space[2]} ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    fontSize: vars.fontSize[1],
    flexShrink: 0,
});

const dotBase = style({ width: 7, height: 7, borderRadius: '50%', flexShrink: 0 });
export const dot = styleVariants({
    live: [dotBase, { background: vars.color.accent }],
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
    gap: vars.space[2],
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    color: vars.color.foreground,
    background: 'transparent',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: `${vars.space[1]} ${vars.space[4]}`,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    ':hover': { borderColor: vars.color.borderBright, background: vars.color.muted },
    ':disabled': { opacity: 0.45, cursor: 'default', background: 'transparent' },
});

export const iconBtn = style([btn, { padding: `${vars.space[1]} ${vars.space[2]}` }]);

// ── 分頁 ──
export const tabs = style({
    display: 'flex',
    gap: vars.space[1],
    padding: `${vars.space[2]} ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

const tabBase = style({
    flex: 1,
    minWidth: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: vars.space[2],
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    fontWeight: 500,
    padding: `${vars.space[2]} 0`,
    cursor: 'pointer',
    background: 'transparent',
    border: '1px solid transparent',
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    // 滑鼠點的不畫外框（用鍵盤移過來的照畫）
    ':focus-visible': { outline: `1px solid ${vars.color.accent}`, outlineOffset: -1 },
});
export const tab = styleVariants({
    off: [tabBase, { ':hover': { color: vars.color.foreground } }],
    on: [tabBase, { color: vars.color.foreground, background: vars.color.muted, fontWeight: 600 }],
});

export const count = style({
    fontFamily: vars.font.mono,
    fontSize: vars.fontSize[1],
    fontWeight: 700,
    minWidth: '1.4em',
    padding: `0 ${vars.space[2]}`,
    borderRadius: vars.radius.pill,
    color: vars.color.dangerSolidForeground,
    background: vars.color.dangerSolid,
    textAlign: 'center',
    lineHeight: 1.5,
});

export const countMuted = style({ fontFamily: vars.font.mono, fontSize: vars.fontSize[1], color: vars.color.mutedForeground });

// 一行提示
export const notice = styleVariants({
    info: { padding: `${vars.space[2]} ${vars.space.sm}`, fontSize: vars.fontSize[1], lineHeight: 1.5, color: vars.color.mutedForeground, background: vars.color.inset, borderBottom: `1px solid ${vars.color.border}`, flexShrink: 0 },
    warn: { padding: `${vars.space[2]} ${vars.space.sm}`, fontSize: vars.fontSize[1], lineHeight: 1.5, color: vars.color.warning, background: vars.color.inset, borderBottom: `1px solid ${vars.color.border}`, flexShrink: 0 },
    bad: { padding: `${vars.space[2]} ${vars.space.sm}`, fontSize: vars.fontSize[1], lineHeight: 1.5, color: vars.color.danger, background: vars.color.inset, borderBottom: `1px solid ${vars.color.border}`, flexShrink: 0 },
});

// ── 篩選（只有好幾個人有貼文時才出現） ──
export const filters = style({
    display: 'flex',
    flexWrap: 'wrap',
    gap: vars.space[2],
    padding: `${vars.space[2]} ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

const chipBase = style({
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    padding: `${vars.space[1]} ${vars.space[4]}`,
    borderRadius: vars.radius.pill,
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
export const chipCount = style({ marginLeft: vars.space[2], fontFamily: vars.font.mono, fontSize: vars.fontSize[1], opacity: 0.7 });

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
    padding: `${vars.space[4]} ${vars.space.sm} ${vars.space[4]}`,
    borderBottom: `1px solid ${vars.color.border}`,
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
});
export const cardNew = style({ boxShadow: `inset 3px 0 0 ${vars.color.accent}`, background: tint('accent', 0.05) });
export const cardOld = style({ opacity: 0.82 });

export const cardHead = style({ display: 'flex', alignItems: 'center', gap: vars.space[3], minWidth: 0 });

export const avatar = style({
    width: 22,
    height: 22,
    borderRadius: '50%',
    flexShrink: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: vars.fontSize[1],
    fontWeight: 700,
    color: vars.color.accentForeground,
});

export const who = style({ fontSize: vars.fontSize[2], fontWeight: 700, whiteSpace: 'nowrap' });

const pfBase = style({
    display: 'inline-flex',
    alignItems: 'center',
    fontSize: vars.fontSize[1],
    fontWeight: 600,
    lineHeight: 1.5,
    padding: `0 ${vars.space[2]}`,
    borderRadius: vars.radius.sm,
    border: '1px solid currentColor',
    textDecoration: 'none',
    whiteSpace: 'nowrap',
    ':hover': { textDecoration: 'underline' },
});
export const pf = styleVariants({
    fb: [pfBase, { color: vars.color.foreground, background: tint('mutedForeground', 0.14) }],
    threads: [pfBase, { color: vars.color.foreground, background: vars.color.muted }],
    ig: [pfBase, { color: vars.color.foreground, background: tint('mutedForeground', 0.14) }],
    x: [pfBase, { color: vars.color.foreground, background: 'transparent', fontWeight: 700 }],
    truth: [pfBase, { color: vars.color.foreground, background: tint('mutedForeground', 0.14) }],
});
// 「也發在」的平台：外框、不填底
export const pfAlso = style({ background: 'transparent', opacity: 0.85 });

export const when = style({ marginLeft: 'auto', fontSize: vars.fontSize[1], color: vars.color.mutedForeground, whiteSpace: 'nowrap', fontFamily: vars.font.mono, cursor: 'help' });

const badgeBase = style({ fontSize: vars.fontSize[1], fontWeight: 700, padding: `0 ${vars.space[2]}`, borderRadius: vars.radius.pill, lineHeight: 1.6, whiteSpace: 'nowrap' });
export const badge = styleVariants({
    fresh: [badgeBase, { color: vars.color.accentForeground, background: vars.color.accent }],
    before: [badgeBase, { color: vars.color.mutedForeground, border: `1px solid ${vars.color.border}`, fontWeight: 500 }],
});

// 貼文本文：0.78rem、行高 1.7，長篇比較好讀
export const text = style({
    fontSize: vars.fontSize[2],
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
export const noText = style({ fontSize: vars.fontSize[1], fontStyle: 'italic', color: vars.color.mutedForeground });

export const more = style({
    alignSelf: 'flex-start',
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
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
    gap: vars.space[2],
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
    color: vars.color.accentForeground,
    background: vars.color.overlay,
    fontSize: vars.fontSize[1],
    fontWeight: 700,
    gap: vars.space[1],
});

export const videoChip = style({
    alignSelf: 'flex-start',
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[2],
    fontSize: vars.fontSize[1],
    color: vars.color.mutedForeground,
    border: `1px dashed ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: `${vars.space[1]} ${vars.space[3]}`,
});

// 網址直接印出來（看得到網址本身）
// ── 貼文的 AI 解讀 ──
export const aiBox = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[2],
    padding: `${vars.space[3]} ${vars.space[4]}`,
    borderRadius: vars.radius.sm,
    border: `1px solid ${tint('accent', 0.35)}`,
    background: tint('accent', 0.07),
});
export const aiHead = style({ display: 'flex', alignItems: 'center', gap: vars.space[2], fontSize: vars.fontSize[1], fontWeight: 700, color: vars.color.accent });
export const aiText = style({ fontSize: vars.fontSize[2], lineHeight: 1.65, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });

// ── 貼文的 AI 翻譯（外文貼文）：灰底，跟 AI 解讀的強調色框分開 ──
export const trBox = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[2],
    padding: `${vars.space[3]} ${vars.space[4]}`,
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.border}`,
    background: vars.color.inset,
});
export const trHead = style({ display: 'flex', alignItems: 'center', gap: vars.space[2], fontSize: vars.fontSize[1], fontWeight: 700, color: vars.color.mutedForeground });
export const trText = style({ fontSize: vars.fontSize[2], lineHeight: 1.7, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });
// 「翻譯成中文」：像連結的小字按鈕，放在原文下面
export const trBtn = style({
    alignSelf: 'flex-start',
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[2],
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    color: vars.color.accent,
    background: 'transparent',
    border: 'none',
    padding: 0,
    cursor: 'pointer',
    ':hover': { textDecoration: 'underline' },
});
// 還沒設定 AI：灰字，按了到設定
export const trBtnIdle = style([trBtn, { color: vars.color.mutedForeground, ':hover': { color: vars.color.accent, textDecoration: 'underline' } }]);
export const aiFoot = style({ fontSize: vars.fontSize[1], color: vars.color.mutedForeground, overflowWrap: 'anywhere' });
export const aiPending = style({ fontSize: vars.fontSize[1], color: vars.color.accent });
export const aiRow = style({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: vars.space[4] });
export const aiErr = style({ fontSize: vars.fontSize[1], color: vars.color.danger, overflowWrap: 'anywhere' });
export const aiBtn = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[2],
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    color: vars.color.accent,
    background: 'transparent',
    border: `1px solid ${tint('accent', 0.45)}`,
    borderRadius: vars.radius.pill,
    padding: `${vars.space[1]} ${vars.space[4]}`,
    cursor: 'pointer',
    ':hover': { background: tint('accent', 0.1) },
});
// 還沒設定 AI 時的按鈕：灰的虛線框，按了到設定
export const aiBtnIdle = style([
    aiBtn,
    {
        color: vars.color.mutedForeground,
        border: `1px dashed ${vars.color.border}`,
        ':hover': { color: vars.color.accent, background: tint('accent', 0.08) },
    },
]);

export const links = style({ display: 'flex', flexDirection: 'column', gap: vars.space[1] });
export const linkRow = style({ display: 'flex', alignItems: 'baseline', gap: vars.space[3], minWidth: 0, fontSize: vars.fontSize[1] });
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
    gap: vars.space[4],
    padding: `${vars.space[7]} ${vars.space[6]}`,
    fontSize: vars.fontSize[1],
    lineHeight: 1.7,
    color: vars.color.mutedForeground,
    textAlign: 'center',
});
export const emptyTitle = style({ fontSize: vars.fontSize[2], fontWeight: 700, color: vars.color.foreground });

// ── 追蹤名單 ──
export const person = style({
    display: 'grid',
    gridTemplateColumns: 'auto auto 1fr',
    columnGap: vars.space[4],
    rowGap: vars.space[2],
    alignItems: 'center',
    padding: `${vars.space[4]} ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
});
export const personOff = style({ opacity: 0.75 });

export const personName = style({ display: 'flex', alignItems: 'center', gap: vars.space[3], minWidth: 0, fontSize: vars.fontSize[2], fontWeight: 700 });
export const personNameText = style({ cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 });
export const tagCustom = style({
    flexShrink: 0,
    fontSize: vars.fontSize[1],
    fontWeight: 500,
    color: vars.color.mutedForeground,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.pill,
    padding: `0 ${vars.space[3]}`,
    lineHeight: 1.6,
    whiteSpace: 'nowrap',
});
export const personActions = style({ marginLeft: 'auto', display: 'flex', gap: vars.space[1], flexShrink: 0 });
export const textBtn = style({
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    fontWeight: 500,
    color: vars.color.mutedForeground,
    background: 'transparent',
    border: 'none',
    borderRadius: vars.radius.sm,
    padding: `${vars.space[1]} ${vars.space[3]}`,
    cursor: 'pointer',
    ':hover': { color: vars.color.foreground, background: vars.color.muted },
    ':disabled': { opacity: 0.45, cursor: 'default', background: 'transparent' },
});
export const textBtnDanger = style([textBtn, { ':hover': { color: vars.color.danger, background: vars.color.muted } }]);
// AI 設定那一列的「設定AI API」：實心強調色，第一眼就找得到
export const aiSetBtn = style({
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    fontWeight: 700,
    color: vars.color.accentForeground,
    background: vars.color.accent,
    border: `1px solid ${vars.color.accent}`,
    borderRadius: vars.radius.sm,
    padding: `${vars.space[1]} ${vars.space[4]}`,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    ':hover': { background: vars.color.accentHover, borderColor: vars.color.accentHover },
});
export const confirm = style({
    gridColumn: '2 / 4',
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: vars.space[3],
    fontSize: vars.fontSize[1],
    lineHeight: 1.5,
    padding: `${vars.space[2]} ${vars.space[4]}`,
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.danger}`,
    background: vars.color.inset,
});
export const dangerBtn = style([btn, { color: vars.color.danger, borderColor: vars.color.danger, ':hover': { background: vars.color.muted, borderColor: vars.color.danger } }]);
export const intro = style({ gridColumn: '3', fontSize: vars.fontSize[1], color: vars.color.mutedForeground, lineHeight: 1.5 });

// ── 新增／修改追蹤的人 ──
export const addRow = style({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: vars.space[4],
    padding: `${vars.space[4]} ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
});
export const addBtn = style([btn, { borderStyle: 'dashed', padding: `${vars.space[1]} ${vars.space[4]}`, fontSize: vars.fontSize[1] }]);
export const addNote = style({ fontSize: vars.fontSize[1], lineHeight: 1.5, color: vars.color.warning });

export const form = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
    padding: `${vars.space[4]} ${vars.space.sm} ${vars.space[4]}`,
    borderBottom: `1px solid ${vars.color.border}`,
    background: vars.color.inset,
});
export const formTitle = style({ fontSize: vars.fontSize[2], fontWeight: 700 });
export const field = style({ display: 'grid', gridTemplateColumns: '4.4em minmax(0, 1fr)', alignItems: 'center', columnGap: vars.space[4], rowGap: vars.space[1], fontSize: vars.fontSize[1] });
export const fieldLabel = style({ color: vars.color.mutedForeground });
export const input = style({
    width: '100%',
    minWidth: 0,
    boxSizing: 'border-box',
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    color: vars.color.foreground,
    background: vars.color.panel,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: `${vars.space[2]} ${vars.space[3]}`,
    ':focus': { borderColor: vars.color.accent },
    '::placeholder': { color: vars.color.mutedForeground, opacity: 0.75 },
});
export const fieldErr = style({ gridColumn: '2', fontSize: vars.fontSize[1], lineHeight: 1.5, color: vars.color.danger });
export const formErr = style({ fontSize: vars.fontSize[1], lineHeight: 1.5, color: vars.color.danger });
export const formHelp = style({ fontSize: vars.fontSize[1], lineHeight: 1.6, color: vars.color.mutedForeground });
export const formBtns = style({ display: 'flex', gap: vars.space[3], marginTop: vars.space[1] });
export const btnPrimary = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[2],
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    fontWeight: 600,
    color: vars.color.accentForeground,
    background: vars.color.accent,
    border: `1px solid ${vars.color.accent}`,
    borderRadius: vars.radius.sm,
    padding: `${vars.space[1]} ${vars.space[4]}`,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    ':hover': { filter: 'brightness(1.08)' },
    ':disabled': { opacity: 0.55, cursor: 'default', filter: 'none' },
});

export const sources = style({ gridColumn: '2 / 4', display: 'flex', flexDirection: 'column', gap: vars.space[1], marginTop: vars.space[1] });
// 沒勾的人：只列平台的小標籤（點了開那個平台的頁面）
export const sourceChips = style({ gridColumn: '3', display: 'flex', flexWrap: 'wrap', gap: vars.space[2] });
export const chipLink = style({ textDecoration: 'none', cursor: 'pointer', ':hover': { textDecoration: 'underline' } });
// 名單分組的標題（台灣財經、國際、自己新增）
export const groupTitle = style({
    display: 'flex',
    alignItems: 'baseline',
    gap: vars.space[4],
    padding: `${vars.space[4]} ${vars.space.sm} ${vars.space[2]}`,
    fontSize: vars.fontSize[1],
    fontWeight: 700,
    color: vars.color.mutedForeground,
    borderBottom: `1px solid ${vars.color.border}`,
});
export const groupCount = style({ fontSize: vars.fontSize[1], fontWeight: 400 });
export const sourceRow = style({ display: 'grid', gridTemplateColumns: '4.4em 10px 1fr auto', alignItems: 'center', gap: vars.space[3], fontSize: vars.fontSize[1], minWidth: 0 });

const sdotBase = style({ width: 7, height: 7, borderRadius: '50%' });
export const sdot = styleVariants({
    ok: [sdotBase, { background: vars.color.accent }],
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
    gap: vars.space[2],
    padding: `${vars.space[4]} ${vars.space.sm} ${vars.space[4]}`,
    borderBottom: `1px solid ${vars.color.border}`,
});
export const setRow = style({ display: 'flex', alignItems: 'center', gap: vars.space[4], fontSize: vars.fontSize[1], minWidth: 0 });
export const setLabel = style({ fontWeight: 600, whiteSpace: 'nowrap' });
export const select = style({
    minWidth: 0,
    maxWidth: '100%',
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: `${vars.space[1]} ${vars.space[3]}`,
    cursor: 'pointer',
    ':focus': { borderColor: vars.color.accent },
    ':disabled': { opacity: 0.55, cursor: 'default' },
});
export const setNote = style({ fontSize: vars.fontSize[1], lineHeight: 1.6, color: vars.color.mutedForeground });
export const setWarn = style({ fontSize: vars.fontSize[1], lineHeight: 1.6, color: vars.color.warning });
export const setCheck = style({ display: 'flex', alignItems: 'center', gap: vars.space[3], marginTop: vars.space[1], fontSize: vars.fontSize[1], cursor: 'pointer' });

export const help = style({ padding: `${vars.space[4]} ${vars.space.sm} ${vars.space[5]}`, fontSize: vars.fontSize[1], lineHeight: 1.7, color: vars.color.mutedForeground });

// ── 頁尾 ──
export const foot = style({
    padding: `${vars.space[2]} ${vars.space.sm}`,
    fontSize: vars.fontSize[1],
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
    gap: vars.space[2],
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    padding: `${vars.space[1]} ${vars.space[4]}`,
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.border}`,
    background: vars.color.panel,
    color: vars.color.foreground,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    ':hover': { borderColor: vars.color.borderBright },
});
export const chipWarn = style({ color: vars.color.warning, borderColor: vars.color.warning });
