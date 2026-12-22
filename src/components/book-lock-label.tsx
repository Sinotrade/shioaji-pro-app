// src/components/book-lock-label.tsx：五檔、閃電下單共用的鎖漲停／鎖跌停標示，兩個面板字樣一字不差。
// 用共用標籤 tag（UI-KIT-1）：鎖漲停 up、鎖跌停 down；試撮前面加 warning 色的「試撮」徽章（意思和報價板一致）。
// 只有滑鼠提示（判定條件與聲明，AC11），不可點；不設 aria-live，報價跳動時不一直朗讀。

import type { BookLock } from '../lib/book-lock';
import { LOCK_LABEL, lockTitle, TRIAL_LOCK_NOTE, TRIAL_WORD } from '../lib/market-order-text';
import { tag } from './controls.css';
import * as styles from './book-lock-label.css';

/** 試撮徽章（和報價板同字同色） */
export function TrialBadge({ title = TRIAL_LOCK_NOTE }: { title?: string }) {
    return <span className={`${tag({ tone: 'warning' })} ${styles.inline}`} title={title}>{TRIAL_WORD}</span>;
}

export function BookLockLabel({ lock }: { lock: BookLock }) {
    return (
        <span
            className={styles.group}
            title={lockTitle(lock)}
            data-testid='book-lock'
            data-lock={lock.side}
            data-trial={lock.trial || undefined}
        >
            {lock.trial && <TrialBadge title={lockTitle(lock)} />}
            <span className={`${tag({ tone: lock.side })} ${styles.inline}`}>{LOCK_LABEL[lock.side]}</span>
        </span>
    );
}
