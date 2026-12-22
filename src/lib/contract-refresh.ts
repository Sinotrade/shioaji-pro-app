// src/lib/contract-refresh.ts — 商品異動、重新連線、伺服器維護後，重讀這個視窗用到的商品（#660）
//
// 期貨的參考價與漲跌停在夜盤前會換（指數期貨約 14:42、其他約 17:10）。商品快取是每個視窗各一份，
// 所以主視窗與每個彈出視窗都要自己重讀。讀不到的不再試，等下一次通知；原因記在 contracts-cache。

import { refreshCachedContracts } from './contracts-cache';
import { onContractEvent } from './stream';
import type { SecurityType } from './types/contract';

/** 換檔時同類商品會連續通知好幾次，合併成一次 */
const SETTLE_MS = 250;

let stop: (() => void) | undefined;

export function startContractRefresh(): () => void {
    if (stop) return stop;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let type: SecurityType | null | undefined;

    const off = onContractEvent(event => {
        if (!event.base_changed && !event.info_changed) return;
        const next = event.security_type as SecurityType | null;
        type = settle === undefined || type === next ? next : null;
        clearTimeout(settle);
        settle = setTimeout(() => {
            settle = undefined;
            void refreshCachedContracts(type ?? undefined);
        }, SETTLE_MS);
    });
    stop = () => {
        off();
        clearTimeout(settle);
        stop = undefined;
    };
    return stop;
}
