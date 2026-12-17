// src/lib/realized-cost.ts — 已實現損益的手續費、交易稅與淨損益（#405）
//
// SDK 1.8.1 的 list_profit_loss：期貨／選擇權列（FutureProfitLoss）帶 fee、tax，
// 證券列（StockProfitLoss）只有 pnl，不分列手續費與交易稅。
// 期貨淨損益＝pnl − fee − tax（pnl 視為平倉毛損益）；證券列沒有成本欄位，回 null，
// 畫面沿用券商回傳的損益，不自行估算。

import type { FutureProfitLoss, ProfitLoss } from './shioaji';

export interface RealizedCost {
    fee: number;
    tax: number;
    net: number;
}

const amount = (v: unknown): number => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return Number.isFinite(n) ? n : 0;
};

/** 期貨列才有 fee／tax；證券列（有 dseq）回 null */
export function realizedCost(row: ProfitLoss): RealizedCost | null {
    if ('dseq' in row) return null;
    const f = row as FutureProfitLoss;
    if (!('fee' in f) && !('tax' in f)) return null;
    const fee = Math.abs(amount(f.fee));
    const tax = Math.abs(amount(f.tax));
    return { fee, tax, net: amount(f.pnl) - fee - tax };
}

export interface RealizedCostTotal {
    fee: number;
    tax: number;
    /** 有手續費／稅欄位的列數（期貨列） */
    rows: number;
}

/** 合計期貨列的手續費與稅；沒有期貨列時 rows=0 */
export function realizedCostTotal(rows: readonly ProfitLoss[]): RealizedCostTotal {
    let fee = 0;
    let tax = 0;
    let n = 0;
    for (const r of rows) {
        const c = realizedCost(r);
        if (!c) continue;
        fee += c.fee;
        tax += c.tax;
        n++;
    }
    return { fee, tax, rows: n };
}

export const NET_PNL_HINT =
    '淨損益＝損益扣除期貨／選擇權的手續費與期交稅。證券損益沿用券商回傳金額（券商未分列證券的手續費與交易稅）。';
