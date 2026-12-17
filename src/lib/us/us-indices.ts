// src/lib/us/us-indices.ts — 美股指數（SDK 1.8.1 起，NASDAQ 34 檔）清單、搜尋與商品資訊
//
// - 清單：GET /data/contracts?security_type=IND&region=US（34 筆，一次載入）。
// - 名稱與參考價：GET /data/contracts/{code}/info?region=US&security_type=IND
//   （dataset US/IND，和台股 TW/IND 同形狀；reference＝前一交易日收盤）。
//   指數代碼可能和個股相同（COMP 也是 NYSE 個股），所以快取和個股分開存。
// - 連動 key 是 `US:IND:CODE`（contract-key.ts）。
// - 舊 sidecar（< 1.8.1）清單失敗或為空 → 視為不支援，搜尋不列美股指數。

import { getApiBase } from '../runtime';
import { todayStr } from '../utils/date';
const normalizeSearch = (value: string) => value.normalize('NFKC').replace(/[\s\-]/g, '').toUpperCase();
import { fetchUsIndexInfo, fetchUsIndexList } from './us-api';
import { isUsIndexExchange } from '../contract-key';
import type { ContractInfo } from '../types/contract';
import type { UsContractRecord } from '../types/us';

export { isUsIndexExchange };

/**
 * 搜尋用的中文名稱與別名（只用來找，畫面名稱用 /info 的英文名稱）。
 * 只列常用的幾檔；不在伺服器清單裡的代碼不會出現在搜尋結果。
 */
export const US_INDEX_ALIASES: Readonly<Record<string, readonly string[]>> = {
    COMP: ['那斯達克綜合指數', '那斯達克', '納斯達克', '納指', 'NASDAQ'],
    NDX: ['那斯達克100', '納斯達克100', '納指100', 'NASDAQ100'],
    SOX: ['費城半導體', '費半'],
    NBI: ['那斯達克生技', '生技指數'],
    BKX: ['KBW銀行'],
};

const INFO_STORAGE_KEY = 'sj-pro-us-index-info:v1';

export interface UsIndexSummary {
    code: string;
    exchange: string;
    name?: string;
    /** 前一交易日收盤（漲跌基準） */
    reference?: number;
    /** 美東交易日 */
    updateDate?: string;
    fetchedOn: string;
}

type ListState =
    | { status: 'idle' }
    | { status: 'loading'; promise: Promise<void> }
    | { status: 'ready'; codes: string[]; byCode: Map<string, UsContractRecord> }
    | { status: 'unsupported' };

let listBase = '';
let list: ListState = { status: 'idle' };
const listeners = new Set<() => void>();
let version = 0;
const emit = () => { version++; listeners.forEach(l => l()); };

export function usIndicesVersion(): number {
    return version;
}

