// src/lib/realized-cost.ts — 已實現損益的手續費、交易稅與淨損益（#405）
//
// SDK 1.8.1 的 list_profit_loss／list_profit_loss_summary：期貨／選擇權列
// （FutureProfitLoss、FutureProfitLossSummary）帶 fee、tax，證券列只有 pnl，
// 不分列手續費與交易稅。期貨 pnl 是平倉毛損益（官方文件範例：TXO 131→126、
// 3 口 × 50 = −750 即 pnl，另列手續費與稅），淨損益＝pnl − fee − tax。
// 證券列不自行估算，畫面沿用券商回傳的損益。
// fee／tax 缺值或不是數字時回 null（缺資料和「確定是 0」不同），畫面顯示 —。

export interface RealizedCost {
    fee: number;
    tax: number;
    net: number;
}

const finite = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return Number.isFinite(n) ? n : null;
};

/** 期貨／選擇權一列的手續費、稅與淨損益；任一欄缺值回 null */
export function futuresCost(row: { pnl: unknown; fee?: unknown; tax?: unknown }): RealizedCost | null {
    const fee = finite(row.fee);
    const tax = finite(row.tax);
    const pnl = finite(row.pnl);
    if (fee === null || tax === null || pnl === null) return null;
    return { fee: Math.abs(fee), tax: Math.abs(tax), net: pnl - Math.abs(fee) - Math.abs(tax) };
}

export interface RealizedCostTotal {
    fee: number;
    tax: number;
    /** 有完整手續費／稅的期貨列數 */
    rows: number;
    /** 缺手續費或稅的期貨列數：大於 0 時合計不完整，不顯示淨損益 */
    missing: number;
}

export const EMPTY_COST: RealizedCostTotal = { fee: 0, tax: 0, rows: 0, missing: 0 };

/** 合計期貨／選擇權列（呼叫端只傳期貨帳戶的列） */
export function futuresCostTotal(rows: readonly { pnl: unknown; fee?: unknown; tax?: unknown }[]): RealizedCostTotal {
    const out = { ...EMPTY_COST };
    for (const r of rows) {
        const c = futuresCost(r);
        if (!c) {
            out.missing++;
            continue;
        }
        out.fee += c.fee;
        out.tax += c.tax;
        out.rows++;
    }
    return out;
}

export function addCost(a: RealizedCostTotal, b: RealizedCostTotal): RealizedCostTotal {
    return { fee: a.fee + b.fee, tax: a.tax + b.tax, rows: a.rows + b.rows, missing: a.missing + b.missing };
}

/** 摘要的淨損益標籤：含證券時講明只扣了期權費稅 */
export function netLabel(hasStock: boolean): string {
    return hasStock ? '扣期權費稅後' : '淨損益';
}
