// src/components/pasted-code-notice.tsx — 在程式碼編輯器貼上程式碼時的提醒
//（自訂指標、回測策略共用）。貼上一次就留著，直到編輯器關閉。

import { TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import * as styles from './pasted-code-notice.css';

export function usePastedCodeNotice(): { onPaste: () => void; notice: ReactNode } {
    const [pasted, setPasted] = useState(false);
    return {
        onPaste: () => setPasted(true),
        notice: pasted ? (
            <div className={styles.box} role='status'>
                <TriangleAlert size={16} className={styles.icon} aria-hidden />
                <div>
                    <div className={styles.title}>你貼上了程式碼，請先確認來源可信</div>
                    程式碼只能用 K 棒做計算，不能連線、讀你的資料或下單。但結果可能算錯或刻意誤導，看不懂的程式碼不要拿來做交易判斷。
                </div>
            </div>
        ) : null,
    };
}
