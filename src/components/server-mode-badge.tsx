// src/components/server-mode-badge.tsx — 頂列的環境徽章。
// 一律跟著共用的伺服器資訊（server-info-store，與送單閘門同一份）：同一位址的
// 伺服器換成另一個模式時馬上換；還不知道時寫「環境未確認」，不沿用上一次的模式。

import { externalServerLabel, useServerAttachment } from '../lib/server-adoption';
import { useServerInfo } from '../lib/server-info-store';
import * as styles from './hud-header.css';

export const MODE_UNKNOWN_TEXT = '環境未確認';
export const MODE_UNKNOWN_TITLE = '還不知道目前連到模擬還是正式環境；連上伺服器後會自動更新';

export function ServerModeBadge() {
    const simulation = useServerInfo()?.simulation;
    const attachment = useServerAttachment();
    // #285: a server another program started is labelled as such
    const external = attachment.kind === 'external' ? attachment : null;
    const known = typeof simulation === 'boolean';
    const title = [known ? null : MODE_UNKNOWN_TITLE, external ? externalServerLabel(external, simulation) : null].filter(Boolean).join('\n');
    return (
        <span
            className={!known ? styles.unknownModeBadge : simulation ? styles.simBadge : styles.prodBadge}
            title={title || undefined}
        >
            {!known ? MODE_UNKNOWN_TEXT : simulation ? '模擬環境' : '正式環境'}
            {external && <span className={styles.externalTag}>· 外部伺服器</span>}
        </span>
    );
}
