// src/lib/chart-price-format.ts — K 線／走勢價格軸的小數位數
//
// 台股照 lightweight-charts 預設（2 位、minMove 0.01）；美股跟著價位：
// 1 美元以上 2 位、未滿 1 美元 4 位（與報價板、五檔一致）。同一個圖表元件
// 會換商品（美股 → 台股、0.8 → 1.2 美元），所以每次載入與每筆成交都要依
// 「目前商品 + 目前價格」重新決定，不能只在美股歷史載入成功時設一次。

import type { ContractBase, Region } from './types/contract';
import { usPriceDecimals } from './us/decimal';
import { formatToTick, tickSizeFor } from './utils/ticksize';

export interface ChartDigitsPriceFormat {
    type: 'price';
    precision: number;
    minMove: number;
}

export type ChartPriceFormat =
    | ChartDigitsPriceFormat
    // 台股期權與股票的 K 線（#422）：價格軸、十字線與委託線標籤都吸到跳動點顯示
    | { type: 'custom'; minMove: number; formatter: (price: number) => string };

const TW_DIGITS = 2;

export function chartPriceDigits(contract: { region?: Region | string } | null | undefined, price?: number | null): number {
    if (contract?.region !== 'US') return TW_DIGITS;
    // 還沒有價格（空圖）先用 2 位，第一筆成交或參考價到了再換
    return price !== null && price !== undefined && Number.isFinite(price) && price > 0 ? usPriceDecimals(price) : TW_DIGITS;
}

export function chartPriceFormat(contract: { region?: Region | string } | null | undefined, price?: number | null): ChartDigitsPriceFormat {
    const precision = chartPriceDigits(contract, price);
    // 10 ** -4 在部分 Node 版本是 0.00009999…；用字串轉回來才是精確的 0.0001
    return { type: 'price', precision, minMove: Number((1 / 10 ** precision).toFixed(precision)) };
}

// 呼叫端傳整個 contract；這裡只看這幾欄，其餘（tick、tick_rule…）交給 tickSizeFor
type FormatContract = { region?: Region | string; code?: string; security_type?: string };

/**
 * 依跳動點顯示的價格格式（#422）：台股期權、股票、ETF、權證有跳動點，標籤顯示可下單的價位
 * （TXF 23456、2330 千元以上跳 5）；美股照位數、指數沒有跳動點，回 null 走 chartPriceFormat。
 * 還沒有價格時也回 null（股票級距跟著價位）。minMove 用目前價位的跳動點，價格軸刻度才不會
 * 吸成重複的數字。
 */
export function chartTickPriceFormat(contract: FormatContract | null | undefined, price?: number | null): { key: string; format: ChartPriceFormat } | null {
    if (!contract || contract.region === 'US' || !contract.code || !contract.security_type || contract.security_type === 'IND') return null;
    if (price === null || price === undefined || !Number.isFinite(price) || price <= 0) return null;
    const c = contract as unknown as ContractBase;
    const tick = tickSizeFor(c, price);
    if (!Number.isFinite(tick) || tick <= 0) return null;
    return {
        key: `${c.security_type}:${c.code}:${tick}`,
        format: { type: 'custom', minMove: tick, formatter: (p: number) => formatToTick(c, p, { grouping: false }) },
    };
}

/**
 * 只在位數真的改變時才 applyOptions（逐筆成交呼叫也不會每筆重設 series）。
 * reset() 在換商品／重建 series 時呼叫，下一次 sync 一定會套用。
 * snapToTick（K 線圖，#422）：有跳動點的台股商品改用 chartTickPriceFormat。
 */
export function createPriceFormatSync(apply: (format: ChartPriceFormat) => void, opts: { snapToTick?: boolean } = {}) {
    let current: number | string | null = null;
    return {
        sync(contract: FormatContract | null | undefined, price?: number | null) {
            const tick = opts.snapToTick ? chartTickPriceFormat(contract, price) : null;
            if (tick) {
                if (tick.key === current) return;
                current = tick.key;
                apply(tick.format);
                return;
            }
            const format = chartPriceFormat(contract, price);
            if (format.precision === current) return;
            current = format.precision;
            apply(format);
        },
        reset() {
            current = null;
        },
    };
}
