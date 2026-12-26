// src/lib/flash-pick.ts — 獨立視窗閃電下單的「換商品」：分類、常用期貨、自選成員、視窗網址
//
// 獨立視窗不跟主視窗連動（避免主視窗點一下就換掉正在下單的商品），所以在視窗
// 裡自己選商品：自選／股票／期貨／美股四類。換商品＝重新掛上閃電面板，點價下單
// 與確認中的那筆一起解除（面板以商品 key 重新建立）。畫面在 components/flash-product-picker.tsx。

import type { ProductSuggestion } from './product-search';
import type { ServerWatchlist } from './shioaji';
import { usLinkKey } from './contract-key';
import type { SecurityType } from './types/contract';

export type PickTab = 'watch' | 'stock' | 'futures' | 'us';

export const PICK_TABS: { value: PickTab; label: string }[] = [
    { value: 'watch', label: '自選' },
    { value: 'stock', label: '股票' },
    { value: 'futures', label: '期貨' },
    { value: 'us', label: '美股' },
];

export const PICK_PLACEHOLDER: Record<PickTab, string> = {
    watch: '篩選自選（代碼或名稱）',
    stock: '股票代碼或名稱（2330、台積電）',
    futures: '期貨／選擇權（台指期、TXFR1）',
    us: '美股代碼（AAPL、NVDA）',
};

/** 搜尋建議屬於哪一類；指數不能下單，不列 */
export function pickTabOf(item: Pick<ProductSuggestion, 'security_type' | 'region'>): PickTab | null {
    if (item.region === 'US') return 'us';
    if (item.security_type === 'FUT' || item.security_type === 'OPT') return 'futures';
    if (item.security_type === 'STK') return 'stock';
    return null;
}

/** 期貨分類還沒輸入時列的常用近月 */
export const QUICK_FUTURES: { code: string; name: string }[] = [
    { code: 'TXFR1', name: '台指期 近月' },
    { code: 'MXFR1', name: '小台指 近月' },
    { code: 'TMFR1', name: '微台指 近月' },
    { code: 'EXFR1', name: '電子期 近月' },
    { code: 'FXFR1', name: '金融期 近月' },
];

export interface WatchMember {
    /** 連動 key：台股裸代碼、美股 `US:CODE` */
    key: string;
    code: string;
    securityType: SecurityType;
    us: boolean;
}

/** 自選清單成員（指數不能下單，略過；同一 key 只列一次） */
export function watchMembers(list: ServerWatchlist | undefined): WatchMember[] {
    const seen = new Set<string>();
    const out: WatchMember[] = [];
    for (const c of list?.contracts ?? []) {
        if (c.security_type === 'IND') continue;
        const us = c.region === 'US';
        const key = us ? usLinkKey(c.code) : c.code;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ key, code: c.code, securityType: c.security_type, us });
    }
    return out;
}

/** 主視窗目前選的自選清單（同一個網址共用 localStorage）；找不到就第一份 */
export function pickActiveList(lists: ServerWatchlist[], savedId: string | null): ServerWatchlist | undefined {
    return lists.find(l => l.id === savedId) ?? lists[0];
}

/** 自選篩選：代碼或名稱包含輸入（不分大小寫） */
export function matchesMember(m: WatchMember, name: string | undefined, query: string): boolean {
    const q = query.trim().toUpperCase();
    if (!q) return true;
    return m.code.toUpperCase().includes(q) || (name ?? '').toUpperCase().includes(q);
}

/** 換商品後把視窗網址的 code 換掉：重新整理仍是這一檔。五檔點價帶的 price 是上一檔的價，一起拿掉 */
export function popoutUrlWithCode(href: string, key: string): string {
    const url = new URL(href);
    url.searchParams.set('code', key);
    url.searchParams.delete('price');
    return url.toString();
}
