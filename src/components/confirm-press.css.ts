// src/components/confirm-press.css.ts — a label that reserves its longest wording.

import { style } from '@vanilla-extract/css';

export const stack = style({ display: 'inline-grid', justifyItems: 'center', alignItems: 'center' });
export const shown = style({ gridArea: '1 / 1' });
/** Takes the place of a wording not shown now; drawn from the attribute, so
 * it is no text for screen readers, search or copy. */
export const size = style({
    gridArea: '1 / 1',
    visibility: 'hidden',
    pointerEvents: 'none',
    '::after': { content: 'attr(data-size)' },
});
