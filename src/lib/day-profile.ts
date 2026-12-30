// src/lib/day-profile.ts — 一天逐筆的分價統計，留在記憶體（#706）。
// 整天的逐筆每次重新下載很耗每日流量（台指期約 2 MB），所以第一次抓整天，
// 之後只補還沒算進去的時間。不存到硬碟，重新整理頁面就從頭抓。

import { getApiBase } from './runtime';
import { fetchHistoryTicks, fetchTicksRange } from './shioaji';
import type { ContractBase } from './types/contract';
import type { HistoryTicks } from './types/tick';
import { dateStrOffset } from './utils/kbars';

export interface ProfileLevel {
    buy: number; // 外盤 (成交在賣方掛單價, tick_type 1)
    sell: number; // 內盤 (tick_type 2)
}
export type Profile = Map<number, ProfileLevel>;

export function addToProfile(profile: Profile, price: number, vol: number, tickType: number) {
    const lv = profile.get(price) ?? { buy: 0, sell: 0 };
    if (tickType === 1) lv.buy += vol;
    else if (tickType === 2) lv.sell += vol;
    else {
        lv.buy += vol / 2;
        lv.sell += vol / 2;
    }
    profile.set(price, lv);
}

/** 補到微秒，長度一樣才能直接比字串先後 */
export const tickStamp = (dt: string) => `${dt.slice(0, 19).replace(' ', 'T')}.${dt.slice(20).padEnd(6, '0').slice(0, 6)}`;

/** settled 只含 cut 之前的成交；cut 起的每次重抓，最後幾秒晚到的成交才不會漏 */
interface Entry { settled: Profile; cut: string; last: string }
const entries = new Map<string, Entry>();
const MAX_ENTRIES = 40;
/** 正在下載的整天逐筆：同時又要的人等它好了再補後面，不重複下載 */
const wholeDay = new Map<string, Promise<unknown>>();
const RECHECK_SEC = 10;
// 查到「現在」之後一點，本機時鐘慢了也不會漏
const AHEAD_MS = 10 * 60_000;

const copy = (p: Profile): Profile => new Map([...p].map(([price, lv]) => [price, { ...lv }]));
const taipei = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 19);

function cutBefore(last: string): string {
    const cut = new Date(Date.parse(`${last.slice(0, 19)}Z`) - RECHECK_SEC * 1000).toISOString().slice(0, 19);
    return cut.slice(0, 10) === last.slice(0, 10) ? cut : `${last.slice(0, 10)}T00:00:00`;
}

/** 把 from 起的成交算進去；回傳完整的統計，並記下可以沿用的部分 */
function absorb(key: string, settled: Profile, from: string, h: HistoryTicks): { profile: Profile; last: string } {
    const stamps = h.datetime.map(tickStamp);
    const last = stamps.reduce((a, b) => (b > a ? b : a), '');
    const cut = cutBefore(last);
    const next = copy(settled);
    const rest: number[] = [];
    const add = (p: Profile, i: number) => addToProfile(p, h.close[i] ?? 0, h.volume[i] ?? 0, h.tick_type[i] ?? 0);
    stamps.forEach((t, i) => {
        if (t < from) return;
        if (t < cut) add(next, i);
        else rest.push(i);
    });
    const profile = copy(next);
    for (const i of rest) add(profile, i);
    entries.delete(key);
    entries.set(key, { settled: next, cut, last });
    if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
    return { profile, last };
}

/**
 * 某個交易日到目前為止的分價統計；沒有成交回 null。last＝已算進去的最後一筆時間。
 * 時間範圍只認時鐘、不能跨午夜，所以最後一筆不是今天的就整天重抓。
 */
export async function loadDayProfile(contract: ContractBase, date: string): Promise<{ profile: Profile; last: string } | null> {
    const key = [getApiBase(), contract.region ?? 'TW', contract.exchange, contract.code, contract.target_code ?? '', date].join('|');
    // 沒有人在下載時不能先 await：同時開始的兩個會都以為沒有
    const busy = wholeDay.get(key);
    if (busy) await busy.catch(() => undefined);
    const kept = contract.region === 'US' ? undefined : entries.get(key);
    if (kept && kept.cut.slice(0, 10) === dateStrOffset(0)) {
        const end = taipei(Date.now() + AHEAD_MS);
        const h = await fetchTicksRange(
            contract, date, kept.cut.slice(11, 19),
            end.slice(0, 10) === kept.cut.slice(0, 10) ? end.slice(11) : '23:59:59',
        );
        // 一定要看得到上次的最後一筆；看不到（例如流量用完回空的）就不能當成已經補齊
        if (h.datetime.some((t) => tickStamp(t) === kept.last)) return absorb(key, kept.settled, kept.cut, h);
        entries.delete(key);
    }
    const loading = fetchHistoryTicks(contract, date)
        .then((h) => (h.datetime.length > 0 ? absorb(key, new Map(), '', h) : null))
        .finally(() => { if (wholeDay.get(key) === loading) wholeDay.delete(key); });
    wholeDay.set(key, loading);
    return loading;
}
