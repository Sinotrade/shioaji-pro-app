// src/lib/utils/price-decimals.ts — 價格顯示幾位小數：照商品的跳動單位
//
// 報價板、五檔、成交明細、閃電價梯共用這一份，同一個價格在各處的文字才會相同（價梯有一個例外，見 ladderPriceDecimals）。
// 只決定畫面文字：下單、改單、刪單傳的是數值，不可以從這裡的文字換算回去。

import { bandTickFor } from '../tick-bands';
import type { ContractBase, ContractInfo } from '../types/contract';
import { usPriceDecimals } from '../us/decimal';
import { tickDecimals, tickSizeFor } from './ticksize';

/** 和 fmtPrice 一起用：fmtPrice(price, priceDecimals(contract, price))。價差用買一價決定位數 */
export function priceDecimals(contract: ContractBase, price: number): number {
    if (contract.security_type === 'IND') return 2;
    // 美股：1 美元以上固定 2 位、未滿 1 美元 4 位（sub-penny 成交也不加長）
    if (contract.region === 'US') return usPriceDecimals(price);
    // 500 以上依跳動單位（電子期 0.05 → 2,345.10）；500 以下至少 2 位，跳動更小的期貨、選擇權依跳動單位（匯率期貨 1.0821）
    const large = Math.abs(price) >= 500;
    if (!large && contract.security_type !== 'FUT' && contract.security_type !== 'OPT') return 2;
    const decimals = tickDecimals(tickSizeFor(contract, price));
    return large ? decimals : Math.max(2, decimals);
}

/** 閃電價梯用，undefined＝fmtPrice 的預設。刻意的例外：價梯用 toFixed(2) 比對列、擋重複點擊、找刪單對象，
 *  跳動小於 0.01 時相鄰的列分不出來，所以不補小數位，免得看起來可以正常下單。跳動單位取不到或還沒載入時也一樣 */
export function ladderPriceDecimals(contract: ContractBase & Partial<Pick<ContractInfo, 'tick' | 'tick_rule'>>, price: number): number | undefined {
    if (contract.security_type === 'FUT' || contract.security_type === 'OPT') {
        const tick = Number(contract.tick_rule ? bandTickFor(contract.tick_rule, price) : contract.tick);
        if (!(tick >= 0.01)) return undefined;
    }
    return priceDecimals(contract, price);
}
