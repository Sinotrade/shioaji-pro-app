// src/components/confirm-press.tsx — buttons of a two-step confirmation that
// stay where they are: one keeps the size of its longest wording, and presses
// right after anything changed are ignored (a double-click must never pass
// both steps, nor hit what moved under the pointer).

import { useLayoutEffect, useRef } from 'react';
import * as styles from './confirm-press.css';

export const PRESS_GUARD_MS = 500;

/** `key`: what the buttons mean now (step, busy, rows…). The returned check
 * is false for PRESS_GUARD_MS after it changed; `onMount`: also after the
 * buttons first appear. */
export function usePressGuard(key: string, onMount = false): () => boolean {
    const last = useRef(key);
    const at = useRef(Number.NEGATIVE_INFINITY);
    useLayoutEffect(() => { if (onMount) at.current = Date.now(); }, [onMount]);
    useLayoutEffect(() => {
        if (last.current === key) return;
        last.current = key;
        at.current = Date.now();
    }, [key]);
    return () => Date.now() - at.current >= PRESS_GUARD_MS;
}

/** `label`, in the space of the longest of `all` (every wording it can have). */
export function StableLabel({ label, all, className = styles.stack }: { label: string; all: readonly string[]; className?: string }) {
    return (
        <span className={className}>
            <span className={styles.shown}>{label}</span>
            {all.map((text, i) => <span key={i} aria-hidden className={styles.size} data-size={text} />)}
        </span>
    );
}
