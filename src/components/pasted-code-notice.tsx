// src/components/pasted-code-notice.tsx — 在程式碼編輯器貼上程式碼時的提醒
//（自訂指標、回測策略共用）。貼上一次就留著，直到編輯器關閉。

import { TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { icon } from './controls.css';
import * as styles from './pasted-code-notice.css';

export function usePastedCodeNotice(): { onPaste: () => void; notice: ReactNode } {
    const [pasted, setPasted] = useState(false);
    return {
        onPaste: () => setPasted(true),
        notice: pasted ? (
            <div className={styles.box} role='status'>
                <TriangleAlert className={`${icon.md} ${styles.icon}`} aria-hidden />
                <div>
                    <div className={styles.title}>貼上別人的程式碼前，請先確認來源</div>
                    它只能用 K 棒計算，不能連線或下單，但結果可能是錯的。
                </div>
            </div>
        ) : null,
    };
}
