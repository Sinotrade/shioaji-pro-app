import { globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

const NARROW = 'screen and (max-width: 640px)';

export const dialog = style({
    position: 'fixed',
    top: '50%',
    left: '50%',
    transform: 'translate(-50%, -50%)',
    width: 'min(52rem, calc(100vw - 24px))',
    maxHeight: ['min(44rem, calc(100vh - 32px))', 'min(44rem, calc(100dvh - 32px))'],
    display: 'flex',
    flexDirection: 'column',
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.lg,
    boxShadow: '0 24px 64px rgba(0, 0, 0, 0.5)',
    overflow: 'hidden',
    '@media': {
        [NARROW]: {
            width: 'calc(100vw - 16px)',
            maxHeight: ['calc(100vh - 20px)', 'calc(100dvh - 20px)'],
        },
    },
});

export const dialogExpanded = style({
    selectors: {
        '&&': {
            width: 'calc(100vw - 24px)',
            height: ['calc(100vh - 24px)', 'calc(100dvh - 24px)'],
            maxHeight: ['calc(100vh - 24px)', 'calc(100dvh - 24px)'],
        },
    },
});

export const panelShell = style({
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minHeight: 0,
    height: '100%',
    overflow: 'hidden',
    background: vars.color.panelRaised,
});

export const header = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space.sm,
    padding: `${vars.space.sm} ${vars.space.md}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

export const titleGroup = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    minWidth: 0,
});

export const titleIcon = style({
    color: vars.color.accent,
    flexShrink: 0,
});

export const titleText = style({
    fontFamily: vars.font.display,
    fontSize: '0.88rem',
    fontWeight: 600,
    color: vars.color.foreground,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
});

export const contextBadge = style({
    fontFamily: vars.font.mono,
    fontSize: '0.7rem',
    color: vars.color.mutedForeground,
    background: vars.color.muted,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '1px 6px',
    flexShrink: 0,
});

export const closeBtn = style({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '1.75rem',
    height: '1.75rem',
    padding: 0,
    flexShrink: 0,
    color: vars.color.mutedForeground,
});

export const headerActions = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.xs,
    flexShrink: 0,
});

export const headerActionBtn = style({
    selectors: {
        '&&': {
            height: '1.75rem',
            minHeight: '1.75rem',
            padding: '0 8px',
            gap: '5px',
            fontSize: '0.7rem',
            fontWeight: 500,
        },
    },
});

export const controls = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.xs,
    padding: `${vars.space.sm} ${vars.space.md}`,
    background: vars.color.panel,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

export const controlRow = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: vars.space.sm,
});

export const controlField = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '0.72rem',
    color: vars.color.mutedForeground,
});

export const selectTrigger = style({
    height: '1.75rem',
    fontSize: '0.72rem',
    minWidth: '9rem',
});

export const panelSelectTrigger = style({
    selectors: {
        '&&': {
            height: '1.65rem',
            fontSize: '0.7rem',
            minWidth: '7.5rem',
            maxWidth: '100%',
        },
    },
});

export const focusGroup = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '4px',
});

export const fibToolGroup = style({
    display: 'inline-flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '4px',
    marginLeft: 'auto',
});

export const fibActionBtn = style({
    selectors: {
        '&&': {
            gap: '4px',
            borderColor: vars.color.accent,
            color: vars.color.accent,
        },
        '&&:hover:not(:disabled)': {
            background: vars.color.accentDim,
        },
    },
});

const focusBtnBase = style({
    fontFamily: vars.font.body,
    fontSize: '0.7rem',
    padding: '2px 8px',
    height: '1.6rem',
});

export const focusBtn = styleVariants({
    normal: [focusBtnBase, { color: vars.color.mutedForeground }],
    active: [
        focusBtnBase,
        {
            selectors: {
                '&&': {
                    color: vars.color.onAccent,
                    background: vars.color.accent,
                    borderColor: vars.color.accent,
                    fontWeight: 600,
                },
            },
        },
    ],
});

export const checkboxLabel = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '0.72rem',
    color: vars.color.foreground,
    cursor: 'pointer',
    userSelect: 'none',
    selectors: {
        '&[data-disabled="true"]': {
            opacity: 0.55,
            cursor: 'not-allowed',
        },
    },
});

export const promptRow = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.xs,
    minWidth: 0,
});

export const promptInput = style({
    flex: 1,
    minWidth: 0,
    height: '1.85rem',
    padding: '0 8px',
    fontSize: '0.74rem',
    background: vars.color.inset,
});

export const providerHint = style({
    fontSize: '0.68rem',
    color: vars.color.amber,
});

export const body = style({
    flex: 1,
    minHeight: '12rem',
    overflowY: 'auto',
    padding: vars.space.md,
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
});

export const panelBody = style({
    selectors: {
        '&&': {
            minHeight: 0,
        },
    },
});

export const panelEmptyState = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
    flex: 1,
    minHeight: '8rem',
    padding: vars.space.lg,
    color: vars.color.mutedForeground,
    fontSize: '0.78rem',
    lineHeight: 1.65,
});

export const statusBar = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space.sm,
    padding: `${vars.space.sm} ${vars.space.md}`,
    borderRadius: vars.radius.md,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    fontSize: '0.75rem',
    color: vars.color.foreground,
});

export const statusLeft = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space.sm,
});

export const spinner = style({
    color: vars.color.accent,
    flexShrink: 0,
});

export const metaRow = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space.xs,
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontSize: '0.68rem',
    color: vars.color.mutedForeground,
    paddingBottom: vars.space.xs,
    borderBottom: `1px solid ${vars.color.border}`,
});

export const metaItems = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
});

export const metaActions = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
});

export const warningBox = style({
    padding: `${vars.space.xs} ${vars.space.sm}`,
    borderRadius: vars.radius.sm,
    background: vars.color.accentDim,
    border: `1px solid ${vars.color.amber}`,
    color: vars.color.amber,
    fontSize: '0.72rem',
});

export const errorBox = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.xs,
    padding: vars.space.sm,
    borderRadius: vars.radius.md,
    background: vars.color.dangerDim,
    border: `1px solid ${vars.color.danger}`,
    color: vars.color.danger,
    fontSize: '0.76rem',
});

export const errorActions = style({
    display: 'flex',
    flexWrap: 'wrap',
    gap: vars.space.xs,
    marginTop: '2px',
});

export const screenshotWrap = style({
    borderRadius: vars.radius.md,
    border: `1px solid ${vars.color.border}`,
    background: vars.color.inset,
    padding: vars.space.xs,
    overflow: 'hidden',
});

export const screenshotImg = style({
    display: 'block',
    width: '100%',
    maxHeight: '16rem',
    objectFit: 'contain',
    borderRadius: vars.radius.sm,
});

export const emptyState = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '10rem',
    color: vars.color.mutedForeground,
    fontSize: '0.78rem',
});

export const briefList = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
    padding: vars.space.md,
    borderRadius: vars.radius.md,
    background: vars.color.panel,
    border: `1px solid ${vars.color.border}`,
});

export const briefRow = style({
    display: 'flex',
    alignItems: 'baseline',
    gap: vars.space.sm,
    fontSize: '0.84rem',
    lineHeight: 1.65,
    color: vars.color.foreground,
});

const briefDotBase = style({
    width: '6px',
    height: '6px',
    borderRadius: '9999px',
    flexShrink: 0,
    transform: 'translateY(-1px)',
});

export const briefDot = styleVariants({
    bull: [briefDotBase, { background: vars.color.up }],
    bear: [briefDotBase, { background: vars.color.down }],
    neutral: [briefDotBase, { background: vars.color.amber }],
});

const briefLabelBase = style({
    fontFamily: vars.font.display,
    fontWeight: 700,
    fontSize: '0.82rem',
    flexShrink: 0,
});

export const briefLabel = styleVariants({
    bull: [briefLabelBase, { color: vars.color.up }],
    bear: [briefLabelBase, { color: vars.color.down }],
    neutral: [briefLabelBase, { color: vars.color.amber }],
});

export const briefContent = style({
    flex: 1,
    minWidth: 0,
    wordBreak: 'break-word',
});

globalStyle(`${briefContent} p`, {
    margin: 0,
});
globalStyle(`${briefContent} strong`, {
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 700,
    color: vars.color.foreground,
});
globalStyle(`${briefContent} code`, {
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontSize: '0.78rem',
    padding: '0 4px',
    borderRadius: vars.radius.sm,
    background: vars.color.muted,
});

export const detailsToggle = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-start',
});

export const markdownBody = style({
    fontFamily: vars.font.body,
    fontSize: '0.8rem',
    lineHeight: 1.65,
    color: vars.color.foreground,
    wordBreak: 'break-word',
});

globalStyle(`${markdownBody} h1, ${markdownBody} h2, ${markdownBody} h3`, {
    fontFamily: vars.font.display,
    fontWeight: 600,
    color: vars.color.foreground,
    marginTop: '0.9em',
    marginBottom: '0.4em',
    lineHeight: 1.35,
});
globalStyle(`${markdownBody} > :first-child`, {
    marginTop: 0,
});
globalStyle(`${markdownBody} h1`, { fontSize: '0.96rem' });
globalStyle(`${markdownBody} h2`, { fontSize: '0.88rem' });
globalStyle(`${markdownBody} h3`, { fontSize: '0.82rem' });
globalStyle(`${markdownBody} p`, {
    margin: '0.45em 0',
});
globalStyle(`${markdownBody} ul, ${markdownBody} ol`, {
    margin: '0.4em 0',
    paddingLeft: '1.25rem',
});
globalStyle(`${markdownBody} li`, {
    margin: '0.25em 0',
});
globalStyle(`${markdownBody} strong`, {
    color: vars.color.accent,
    fontWeight: 600,
});
globalStyle(`${markdownBody} code`, {
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontSize: '0.75rem',
    padding: '1px 4px',
    borderRadius: vars.radius.sm,
    background: vars.color.muted,
});
globalStyle(`${markdownBody} pre`, {
    padding: vars.space.sm,
    borderRadius: vars.radius.sm,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    overflowX: 'auto',
});
globalStyle(`${markdownBody} pre code`, {
    padding: 0,
    background: 'transparent',
});
globalStyle(`${markdownBody} table`, {
    width: '100%',
    borderCollapse: 'collapse',
    margin: '0.5em 0',
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontSize: '0.73rem',
});
globalStyle(`${markdownBody} th, ${markdownBody} td`, {
    padding: '4px 8px',
    border: `1px solid ${vars.color.border}`,
    textAlign: 'left',
});
globalStyle(`${markdownBody} th`, {
    background: vars.color.muted,
    fontWeight: 600,
});
globalStyle(`${markdownBody} blockquote`, {
    margin: '0.5em 0',
    paddingLeft: vars.space.sm,
    borderLeft: `3px solid ${vars.color.accent}`,
    color: vars.color.mutedForeground,
});

export const footer = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space.sm,
    padding: `${vars.space.xs} ${vars.space.md}`,
    borderTop: `1px solid ${vars.color.border}`,
    background: vars.color.panel,
    fontSize: '0.68rem',
    color: vars.color.mutedForeground,
    flexShrink: 0,
});

export const expandedBody = style({});

globalStyle(`${expandedBody} ${briefList}`, {
    padding: vars.space.lg,
    gap: vars.space.md,
});

globalStyle(`${expandedBody} ${briefRow}`, {
    fontSize: '1.02rem',
    lineHeight: 1.75,
});

globalStyle(`${expandedBody} ${briefLabel.bull}, ${expandedBody} ${briefLabel.bear}, ${expandedBody} ${briefLabel.neutral}`, {
    fontSize: '1rem',
});

globalStyle(`${expandedBody} ${markdownBody}`, {
    fontSize: '0.94rem',
    lineHeight: 1.75,
});

globalStyle(`${expandedBody} ${screenshotImg}`, {
    maxHeight: '34rem',
});

export const fibCard = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: `${vars.space.sm} ${vars.space.md}`,
    borderRadius: vars.radius.md,
    background: vars.color.panel,
    border: `1px solid ${vars.color.border}`,
});

export const fibCardHeader = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space.xs,
});

export const fibCardTitle = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontFamily: vars.font.display,
    fontSize: '0.78rem',
    fontWeight: 600,
    color: vars.color.foreground,
});

const fibTrendBadgeBase = style({
    fontFamily: vars.font.mono,
    fontSize: '0.68rem',
    fontWeight: 600,
    padding: '1px 6px',
    borderRadius: vars.radius.sm,
    background: vars.color.muted,
    border: `1px solid ${vars.color.border}`,
});

export const fibTrendBadge = styleVariants({
    up: [fibTrendBadgeBase, { color: vars.color.up, borderColor: vars.color.up }],
    down: [fibTrendBadgeBase, { color: vars.color.down, borderColor: vars.color.down }],
});

export const fibCardActions = style({
    display: 'inline-flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '4px',
});

export const fibAnchorRow = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontSize: '0.76rem',
    color: vars.color.foreground,
});

export const fibLevelsRow = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontSize: '0.72rem',
    color: vars.color.mutedForeground,
});

export const fibReason = style({
    fontSize: '0.74rem',
    color: vars.color.mutedForeground,
    lineHeight: 1.5,
});

const fibStatusBase = style({
    padding: `${vars.space.xs} ${vars.space.sm}`,
    borderRadius: vars.radius.sm,
    fontSize: '0.72rem',
    lineHeight: 1.5,
});

export const fibStatus = styleVariants({
    applied: [
        fibStatusBase,
        {
            background: vars.color.accentDim,
            border: `1px solid ${vars.color.accent}`,
            color: vars.color.foreground,
        },
    ],
    cleared: [
        fibStatusBase,
        {
            background: vars.color.muted,
            border: `1px solid ${vars.color.border}`,
            color: vars.color.mutedForeground,
        },
    ],
    warn: [
        fibStatusBase,
        {
            background: vars.color.inset,
            border: `1px solid ${vars.color.amber}`,
            color: vars.color.amber,
        },
    ],
});

export const tabsBar = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space.xs,
    padding: `${vars.space.xs} ${vars.space.md}`,
    background: vars.color.panel,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

export const tabsGroup = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
});

const tabBtnBase = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    height: '1.7rem',
    padding: '0 10px',
    borderRadius: vars.radius.sm,
    border: `1px solid transparent`,
    background: 'transparent',
    fontFamily: vars.font.body,
    fontSize: '0.73rem',
    fontWeight: 500,
    cursor: 'pointer',
    transition: 'background 0.15s ease, color 0.15s ease, border-color 0.15s ease',
});

export const tabBtn = styleVariants({
    normal: [
        tabBtnBase,
        {
            color: vars.color.mutedForeground,
            ':hover': {
                background: vars.color.muted,
                color: vars.color.foreground,
            },
        },
    ],
    active: [
        tabBtnBase,
        {
            background: vars.color.accentDim,
            borderColor: vars.color.accent,
            color: vars.color.foreground,
            fontWeight: 600,
        },
    ],
});

export const tabBadge = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontSize: '0.66rem',
    lineHeight: 1.2,
    padding: '1px 5px',
    borderRadius: '9999px',
    background: vars.color.muted,
    border: `1px solid ${vars.color.border}`,
    color: vars.color.mutedForeground,
});

export const savedBadge = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '2px 7px',
    borderRadius: vars.radius.sm,
    background: vars.color.successDim,
    border: `1px solid ${vars.color.success}`,
    color: vars.color.success,
    fontFamily: vars.font.body,
    fontSize: '0.68rem',
    fontWeight: 600,
});

export const starBtnActive = style({
    selectors: {
        '&&': {
            borderColor: vars.color.amber,
            color: vars.color.amber,
            background: vars.color.accentDim,
        },
    },
});

export const noteCard = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: `${vars.space.sm} ${vars.space.md}`,
    borderRadius: vars.radius.md,
    background: vars.color.panel,
    border: `1px solid ${vars.color.border}`,
});

export const noteHeader = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space.xs,
});

export const noteTitle = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    fontFamily: vars.font.display,
    fontSize: '0.75rem',
    fontWeight: 600,
    color: vars.color.foreground,
});

export const noteHint = style({
    fontSize: '0.68rem',
    color: vars.color.mutedForeground,
});

export const noteTextarea = style({
    selectors: {
        '&&': {
            minHeight: '3.75rem',
            maxHeight: '10rem',
            width: '100%',
            padding: `${vars.space.xs} ${vars.space.sm}`,
            background: vars.color.inset,
            borderColor: vars.color.borderBright,
            fontSize: '0.76rem',
            lineHeight: 1.5,
            resize: 'vertical',
        },
    },
});

export const noteFooter = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space.xs,
    flexWrap: 'wrap',
});

export const noteStatusOk = style({
    fontSize: '0.7rem',
    color: vars.color.success,
});

export const noteStatusErr = style({
    fontSize: '0.7rem',
    color: vars.color.danger,
});

export const emptyWrap = style({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: vars.space.md,
    minHeight: '10rem',
    padding: `${vars.space.md} 0`,
});

export const emptyText = style({
    color: vars.color.mutedForeground,
    fontSize: '0.78rem',
    textAlign: 'center',
});

export const lastRecordCard = style({
    width: '100%',
    maxWidth: '34rem',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: `${vars.space.sm} ${vars.space.md}`,
    borderRadius: vars.radius.md,
    background: vars.color.panel,
    border: `1px solid ${vars.color.borderBright}`,
});

export const lastRecordHeader = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space.xs,
    fontSize: '0.72rem',
    color: vars.color.mutedForeground,
});

export const lastRecordTitle = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontWeight: 600,
    color: vars.color.foreground,
});

export const lastRecordSummary = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.xs,
    fontSize: '0.78rem',
    color: vars.color.foreground,
    lineHeight: 1.5,
    minWidth: 0,
});

export const lastRecordSummaryText = style({
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
    flex: 1,
});

export const historyFilters = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    padding: `${vars.space.sm} ${vars.space.md}`,
    background: vars.color.panel,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

export const historySearchWrap = style({
    position: 'relative',
    flex: '1 1 11rem',
    minWidth: '8rem',
});

export const historySearchInput = style({
    selectors: {
        '&&': {
            height: '1.7rem',
            padding: '0 8px',
            fontSize: '0.72rem',
            background: vars.color.inset,
        },
    },
});

export const historyList = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.xs,
});

export const historyCard = style({
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: vars.space.sm,
    padding: `${vars.space.sm} ${vars.space.md}`,
    borderRadius: vars.radius.md,
    background: vars.color.panel,
    border: `1px solid ${vars.color.border}`,
    transition: 'border-color 0.15s ease, background 0.15s ease',
    ':hover': {
        borderColor: vars.color.borderBright,
        background: vars.color.panelRaised,
    },
});

export const historyCardMain = style({
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: 0,
    border: 'none',
    background: 'transparent',
    textAlign: 'left',
    color: 'inherit',
    cursor: 'pointer',
});

export const historyCardTop = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    minWidth: 0,
});

export const historySymbol = style({
    fontFamily: vars.font.display,
    fontSize: '0.78rem',
    fontWeight: 600,
    color: vars.color.foreground,
});

export const historyTime = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontSize: '0.68rem',
    color: vars.color.mutedForeground,
});

export const historySummary = style({
    fontSize: '0.76rem',
    lineHeight: 1.45,
    color: vars.color.foreground,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: '100%',
});

export const historyNotePreview = style({
    fontSize: '0.7rem',
    color: vars.color.mutedForeground,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: '100%',
});

export const historyCardActions = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    flexShrink: 0,
});

export const historyIconTag = style({
    display: 'inline-flex',
    alignItems: 'center',
    color: vars.color.mutedForeground,
});

export const detailTopBar = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space.xs,
    padding: `${vars.space.xs} ${vars.space.md}`,
    background: vars.color.panel,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

export const detailTopLeft = style({
    display: 'inline-flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    minWidth: 0,
});

export const detailPromptBox = style({
    padding: `${vars.space.xs} ${vars.space.sm}`,
    borderRadius: vars.radius.sm,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    fontSize: '0.74rem',
    color: vars.color.mutedForeground,
    lineHeight: 1.5,
});

export const fibMismatchHint = style({
    fontSize: '0.7rem',
    color: vars.color.mutedForeground,
    lineHeight: 1.4,
});
