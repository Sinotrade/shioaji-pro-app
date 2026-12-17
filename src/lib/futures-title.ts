// src/lib/futures-title.ts — 期貨面板標題的月份／到期標籤（#423）
//
// 連續月（TXFR1 等）的名稱只寫「近月」，看不出實際月份；結算日收盤後換月
// 時標題也看不出變化。標題在名稱後接上實際月份與到期日：
//   202612 · 12/16 到期       一般
//   202611 · 11/18 今日結算   最後交易日當天（台北日期）
// 月份取 delivery_month（名稱已含時不重複），日期取 last_trading_date，
// 沒有則用 delivery_date。只對期貨；股票、選擇權、組合商品不加。
// 回傳分段（月份、到期日）：標題寬度不夠時從最後一段開始收起。

import { useEffect, useReducer } from 'react';
import { ensureContract, useContract } from './contracts-cache';
import type { ContractInfo } from './types/contract';

const TAIPEI_OFFSET_MS = 8 * 3600_000;
const DAY_MS = 86_400_000;
const taipeiDay = (now: number) => new Date(now + TAIPEI_OFFSET_MS).toISOString().slice(0, 10);
export const msToNextTaipeiDay = (now = Date.now()) => DAY_MS - ((now + TAIPEI_OFFSET_MS) % DAY_MS);

/** 'YYYY-MM-DD' 或 'YYYY/MM/DD' → 'YYYY-MM-DD'；其他格式 → null */
function isoDay(value: string | undefined): string | null {
    const m = /^(\d{4})[-/](\d{2})[-/](\d{2})$/.exec(value ?? '');
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

type TitleContract = Pick<ContractInfo, 'security_type' | 'name' | 'delivery_month' | 'delivery_date' | 'last_trading_date' | 'combo'> & { target_code?: string | null };

export function futuresTitleTag(
    c: TitleContract | null | undefined,
    { month }: { month: boolean },
    now = Date.now(),
): string[] | null {
    if (!c || c.security_type !== 'FUT' || c.combo) return null;
    const parts: string[] = [];
    const dm = c.delivery_month;
    if (month && dm && /^\d{6}$/.test(dm) && !c.name.includes(dm)) parts.push(dm);
    const day = isoDay(c.last_trading_date) ?? isoDay(c.delivery_date);
    if (day) {
        const md = `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
        const today = taipeiDay(now);
        // 連續月別名對到已過期的月份：換月還沒更新（例如彈出視窗的舊快取），不顯示過期的月份
        if (day < today && c.target_code) return null;
        parts.push(`${md} ${day === today ? '今日結算' : day < today ? '已到期' : '到期'}`);
    }
    return parts.length ? parts : null;
}

/** 面板標題用：連續月改看實際月份合約（target_code）的資料，查不到時用別名本身；跨台北午夜重算 */
export function useFuturesTitleTag(contract: ContractInfo | null | undefined, opts: { month: boolean }): string[] | null {
    const [, tick] = useReducer((n: number) => n + 1, 0);
    const isFut = contract?.security_type === 'FUT' && !contract.combo;
    const target = isFut && contract.target_code && contract.target_code !== contract.code ? contract.target_code : null;
    const resolved = useContract(target);
    useEffect(() => {
        if (target && !resolved) ensureContract(target, 'FUT').catch(() => {});
    }, [target, resolved]);
    const day = taipeiDay(Date.now());
    useEffect(() => {
        if (!isFut) return;
        const timer = setTimeout(tick, msToNextTaipeiDay() + 1000);
        return () => clearTimeout(timer);
    }, [isFut, day]);
    // 名稱判斷「是否已含月份」沿用面板上顯示的名稱（別名的）；別名身分留著判斷換月未更新
    const info = resolved && contract ? { ...resolved, name: contract.name, target_code: contract.target_code } : contract;
    return futuresTitleTag(info, opts);
}
