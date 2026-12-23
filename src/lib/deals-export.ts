// src/lib/deals-export.ts — 匯出成交明細 CSV（#334）
//
// 來源是委託 tab 已有的委託列（台股 Trade、美股 H 帳戶 Trade）裡的
// status.deals：一筆成交一列，依成交時間排序。只含本 App 目前查到的
// 委託（當日），不另外查歷史。
// - 成交量（deal_quantity）和明細加總對不上（明細還沒讀齊）時不匯出，免得檔案少成交
// - 美股 update_status 可能只回一筆彙總成交（seq "1"、ts 0）：照列但備註「彙總成交（均價）」
// - 成交時間固定台北時間（同圖上成交明細）
// 檔案是 UTF-8 加 BOM，Excel 直接開中文不亂碼；欄名用繁體中文。
// 代碼、書號、序號是開頭 0 的純數字時寫成 ="0050"，Excel 才不會吃掉前導 0。
// 存檔：桌面版開 Tauri 存檔對話框，網頁版走瀏覽器下載（同 heatmap-export）。

import { bookNo } from './shared-order';
import { isOddLot, lotLabel } from './odd-lot';
import { decAdd, decCompare } from './us/decimal';
import { isTauri } from './runtime';
import type { Trade } from './types/order';
import type { AccountedUsTrade } from './types/us';

export interface DealExportAccount {
    broker_id: string;
    account_id: string;
}

export interface DealExportRow {
    /** 成交時間（毫秒） */
    tsMs: number | null;
    market: '證券' | '期貨' | '美股';
    account: string;
    code: string;
    name: string;
    action: '買' | '賣';
    price: string;
    quantity: string;
    unit: '張' | '股' | '口';
    currency: string;
    detail: string;
    ordno: string;
    seqno: string;
    dealSeq: string;
    note: string;
}

