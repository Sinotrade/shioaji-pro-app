// src/components/fit-vol.tsx：窄欄的量（閃電下單、五檔）。全部寫法都放進盒子，CSS 容器查詢只留第一個
// 放得下的（完整 → 萬 → …，見 lib/vol-fit.ts），絕不顯示被切掉位數的數字。不是完整數字時，
// 那段字的 tooltip 寫完整數字（買量 102,529 張）；完整數字不加 tooltip，滑過去仍是格子本身的提示。

import { fmtInt } from '../lib/utils/format';
import { volFit } from '../lib/vol-fit';
import * as styles from './fit-vol.css';

// 不支援容器查詢（Safari 15 以前）時只剩完整數字、放不下從右邊省略：完整數字也要有提示
const NO_CONTAINER_QUERY = typeof CSS !== 'undefined' && !CSS.supports('container-type', 'inline-size');

export function FitVol({ value, align, label, unit, tip: tipText, hug = false, compact = false, className }: {
    /** undefined＝空格子（盒子照樣佔位） */
    value: number | undefined;
    /** 零股的股數：一萬以上照原本一律寫萬（見 lib/vol-fit.ts） */
    compact?: boolean;
    /** 數字靠哪一邊（靠右的買量格放不下時，原本被切掉的就是最高位） */
    align: 'start' | 'end';
    /** 縮寫時 tooltip 的名稱與單位：「買量 102,529 張」 */
    label: string;
    unit: string;
    /** 縮寫時改用這段 tooltip（合計要同時寫出其中的市價委託量，和格子本身的提示一致） */
    tip?: string;
    /** 盒子寬＝完整數字寬，放不下才縮（前面有「Σ賣 」這類字、要貼著數字時用） */
    hug?: boolean;
    /** 格子本身就是盒子時（五檔的量欄）加上格子的樣式 */
    className?: string;
}) {
    const cls = [styles.fitBoxAlign[align], hug ? styles.hug : '', className ?? ''].filter(Boolean).join(' ');
    if (value === undefined) return <span className={cls} />;
    const full = fmtInt(value);
    const tip = tipText ?? `${label} ${full} ${unit}`;
    const cands = volFit(value, compact);
    const last = cands.length - 1;
    return (
        // 多 1px：版面取整後盒子不會比完整數字窄一點點，害完整數字被換掉。
        // 那 1px 用負邊界抵掉（靠右的抵在前面、靠左的抵在後面）：旁邊的字（Σ賣）與價差位置和原本一樣
        <span className={cls} style={hug ? { width: `calc(${cands[0]!.ch}ch + 1px)`, [align === 'end' ? 'marginInlineStart' : 'marginInlineEnd']: '-1px' } : undefined}>
            <span className={styles.fit}>
                {cands.map((c, i) => (
                    <span
                        key={c.text}
                        // 寫法 i：盒子放得下它才顯示（fitMin）、放得下前一個就讓給前一個（fitMax）；「…」只有 fitMax
                        className={[i < last ? styles.fitMin[c.ch] : '', i > 0 ? `${styles.fitMax[cands[i - 1]!.ch]} ${styles.fitAlt}` : ''].filter(Boolean).join(' ')}
                        title={c.text === full && !NO_CONTAINER_QUERY ? undefined : tip}
                    >
                        {c.text}
                    </span>
                ))}
            </span>
        </span>
    );
}
