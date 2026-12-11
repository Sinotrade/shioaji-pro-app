// src/lib/flash-protect-ticks.ts — 閃電下單自動停損停利：送出進場單那一刻把百分比換成檔數。
// 要用跳動點級距（tick-bands），所以不放在 flash-trigger：flash-trigger 沒有 I/O，桌面殼層
// （tauri.ts 經 flash-account）也會載入它，QA 模式載入時不能碰到 API 位址。

import type { TrailRules } from './conditional/trailing';
import { protectLegUsesPct, protectPartNeedsPrice, protectTrailPartUsesPct, protectTrailUsesPct, protectUsesPct, type FlashProtect, type ProtectTicks } from './flash-trigger';
import { PCT_MAX_TICKS, pctToTicks } from './pct-ticks';
import { bandTickFor } from './tick-bands';
import type { Action } from './types/order';
import { fmtPrice } from './utils/format';
import { stepPrice } from './utils/ticksize';

/** 算跳動點要的商品資料（同 stepPrice） */
type TickContract = Parameters<typeof stepPrice>[0];
type At = { contract: TickContract | null | undefined; refPrice: number | null | undefined; action: Action };

/**
 * 送進場單那一刻：把百分比換成檔數（refPrice＝這筆進場的參考價：點價的價、市價用現價、觸價用觸發價）。
 * 用到百分比、但商品資料或參考價不對、跳動點級距還沒載入、換不出來的，回原因（這筆不送）；
 * 照參考價算出的停損、停利到 0 以下（等於沒有設）也不送
 */
export function resolveProtectTicks(p: FlashProtect, at: At): ProtectTicks | string {
    const t = convertProtectTicks(p, at);
    if (typeof t === 'string' || !at.contract || !(typeof at.refPrice === 'number' && at.refPrice > 0)) return t;
    // 停損、停利到 0 以下：那一腳等於沒有，不送（同 main 的括號單檢查）；啟動價到 0 以下只是不會啟動，停損照樣有
    const zero = legPrices(p, t, at.contract, at.refPrice, at.action).find(([row, price]) => row !== 'activate' && !(price > 0));
    return zero ? `${sideText(at.action)}${ROW_NAME[zero[0]]}會到 0 以下，這筆沒有送出` : t;
}

