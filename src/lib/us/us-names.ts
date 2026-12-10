// src/lib/us/us-names.ts — 美股名稱搜尋（用公司英文名、中文名找代碼）
//
// 美股清單（us-contracts.ts）只有代碼與交易所，SDK 沒有名稱表，名稱要逐檔查 info。
// 名稱來源分兩份：
// - 中文名與別名：shioaji-data 的 us/company_info、us/etf_info（經 company-data 共用讀取器，
//   manifest sha256 沒變就不重新下載；離線或讀取失敗時只是查不到中文名，不跳錯誤）。
//   資料裡少數 name_zh／別名是英文品牌（Meta、Google、BofA），這些併入英文比對。
// - 英文名：內建 data/us-names.json（標普 500、那斯達克 100、費城半導體成分股，加上人工挑選的
//   熱門 ETF 與 ADR）；shioaji-data 不含英文名。sidecar 之後若在清單帶上 name，這份表可以移除。
// 只做「名稱 → 代碼」的比對；命中的代碼要在美股清單內才會變成建議（product-search.ts），
// 顯示名稱仍照舊由 info 補。

import table from '../data/us-names.json';
import { normalizeStockSearchText } from '../stock-index';
import { companyData, isCompanyDataError, MANIFEST_TTL_MS, OFFLINE_RETRY_MS, type CompanyDataClient } from '../company-data';
import type { UsNameRecord } from '../company-data/types';

interface EnRow {
    code: string;
    /** 英文比對鍵：去重音、大寫、標點換空白、去掉結尾的公司後綴 */
    en: string;
    /** 同一把鍵拿掉所有空白與標點（McDonald's、T-Mobile、S&P Global 連著打也找得到） */
    enCompact: string;
    indexCount: number;
    enLength: number;
}

interface ZhRow {
    code: string;
    /** 名稱或別名（臺／台同形、大寫、去空白標點） */
    key: string;
    etf: boolean;
    indexCount: number;
}

type UsNamesClient = Pick<CompanyDataClient, 'getDataset'>;

const MIN_QUERY_LENGTH = 2;
// 中文名稱開頭相同時至少要打到 3 個字；完整名稱或別名不限長度（蘋果、美鋁、輝達）。
// 兩個字的前綴多半是泛用詞（電子、國際、美國、第一、聯合），台股、期貨名稱也有，
// 會讓美股列擠進一般的台股搜尋、還多載入一次美股清單。
const MIN_ZH_PREFIX_LENGTH = 3;
const CJK = /[一-鿿]/;
// 結尾的公司後綴：查詢與名稱表兩邊都去掉，Microsoft Corp、Apple Inc 才找得到
const SUFFIX_WORDS = new Set(['INC', 'CORP', 'CORPORATION', 'CO', 'COMPANY', 'COMPANIES', 'LTD', 'LIMITED', 'PLC', 'LLC', 'HOLDINGS', 'GROUP']);
// 連接詞：單獨輸入沒有鑑別力，不查
const STOP_WORDS = new Set(['THE', 'OF', 'AND', 'CLASS']);
const ZH_DATASETS = ['us/company_info', 'us/etf_info'] as const;