export function subscribeUsIndices(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

function currentList(): ListState {
    const base = getApiBase();
    if (base !== listBase) {
        listBase = base;
        list = { status: 'idle' };
    }
    return list;
}

export function usIndexCatalogStatus(): 'idle' | 'loading' | 'ready' | 'unsupported' {
    return currentList().status;
}

/** 載入指數清單（每個伺服器位址一次）；失敗或空清單 → unsupported */
export function ensureUsIndices(): Promise<void> {
    const state = currentList();
    if (state.status === 'loading') return state.promise;
    if (state.status === 'ready' || state.status === 'unsupported') return Promise.resolve();
    const base = listBase;
    const promise = fetchUsIndexList().then(res => {
        if (base !== getApiBase()) return;
        const rows = (res?.contracts ?? []).filter(r => r && typeof r.code === 'string' && r.code
            && (r.region === undefined || r.region === 'US')
            && (r.security_type === undefined || r.security_type === 'IND'));
        if (!rows.length) { list = { status: 'unsupported' }; return; }
        const byCode = new Map<string, UsContractRecord>();
        for (const r of rows) byCode.set(r.code.toUpperCase(), r);
        // 保留伺服器順序（COMP、NDX 在前），搜尋排序另外算
        list = { status: 'ready', codes: [...byCode.keys()], byCode };
    }, () => {
        if (base !== getApiBase()) return;
        list = { status: 'unsupported' };
    }).finally(emit);
    list = { status: 'loading', promise };
    emit();
    return promise;
}

export function getUsIndexRecord(code: string): UsContractRecord | undefined {
    const state = currentList();
    return state.status === 'ready' ? state.byCode.get(code.trim().toUpperCase()) : undefined;
}

/** 測試用 */
export function setUsIndicesForTest(rows: UsContractRecord[] | null) {
    listBase = getApiBase();
    if (!rows) { list = { status: 'unsupported' }; emit(); return; }
    const byCode = new Map(rows.map(r => [r.code.toUpperCase(), r] as const));
    list = { status: 'ready', codes: [...byCode.keys()], byCode };
    emit();
}

export function resetUsIndicesForTest() {
    listBase = '';
    list = { status: 'idle' };
    infoMemory = null;
    inflight.clear();
}

/**
 * 指數搜尋：代碼前綴、英文名稱（info 快取有的話）、中文別名。
 * 完全相同的代碼或別名排第一，其餘照伺服器順序。清單未載入回空陣列。
 */
export function searchUsIndices(query: string, limit = 4): UsContractRecord[] {
    const state = currentList();
    if (state.status !== 'ready') return [];
    const needle = normalizeSearch(query);
    // 純數字是台股代碼（0050、2330），不找美股指數（NDX 的別名含 100）
    if (!needle || /^\d+$/.test(needle)) return [];
    // 中文只比完整別名或至少 3 字的開頭，不做子字串：半導體、銀行、生技這類台股泛稱不帶出美股指數
    const cjk = /[^\x00-\x7F]/.test(needle);
    const upper = query.trim().toUpperCase();
    const scored: { code: string; score: number; order: number }[] = [];
    state.codes.forEach((code, order) => {
        const names = [...(US_INDEX_ALIASES[code] ?? []), readInfoCache()[code]?.name ?? '']
            .filter(Boolean).map(normalizeSearch);
        let score = Infinity;
        if (code === upper || names.includes(needle)) score = 0;
        else if (code.startsWith(upper) || ((!cjk || needle.length >= 3) && names.some(n => n.startsWith(needle)))) score = 1;
        else if (!cjk && needle.length >= 2 && names.some(n => n.includes(needle))) score = 2;
        if (Number.isFinite(score)) scored.push({ code, score, order });
    });
    scored.sort((a, b) => a.score - b.score || a.order - b.order);
    return scored.slice(0, limit).map(s => state.byCode.get(s.code)!);
}

// ---- 商品資訊（每天查一次，localStorage 快取） ----

let infoMemory: Record<string, UsIndexSummary> | null = null;

function readInfoCache(): Record<string, UsIndexSummary> {
    if (infoMemory) return infoMemory;
    try {
        const raw = localStorage.getItem(INFO_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) as unknown : null;
        infoMemory = parsed && typeof parsed === 'object' ? parsed as Record<string, UsIndexSummary> : {};
    } catch {
        infoMemory = {};
    }
    return infoMemory;
}

function writeInfoCache(entry: UsIndexSummary) {
    infoMemory = { ...readInfoCache(), [entry.code]: entry };
    try { localStorage.setItem(INFO_STORAGE_KEY, JSON.stringify(infoMemory)); } catch { /* 只留記憶體 */ }
}

/** 今天查過的指數資訊（同步讀） */
export function cachedUsIndexInfo(code: string): UsIndexSummary | undefined {
    const entry = readInfoCache()[code.trim().toUpperCase()];
    return entry && entry.fetchedOn === todayStr() ? entry : undefined;
}

/** 目前知道的指數名稱（不論查詢日） */
export function usIndexName(code: string): string | undefined {
    return readInfoCache()[code.trim().toUpperCase()]?.name || undefined;
}

const inflight = new Map<string, Promise<UsIndexSummary>>();

export function loadUsIndexInfo(code: string, opts: { force?: boolean } = {}): Promise<UsIndexSummary> {
    const c = code.trim().toUpperCase();
    if (!opts.force) {
        const cached = cachedUsIndexInfo(c);
        if (cached) return Promise.resolve(cached);
    }
    const existing = inflight.get(c);
    if (existing) return existing;
    const promise = fetchUsIndexInfo(c).then(info => {
        if (info.security_type && info.security_type !== 'IND') throw new Error(`${c} 不是美股指數`);
        const ref = info.reference === null || info.reference === undefined ? NaN : Number(info.reference);
        const summary: UsIndexSummary = {
            code: (info.code ?? c).toUpperCase(),
            exchange: info.exchange ?? 'NASDAQ',
            name: info.name ?? undefined,
            reference: Number.isFinite(ref) ? ref : undefined,
            updateDate: (info as { update_date?: string | null }).update_date ?? undefined,
            fetchedOn: todayStr(),
        };
        writeInfoCache(summary);
        emit();
        return summary;
    }).finally(() => { inflight.delete(c); });
    inflight.set(c, promise);
    return promise;
}

/** 美股指數的 ContractInfo：region US、security_type IND、不可下單（沒有漲跌停、幣別 USD） */
export function toUsIndexContractInfo(code: string, info?: UsIndexSummary, record?: Pick<UsContractRecord, 'exchange'> | null): ContractInfo {
    const c = code.trim().toUpperCase();
    const exchange = (info?.exchange ?? record?.exchange ?? 'NASDAQ').toUpperCase();
    return {
        region: 'US',
        exchange: (isUsIndexExchange(exchange) ? exchange : 'NASDAQ') as ContractInfo['exchange'],
        code: c,
        security_type: 'IND',
        target_code: null,
        name: info?.name || usIndexName(c) || c,
        currency: 'USD',
        limit_up: 0,
        limit_down: 0,
        reference: info?.reference ?? 0,
        day_trade: '',
        update_date: info?.updateDate ?? info?.fetchedOn ?? '',
        category: '',
        margin_trading_balance: 0,
        short_selling_balance: 0,
    };
}

/** 依代碼解析美股指數；清單裡沒有、info 也查不到就拒絕 */
export async function resolveUsIndexContract(code: string): Promise<ContractInfo> {
    const c = code.trim().toUpperCase();
    if (!c) throw new Error('美股指數代碼是空的');
    await ensureUsIndices().catch(() => undefined);
    const record = getUsIndexRecord(c);
    let info: UsIndexSummary | undefined;
    try {
        info = await loadUsIndexInfo(c);
    } catch (error) {
        if (!record) throw error;
    }
    return toUsIndexContractInfo(c, info, record);
}
