// src/lib/contract-refresh.ts — 商品異動、重新連線、伺服器維護後，重讀這個視窗用到的商品（#660）
//
// 期貨的參考價與漲跌停在夜盤前會換（指數期貨約 14:42、其他約 17:10）。商品快取是每個視窗各一份，
// 所以主視窗與每個彈出視窗都要自己重讀。讀不到的隔一段時間再試，不留著舊值等下一次通知。

import { refreshCachedContracts } from './contracts-cache';
import { onContractEvent } from './stream';
import type { SecurityType } from './types/contract';

/** 換檔時同類商品會連續通知好幾次，合併成一次 */
const SETTLE_MS = 250;
const RETRY_MS = [2_000, 5_000, 15_000, 30_000, 60_000] as const;
/** 伺服器一直讀不到就停（約 10 分鐘）；重新連線時會再整批重讀 */
const MAX_RETRIES = 12;

let stop: (() => void) | undefined;

export function startContractRefresh(): () => void {
    if (stop) return stop;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let type: SecurityType | null | undefined;
    let attempt = 0;
    let stopped = false;
    const missing = new Set<string>();

    const run = async (securityType?: SecurityType, only?: ReadonlySet<string>) => {
        // 這次會重讀的先移出，沒讀到再放回；別類商品沒讀到的不動，照原本的時間再試
        for (const key of [...missing]) if (!securityType || key.startsWith(`${securityType}:`)) missing.delete(key);
        again(await refreshCachedContracts(securityType, only, again));
    };
    const again = (failed: string[]) => {
        for (const key of failed) missing.add(key);
        if (stopped || retry !== undefined || !missing.size || attempt >= MAX_RETRIES) return;
        retry = setTimeout(() => {
            retry = undefined;
            void run(undefined, new Set(missing));
        }, RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]);
        attempt += 1;
    };

    const off = onContractEvent(event => {
        if (!event.base_changed && !event.info_changed) return;
        const next = event.security_type as SecurityType | null;
        type = settle === undefined || type === next ? next : null;
        clearTimeout(settle);
        settle = setTimeout(() => {
            settle = undefined;
            attempt = 0;
            void run(type ?? undefined);
        }, SETTLE_MS);
    });
    stop = () => {
        stopped = true;
        off();
        clearTimeout(settle);
        clearTimeout(retry);
        stop = undefined;
    };
    return stop;
}
