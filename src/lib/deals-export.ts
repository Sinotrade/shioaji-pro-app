// src/lib/deals-export.ts — 匯出成交明細 CSV（#334）
//
// 來源是委託 tab 已有的委託列（台股 Trade、美股 H 帳戶 Trade）裡的
// status.deals：一筆成交一列，依成交時間排序。只含本 App 目前查到的
// 委託（當日），不另外查歷史。
// 檔案是 UTF-8 加 BOM，Excel 直接開中文不亂碼；欄名用繁體中文。
// 存檔：桌面版開 Tauri 存檔對話框，網頁版走瀏覽器下載（同 heatmap-export）。

import { isOddLot, lotLabel } from './odd-lot';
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

/** 本機時間 YYYY-MM-DD HH:mm:ss */
export function fmtDealTime(ms: number | null): string {
    if (ms === null) return '';
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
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

/** 台股委託列（已依帳戶範圍與市場篩選）展開成一筆成交一列 */
export function twDealRows(
    trades: readonly { t: Trade; market: 'S' | 'F'; account: DealExportAccount | null }[],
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
                name: t.contract.name ?? '',
                action: t.order.action === 'Buy' ? '買' : '賣',
                price: String(d.price),
                quantity: String(d.quantity),
                unit,
                currency: 'TWD',
                detail: twDetail(t),
                ordno: t.order.ordno ?? '',
                seqno: t.order.seqno ?? '',
                dealSeq: d.seq ?? '',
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
        for (const d of t.status.deals ?? []) {
            if (!d.quantity || Number(d.quantity) === 0) continue;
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
                dealSeq: d.seq ?? '',
            });
        }
    }
    return out;
}

/** 依成交時間由早到晚；沒有時間的放最後 */
export function sortDeals(rows: DealExportRow[]): DealExportRow[] {
    return [...rows].sort((a, b) => (a.tsMs ?? Infinity) - (b.tsMs ?? Infinity));
}

const HEADERS = ['成交時間', '市場', '帳號', '代碼', '名稱', '買賣', '成交價', '成交數量', '單位', '幣別', '委託類別', '委託書號', '委託序號', '成交序號'];

/** CSV 欄位：含逗號、引號、換行時加引號；開頭是 = + - @ 的文字前置 ' 防 Excel 公式注入 */
export function csvCell(v: string): string {
    let s = v;
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 產生 CSV 文字（含 UTF-8 BOM，CRLF 換行） */
export function buildDealsCsv(rows: readonly DealExportRow[]): string {
    const lines = [HEADERS.join(',')];
    for (const r of rows) {
        lines.push([
            fmtDealTime(r.tsMs), r.market, r.account, r.code, r.name, r.action,
            r.price, r.quantity, r.unit, r.currency, r.detail, r.ordno, r.seqno, r.dealSeq,
        ].map(csvCell).join(','));
    }
    return `﻿${lines.join('\r\n')}\r\n`;
}

export function dealsFileName(at: Date): string {
    return `成交明細-${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}.csv`;
}

/** 存檔：桌面版開存檔對話框；網頁版直接下載。使用者取消回傳 null */
export async function saveDealsCsv(csv: string, fileName: string): Promise<string | null> {
    if (isTauri) {
        const { save } = await import('@tauri-apps/plugin-dialog');
        const path = await save({
            title: '匯出成交明細',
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
