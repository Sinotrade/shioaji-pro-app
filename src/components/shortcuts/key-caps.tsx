// src/components/shortcuts/key-caps.tsx — 鍵帽（設定 → 快捷鍵、快捷鍵一覽共用）

import { Fragment } from 'react';
import { keyCaps, type Platform } from '../../lib/shortcuts/keys';
import * as css from './shortcuts.css';

/** 沒有按鍵時寫「未設定」；有兩個按鍵時中間寫「或」 */
export function KeyCaps({ keys, platform }: { keys: readonly string[]; platform: Platform }) {
    if (!keys.length) return <span className={css.unset}>未設定</span>;
    return (
        <span className={css.keys}>
            {keys.map((chord, i) => (
                <Fragment key={chord}>
                    {i > 0 && <span className={css.or}>或</span>}
                    {keyCaps(chord, platform).map((cap, j) => <kbd key={j} className={css.cap}>{cap}</kbd>)}
                </Fragment>
            ))}
        </span>
    );
}