function convertProtectTicks(p: FlashProtect, at: At): ProtectTicks | string {
    if (!protectUsesPct(p)) return { stopTicks: p.stopTicks, takeTicks: p.takeTicks };
    // 選了 % 但沒有一格要用價換（停利沒填、啟動 0%）：不用等商品、參考價、級距表
    const c = at.contract;
    const ref = at.refPrice;
    // 只有下面檢查過、要用價的那幾格會呼叫；萬一沒有商品或參考價就回 null（換不出來，這筆不送），不會亂算
    const toTicks = (pct: number, d: 1 | -1) => (c && typeof ref === 'number' && ref > 0 ? pctToTicks(c, ref, pct, d) : null);
    if ((['stop', 'take', 'activate', 'distance'] as const).some(part => protectPartNeedsPrice(p, part))) {
        if (!c) return '商品資料還沒載入，停損停利的百分比沒辦法換算，這筆沒有送出';
        if (!(typeof ref === 'number' && ref > 0)) return '沒有價格可以換算停損停利的百分比，這筆沒有送出';
        // 有交易所級距表的商品（個股期貨等）：級距表還沒載入就不換（不用猜的跳動點算）
        const rule = (c as { tick_rule?: string }).tick_rule;
        if (rule && (c.security_type === 'FUT' || c.security_type === 'OPT') && bandTickFor(rule, ref) === undefined) {
            stepPrice(c, ref, 1); // 順便開始載入級距表
            return '跳動點級距載入中，停損停利的百分比還沒辦法換算，這筆沒有送出（請再按一次）';
        }
    }
    const dir: 1 | -1 = at.action === 'Buy' ? 1 : -1;
    // 換不出來的原因：往下 100% 以上會到 0 以下（等於沒有設）；其他是走太遠或下面已經沒有價
    const noPrice = (what: string, pct: number | undefined, d: 1 | -1) => (d === -1 && pct !== undefined && pct >= 100
        ? `${what} ${pct}% 會到 0 以下，等於沒有設（${at.action === 'Buy' ? '買進' : '賣出'}時要小於 100%），這筆沒有送出`
        : `${what} ${pct ?? '?'}% 換不出合法的價（要走超過 ${PCT_MAX_TICKS.toLocaleString('en-US')} 檔，或下面已經沒有價），這筆沒有送出`);
    let stopTicks = p.stopTicks;
    if (protectLegUsesPct(p, 'stop')) {
        const n = p.stopPct === undefined ? null : toTicks(p.stopPct, dir === 1 ? -1 : 1);
        if (n === null) return noPrice('停損', p.stopPct, dir === 1 ? -1 : 1);
        stopTicks = n;
    }
    let takeTicks = p.takeTicks;
    if (protectLegUsesPct(p, 'take')) {
        if (p.takePct === null || p.takePct === undefined) takeTicks = null;
        else {
            const n = toTicks(p.takePct, dir);
            if (n === null) return noPrice('停利', p.takePct, dir);
            takeTicks = n;
        }
    }
    if (!protectTrailUsesPct(p) || !p.trail) return { stopTicks, takeTicks };
    // 移動停損：啟動、回吐各看各的單位。啟動（獲利幾 %）往獲利的方向換成檔數；回吐的 % 交給引擎每次創新高
    // （新低）用那個價重算，這裡照參考價換的 distanceTicks 是備用（背景執行、算不出來時用）
    const trail: TrailRules = { activateTicks: p.trail.activateTicks, distanceTicks: p.trail.distanceTicks, stepTicks: p.trail.stepTicks };
    if (protectTrailPartUsesPct(p, 'activate')) {
        const a = p.activatePct;
        const n = a === undefined ? null : a > 0 ? toTicks(a, dir) : 0;
        if (n === null) return noPrice('移動停損的啟動', a, dir);
        trail.activateTicks = n;
    }
    if (protectTrailPartUsesPct(p, 'distance')) {
        const n = p.distancePct === undefined ? null : toTicks(p.distancePct, dir === 1 ? -1 : 1);
        if (n === null) return noPrice('移動停損的回吐', p.distancePct, dir === 1 ? -1 : 1);
        trail.distanceTicks = n;
        trail.distancePct = p.distancePct;
    }
    return { stopTicks, takeTicks, trail };
}

/** 設定框的檢查用：商品、現價、漲跌停（漲跌停沒有就不檢查） */
export interface ProtectQuote {
    contract: TickContract | null | undefined;
    price: number | null | undefined;
    limitUp?: number | null;
    limitDown?: number | null;
}

export type ProtectRow = 'stop' | 'take' | 'activate' | 'distance';
export interface ProtectWarning {
    row: ProtectRow;
    /** bad：停損、停利到 0 以下（那個方向的單送不出去）；warn：超出今天的漲跌停（今天不會觸發）、啟動價到 0 以下（不會啟動），只提醒 */
    level: 'warn' | 'bad';
    action: Action;
    /** warn：超出哪一邊 */
    beyond?: 'up' | 'down';
    /** 這一個方向的完整說明（含價位）：設定框滑上去看、送單確認框寫出來 */
    text: string;
}

const ROWS: readonly ProtectRow[] = ['stop', 'take', 'activate', 'distance'];
const ROW_NAME: Record<ProtectRow, string> = { stop: '停損', take: '停利', activate: '移動停損啟動價', distance: '移動停損回吐' };
const LIMIT_NAME = { up: '漲停', down: '跌停' } as const;
// 保護單會留到出場（不會收盤失效）：超出今天的漲跌停只是今天不會觸發，之後漲跌停變動就可能觸發
const notToday = (row: ProtectRow) => `今天不會${row === 'activate' ? '啟動' : '觸發'}`;
const sideText = (a: Action) => (a === 'Buy' ? '買進' : '賣出');

/**
 * 照 price 進場時停損、停利、移動停損啟動價各在哪。回吐不算：它是從啟動後的最高（低）價往回算，
 * 回吐比進場價還大也沒關係（算出來的價比原本的停損差就不採用）
 */
