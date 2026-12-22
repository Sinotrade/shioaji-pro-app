// src/lib/contracts-cache.ts — global contract cache for pinned panels.
// Resolves Contract V2 identities and exposes a useSyncExternalStore hook.

import { useSyncExternalStore } from 'react';
import { noteContractRefreshFailure } from './contract-refresh-log';
import { limitsCurrent } from './limit-state';
import { resolveContract } from './shioaji';
import { registerCodeAlias } from './stream';
import { prefetchTickBands } from './tick-bands';
import type { ContractInfo, SecurityType } from './types/contract';
import { contractLinkKey, isUsKey, parseContractLinkKey } from './contract-key';
import { resolveUsContract } from './us/us-contracts';
import { resolveUsIndexContract } from './us/us-indices';

// 期權合約一進 cache 就預取級距表 — 面板首次渲染（要等行情快照）前
// bands 已就緒，render 期的 lazy prefetch 只是最後防線
function prefetchBands(c: ContractInfo) {
    if (
        (c.security_type === 'FUT' || c.security_type === 'OPT') &&
        c.tick_rule
    ) {
        prefetchTickBands(c.tick_rule, c.security_type);
    }
}

const cache = new Map<string, ContractInfo>();
// Preserve code-only consumers while typed lookups can retain colliding codes.
const typedCache = new Map<string, ContractInfo>();
const pending = new Map<string, { task: Promise<ContractInfo>; since: number }>();
/** A lookup unanswered for this long is not joined any more: the next caller sends a new one. */
const PENDING_JOIN_MS = 9_000;
const listeners = new Set<() => void>();

function emit() {
    listeners.forEach((l) => l());
}

function typedKey(code: string, type: SecurityType | undefined) {
    return `${type ?? 'AUTO'}:${code}`;
}

/** 只憑代碼查權證時拿不到詳細資料（要先知道標的）：名稱是代碼，參考價、漲跌停、日期都是空的 */
const bareWarrant = (c: ContractInfo) => c.security_type === 'WRT' && (!c.name || c.name === c.code) && !c.update_date && !c.reference && !c.limit_up;

/** 查到的權證沒有詳細資料、但之前已經從權證搜尋拿到過：留著名稱、標的等資料，只更新識別欄位。
 * 參考價與漲跌停每天不同：不是今天的就清掉（當成不知道），不能拿昨天的來限制今天的價格 */
export function keepWarrantDetails(contract: ContractInfo): ContractInfo {
    if (!bareWarrant(contract)) return contract;
    const known = typedCache.get(typedKey(contract.code, 'WRT'));
    if (!known || bareWarrant(known)) return contract;
    const kept = { ...known, exchange: contract.exchange, target_code: contract.target_code };
    return limitsCurrent(known, Date.now()) ? kept : { ...kept, reference: 0, limit_up: 0, limit_down: 0 };
}

/** 回傳實際存下來的那一份 */
function rememberContract(found: ContractInfo, requestedCode = found.code): ContractInfo {
    const contract = keepWarrantDetails(found);
    // 美股只存 `US:CODE`（指數 `US:IND:CODE`）：不可佔用裸代碼，否則台股同名代碼會解析成美股
    if (contract.region === 'US') {
        cache.set(contractLinkKey(contract), contract);
        return contract;
    }
    cache.set(requestedCode, contract);
    cache.set(contract.code, contract);
    typedCache.set(typedKey(requestedCode, contract.security_type), contract);
    typedCache.set(typedKey(contract.code, contract.security_type), contract);
    return contract;
}

async function resolveTypedContract(code: string, type?: SecurityType) {
    const contract = await resolveContract(code, type);
    if (type && contract.security_type !== type) {
        throw new Error(`商品 ${code} 的型別不是 ${type}，未使用此合約`);
    }
    return contract;
}

/** code 可以是台股裸代碼或美股 `US:CODE` */
export function getCachedContract(code: string): ContractInfo | undefined {
    return cache.get(code);
}

export function primeContract(contract: ContractInfo) {
    rememberContract(contract);
    if (contract.target_code) {
        registerCodeAlias(contract.target_code, contract.code);
    }
    prefetchBands(contract);
    emit();
}

/** 重讀時同時送出的查詢數 */
const REFRESH_AT_ONCE = 8;
const refreshSeq = new Map<string, number>();
let refreshes = 0;

/** 內容一樣就留著原本的物件：連線一重連就重讀，圖表不必因此重載歷史 */
const sameContract = (a: ContractInfo, b: ContractInfo) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 重新讀取這個視窗用到的商品；`only` 只讀這幾個。
 * 讀不到的留著原本的內容、不再試，只記一行紀錄（每次重讀、同一種原因一行；不含商品與帳號）。
 * 404 是下市、到期的商品，不記。有紀錄不代表值是舊的：之後的重讀可能已經讀到。
 */
