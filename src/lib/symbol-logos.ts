// src/lib/symbol-logos.ts — 公司標誌（shioaji-data 的 tw/logos、us/logos 索引）。
//
// - 索引經 company-data 共用讀取器取得（sha256 驗證、IndexedDB 快取），畫面上有要顯示標誌的
//   台股或美股時才讀那一份；圖檔是 128px 的正方形 PNG，檔名就是內容的雜湊。
// - 讀不到索引、沒有這檔的標誌（ETF、權證、期權、指數）時回傳 null，畫面顯示名稱第一個字。

import { useEffect, useSyncExternalStore } from 'react';
import { companyData, LOGO_BASE_URL, MANIFEST_TTL_MS, OFFLINE_RETRY_MS, type CompanyDataClient } from './company-data';

type Region = 'tw' | 'us';
type LogoContract = { code: string; region?: string | null; security_type?: string | null };
type Source = Pick<CompanyDataClient, 'getDataset'>;

const HASH = /^[0-9a-f]{64}$/;
const listeners = new Set<() => void>();
const empty = () => ({ sha: '', logos: new Map<string, string>(), nextCheckAt: 0, loading: false, users: 0, failures: 0 });
let regions = { tw: empty(), us: empty() };
let source: Source = companyData;

function regionOf(c: LogoContract): Region | null {
    // 期權、權證的代碼不是公司；指數代碼會和股票撞號
    if (c.security_type !== 'STK') return null;
    return c.region === 'US' ? 'us' : 'tw';
}

async function load(region: Region) {
    const state = regions[region];
    if (state.loading || Date.now() < state.nextCheckAt) return;
    state.loading = true;
    try {
        const { data, meta } = await source.getDataset(`${region}/logos`);
        if (meta.sha256 !== state.sha) {
            const logos = new Map<string, string>();
            for (const row of Array.isArray(data) ? data : []) {
                if (typeof row?.code === 'string' && HASH.test(row.png ?? '')) logos.set(row.code, `${LOGO_BASE_URL}png/${row.png}.png`);
            }
            state.logos = logos;
            state.sha = meta.sha256;
            listeners.forEach(fn => fn());
        }
        state.nextCheckAt = Date.now() + MANIFEST_TTL_MS;
        if (meta.stale) retryLater(region);
        else state.failures = 0;
    } catch {
        retryLater(region);
    } finally {
        state.loading = false;
    }
}

// 清單一直開著時不會有新的列掛載，所以要自己重試；間隔 1、2、4、8 分，最多 10 分，
// 索引和 manifest 對不上時才不會每分鐘重抓整份
function retryLater(region: Region) {
    const state = regions[region];
    const wait = Math.min(OFFLINE_RETRY_MS * 2 ** state.failures++, MANIFEST_TTL_MS);
    state.nextCheckAt = Date.now() + wait;
    setTimeout(() => {
        if (regions[region] !== state || !state.users) return;
        state.nextCheckAt = 0;
        void load(region);
    }, wait);
}

function subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

/** 這檔商品的標誌網址；還沒讀到或沒有標誌時是 null */
export function useSymbolLogo(contract: LogoContract): string | null {
    const region = regionOf(contract);
    useEffect(() => {
        if (!region) return;
        const state = regions[region];
        state.users++;
        void load(region);
        return () => { state.users--; };
    }, [region]);
    return useSyncExternalStore(subscribe, () => region && (regions[region].logos.get(contract.code) ?? null));
}

/** 測試用：換掉讀取器並清空已載入的索引 */
export function setSymbolLogosSourceForTest(client: Source | null) {
    source = client ?? companyData;
    regions = { tw: empty(), us: empty() };
}
