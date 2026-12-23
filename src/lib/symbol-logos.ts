// src/lib/symbol-logos.ts — 商品標誌（shioaji-data 的 tw、us、indexes、derivatives 四份 logos 索引）。
//
// - 索引經 company-data 共用讀取器取得（sha256 驗證、IndexedDB 快取），畫面上有要顯示標誌的
//   台股、美股、指數或期權時才讀那一份；圖檔是 128px 的正方形 PNG，檔名就是內容的雜湊。
// - 期權依商品代碼（前三碼）對應，各月份、近月次月、履約價共用一張圖；個股期權的圖就是標的的圖。
// - 讀不到索引（較早的資料沒有 indexes、derivatives）、沒有這檔的標誌時回傳 null，畫面顯示名稱第一個字。

import { useEffect, useSyncExternalStore } from 'react';
import { companyData, LOGO_BASE_URL, MANIFEST_TTL_MS, OFFLINE_RETRY_MS, type CompanyDataClient } from './company-data';

type Group = 'tw' | 'us' | 'indexes' | 'derivatives';
type LogoContract = { code: string; region?: string | null; exchange?: string | null; security_type?: string | null; root?: string | null };
type Source = Pick<CompanyDataClient, 'getDataset'>;

const HASH = /^[0-9a-f]{64}$/;
const listeners = new Set<() => void>();
const empty = () => ({ sha: '', logos: new Map<string, string>(), nextCheckAt: 0, loading: false, users: 0, failures: 0 });
const allEmpty = () => ({ tw: empty(), us: empty(), indexes: empty(), derivatives: empty() });
let groups = allEmpty();
let source: Source = companyData;

/** 哪一份索引、索引裡的哪一筆。權證的代碼不是公司；指數代碼會和股票撞號（美股 COMP、INDS） */
function lookupOf(c: LogoContract): { group: Group; key: string } | null {
    const region = c.region || 'TW';
    switch (c.security_type) {
        case 'STK': return { group: region === 'US' ? 'us' : 'tw', key: c.code };
        case 'IND': return { group: 'indexes', key: `${region}.${c.exchange}.${c.code}` };
        case 'FUT': case 'OPT':
            return region === 'TW' ? { group: 'derivatives', key: `${c.security_type}.${c.root || c.code.slice(0, 3)}` } : null;
        default: return null;
    }
}
type Row = { code?: unknown; root?: unknown; kind?: unknown; region?: unknown; exchange?: unknown; png?: string | null } | null;
function keyOf(group: Group, row: Row): string | null {
    if (group === 'derivatives') {
        const type = row?.kind === 'futures' ? 'FUT' : row?.kind === 'option' ? 'OPT' : null;
        return type && typeof row?.root === 'string' ? `${type}.${row.root}` : null;
    }
    if (typeof row?.code !== 'string') return null;
    return group === 'indexes' ? `${row.region}.${row.exchange}.${row.code}` : row.code;
}

async function load(group: Group) {
    const state = groups[group];
    if (state.loading || Date.now() < state.nextCheckAt) return;
    state.loading = true;
    try {
        const { data, meta } = await source.getDataset(`${group}/logos`);
        if (meta.sha256 !== state.sha) {
            const logos = new Map<string, string>();
            for (const row of (Array.isArray(data) ? data : []) as Row[]) {
                const key = keyOf(group, row);
                if (key && HASH.test(row?.png ?? '')) logos.set(key, `${LOGO_BASE_URL}png/${row!.png}.png`);
            }
            state.logos = logos;
            state.sha = meta.sha256;
            listeners.forEach(fn => fn());
        }
        state.nextCheckAt = Date.now() + MANIFEST_TTL_MS;
        if (meta.stale) retryLater(group);
        else state.failures = 0;
    } catch {
        retryLater(group);
    } finally {
        state.loading = false;
    }
}

// 清單一直開著時不會有新的列掛載，所以要自己重試；間隔 1、2、4、8 分，最多 10 分，
// 索引和 manifest 對不上時才不會每分鐘重抓整份
function retryLater(group: Group) {
    const state = groups[group];
    const wait = Math.min(OFFLINE_RETRY_MS * 2 ** state.failures++, MANIFEST_TTL_MS);
    state.nextCheckAt = Date.now() + wait;
    setTimeout(() => {
        if (groups[group] !== state || !state.users) return;
        state.nextCheckAt = 0;
        void load(group);
    }, wait);
}

function subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

/** 這檔商品的標誌網址；還沒讀到或沒有標誌時是 null */
export function useSymbolLogo(contract: LogoContract): string | null {
    const found = lookupOf(contract);
    const group = found?.group;
    useEffect(() => {
        if (!group) return;
        const state = groups[group];
        state.users++;
        void load(group);
        return () => { state.users--; };
    }, [group]);
    return useSyncExternalStore(subscribe, () => found && (groups[found.group].logos.get(found.key) ?? null));
}

/** 測試用：換掉讀取器並清空已載入的索引 */
export function setSymbolLogosSourceForTest(client: Source | null) {
    source = client ?? companyData;
    groups = allEmpty();
}
