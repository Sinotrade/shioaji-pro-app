// src/lib/realized-export.ts — 匯出台股已實現損益 CSV（#405）
//
// 來源是損益分析面板已查到的「台股 30 日已實現損益」列（證券與期貨／選擇權）：
// 畫面一列就是檔案一列，依日期由早到晚，不另外查歷史。檔案格式與存檔方式和匯出成交明細
// 相同（deals-export：UTF-8 加 BOM、CRLF、開頭 0 的代碼寫成 ="0050"）。
// - 期貨／選擇權：淨損益＝損益 − 手續費 − 期交稅；缺手續費或稅時該欄與淨損益留空，不當成 0
// - 證券：券商回傳的損益已扣手續費與交易稅、沒有分列，手續費與期交稅留空，淨損益＝損益

import { csvCell, csvIdCell, csvText, exportFileName, saveCsv } from './deals-export';
import { finiteOrNull, futuresCost } from './realized-cost';
import type { FutureProfitLoss, ProfitLoss, StockProfitLoss } from './shioaji';
import { twCondLabel, twIsoDate, type TwMarket } from './tw-account-detail';
import type { Account } from './types/portfolio';

export interface RealizedExportSource {
    account: Account;
    market: TwMarket;
    row: ProfitLoss;
}

export const realizedNameKey = (market: TwMarket, code: string) => `${market}:${code}`;

const HEADERS = ['日期', '市場', '帳號', '代碼', '名稱', '多空', '條件', '數量', '單位', '進場價', '成交價', '損益', '手續費', '期交稅', '淨損益', '委託書號', '備註'];

/** 數字原樣輸出；缺值留空（和 0 不同），小數最多 4 位避免浮點尾數 */
const numText = (v: number | null): string => (v === null ? '' : String(Number(v.toFixed(4))));

/** 產生 CSV 文字；names 是 realizedNameKey → 商品名稱，查不到留空 */
export function buildRealizedCsv(rows: readonly RealizedExportSource[], names?: ReadonlyMap<string, string>): string {
    const sorted = [...rows].sort((a, b) => twIsoDate(a.row.date).localeCompare(twIsoDate(b.row.date)));
    return csvText(HEADERS, sorted.map(({ account, market, row }) => {
        const stock = market === 'S' ? (row as StockProfitLoss) : null;
        const future = market === 'F' ? (row as FutureProfitLoss) : null;
        const pnl = finiteOrNull(row.pnl);
        const fee = future ? finiteOrNull(future.fee) : null;
        const tax = future ? finiteOrNull(future.tax) : null;
        const net = future ? futuresCost(future)?.net ?? null : pnl;
        const quantity = finiteOrNull(row.quantity);
        return [
            csvCell(twIsoDate(row.date)),
            stock ? '證券' : '期貨',
            csvIdCell(`${account.broker_id}-${account.account_id}`),
            csvIdCell(row.code),
            csvCell(names?.get(realizedNameKey(market, row.code)) ?? ''),
            future ? (future.direction === 'Buy' ? '多' : '空') : '',
            stock ? csvCell(twCondLabel(stock.cond ?? '')) : '',
            // 平倉筆的數量可能帶方向正負：和畫面一樣寫絕對值；證券是股數（unit=Share）
            numText(quantity === null ? null : Math.abs(quantity)),
            stock ? '股' : '口',
            numText(future ? finiteOrNull(future.entry_price) : null),
            numText(finiteOrNull(stock ? stock.price : future?.cover_price)),
            numText(pnl),
            numText(fee === null ? null : Math.abs(fee)),
            numText(tax === null ? null : Math.abs(tax)),
            numText(net),
            csvIdCell(stock?.dseq ?? ''),
            stock ? '損益已含手續費與交易稅' : fee === null || tax === null ? '缺手續費或期交稅，淨損益未計算' : '',
        ];
    }));
}

/** 查商品名稱（同代碼只查一次）；查不到、只拿到代碼或逾時就不放，CSV 留空，不讓匯出卡住 */
export async function lookupRealizedNames(
    rows: readonly RealizedExportSource[],
    resolve: (code: string, market: TwMarket) => Promise<string | null>,
    timeoutMs = 3000,
): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const wanted = new Map(rows.map(({ market, row }) => [realizedNameKey(market, row.code), { market, code: row.code }]));
    const all = Promise.allSettled([...wanted].map(async ([key, { market, code }]) => {
        const name = await resolve(code, market);
        if (name && name !== code) names.set(key, name);
    }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([all, new Promise<void>(r => { timer = setTimeout(r, timeoutMs); })]);
    clearTimeout(timer);
    return new Map(names);
}

export const realizedFileName = (at: Date): string => exportFileName('已實現損益', at);

export const saveRealizedCsv = (csv: string, fileName: string): Promise<string | null> => saveCsv(csv, fileName, '匯出已實現損益');