/** 成交時間可能是秒、毫秒、微秒或奈秒，統一成毫秒；無效回 null */
export function dealTsMs(v: number | undefined | null): number | null {
    if (v === undefined || v === null || !Number.isFinite(v) || v <= 0) return null;
    if (v > 1e17) return v / 1e6;
    if (v > 1e14) return v / 1e3;
    if (v > 1e11) return v;
    return v * 1000;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 台北時間 YYYY-MM-DD HH:mm:ss（不受電腦時區影響） */
export function fmtDealTime(ms: number | null): string {
    if (ms === null) return '';
    return new Date(Math.floor(ms / 1000) * 1000 + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
}

/** 台股委託：成交量和明細加總對不上（明細沒讀齊）；成交量不是數字時不算 */
export function twDealsIncomplete(t: Trade): boolean {
    const deals = Array.isArray(t.status.deals) ? t.status.deals : [];
    return Number.isFinite(t.status.deal_quantity) && t.status.deal_quantity !== deals.reduce((s, d) => s + d.quantity, 0);
}

/** 美股委託：decimal 字串比對成交量與明細加總 */
export function usDealsIncomplete(t: AccountedUsTrade): boolean {
    const deals = Array.isArray(t.status.deals) ? t.status.deals : [];
    let sum: string | null = '0';
    for (const d of deals) sum = sum === null ? null : decAdd(sum, d.quantity);
    if (sum === null || !t.status.deal_quantity) return false;
    return decCompare(sum, t.status.deal_quantity) !== 0;
}

function twDetail(t: Trade): string {
    const parts: string[] = [];
    if (t.order.price_type) parts.push(t.order.price_type);
    if (t.order.order_type) parts.push(t.order.order_type);
    if (t.order.octype && t.order.octype !== 'Auto') {
        parts.push({ New: '新倉', Cover: '平倉', DayTrade: '當沖' }[t.order.octype] ?? t.order.octype);
    }
    if (t.order.order_lot && t.order.order_lot !== 'Common') parts.push(lotLabel(t.order.order_lot));
    return parts.join(' ');
}

const accountText = (a: DealExportAccount | null | undefined) =>
    a?.broker_id && a.account_id ? `${a.broker_id}-${a.account_id}` : '';

type ContractSecurityType = Trade['contract']['security_type'];

/** 補名稱用的 key：同一個代碼可能分屬不同商品類型，帶型別才不會補錯 */
export const contractNameKey = (code: string, securityType: ContractSecurityType | undefined) => `${securityType ?? ''}:${code}`;

/** 委託回來沒帶名稱的台股合約（期貨委託常見，#542），代碼＋型別不重複；匯出前用來補查合約名稱 */
export function contractsMissingName(
    trades: readonly { t: Trade }[],
): { code: string; securityType: ContractSecurityType }[] {
    const seen = new Map<string, { code: string; securityType: ContractSecurityType }>();
    for (const { t } of trades) {
        const key = contractNameKey(t.contract.code, t.contract.security_type);
        if (t.contract.name || !t.contract.code || seen.has(key)) continue;
        if (!(t.status.deals ?? []).some(d => d.quantity)) continue;
        seen.set(key, { code: t.contract.code, securityType: t.contract.security_type ?? null });
    }
    return [...seen.values()];
}

/** 查缺名稱的合約（resolve 通常是 ensureContract：快取有就直接回、沒有才查一次），結果以 contractNameKey 為 key。
 *  查不到、逾時、或只拿到代碼當名稱（權證沒進快取時的佔位）都不放進結果（CSV 留空），不讓匯出卡住 */
export async function lookupContractNames(
    missing: readonly { code: string; securityType: ContractSecurityType }[],
    resolve: (code: string, securityType: ContractSecurityType) => Promise<{ name?: string }>,
    timeoutMs = 3000,
): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    if (missing.length === 0) return names;
    const all = Promise.allSettled(missing.map(async ({ code, securityType }) => {
        const name = (await resolve(code, securityType)).name;
        if (name && name !== code) names.set(contractNameKey(code, securityType), name);
    }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([all, new Promise<void>(r => { timer = setTimeout(r, timeoutMs); })]);
    clearTimeout(timer);
    return new Map(names);
}

/** 台股委託列（已依帳戶範圍與市場篩選）展開成一筆成交一列；
 *  委託沒帶名稱時用 names（contractNameKey → 合約名稱，來自合約快取）補，查不到留空 */
export function twDealRows(
    trades: readonly { t: Trade; market: 'S' | 'F'; account: DealExportAccount | null }[],
    names?: ReadonlyMap<string, string>,
): DealExportRow[] {
    const out: DealExportRow[] = [];
    for (const { t, market, account } of trades) {
        const unit = market === 'F' ? '口' : isOddLot(t.order.order_lot) ? '股' : '張';
        for (const d of t.status.deals ?? []) {
            if (!d.quantity) continue;
            out.push({
                tsMs: dealTsMs(d.ts),
                market: market === 'F' ? '期貨' : '證券',
                account: accountText(account),
                code: t.contract.code,
                name: t.contract.name || names?.get(contractNameKey(t.contract.code, t.contract.security_type)) || '',
                action: t.order.action === 'Buy' ? '買' : '賣',
                price: String(d.price),
                quantity: String(d.quantity),
                unit,
                // 期交所也有美元計價商品：合約帶幣別就用，證券沒帶視為台幣、期貨沒帶留空
                currency: (t.contract as { currency?: string }).currency || (market === 'S' ? 'TWD' : ''),
                detail: twDetail(t),
                ordno: bookNo(t.order),
                seqno: t.order.seqno ?? '',
                dealSeq: d.seq ?? '',
                note: '',
            });
        }
    }
    return out;
}

/** 美股委託列展開；數量價格是 decimal 字串，原樣輸出不轉浮點 */
export function usDealRows(trades: readonly AccountedUsTrade[]): DealExportRow[] {
    const out: DealExportRow[] = [];
    for (const t of trades) {
        const parts: string[] = [];
        if (t.order.price_type) parts.push(t.order.price_type);
        if (t.order.time_in_force) parts.push(t.order.time_in_force);
        if (t.order.session && t.order.session !== 'Regular') parts.push(t.order.session);
        const deals = t.status.deals ?? [];
        for (const d of deals) {
            if (!d.quantity || Number(d.quantity) === 0) continue;
            // update_status 只回一筆彙總成交（seq "1"、ts 0）：價格是均價、可能含多次撮合
            const aggregate = deals.length === 1 && d.seq === '1' && !d.ts;
            out.push({
                tsMs: dealTsMs(d.ts),
                market: '美股',
                account: accountText(t.account),
                code: t.contract.code,
                name: t.contract.name ?? '',
                action: t.order.action === 'Buy' ? '買' : '賣',
                price: String(d.price),
                quantity: String(d.quantity),
                unit: '股',
                currency: t.contract.currency || t.order.currency || 'USD',
                detail: parts.join(' '),
                ordno: t.order.ordno ?? '',
                seqno: t.order.seqno ?? '',
                dealSeq: aggregate ? '' : d.seq ?? '',
                note: aggregate ? '彙總成交（均價）' : '',
            });
        }
    }
    return out;
}

/** 依成交時間由早到晚；沒有時間的放最後 */
export function sortDeals(rows: DealExportRow[]): DealExportRow[] {
    return [...rows].sort((a, b) => (a.tsMs ?? Infinity) - (b.tsMs ?? Infinity));
}

const HEADERS = ['成交時間（台北）', '市場', '帳號', '代碼', '名稱', '買賣', '成交價', '成交數量', '單位', '幣別', '委託類別', '委託書號', '委託序號', '成交序號', '備註'];

/** CSV 欄位：含逗號、引號、換行時加引號；開頭像公式的文字（含全形）前置 ' 防 Excel 公式注入，負數不動 */
export function csvCell(v: string): string {
    let s = v;
    if (/^[=+\-@\t\r\n＝＋－＠]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 識別碼欄（代碼、書號、序號）：開頭 0 或超過 15 位的純數字寫成 ="…"，Excel 才保留原字串 */
export function csvIdCell(v: string): string {
    if (/^\d+$/.test(v) && (v.length > 15 || (v.length > 1 && v.startsWith('0')))) return `="${v}"`;
    return csvCell(v);
}

/** 組 CSV 文字：UTF-8 BOM、CRLF 換行；每一格由呼叫端先經過 csvCell／csvIdCell */
export function csvText(headers: readonly string[], rows: readonly (readonly string[])[]): string {
    return `\uFEFF${[headers, ...rows].map(r => r.join(',')).join('\r\n')}\r\n`;
}

/** 產生 CSV 文字（含 UTF-8 BOM，CRLF 換行） */
export function buildDealsCsv(rows: readonly DealExportRow[]): string {
    return csvText(HEADERS, rows.map(r => [
        csvCell(fmtDealTime(r.tsMs)), csvCell(r.market), csvIdCell(r.account), csvIdCell(r.code), csvCell(r.name), csvCell(r.action),
        csvCell(r.price), csvCell(r.quantity), csvCell(r.unit), csvCell(r.currency), csvCell(r.detail),
        csvIdCell(r.ordno), csvIdCell(r.seqno), csvIdCell(r.dealSeq), csvCell(r.note),
    ]));
}

/** 匯出檔名：<名稱>-YYYYMMDD-HHmm.csv */
export function exportFileName(label: string, at: Date): string {
    return `${label}-${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}.csv`;
}

export const dealsFileName = (at: Date): string => exportFileName('成交明細', at);

export const saveDealsCsv = (csv: string, fileName: string): Promise<string | null> => saveCsv(csv, fileName, '匯出成交明細');

/** 存檔：桌面版開存檔對話框；網頁版直接下載。使用者取消回傳 null */
export async function saveCsv(csv: string, fileName: string, title: string): Promise<string | null> {
    if (isTauri) {
        const { save } = await import('@tauri-apps/plugin-dialog');
        const path = await save({
            title,
            defaultPath: fileName,
            filters: [{ name: 'CSV（Excel 可開）', extensions: ['csv'] }],
        });
        if (!path) return null;
        const { writeTextFile } = await import('@tauri-apps/plugin-fs');
        await writeTextFile(path, csv);
        return path;
    }
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    try {
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
    } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return fileName;
}
