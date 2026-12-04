// src/components/book-lock-label.tsx：五檔、閃電下單共用的鎖漲停／鎖跌停標示，兩個面板字樣一字不差。
// 盤中整段粗體同側色；試撮前面加報價板同款「試撮」徽章（意思和報價板一致），後面一般字重。
// 只有滑鼠提示（判定條件與聲明，AC11），不可點；不設 aria-live，報價跳動時不一直朗讀。

import type { BookLock } from '../lib/book-lock';
import { LOCK_LABEL, lockTitle, TRIAL_WORD } from '../lib/market-order-text';
import * as styles from './book-lock-label.css';
import { statusBadge } from './quote-board.css';

export function BookLockLabel({ lock }: { lock: BookLock }) {
    return (
        <span
            className={`${styles.label[lock.side]} ${lock.trial ? styles.trial : ''}`}
            title={lockTitle(lock)}
            data-testid='book-lock'
            data-lock={lock.side}
            data-trial={lock.trial || undefined}
        >
            {lock.trial && <span className={statusBadge}>{TRIAL_WORD}</span>}
            {LOCK_LABEL[lock.side]}
        </span>
    );
}