function enKey(text: string): string {
    const words = text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toUpperCase()
        .replace(/['’`]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim().split(' ');
    while (words.length && SUFFIX_WORDS.has(words[words.length - 1]!)) words.pop();
    return words.join(' ');
}
const compact = (key: string) => key.replace(/ /g, '');

function zhKey(text: string): string {
    return normalizeStockSearchText(text).replace(/[\s,.、，。·・]+/g, '');
}
const stripZhSuffix = (key: string) => key.replace(/(公司|集團)$/, '');

function enRow(code: string, name: string, indexCount: number): EnRow {
    const key = enKey(name);
    return { code, en: key, enCompact: compact(key), indexCount, enLength: name.length };
}

const indexCounts = new Map<string, number>();
let staticRows: EnRow[] | undefined;
function builtinRows(): EnRow[] {
    staticRows ??= (table.names as [string, string, number][]).map(([code, en, indexCount]) => {
        indexCounts.set(code, indexCount);
        return enRow(code, en, indexCount);
    });
    return staticRows;
}

// ---- shioaji-data 中文名 ----

let zhRows: ZhRow[] = [];
let extraEnRows: EnRow[] = [];
/** 目前索引用的資料與 sha256（依 ZH_DATASETS 順序）；sha256 沒變就不重建 */
let currentFiles: (UsNameRecord[] | null)[] = [null, null];
let loadedShas: (string | null)[] = [null, null];
let namesVersion = 0;
const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;
let nextCheckAt = 0;
let source: UsNamesClient | null = null;
let clock: () => number = () => Date.now();

function buildIndex(files: (UsNameRecord[] | null)[]) {
    builtinRows();
    const zh: ZhRow[] = [];
    const en: EnRow[] = [];
    files.forEach((records, fileIndex) => {
        const etf = ZH_DATASETS[fileIndex] === 'us/etf_info';
        for (const record of Array.isArray(records) ? records : []) {
            if (!record || typeof record.code !== 'string' || !record.code) continue;
            const code = record.code.toUpperCase();
            const indexCount = indexCounts.get(code) ?? 0;
            const names = [record.name_zh, ...(Array.isArray(record.aliases) ? record.aliases : [])];
            const seen = new Set<string>();
            for (const name of names) {
                if (typeof name !== 'string' || !name.trim()) continue;
                if (!CJK.test(name)) {
                    // 英文品牌名（Meta、Google、BofA）走英文比對
                    en.push(enRow(code, name, indexCount));
                    continue;
                }
                // ETF 名稱多半以發行商英文開頭（iShares半導體ETF），只比對整個名稱的開頭：
                // 去掉發行商後的「半導體」「人工智慧」「電動車」是台股常用的搜尋詞，不拿來比對
                const key = zhKey(name);
                if (key.length && !seen.has(key)) {
                    seen.add(key);
                    zh.push({ code, key, etf, indexCount });
                }
            }
        }
    });
    zhRows = zh;
    extraEnRows = en;
}

function publish() {
    namesVersion += 1;
    listeners.forEach(listener => listener());
}

async function loadZhNames(client: UsNamesClient): Promise<void> {
    const results = await Promise.allSettled(ZH_DATASETS.map(key => client.getDataset(key)));
    const files = results.map(result => (result.status === 'fulfilled' ? result.value : null));
    // 讀不到的那份沿用上次的內容；只有讀到的檔案 sha256 變了才重建索引
    const shas = files.map((file, i) => file?.meta.sha256 ?? loadedShas[i] ?? null);
    if (files.some(Boolean) && shas.some((sha, i) => sha !== loadedShas[i])) {
        currentFiles = files.map((file, i) => (file ? file.data : currentFiles[i] ?? null));
        loadedShas = shas;
        buildIndex(currentFiles);
        publish();
    }
    // 只有網路類的失敗才在 OFFLINE_RETRY_MS 後重試；manifest 沒列這個資料集等永久性錯誤照 TTL 再查
    const transient = results.some(result => result.status === 'rejected'
        && (!isCompanyDataError(result.reason) || result.reason.code === 'network' || result.reason.code === 'offline'));
    nextCheckAt = clock() + (transient ? OFFLINE_RETRY_MS : MANIFEST_TTL_MS);
}

/**
 * 載入（或依 manifest 檢查更新）shioaji-data 的美股中文名。
 * 同時只跑一次；成功後 MANIFEST_TTL_MS 內、失敗後 OFFLINE_RETRY_MS 內不再檢查。
 * 永遠不 reject：讀不到時中文名查不到，代碼與英文名照常。
 */
export function ensureUsNames(): Promise<void> {
    if (inflight) return inflight;
    if (clock() < nextCheckAt) return Promise.resolve();
    inflight = loadZhNames(source ?? companyData)
        .catch(() => {
            nextCheckAt = clock() + OFFLINE_RETRY_MS;
        })
        .finally(() => {
            inflight = null;
        });
    return inflight;
}

/** 中文名索引改版時通知（useProductSearch 用來重查） */
export function subscribeUsNames(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
export const usNamesVersion = () => namesVersion;

/** 測試用：換掉 shioaji-data 讀取器與時鐘，並清空已載入的中文名 */
export function setUsNamesSourceForTest(client: UsNamesClient | null, now?: () => number) {
    source = client;
    clock = now ?? (() => Date.now());
    inflight = null;
    nextCheckAt = 0;
    loadedShas = [null, null];
    currentFiles = [null, null];
    zhRows = [];
    extraEnRows = [];
}

/** 測試用：直接給中文名資料（company_info、etf_info） */
export function setUsNamesForTest(companies: UsNameRecord[], etfs: UsNameRecord[] = []) {
    currentFiles = [companies, etfs];
    loadedShas = ['test', 'test'];
    nextCheckAt = Number.POSITIVE_INFINITY;
    buildIndex(currentFiles);
    publish();
}

// ---- 比對 ----

function searchZh(text: string, accept?: (code: string) => boolean): [number, ZhRow][] {
    const key = zhKey(text);
    // 查詢結尾的「公司」「集團」可有可無（蘋果公司 → 蘋果；阿里巴巴集團本身也是別名）。
    // 只去查詢這一邊：資料裡的「台積公司」去掉後是「台積」，會讓兩字的「台積」變成完整名稱命中
    const base = stripZhSuffix(key);
    if (base.length < MIN_QUERY_LENGTH) return [];
    const best = new Map<string, [number, ZhRow]>();
    for (const row of zhRows) {
        let rank = -1;
        if (row.key === key || row.key === base) rank = 0;
        else if (key.length >= MIN_ZH_PREFIX_LENGTH && row.key.startsWith(key)) rank = 1;
        if (rank < 0 || (accept && !accept(row.code))) continue;
        const prev = best.get(row.code);
        if (!prev || rank < prev[0] || (rank === prev[0] && row.key.length < prev[1].key.length)) best.set(row.code, [rank, row]);
    }
    return [...best.values()].sort(([ra, a], [rb, b]) =>
        ra - rb || b.indexCount - a.indexCount || Number(a.etf) - Number(b.etf) || a.key.length - b.key.length || (a.code < b.code ? -1 : 1));
}

function searchEn(text: string, accept?: (code: string) => boolean): [number, EnRow][] {
    const key = enKey(text);
    if (key.length < MIN_QUERY_LENGTH || STOP_WORDS.has(key)) return [];
    const flat = compact(key);
    const best = new Map<string, [number, EnRow]>();
    for (const rows of [builtinRows(), extraEnRows]) {
        for (const row of rows) {
            let rank = -1;
            // 完整名稱相同最優先（Sea Group 排在 Seagate 前）
            if (row.en === key) rank = 0;
            else if (row.en.startsWith(key) || (flat.length >= MIN_QUERY_LENGTH && row.enCompact.startsWith(flat))) rank = 1;
            else if (` ${row.en}`.includes(` ${key}`)) rank = 2;
            if (rank < 0 || (accept && !accept(row.code))) continue;
            const prev = best.get(row.code);
            if (!prev || rank < prev[0]) best.set(row.code, [rank, row]);
        }
    }
    return [...best.values()].sort(([ra, a], [rb, b]) =>
        ra - rb || b.indexCount - a.indexCount || a.enLength - b.enLength || (a.code < b.code ? -1 : 1));
}

/**
 * 依名稱找美股代碼，由最相關到最不相關。
 * - 中文：完整名稱或別名相同（不限長度：蘋果、美鋁）優先，其次名稱開頭相同（至少 3 個字，
 *   「科技」「電子」「美國」這類兩字泛用詞不會把美股帶進台股搜尋）。中文名讀自 shioaji-data，未載入時查不到。
 * - 英文：完整名稱相同、名稱開頭相同、任一單字開頭相同，依序排列。
 * 同一級以成分指數數量多者優先；中文再以個股先於 ETF、名稱短者優先。
 * 至少 2 個字元；純數字（台股代碼）與公司後綴不查。
 * accept 在截成 limit 筆之前先過濾（呼叫端用它剔除不在美股清單內的代碼）。
 */
export function searchUsNames(query: string, limit = 4, accept?: (code: string) => boolean): string[] {
    const text = query.trim();
    if (text.length < MIN_QUERY_LENGTH || /^\d+$/.test(text)) return [];
    const hits = CJK.test(text) ? searchZh(text, accept) : searchEn(text, accept);
    return hits.slice(0, limit).map(([, row]) => row.code);
}

/** 這個輸入有沒有命中名稱（用來決定要不要去載入美股清單） */
export function hasUsNameHit(query: string): boolean {
    return searchUsNames(query, 1).length > 0;
}

/**
 * 這個輸入要不要先讀 shioaji-data 名稱：含中文字，或不是純數字的 2 字以上輸入
 * （資料裡也有英文品牌名，例如 facebook → META、bofa → BAC）。台股數字代碼不讀。
 */
export function wantsUsNameData(query: string): boolean {
    const text = query.trim();
    return CJK.test(text) || (text.length >= MIN_QUERY_LENGTH && /[A-Za-z]/.test(text));
}
