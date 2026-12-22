// src/lib/contract-key.ts — 連動用的商品識別字串
//
// 台股維持裸代碼（舊存檔的鎖定／群組／popout 都是裸代碼，照舊相容）；
// 美股一律加 `US:` 前綴（例：US:AAPL），避免和台股代碼撞名，也讓
// ensureContract／useContract 知道要走美股商品資訊而不是 region=TW 查詢。
//
// 美股指數（SDK 1.8.1 起，NASDAQ 34 檔）代碼可能和個股相同（COMP 也是 NYSE
// 個股），所以指數多一段型別：`US:IND:COMP`。沒有型別段的 `US:X` 一律是個股，
// 舊存檔免遷移。美股代碼不含 `:`，型別段不會和代碼混淆。

import type { ContractBase } from './types/contract';

export const US_KEY_PREFIX = 'US:';
export const US_INDEX_KEY_PREFIX = 'US:IND:';

type KeyedContract = Pick<ContractBase, 'code' | 'region'> & { security_type?: ContractBase['security_type'] };

export function isUsKey(key: string | null | undefined): boolean {
    return typeof key === 'string' && key.startsWith(US_KEY_PREFIX);
}

/** 美股指數的連動 key（`US:IND:COMP`） */
export function isUsIndexKey(key: string | null | undefined): boolean {
    return typeof key === 'string' && key.startsWith(US_INDEX_KEY_PREFIX);
}

/** 美股個股代碼 → 連動 key（大寫）。持倉、委託、tick_stk_us 只會是個股 */
export function usLinkKey(code: string): string {
    return `${US_KEY_PREFIX}${code.trim().toUpperCase()}`;
}

/** 美股指數代碼 → 連動 key（`US:IND:COMP`） */
export function usIndexLinkKey(code: string): string {
    return `${US_INDEX_KEY_PREFIX}${code.trim().toUpperCase()}`;
}

/** 合約的連動 key：美股個股 `US:CODE`、美股指數 `US:IND:CODE`，台股裸代碼 */
export function contractLinkKey(c: KeyedContract): string {
    if (c.region !== 'US') return c.code;
    return c.security_type === 'IND' ? usIndexLinkKey(c.code) : usLinkKey(c.code);
}

export function parseContractLinkKey(key: string): { region: 'TW' | 'US'; code: string; securityType?: 'STK' | 'IND' } {
    if (isUsIndexKey(key)) return { region: 'US', code: key.slice(US_INDEX_KEY_PREFIX.length).trim().toUpperCase(), securityType: 'IND' };
    return isUsKey(key)
        ? { region: 'US', code: key.slice(US_KEY_PREFIX.length).trim().toUpperCase(), securityType: 'STK' }
        : { region: 'TW', code: key };
}

/** 兩個合約是否同一檔（含 region；美股另分指數／個股） */
export function sameContract(a: KeyedContract | null | undefined, b: KeyedContract | null | undefined): boolean {
    return !!a && !!b && contractLinkKey(a) === contractLinkKey(b);
}

/**
 * 美股交易所（SDK 1.8.1 美股指數一律 NASDAQ）。quote_idx 事件沒有 region，
 * 台股指數是 TSE／OTC，依交易所分辨美股指數。
 */
const US_EXCHANGES: ReadonlySet<string> = new Set(['NASDAQ', 'NYSE', 'BATS', 'TXSE']);

export function isUsIndexExchange(exchange: string | null | undefined): boolean {
    return US_EXCHANGES.has((exchange ?? '').toUpperCase());
}
