// src/lib/utils/ticksize.ts — TW market tick sizes
//
// 期權（FUT/OPT）級距不寫死：以 server tick-bands API 為權威（skill 紀律
// 「Do not hard-code futures tick sizes」）— tick_rule 命名的級距表由
// lib/tick-bands 快取，尚未載入時 fallback 到 contract.tick。現貨（STK/
// ETF）交易所級距表 server 不提供，維持本地表。

import { isWarrantContract } from '../contract-market';
import { bandTickFor, prefetchTickBands } from '../tick-bands';
import type { ContractBase, ContractInfo } from '../types/contract';
import { usRoundToTick, usStepPrice, usTickSize } from '../us/us-tick';

// 有 info metadata（tick_rule/tick）時走 server 級距；仍接受只有
// ContractBase 的呼叫端（metadata 缺席 → 走舊 fallback）
type TickContract = ContractBase &
    Partial<Pick<ContractInfo, 'tick_rule' | 'tick' | 'underlying_kind'>>;

// TWSE/TPEX equities
function stockTick(price: number): number {
    if (price < 10) return 0.01;
    if (price < 50) return 0.05;
    if (price < 100) return 0.1;
    if (price < 500) return 0.5;
    if (price < 1000) return 1;
    return 5;
}

// 權證有自己的升降單位，不是股票的表（docs/qa/warrant-rules.md）：
// TWSE《認購（售）權證買賣辦法》第 6 條；櫃買「上櫃有價證券交易系統簡介」
// 權證升降單位表級距相同。例如 5–10 元股票 0.01、權證 0.05
function warrantTick(price: number): number {
    if (price < 5) return 0.01;
    if (price < 10) return 0.05;
    if (price < 50) return 0.1;
    if (price < 100) return 0.5;
    if (price < 500) return 1;
    return 5;
}

// ETFs (codes starting with 00)
function etfTick(price: number): number {
    return price < 50 ? 0.01 : 0.05;
}

// 美股（Reg NMS 612）：級距規則只在 lib/us/us-tick 一處
function usTick(price: number): number {
    return Number(usTickSize(String(Math.abs(price))));
}

// 美股走 decimal 字串運算（us-tick），不合法或 ≤ 0 時回 null 讓呼叫端走通用路徑
function usNumber(v: string | null): number | null {
    if (v === null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

export function tickSizeFor(contract: TickContract, price: number): number {
    if (contract.region === 'US') return usTick(price);
    const st = contract.security_type;
    if (st === 'FUT' || st === 'OPT') {
        // banded 商品（個股期 tw_stock_fut_price_band、TXO premium band
        // 等）：查 server 級距表；未載入先預取（冪等），本輪先走 fallback
        if (contract.tick_rule) {
            prefetchTickBands(contract.tick_rule, st);
            const bt = bandTickFor(contract.tick_rule, price);
            if (bt !== undefined) return bt;
        }
        // fixed basis（指數期等）或 bands 尚未載入：server 給的 tick
        //（banded 商品的 tick 為參考價所在 band，帶內正確）
        const t = Number(contract.tick);
        if (Number.isFinite(t) && t > 0) return t;
        // 無 metadata 的舊資料最後防線
        if (st === 'OPT') return price >= 10 ? 1 : 0.1;
        return contract.underlying_kind === 'S' ? stockTick(price) : 1;
    }
    // 權證（含 SDK 1.7 以前標成 STK 的權證代號）走權證級距
    if (isWarrantContract(contract)) return warrantTick(price);
    if (contract.code.startsWith('00')) return etfTick(price);
    return stockTick(price);
}

/**
 * 跳動點固定的期權（指數期等：沒有 tick_rule、server 給了 tick）的跳動點；其他商品回 null。
 * 這種商品可以直接乘，不用一檔一檔走（台指一檔 1 點，百分比換算動輒上萬檔）
 */
export function fixedTickOf(contract: TickContract): number | null {
    if (contract.region === 'US' || contract.tick_rule) return null;
    if (contract.security_type !== 'FUT' && contract.security_type !== 'OPT') return null;
    const t = Number(contract.tick);
    return Number.isFinite(t) && t > 0 ? t : null;
}

export function roundToTick(contract: TickContract, price: number): number {
    if (contract.region === 'US' && Number.isFinite(price)) {
        const us = usNumber(usRoundToTick(String(price)));
        if (us !== null) return us;
    }
    const tick = tickSizeFor(contract, price);
    const rounded = Math.round(price / tick) * tick;
    // avoid float dust (0.1 steps)；小數位數跟著級距（至少 2 位，台股行為不變）
    return Number(rounded.toFixed(Math.max(2, tickDecimals(tick))));
}

export function stepPrice(
    contract: TickContract,
    price: number,
    steps: number,
): number {
    if (contract.region === 'US' && Number.isSafeInteger(steps)) {
        const us = usNumber(usStepPrice(String(price), steps));
        if (us !== null) return us;
    }
    // 跳動點固定：結果同一檔一檔走（tickSizeFor 每一步都回同一個 tick）
    const fixed = fixedTickOf(contract);
    if (fixed !== null && Number.isSafeInteger(steps) && steps !== 0) return Number((price + steps * fixed).toFixed(Math.max(2, tickDecimals(fixed))));
    let p = price;
    for (let i = 0; i < Math.abs(steps); i++) {
        const tick = tickSizeFor(contract, steps > 0 ? p : p - 0.0001);
        p = Number((p + (steps > 0 ? tick : -tick)).toFixed(Math.max(2, tickDecimals(tick))));
    }
    return p;
}

// 價格級距的小數位數（1 → 0、0.05 → 2、0.1 → 1）
export function tickDecimals(tick: number): number {
    if (!Number.isFinite(tick) || tick <= 0) return 2;
    const s = String(tick);
    const exp = /e-(\d+)$/.exec(s);
    if (exp) return Number(exp[1]);
    const i = s.indexOf('.');
    return i < 0 ? 0 : Math.min(8, s.length - i - 1);
}

// 依商品的跳動價位顯示價格（畫圖標籤、設定視窗）：先吸附到級距再依級距
// 的小數位數格式化 — TXF（1 點）顯示 48,692，不是 48692.46。存的原始值
// 不變，只影響顯示。`at` 是決定級距的價位（量測點數用起點價），預設同 price。
export function formatToTick(
    contract: TickContract,
    price: number,
    opts: { grouping?: boolean; at?: number } = {},
): string {
    if (!Number.isFinite(price)) return '—';
    const tick = tickSizeFor(contract, Math.abs(opts.at ?? price));
    const decimals = tickDecimals(tick);
    const rounded = Math.round(price / tick) * tick;
    return rounded.toLocaleString('en-US', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
        useGrouping: opts.grouping ?? true,
    });
}