function legPrices(p: FlashProtect, t: ProtectTicks, c: TickContract, price: number, action: Action): [ProtectRow, number][] {
    const dir = action === 'Buy' ? 1 : -1;
    const trail = t.trail ?? p.trail;
    const out: [ProtectRow, number][] = [['stop', stepPrice(c, price, -dir * t.stopTicks)]];
    if (t.takeTicks !== null) out.push(['take', stepPrice(c, price, dir * t.takeTicks)]);
    if (trail && trail.activateTicks > 0) out.push(['activate', stepPrice(c, price, dir * trail.activateTicks)]);
    return out;
}

/**
 * 照現價檢查這組設定（設定不分買賣，預設兩個方向都看；送單時只看那一筆的方向）：
 * 價位到 0 以下標 bad；停損、停利、啟動價超出今天的漲跌停標 warn（今天不會觸發，只提醒不擋）
 */
export function protectWarnings(p: FlashProtect, quote: ProtectQuote | undefined, actions: readonly Action[] = ['Buy', 'Sell']): ProtectWarning[] {
    const c = quote?.contract;
    const price = quote?.price;
    if (!c || !(typeof price === 'number' && price > 0)) return [];
    const up = quote.limitUp && quote.limitUp > 0 ? quote.limitUp : null;
    const down = quote.limitDown && quote.limitDown > 0 ? quote.limitDown : null;
    const out: ProtectWarning[] = [];
    for (const action of actions) {
        const t = convertProtectTicks(p, { contract: c, refPrice: price, action });
        if (typeof t === 'string') continue;
        const side = sideText(action);
        for (const [row, at] of legPrices(p, t, c, price, action)) {
            if (!(at > 0)) {
                out.push(row === 'activate'
                    ? { row, level: 'warn', action, text: `${side}${ROW_NAME[row]}會到 0 以下，不會啟動` }
                    : { row, level: 'bad', action, text: `${side}${ROW_NAME[row]}會到 0 以下，${side}的單不會送出` });
            } else if ((down !== null && at < down) || (up !== null && at > up)) {
                const beyond = down !== null && at < down ? 'down' : 'up';
                out.push({ row, level: 'warn', action, beyond, text: `${side}${ROW_NAME[row]} ${fmtPrice(at)} 超出${LIMIT_NAME[beyond]}，${notToday(row)}` });
            }
        }
    }
    return out;
}

/**
 * 設定框用：同一格買進、賣出的警告合成一行（設定不分買賣，兩邊都超出就不用寫兩次）。
 * 例：「停損超出漲跌停，今天不會觸發」；只有一邊時寫「買進停損超出跌停，今天不會觸發」。價位在各格的提示裡
 */
export function summarizeWarnings(ws: readonly ProtectWarning[]): { row: ProtectRow; level: 'warn' | 'bad'; text: string }[] {
    const out: { row: ProtectRow; level: 'warn' | 'bad'; text: string }[] = [];
    for (const level of ['bad', 'warn'] as const) {
        for (const row of ROWS) {
            const g = ws.filter(w => w.row === row && w.level === level);
            if (!g.length) continue;
            const zero = g.filter(w => !w.beyond); // 到 0 以下（停損停利是 bad；啟動價是 warn）
            const over = g.filter(w => w.beyond);  // 超出漲跌停
            const whoOf = (xs: ProtectWarning[]) => (new Set(xs.map(w => w.action)).size > 1 ? '' : sideText(xs[0]!.action));
            if (zero.length) {
                const who = whoOf(zero);
                out.push({ row, level, text: level === 'bad'
                    ? `${who}${ROW_NAME[row]}會到 0 以下，${who ? `${who}的單` : '買賣的單都'}不會送出`
                    : `${who}${ROW_NAME[row]}會到 0 以下，不會啟動` });
            }
            if (over.length) {
                const limits = new Set(over.map(w => w.beyond));
                out.push({ row, level, text: `${whoOf(over)}${ROW_NAME[row]}超出${limits.size > 1 ? '漲跌停' : LIMIT_NAME[over[0]!.beyond!]}，${notToday(row)}` });
            }
        }
    }
    return out;
}