export async function refreshCachedContracts(
    securityType?: SecurityType,
    only?: ReadonlySet<string>,
    logged = new Set<string>(),
): Promise<void> {
    const targets = new Map<string, ContractInfo>();
    for (const contract of typedCache.values()) {
        if (securityType && contract.security_type !== securityType) continue;
        if (only && !only.has(typedKey(contract.code, contract.security_type))) continue;
        targets.set(
            typedKey(contract.code, contract.security_type),
            contract,
        );
    }
    // 第一次查詢還在路上的，回來的可能是異動前的資料：讀完再讀一次
    if (!only) {
        for (const { task } of pending.values()) {
            void task.then(c => {
                if (c.region === 'US' || (securityType && c.security_type !== securityType)) return;
                return refreshCachedContracts(undefined, new Set([typedKey(c.code, c.security_type)]), logged);
            }).catch(() => undefined);
        }
    }
    if (targets.size === 0) return;
    const seq = ++refreshes;
    for (const key of targets.keys()) refreshSeq.set(key, seq);

    const targetList = [...targets.values()];
    // 讀到一個就換一個：其中一個卡住，不會讓其他商品跟著用舊的漲跌停
    const apply = (previous: ContractInfo, result: PromiseSettledResult<ContractInfo>) => {
        if (result.status !== 'fulfilled') {
            const error = result.reason as { status?: unknown; name?: unknown } | null;
            if (error?.status === 404) return;
            const line = `type=${previous.security_type} status=${error?.status ?? 'none'} error=${error?.name ?? 'unknown'}`;
            if (!logged.has(line)) noteContractRefreshFailure(line);
            logged.add(line);
            return;
        }
        // 之後又重讀了一次：以那一次為準，晚到的舊回覆不能蓋回去
        if (refreshSeq.get(typedKey(previous.code, previous.security_type)) !== seq) return;
        const next = keepWarrantDetails(result.value);
        const held = [cache, typedCache].flatMap(entries => [...entries.values()])
            .filter(c => c.code === previous.code && c.security_type === previous.security_type);
        if (held.every(c => sameContract(c, next))) return;
        for (const entries of [cache, typedCache]) {
            for (const [key, cached] of entries) {
                if (
                    cached.code === previous.code &&
                    cached.security_type === previous.security_type
                ) {
                    entries.set(key, next);
                }
            }
        }
        typedCache.set(typedKey(next.code, next.security_type), next);
        // Refreshing a hidden type must not switch code-only panels to it.
        const current = cache.get(next.code);
        if (!current || current.security_type === previous.security_type) {
            cache.set(next.code, next);
        }
        if (next.target_code) {
            registerCodeAlias(next.target_code, next.code);
        }
        emit();
    };
    // 看過整份選擇權表的視窗可能有幾百個商品：一次最多讀幾個
    const queue = targetList.values();
    await Promise.all(Array.from({ length: Math.min(REFRESH_AT_ONCE, targetList.length) }, async () => {
        for (const previous of queue) {
            const [result] = await Promise.allSettled([resolveTypedContract(previous.code, previous.security_type ?? undefined)]);
            apply(previous, result);
        }
    }));
}

export async function ensureContract(
    code: string,
    type?: SecurityType,
): Promise<ContractInfo> {
    // 美股 key 本身帶型別（US:CODE／US:IND:CODE），只存在 cache
    const hit = type && !isUsKey(code) ? typedCache.get(typedKey(code, type)) : cache.get(code);
    if (hit) {
        if (hit.target_code) {
            registerCodeAlias(hit.target_code, hit.code);
        }
        return hit;
    }
    const pendingKey = typedKey(code, type);
    const inflight = pending.get(pendingKey);
    if (inflight && Date.now() - inflight.since < PENDING_JOIN_MS) return inflight.task;

    const task = isUsKey(code) ? (async () => {
        // 美股：商品資訊（名稱、前一日參考價、交易所），不打 region=TW 查詢
        const parsed = parseContractLinkKey(code);
        const contract = parsed.securityType === 'IND'
            ? await resolveUsIndexContract(parsed.code)
            : await resolveUsContract(parsed.code);
        rememberContract(contract);
        emit();
        return contract;
    })() : (async () => {
        // Contract V2 get() searches all security types when no type is
        // supplied, so auto-detection is one request instead of four 404s.
        const contract = rememberContract(await resolveTypedContract(code, type), code);
        if (contract.target_code) {
            registerCodeAlias(contract.target_code, contract.code);
        }
        prefetchBands(contract);
        emit();
        return contract;
    })();
    const entry = { task, since: Date.now() };
    pending.set(pendingKey, entry);
    try {
        return await task;
    } finally {
        if (pending.get(pendingKey) === entry) pending.delete(pendingKey);
    }
}

export function useContract(code: string | null): ContractInfo | undefined {
    return useSyncExternalStore(
        (l) => {
            listeners.add(l);
            return () => listeners.delete(l);
        },
        () => (code ? cache.get(code) : undefined),
    );
}
