// src/components/market-bar.tsx — index / futures basis strip in the header

import { useCallback } from 'react';
import { confirmEmpty, noRows, useReloadAfterQuotaReset } from '../lib/quote-quota';
import { useQuery } from '../hooks/use-query';
import { useQuote } from '../hooks/use-stream';
import { ensureContract } from '../lib/contracts-cache';
import { useHeaderItems } from '../lib/header-items';
import { fetchSnapshots } from '../lib/shioaji';
import type { Snapshot } from '../lib/types/market';
import { fmtPct, fmtPrice, fmtSigned } from '../lib/utils/format';
import * as styles from './hud-header.css';
import * as panel from './panel.css';

export function MarketBar() {
    // 頂欄自訂：加權/基差 chips 可各自關閉（settings → 外觀 → 頂欄顯示）
    const headerItems = useHeaderItems();
    if (!headerItems.marketIndex && !headerItems.marketBasis) return null;
    return <VisibleMarketBar />;
}
function VisibleMarketBar() {
    const headerItems = useHeaderItems();
    const { data, error, refresh } = useQuery<Snapshot[]>(
        useCallback(async () => {
            const contracts = await Promise.all([
                ensureContract('IX0001', 'IND'),
                ensureContract('TXFR1', 'FUT'),
            ]);
            return confirmEmpty(fetchSnapshots(contracts), noRows);
        }, []),
        'header-market-snapshots',
    );
    useReloadAfterQuotaReset(error, () => void refresh());
    const indexLive = useQuote('IX0001');
    const txfLive = useQuote('TXFR1');

    const indexSnap = data?.find((s) => s.code === 'IX0001');
    const txfSnap = data?.find((s) => s.code !== 'IX0001');
    const indexClose = indexLive?.index
        ? Number(indexLive.index.close)
        : indexSnap?.close;
    const indexReference = indexLive?.index
        ? Number(indexLive.index.reference)
        : indexSnap
          ? indexSnap.close - indexSnap.change_price
          : undefined;
    const indexChange =
        indexClose !== undefined && indexReference !== undefined
            ? indexClose - indexReference
            : undefined;
    const indexPct =
        indexChange !== undefined && indexReference
            ? (indexChange / indexReference) * 100
            : indexSnap?.change_rate;
    const txfClose = txfLive?.tick
        ? Number(txfLive.tick.close)
        : txfSnap?.close;
    const basis =
        indexClose !== undefined && txfClose !== undefined
            ? txfClose - indexClose
            : undefined;

    if (!headerItems.marketIndex && !headerItems.marketBasis) return null;
    if (indexClose === undefined) return null;
    const dir =
        indexChange === undefined || indexChange === 0
            ? 'flat'
            : indexChange > 0
              ? 'up'
              : 'down';
    const basisDir =
        basis === undefined || basis === 0 ? 'flat' : basis > 0 ? 'up' : 'down';

    return (
        <>
            {headerItems.marketIndex && (
                <div className={`${styles.chip} ${styles.infoAutoHide.last}`}>
                    <span className={styles.chipLabel}>加權</span>
                    <span className={`${panel.dirText[dir]} ${styles.liveNumber.index}`}>
                        {fmtPrice(indexClose)} {fmtPct(indexPct)}
                    </span>
                </div>
            )}
            {headerItems.marketBasis && basis !== undefined && (
                <div
                    className={`${styles.chip} ${styles.infoAutoHide.first}`}
                    title='台指期 − 加權指數（價差）'
                >
                    <span className={styles.chipLabel}>基差</span>
                    <span className={`${panel.dirText[basisDir]} ${styles.liveNumber.basis}`}>
                        {fmtSigned(basis, 0)}
                    </span>
                </div>
            )}
        </>
    );
}
