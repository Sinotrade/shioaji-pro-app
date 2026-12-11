// 閃電下單自動停損停利的百分比：換成合法跳動點的檔數（跨級距、最接近、至少 1 檔）、送單前的檢查、存檔、文字
import { describe, expect, it, vi } from 'vitest';

// 級距表：'loaded' 這個規則當作已經載入（每檔 1），其他規則還沒載入；不去連網路
vi.mock('./tick-bands', () => ({
    bandTickFor: (rule: string) => (rule === 'loaded' ? 1 : undefined),
    prefetchTickBands: () => undefined,
}));

import { draftProtect, unitHint } from '../components/flash-protect';
import { protectWarnings, resolveProtectTicks, summarizeWarnings } from './flash-protect-ticks';
import {
    DEFAULT_PROTECT,
    flashProtectPlan,
    flashProtectProblem,
    flashProtectText,
    normalizeFlashProtect,
    type FlashProtect,
} from './flash-trigger';
import { isPctProgram, PCT_PROGRAM_ABSENT_MS, prunePctPrograms, rememberPctProgram } from './execution/background-bracket';
import type { OrderProgram } from './execution/model';
import { pctToTicks } from './pct-ticks';
import { stepPrice } from './utils/ticksize';

type C = Parameters<typeof stepPrice>[0];
const tmf = { code: 'TMFL6', security_type: 'FUT', exchange: 'TAIFEX', tick: 1 } as unknown as C;
const stock = { code: '2317', security_type: 'STK', exchange: 'TSE' } as unknown as C;
const pct = (over: Partial<FlashProtect>): FlashProtect => ({ ...DEFAULT_PROTECT, on: true, ...over });

describe('百分比換成檔數（最接近的合法跳動點）', () => {
    it('期貨每檔 1 點：整除的照算，不整除的取最接近的', () => {
        expect(pctToTicks(tmf, 23000, 1, -1)).toBe(230);
        expect(pctToTicks(tmf, 23000, 2, 1)).toBe(460);
        expect(pctToTicks(tmf, 23001, 0.5, -1)).toBe(115); // 115.005 點 → 115 檔
        expect(stepPrice(tmf, 23001, -115)).toBe(22886);
    });
    it('股票跨價格級距照交易所的跳動點走（50 元以上 0.1、以下 0.05）', () => {
        const n = pctToTicks(stock, 52, 5, -1)!;
        expect(n).toBe(32); // 52 → 50 是 20 檔、50 → 49.4 是 12 檔
        expect(stepPrice(stock, 52, -n)).toBe(49.4);
        // 105.5（每檔 0.5）漲 3%＝108.665：最接近的合法價是 108.5（6 檔），不是 109
        expect(pctToTicks(stock, 105.5, 3, 1)).toBe(6);
        expect(stepPrice(stock, 105.5, 6)).toBe(108.5);
    });
    it('一樣近取靠近成交價的那一檔；至少 1 檔', () => {
        expect(pctToTicks(stock, 100, 0.25, 1)).toBe(1); // 100.25：100 和 100.5 一樣近 → 0 檔 → 至少 1 檔
        expect(pctToTicks(stock, 100, 0.75, 1)).toBe(1); // 100.75：100.5 和 101 一樣近 → 靠近成交價的 100.5
        expect(pctToTicks(stock, 0, 1, -1)).toBeNull();
    });
    it('不設上限：99.99% 照算；往下 100% 以上（到 0 以下）換不出來；比最低價還低但大於 0 的取最低價', () => {
        // 100 元跌 99.99%＝0.01：100→50 是 500 檔、50→10 是 800 檔、10→0.01 是 999 檔
        expect(pctToTicks(stock, 100, 99.99, -1)).toBe(2299);
        expect(stepPrice(stock, 100, -2299)).toBe(0.01);
        // 台指 23000 跌 99.99%＝2.3 → 最接近的 2；漲 99.99%＝45997.7 → 45998
        expect(pctToTicks(tmf, 23000, 99.99, -1)).toBe(22998);
        expect(pctToTicks(tmf, 23000, 99.99, 1)).toBe(22998);
        // 跌 100%、150%：到 0 以下，停損停利放在那裡等於沒有設 → 換不出來（不拿最低價充數）
        expect(pctToTicks(tmf, 23000, 150, -1)).toBeNull();
        expect(pctToTicks(stock, 10, 100, -1)).toBeNull();
        expect(pctToTicks(stock, 10, 99.995, -1)).toBe(999); // 0.0005 大於 0 但比最低價 0.01 還低：最接近的是 0.01
        // 漲 150% 照算（空單停損）
        expect(pctToTicks(tmf, 23000, 150, 1)).toBe(34500);
        expect(pctToTicks(tmf, 23000, 300, 1)).toBe(69000); // 超過舊的 5 萬檔也照算
        // 已經是最低價：下面沒有價；往上超過 20 萬檔換不出來
        expect(pctToTicks(stock, 0.01, 5, -1)).toBeNull();
        expect(pctToTicks(tmf, 23000, 1000, 1)).toBeNull();
    });
});

describe('送單那一刻換好檔數（點價、市價、觸價都照這筆的參考價）', () => {
    it('多單：停損往下、停利往上；空單反過來', () => {
        const p = pct({ stopUnit: 'pct', stopPct: 1, takeUnit: 'pct', takePct: 2 });
        expect(resolveProtectTicks(p, { contract: tmf, refPrice: 23000, action: 'Buy' })).toEqual({ stopTicks: 230, takeTicks: 460 });
        expect(resolveProtectTicks(p, { contract: stock, refPrice: 52, action: 'Buy' })).toEqual({ stopTicks: 5, takeTicks: 10 }); // 51.48→51.5、53.04→53
        expect(resolveProtectTicks(pct({ stopUnit: 'pct', stopPct: 5 }), { contract: stock, refPrice: 52, action: 'Buy' })).toMatchObject({ stopTicks: 32 });
        // 空單：停損往上（漲 5%＝54.6）、停利往下
        expect(resolveProtectTicks(pct({ stopUnit: 'pct', stopPct: 5, takeUnit: 'pct', takePct: 5 }), { contract: stock, refPrice: 52, action: 'Sell' })).toEqual({ stopTicks: 26, takeTicks: 32 });
        // 多單停損 99.99%：停損價 0.01（照樣送）
        expect(resolveProtectTicks(pct({ stopUnit: 'pct', stopPct: 99.99 }), { contract: stock, refPrice: 100, action: 'Buy' })).toEqual({ stopTicks: 2299, takeTicks: 20 });
        // 往下 100% 以上到 0 以下：不送，說清楚原因（空單停利、多單停損）；空單停損往上 150% 照算
        expect(resolveProtectTicks(pct({ takeUnit: 'pct', takePct: 150 }), { contract: tmf, refPrice: 23000, action: 'Sell' }))
            .toBe('停利 150% 會到 0 以下，等於沒有設（賣出時要小於 100%），這筆沒有送出');
        expect(resolveProtectTicks(pct({ stopUnit: 'pct', stopPct: 100 }), { contract: tmf, refPrice: 23000, action: 'Buy' }))
            .toBe('停損 100% 會到 0 以下，等於沒有設（買進時要小於 100%），這筆沒有送出');
        expect(resolveProtectTicks(pct({ stopUnit: 'pct', stopPct: 150 }), { contract: tmf, refPrice: 23000, action: 'Sell' })).toEqual({ stopTicks: 34500, takeTicks: 20 });
    });
    it('檔數的照原樣；混用各算各的；停利百分比留空＝不設停利', () => {
        expect(resolveProtectTicks(pct({}), { contract: null, refPrice: null, action: 'Buy' })).toEqual({ stopTicks: 10, takeTicks: 20 });
        expect(resolveProtectTicks(pct({ stopUnit: 'pct', stopPct: 1 }), { contract: tmf, refPrice: 23000, action: 'Buy' })).toEqual({ stopTicks: 230, takeTicks: 20 });
        expect(resolveProtectTicks(pct({ takeUnit: 'pct', takePct: null }), { contract: tmf, refPrice: 23000, action: 'Buy' })).toEqual({ stopTicks: 10, takeTicks: null });
    });
    it('用到百分比卻沒有商品資料、參考價、級距表還沒載入：這筆不送，寫原因', () => {
        const p = pct({ stopUnit: 'pct', stopPct: 1 });
        expect(resolveProtectTicks(p, { contract: null, refPrice: 100, action: 'Buy' })).toMatch('商品資料還沒載入');
        expect(resolveProtectTicks(p, { contract: tmf, refPrice: 0, action: 'Buy' })).toMatch('沒有價格可以換算');
        const banded = { code: 'CDFL6', security_type: 'FUT', exchange: 'TAIFEX', tick: 1, tick_rule: 'notyet' } as unknown as C;
        expect(resolveProtectTicks(p, { contract: banded, refPrice: 1000, action: 'Buy' })).toMatch('跳動點級距載入中');
        const loaded = { ...banded, tick_rule: 'loaded' } as unknown as C;
        expect(resolveProtectTicks(p, { contract: loaded, refPrice: 1000, action: 'Buy' })).toEqual({ stopTicks: 10, takeTicks: 20 });
        // 往上要走超過 20 萬檔：不送，寫原因
        expect(resolveProtectTicks(pct({ takeUnit: 'pct', takePct: 1000 }), { contract: tmf, refPrice: 23000, action: 'Buy' })).toMatch('換不出合法的價');
    });
    it('選了 % 但沒有要換算的（停利沒填、啟動 0%）：不用商品、參考價、級距表，也不鎖觸發價', () => {
        const banded = { code: 'CDFL6', security_type: 'FUT', exchange: 'TAIFEX', tick: 1, tick_rule: 'notyet' } as unknown as C;
        const noTake = pct({ takeUnit: 'pct', takePct: null, takeTicks: null, trail: { activateTicks: 8, distanceTicks: 4, stepTicks: 1 } });
        const act0 = pct({ activateUnit: 'pct', activatePct: 0, trail: { activateTicks: 8, distanceTicks: 4, stepTicks: 1 } });
        for (const contract of [null, banded]) {
            for (const refPrice of [1000, null, 0]) {
                expect(resolveProtectTicks(noTake, { contract, refPrice, action: 'Buy' })).toEqual({ stopTicks: 10, takeTicks: null });
                // 啟動 0%＝進場就啟動：檔數那一格的 8 不能拿來用
                expect(resolveProtectTicks(act0, { contract, refPrice, action: 'Buy' })).toEqual({ stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 4, stepTicks: 1 } });
            }
        }
        expect(flashProtectPlan(noTake, 1, { stopTicks: 10, takeTicks: null }).fromPct).toBeUndefined();
        expect(flashProtectPlan(act0, 1, { stopTicks: 10, takeTicks: 20 }).fromPct).toBeUndefined();
        // 真的有 % 要換的照樣鎖
        expect(flashProtectPlan(pct({ activateUnit: 'pct', activatePct: 0.5, trail: { activateTicks: 8, distanceTicks: 4, stepTicks: 1 } }), 1, { stopTicks: 10, takeTicks: 20 }).fromPct).toBe(true);
    });
    it('括號單照換好的檔數掛（沒換的只拿來檢查格式）', () => {
        const p = pct({ stopUnit: 'pct', stopPct: 1, takeUnit: 'pct', takePct: 2 });
        expect(flashProtectPlan(p, 3, { stopTicks: 230, takeTicks: 460 })).toMatchObject({ stopTicks: 230, tiers: [{ quantity: 3, takeTicks: 460 }] });
        expect(flashProtectPlan(pct({}), 2, { stopTicks: 10, takeTicks: 20 })).toMatchObject({ stopTicks: 10, tiers: [{ quantity: 2, takeTicks: 20 }] });
        // 換好的檔數一定要給：不給是型別錯誤（以前不給會讓用 % 的那一格變成 1 檔）
        // @ts-expect-error ticks is required
        expect(() => flashProtectPlan(p, 1)).toThrow();
    });
});

describe('設定、存檔、文字', () => {
    it('百分比 0.01～99.99、最多 2 位小數；停利百分比留空要有移動停損（同檔數的規則）', () => {
        expect(flashProtectProblem(pct({ stopUnit: 'pct', stopPct: 1.23 }))).toBeNull();
        expect(flashProtectProblem(pct({ stopUnit: 'pct', stopPct: 99.99 }))).toBeNull();
        // 100% 以上：往下到 0 以下等於沒有設，往上當停損也不合理（換算檔數還會拖慢下單）
        expect(flashProtectProblem(pct({ stopUnit: 'pct', stopPct: 100 }))).toBe('停損百分比須為 0.01～99.99（最多 2 位小數）');
        expect(flashProtectProblem(pct({ takeUnit: 'pct', takePct: 500 }))).toMatch('停利百分比須為 0.01～99.99');
        expect(flashProtectProblem(pct({ trail: { activateTicks: 0, distanceTicks: 1, stepTicks: 1 }, activateUnit: 'pct', activatePct: 100 }))).toMatch('啟動百分比須為 0～99.99');
        expect(flashProtectProblem(pct({ trail: { activateTicks: 0, distanceTicks: 1, stepTicks: 1 }, distanceUnit: 'pct', distancePct: 120 }))).toMatch('回吐百分比須為 0.01～99.99');
        expect(normalizeFlashProtect({ on: true, stopTicks: 10, takeTicks: 20, trail: null, stopUnit: 'pct', stopPct: 150 })).toMatchObject({ on: false, stopUnit: 'pct' });
        expect(flashProtectProblem(pct({ stopUnit: 'pct', stopPct: 0 }))).toMatch('停損百分比');
        expect(flashProtectProblem(pct({ stopUnit: 'pct', stopPct: 1.234 }))).toMatch('停損百分比');
        expect(flashProtectProblem(pct({ takeUnit: 'pct', takePct: 0 }))).toMatch('停利百分比');
        expect(flashProtectProblem(pct({ takeUnit: 'pct', takePct: null }))).toMatch('移動停損');
        expect(flashProtectProblem(pct({ takeUnit: 'pct', takePct: null, trail: { activateTicks: 0, distanceTicks: 5, stepTicks: 1 } }))).toBeNull();
    });
    it('存檔讀回：百分比、單位都留著；不合法的讀回來不能開', () => {
        const saved = { on: true, stopTicks: 10, takeTicks: 20, trail: null, stopUnit: 'pct', stopPct: 1.5, takeUnit: 'pct', takePct: 3 };
        expect(normalizeFlashProtect(saved)).toEqual(saved);
        expect(normalizeFlashProtect({ ...saved, stopPct: 99.99 })).toMatchObject({ on: true, stopPct: 99.99 });
        expect(normalizeFlashProtect({ ...saved, stopPct: 0 })).toMatchObject({ on: false, stopUnit: 'pct' });
        expect(normalizeFlashProtect({ on: true, stopTicks: 10, takeTicks: 20, trail: null })).toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: null });
    });
    it('文字：檔數照舊；百分比寫 %；送單時連換好的檔數一起寫', () => {
        expect(flashProtectText(pct({}))).toBe('損 10・利 20 檔');
        const p = pct({ stopUnit: 'pct', stopPct: 1.5, takeUnit: 'pct', takePct: 3 });
        expect(flashProtectText(p)).toBe('損 1.5%・利 3%');
        expect(flashProtectText(p, { stopTicks: 7, takeTicks: 14 })).toBe('損 1.5%（7 檔）・利 3%（14 檔）');
        expect(flashProtectText(pct({ stopUnit: 'pct', stopPct: 1.5 }))).toBe('損 1.5%・利 20 檔');
        expect(flashProtectText(pct({ takeUnit: 'pct', takePct: null, trail: { activateTicks: 0, distanceTicks: 5, stepTicks: 1 } }))).toBe('損 10 檔・移動停損 進場就啟動、回吐 5 檔');
    });
    it('設定框：選 % 的那一格填百分比；檔數那一格不合法也不擋（留著換回檔數用）', () => {
        const base = { on: true, stop: '10', take: '20', trail: false, activate: '0', distance: '' };
        expect(draftProtect({ ...base, stopUnit: 'pct', stopPct: '1.5', takeUnit: 'pct', takePct: '3' })).toMatchObject({ stopUnit: 'pct', stopPct: 1.5, takeUnit: 'pct', takePct: 3, stopTicks: 10 });
        expect(draftProtect({ ...base, stop: '', stopUnit: 'pct', stopPct: '2' })).toMatchObject({ stopUnit: 'pct', stopPct: 2, stopTicks: DEFAULT_PROTECT.stopTicks });
        expect(draftProtect({ ...base, stopUnit: 'pct', stopPct: '' })).toMatch('停損百分比要填');
        expect(draftProtect({ ...base, stopUnit: 'pct', stopPct: '99.99' })).toMatchObject({ stopUnit: 'pct', stopPct: 99.99 });
        expect(draftProtect({ ...base, takeUnit: 'pct', takePct: '' })).toMatch('移動停損'); // 停利留空要開移動停損
        // 選檔數時填過的合法 % 也留著（換回 % 還在），但不會拿來用
        const kept = draftProtect({ ...base, stopUnit: 'tick', stopPct: '1.5' });
        expect(kept).toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: null, stopPct: 1.5 });
        expect(resolveProtectTicks(kept as FlashProtect, { contract: tmf, refPrice: 23000, action: 'Buy' })).toEqual({ stopTicks: 10, takeTicks: 20 });
        expect(flashProtectText(kept as FlashProtect)).toBe('損 10・利 20 檔');
    });
});

describe('設定框每一列最後的換算：% 寫大約幾檔、檔數寫大約幾 %（只寫一個數，照買進時那一格的方向）', () => {
    it('用 %：寫大約幾檔；跨價格級距照那一格的方向（停損往下、停利往上）', () => {
        expect(unitHint({ contract: tmf, price: 23000 }, 'pct', '1', -1)).toBe('≈230 檔');
        expect(unitHint({ contract: tmf, price: 48212 }, 'pct', '3', 1)).toBe('≈1,446 檔');
        // 100 元：停損往下 1%＝99（0.1 一檔，10 檔）；停利往上 1%＝101（0.5 一檔，2 檔）
        expect(unitHint({ contract: stock, price: 100 }, 'pct', '1', -1)).toBe('≈10 檔');
        expect(unitHint({ contract: stock, price: 100 }, 'pct', '1', 1)).toBe('≈2 檔');
    });
    it('用檔數：照現價走幾檔是幾 %；不到 0.01% 多留一位；那個方向到 0 以下才換另一邊', () => {
        expect(unitHint({ contract: tmf, price: 48212 }, 'tick', '12', 1)).toBe('≈0.02%');
        expect(unitHint({ contract: tmf, price: 48212 }, 'tick', '4', -1)).toBe('≈0.008%');
        // 100 元 10 檔：停損往下 99.0（1%）、停利往上 105（5%）
        expect(unitHint({ contract: stock, price: 100 }, 'tick', '10', -1)).toBe('≈1%');
        expect(unitHint({ contract: stock, price: 100 }, 'tick', '10', 1)).toBe('≈5%');
        expect(unitHint({ contract: stock, price: 0.05 }, 'tick', '9', -1)).toBe('≈180%');
    });
    it('沒有報價、沒填好、0、超過上限（檔數 500、百分比 100）就不寫：亂打的大數字不會拖慢面板', () => {
        expect(unitHint({ contract: tmf, price: null }, 'pct', '1', -1)).toBe('');
        expect(unitHint(undefined, 'tick', '4', -1)).toBe('');
        expect(unitHint({ contract: tmf, price: 23000 }, 'pct', '', 1)).toBe('');
        expect(unitHint({ contract: tmf, price: 23000 }, 'tick', '0', 1)).toBe('');
        expect(unitHint({ contract: tmf, price: 23000 }, 'tick', '501', 1)).toBe('');
        expect(unitHint({ contract: stock, price: 2300 }, 'tick', '1000000', 1)).toBe('');
        expect(unitHint({ contract: tmf, price: 23000 }, 'pct', '100', -1)).toBe('');
        expect(unitHint({ contract: tmf, price: 23000 }, 'pct', '99.99', -1)).toBe('≈22,998 檔');
    });
});

describe('移動停損用百分比（啟動送單那一刻換成檔數；拉回 % 每次創新高重算）', () => {
    const trailP = (tp: { activate: number; distance: number }, over: Partial<FlashProtect> = {}) =>
        pct({ trail: { activateTicks: 0, distanceTicks: 1, stepTicks: 1 }, activateUnit: 'pct', activatePct: tp.activate,
            distanceUnit: 'pct', distancePct: tp.distance, ...over });
    it('啟動往獲利的方向換成檔數；拉回帶著 % 給引擎（照參考價換的檔數當備用）；每一跳動點都調整；空單反過來', () => {
        // 100 元：往上 1%＝101（0.5 一檔，2 檔）；往下 1%＝99（0.1 一檔，10 檔）
        const p = trailP({ activate: 1, distance: 1 });
        expect(resolveProtectTicks(p, { contract: stock, refPrice: 100, action: 'Buy' }))
            .toEqual({ stopTicks: 10, takeTicks: 20, trail: { activateTicks: 2, distanceTicks: 10, stepTicks: 1, distancePct: 1 } });
        expect(resolveProtectTicks(p, { contract: stock, refPrice: 100, action: 'Sell' }))
            .toEqual({ stopTicks: 10, takeTicks: 20, trail: { activateTicks: 10, distanceTicks: 2, stepTicks: 1, distancePct: 1 } });
        expect(resolveProtectTicks(trailP({ activate: 0.5, distance: 0.2 }), { contract: tmf, refPrice: 23000, action: 'Buy' }))
            .toMatchObject({ trail: { activateTicks: 115, distanceTicks: 46, stepTicks: 1, distancePct: 0.2 } });
    });
    it('啟動 0％＝成交價以上就開始跟；回吐往下 100% 以上、往上換不出來都不送', () => {
        expect(resolveProtectTicks(trailP({ activate: 0, distance: 1 }), { contract: tmf, refPrice: 23000, action: 'Buy' }))
            .toMatchObject({ trail: { activateTicks: 0, distanceTicks: 230, stepTicks: 1, distancePct: 1 } });
        expect(resolveProtectTicks(trailP({ activate: 0, distance: 150 }), { contract: tmf, refPrice: 23000, action: 'Buy' }))
            .toMatch('移動停損的回吐 150% 會到 0 以下');
        expect(resolveProtectTicks(trailP({ activate: 1000, distance: 1 }), { contract: tmf, refPrice: 23000, action: 'Buy' })).toMatch('移動停損的啟動 1000% 換不出合法的價');
        expect(resolveProtectTicks(trailP({ activate: 0, distance: 1 }), { contract: null, refPrice: 100, action: 'Buy' })).toMatch('商品資料還沒載入');
    });
    it('括號單照換好的移動停損掛（帶拉回 %）；只有停損停利用百分比的，移動停損照設定的檔數', () => {
        const p = trailP({ activate: 0.5, distance: 0.2 });
        const ticks = { stopTicks: 10, takeTicks: 20, trail: { activateTicks: 115, distanceTicks: 46, stepTicks: 1, distancePct: 0.2 } };
        expect(flashProtectPlan(p, 2, ticks).trail).toEqual(ticks.trail);
        expect(flashProtectProblem(p)).toBeNull();
        const mixed = pct({ stopUnit: 'pct', stopPct: 1, trail: { activateTicks: 3, distanceTicks: 7, stepTicks: 1 } });
        const t2 = resolveProtectTicks(mixed, { contract: tmf, refPrice: 23000, action: 'Buy' });
        expect(t2).toEqual({ stopTicks: 230, takeTicks: 20 });
        expect(flashProtectPlan(mixed, 1, t2 as { stopTicks: number; takeTicks: number }).trail).toEqual({ activateTicks: 3, distanceTicks: 7, stepTicks: 1 });
    });
    it('檢查：啟動 0 以上、回吐 0.01 以上、最多 2 位小數；沒開移動停損的百分比不管', () => {
        expect(flashProtectProblem(trailP({ activate: 0, distance: 0.5 }))).toBeNull();
        expect(flashProtectProblem(trailP({ activate: 0, distance: 0 }))).toMatch('移動停損的回吐百分比');
        expect(flashProtectProblem(trailP({ activate: -1, distance: 1 }))).toMatch('移動停損的啟動百分比');
        expect(flashProtectProblem(trailP({ activate: 0, distance: 0.001 }))).toMatch('移動停損的回吐百分比');
        expect(flashProtectProblem(pct({ activateUnit: 'pct', distanceUnit: 'pct' }))).toBeNull();
        expect(resolveProtectTicks(pct({ activateUnit: 'pct', distanceUnit: 'pct' }), { contract: null, refPrice: null, action: 'Buy' })).toEqual({ stopTicks: 10, takeTicks: 20 });
    });

    it('啟動、回吐各選各的單位：用 % 的那一格照參考價換，用檔數的那一格照設定', () => {
        const tr = { activateTicks: 20, distanceTicks: 7, stepTicks: 1 };
        // 啟動 20 檔、回吐 0.2%：只有回吐帶 % 給引擎
        const distOnly = pct({ trail: tr, distanceUnit: 'pct', distancePct: 0.2 });
        expect(resolveProtectTicks(distOnly, { contract: tmf, refPrice: 23000, action: 'Buy' }))
            .toEqual({ stopTicks: 10, takeTicks: 20, trail: { activateTicks: 20, distanceTicks: 46, stepTicks: 1, distancePct: 0.2 } });
        expect(flashProtectText(distOnly)).toBe('損 10 檔・利 20 檔・移動停損 獲利 20 檔啟動、回吐 0.2%');
        // 啟動 0.5%、回吐 7 檔：回吐照檔數，不帶 %
        const actOnly = pct({ trail: tr, activateUnit: 'pct', activatePct: 0.5 });
        expect(resolveProtectTicks(actOnly, { contract: tmf, refPrice: 23000, action: 'Buy' }))
            .toEqual({ stopTicks: 10, takeTicks: 20, trail: { activateTicks: 115, distanceTicks: 7, stepTicks: 1 } });
        expect(flashProtectText(actOnly)).toBe('損 10 檔・利 20 檔・移動停損 獲利 0.5%啟動、回吐 7 檔');
        // 送單時連換好的檔數一起寫
        expect(flashProtectText(actOnly, { stopTicks: 10, takeTicks: 20, trail: { activateTicks: 115, distanceTicks: 7, stepTicks: 1 } }))
            .toBe('損 10 檔・利 20 檔・移動停損 獲利 0.5%（115 檔）啟動、回吐 7 檔');
        // 用檔數的那一格一樣要合法（不會因為另一格用 % 就不檢查）
        expect(flashProtectProblem(pct({ trail: { ...tr, distanceTicks: 0 }, activateUnit: 'pct', activatePct: 1 }))).toBe('移動停損的啟動、距離與移動檔數要填正整數');
        expect(flashProtectProblem(actOnly)).toBeNull();
    });
    it('存檔讀回：既有設定的「每 N 檔移動」照存的保留；沒存的是每跳動點；不合法的讀回來不能開；文字寫拉回多少', () => {
        const saved = { on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 1, stepTicks: 1 },
            activateUnit: 'pct', activatePct: 0, distanceUnit: 'pct', distancePct: 0.5 };
        expect(normalizeFlashProtect(saved)).toEqual(saved);
        // 既有設定的「每 N 檔移動」（例：每 2 檔）照存的保留，設定照樣開著；多的欄位不留
        expect(normalizeFlashProtect({ ...saved, trail: { activateTicks: 20, distanceTicks: 10, stepTicks: 2 }, stepPct: 0.1 }))
            .toEqual({ ...saved, trail: { activateTicks: 20, distanceTicks: 10, stepTicks: 2 } });
        expect(flashProtectText(normalizeFlashProtect({ on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 20, distanceTicks: 10, stepTicks: 2 } })!))
            .toBe('損 10・利 20 檔・移動停損 獲利 20 檔啟動、回吐 10 檔、每 2 檔移動');
        // 選過每跳動點的記號照存的讀回（stepTicks 不是 1 的不算）
        const tick = { on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 5, distanceTicks: 3, stepTicks: 1 }, stepEveryTick: true };
        expect(normalizeFlashProtect(tick)).toEqual(tick);
        expect(normalizeFlashProtect({ ...tick, trail: { ...tick.trail, stepTicks: 2 } })).not.toHaveProperty('stepEveryTick');
        // 每 N 檔不合法：不是移動停損設定
        expect(normalizeFlashProtect({ ...saved, trail: { activateTicks: 20, distanceTicks: 10, stepTicks: 0 } })!.trail).toBeNull();
        expect(normalizeFlashProtect({ on: true, stopTicks: 10, takeTicks: null, trail: { activateTicks: 5, distanceTicks: 3 } }))
            .toEqual({ on: true, stopTicks: 10, takeTicks: null, trail: { activateTicks: 5, distanceTicks: 3, stepTicks: 1 } });
        expect(normalizeFlashProtect({ ...saved, distancePct: 0 })).toMatchObject({ on: false, distanceUnit: 'pct' });
        // 只有啟動用 %：回吐照檔數存
        const act = { on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 4, stepTicks: 1 }, activateUnit: 'pct', activatePct: 0.5 };
        expect(normalizeFlashProtect(act)).toEqual(act);
        const p = normalizeFlashProtect(saved)!;
        expect(flashProtectText(p)).toBe('損 10 檔・利 20 檔・移動停損 進場就啟動、回吐 0.5%');
        expect(flashProtectText(p, { stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 115, stepTicks: 1, distancePct: 0.5 } }))
            .toBe('損 10 檔・利 20 檔・移動停損 進場就啟動、回吐 0.5%（約 115 檔）');
        expect(flashProtectText(pct({ trail: { activateTicks: 0, distanceTicks: 5, stepTicks: 1 } }))).toBe('損 10・利 20 檔・移動停損 進場就啟動、回吐 5 檔');
    });
    it('設定框：啟動、回吐各選各的單位；選 % 填百分比，檔數那一格不合法也不擋；送出的一律每一跳動點', () => {
        const base = { on: true, stop: '10', take: '20', trail: true, activate: '0', distance: '' };
        const both = { activateUnit: 'pct', distanceUnit: 'pct' } as const;
        expect(draftProtect({ ...base, ...both, activatePct: '0', distancePct: '0.5' }))
            .toMatchObject({ trail: { activateTicks: 0, distanceTicks: 1, stepTicks: 1 }, ...both, activatePct: 0, distancePct: 0.5 });
        expect(draftProtect({ ...base, ...both, distance: '5', activatePct: '1', distancePct: '2' }))
            .toMatchObject({ trail: { activateTicks: 0, distanceTicks: 5, stepTicks: 1 }, activatePct: 1, distancePct: 2 });
        expect(draftProtect({ ...base, ...both, activatePct: '0', distancePct: '' })).toBe('移動停損：回吐要填 0.01～99.99 的 %');
        expect(draftProtect({ ...base, ...both, activatePct: '', distancePct: '0.5' })).toBe('移動停損：啟動要填 0 以上的 %');
        expect(draftProtect({ ...base, ...both, activatePct: '0', distancePct: '0' })).toMatch('移動停損的回吐百分比');
        // 混用：啟動 20 檔、回吐 0.3%（回吐的檔數那一格空著，先放 1）；啟動 0.5%、回吐 4 檔
        expect(draftProtect({ ...base, activate: '20', distanceUnit: 'pct', distancePct: '0.3' }))
            .toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 20, distanceTicks: 1, stepTicks: 1 }, distanceUnit: 'pct', distancePct: 0.3 });
        expect(draftProtect({ ...base, distance: '4', activateUnit: 'pct', activatePct: '0.5' }))
            .toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 4, stepTicks: 1 }, activateUnit: 'pct', activatePct: 0.5 });
        expect(draftProtect({ ...base, activate: '', distanceUnit: 'pct', distancePct: '0.3' })).toBe('移動停損：啟動要填 0 以上的整數');
        expect(draftProtect({ ...base, activate: '20', distance: '10' })).toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 20, distanceTicks: 10, stepTicks: 1 } });
        expect(draftProtect({ ...base, distance: '' })).toBe('移動停損：回吐要填 1 以上的整數');
        expect(draftProtect({ ...base, activate: '', distance: '5' })).toBe('移動停損：啟動要填 0 以上的整數');
        expect(draftProtect({ ...base, distance: '5', distanceUnit: 'tick', distancePct: '0.5' })).toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 5, stepTicks: 1 }, distancePct: 0.5 });
        expect(draftProtect({ ...base, ...both, trail: false, distancePct: '0.5' })).toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: null });
    });
});

describe('照現價檢查：到 0 以下標紅（送單擋下）、超出漲跌停標黃（只提醒）；設定不分買賣，兩個方向都看', () => {
    const q = { contract: tmf, price: 48212, limitUp: 53033, limitDown: 43391 };
    it('都在漲跌停內、價位都大於 0：沒有警告；沒有報價也不檢查', () => {
        expect(protectWarnings(pct({ stopTicks: 4, takeTicks: 12, trail: { activateTicks: 8, distanceTicks: 4, stepTicks: 1 } }), q)).toEqual([]);
        expect(protectWarnings(pct({ stopUnit: 'pct', stopPct: 15 }), { contract: tmf, price: null })).toEqual([]);
        expect(protectWarnings(pct({ stopUnit: 'pct', stopPct: 15 }), undefined)).toEqual([]);
        // 沒有漲跌停資料就不比
        expect(protectWarnings(pct({ stopUnit: 'pct', stopPct: 15 }), { contract: tmf, price: 48212 })).toEqual([]);
    });
    it('停損超出漲跌停：寫哪一邊、哪個價、目前不會觸發', () => {
        // 15%＝7,232 檔：買進停損 40,980 低於跌停；賣出停損 55,444 高於漲停
        const w = protectWarnings(pct({ stopUnit: 'pct', stopPct: 15 }), q);
        expect(w.map(x => x.text)).toEqual(['買進停損 40,980 超出跌停，今天不會觸發', '賣出停損 55,444 超出漲停，今天不會觸發']);
        expect(w.every(x => x.row === 'stop' && x.level === 'warn')).toBe(true);
        // 設定框：兩邊都超出合成一行（價位在格子的提示裡）
        expect(summarizeWarnings(w)).toEqual([{ row: 'stop', level: 'warn', text: '停損超出漲跌停，今天不會觸發' }]);
        // 送單時只看那一筆的方向
        expect(protectWarnings(pct({ stopUnit: 'pct', stopPct: 15 }), q, ['Sell']).map(w => w.text)).toEqual(['賣出停損 55,444 超出漲停，今天不會觸發']);
    });
    it('移動停損的啟動價超出漲停：目前不會啟動；回吐不跟漲跌停比', () => {
        const w = protectWarnings(pct({ trail: { activateTicks: 0, distanceTicks: 4, stepTicks: 1 }, activateUnit: 'pct', activatePct: 12, distanceUnit: 'pct', distancePct: 20 }), q, ['Buy']);
        expect(w).toEqual([{ row: 'activate', level: 'warn', action: 'Buy', beyond: 'up', text: '買進移動停損啟動價 53,997 超出漲停，今天不會啟動' }]);
        // 只有一邊：寫哪一邊、哪一停
        expect(summarizeWarnings(w)).toEqual([{ row: 'activate', level: 'warn', text: '買進移動停損啟動價超出漲停，今天不會啟動' }]);
    });
    it('到 0 以下：標紅、說那個方向的單不會送出，送單時擋下；另一個方向照常', () => {
        const low = { contract: stock, price: 3 }; // 10 元以下每檔 0.01
        const p = pct({ stopTicks: 300, takeTicks: 20 }); // 3 − 300 × 0.01 ＝ 0
        expect(protectWarnings(p, low)).toEqual([{ row: 'stop', level: 'bad', action: 'Buy', text: '買進停損會到 0 以下，買進的單不會送出' }]);
        expect(summarizeWarnings(protectWarnings(p, low))).toEqual([{ row: 'stop', level: 'bad', text: '買進停損會到 0 以下，買進的單不會送出' }]);
        expect(resolveProtectTicks(p, { contract: stock, refPrice: 3, action: 'Buy' })).toBe('買進停損會到 0 以下，這筆沒有送出');
        expect(resolveProtectTicks(p, { contract: stock, refPrice: 3, action: 'Sell' })).toEqual({ stopTicks: 300, takeTicks: 20 });
        // 賣出的停利、買進的回吐也一樣
        expect(resolveProtectTicks(pct({ stopTicks: 10, takeTicks: 300 }), { contract: stock, refPrice: 3, action: 'Sell' })).toBe('賣出停利會到 0 以下，這筆沒有送出');
        // 回吐比進場價還大不擋：回吐是從啟動後的最高價往回算（算出來比停損差就不採用），也不亮燈
        const wideBack = pct({ trail: { activateTicks: 100, distanceTicks: 40, stepTicks: 1 } });
        expect(resolveProtectTicks(wideBack, { contract: { ...(tmf as object), tick: 0.1 } as unknown as C, refPrice: 3, action: 'Buy' })).toEqual({ stopTicks: 10, takeTicks: 20 });
        const opt = { contract: { ...(tmf as object), tick: 0.1 } as unknown as C, price: 3 };
        expect(protectWarnings(wideBack, opt, ['Buy'])).toEqual([]);
        // 賣出那邊是啟動價到 0 以下（不會啟動）；回吐從來不亮
        expect(protectWarnings(wideBack, opt).map(w => [w.row, w.level])).toEqual([['activate', 'warn']]);
        // 賣出的啟動價到 0 以下：不會啟動（停損照樣有）→ 只提醒、照樣送
        const farStart = pct({ stopTicks: 10, takeTicks: null, trail: { activateTicks: 300, distanceTicks: 5, stepTicks: 1 } });
        expect(summarizeWarnings(protectWarnings(farStart, low))).toEqual([{ row: 'activate', level: 'warn', text: '賣出移動停損啟動價會到 0 以下，不會啟動' }]);
        expect(resolveProtectTicks(farStart, { contract: stock, refPrice: 3, action: 'Sell' })).toEqual({ stopTicks: 10, takeTicks: null });
    });
});

describe('跳動點固定的商品（指數期）直接算：結果同一檔一檔走', () => {
    // 有 tick_rule、但級距表還沒載入 → tickSizeFor 每一步都回 contract.tick：就是原本一檔一檔走的算法
    const walk = (c: C) => ({ ...(c as object), tick_rule: 'notyet' }) as unknown as C;
    const rand = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    it('pctToTicks、stepPrice 隨機 3,000 組逐筆相同（每檔 1 點、0.5、0.05）', () => {
        const r = rand(7);
        for (const tick of [1, 0.5, 0.05]) {
            const fast = { ...(tmf as object), tick } as unknown as C;
            for (let i = 0; i < 1000; i++) {
                const base = Number((Math.ceil((r() * (tick === 1 ? 60000 : 900)) / tick) * tick).toFixed(2)) || tick;
                const pctV = Number((r() * (r() < 0.2 ? 99.99 : 5) + 0.01).toFixed(2));
                const dir = r() < 0.5 ? 1 : -1;
                expect(pctToTicks(fast, base, pctV, dir as 1 | -1), `${tick} ${base} ${pctV} ${dir}`).toBe(pctToTicks(walk(fast), base, pctV, dir as 1 | -1));
                const steps = Math.round((r() - 0.5) * 4000);
                expect(stepPrice(fast, base, steps), `${tick} ${base} ${steps}`).toBe(stepPrice(walk(fast), base, steps));
            }
        }
    // 對照組一檔一檔走、3,000 組：本機不到 1 秒，CI 跑整套時會超過預設 5 秒
    }, 30_000);
    it('邊界：往下比最低價還低取最低價、到 0 以下換不出來、走太遠換不出來、一樣近取靠近 base', () => {
        const fut = (tick: number) => ({ ...(tmf as object), tick }) as unknown as C;
        for (const [c, base, p, d] of [[fut(1), 3, 85, -1], [fut(1), 3, 90, -1], [fut(1), 1, 50, -1], [fut(1), 23000, 99.99, -1],
            [fut(1), 23000, 99.99, 1], [fut(1), 20.5, 0.1, 1], [fut(0.5), 100, 0.25, 1], [fut(1), 48212, 50, 1]] as const) {
            expect(pctToTicks(c, base, p, d), `${base} ${p} ${d}`).toBe(pctToTicks(walk(c), base, p, d));
        }
        expect(pctToTicks(fut(1), 23000, 99, 1, 1000)).toBeNull();
        expect(pctToTicks(walk(fut(1)), 23000, 99, 1, 1000)).toBeNull();
        // 走 0 檔：價錢原封不動（成交均價不是整數點也一樣，保本 0 檔這類呼叫會用到）
        expect(stepPrice(fut(1), 48692.456, 0)).toBe(48692.456);
    });
    it('台指 99.99% 換算、走 4 萬多檔都不用迴圈（夠快，不會拖慢下單、設定框）', () => {
        const t0 = performance.now();
        for (let i = 0; i < 1000; i++) { pctToTicks(tmf, 48212, 99.99, 1); stepPrice(tmf, 48212, -47995); }
        expect(performance.now() - t0).toBeLessThan(50);
    });
});

describe('存檔相容、背景執行的文字、改價鎖', () => {
    it('外部 PR 暫時用過的格式（trailUnit＋trailPct）轉成各選各的，不會讀成「回吐 1 檔」', () => {
        const interim = { on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 1, stepTicks: 1 }, trailUnit: 'pct', trailPct: { activate: 1, distance: 0.5 } };
        const p = normalizeFlashProtect(interim)!;
        expect(p).toMatchObject({ on: true, activateUnit: 'pct', activatePct: 1, distanceUnit: 'pct', distancePct: 0.5 });
        expect(resolveProtectTicks(p, { contract: tmf, refPrice: 23000, action: 'Buy' }))
            .toEqual({ stopTicks: 10, takeTicks: 20, trail: { activateTicks: 230, distanceTicks: 115, stepTicks: 1, distancePct: 0.5 } });
        // 單位不是 pct 的舊資料：照檔數，不帶 %
        expect(normalizeFlashProtect({ ...interim, trailUnit: undefined })).not.toHaveProperty('distanceUnit');
    });
    it('背景執行：回吐 % 在送出那一刻換成固定檔數，照實寫', () => {
        const p = pct({ trail: { activateTicks: 0, distanceTicks: 1, stepTicks: 1 }, distanceUnit: 'pct', distancePct: 1 });
        const ticks = { stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 230, stepTicks: 1, distancePct: 1 } };
        expect(flashProtectText(p, ticks)).toBe('損 10 檔・利 20 檔・移動停損 進場就啟動、回吐 1%（約 230 檔）');
        expect(flashProtectText(p, ticks, true)).toBe('損 10 檔・利 20 檔・移動停損 進場就啟動、回吐 230 檔（送出時 1%）');
    });
    it('停損、停利、啟動用到百分比的括號單記號 fromPct（觸價單之後不能改觸發價）；只用檔數、或只有回吐用 % 的沒有', () => {
        expect(flashProtectPlan(pct({ stopUnit: 'pct', stopPct: 1 }), 1, { stopTicks: 230, takeTicks: 20 }).fromPct).toBe(true);
        const act = pct({ trail: { activateTicks: 0, distanceTicks: 4, stepTicks: 1 }, activateUnit: 'pct', activatePct: 0.5 });
        expect(flashProtectPlan(act, 1, { stopTicks: 10, takeTicks: 20 }).fromPct).toBe(true);
        expect(flashProtectPlan(pct({}), 1, { stopTicks: 10, takeTicks: 20 })).not.toHaveProperty('fromPct');
        // 回吐 % 每次創新高照那個價重算，跟觸發價無關：不鎖
        const back = pct({ trail: { activateTicks: 0, distanceTicks: 4, stepTicks: 1 }, distanceUnit: 'pct', distancePct: 0.3 });
        expect(flashProtectPlan(back, 1, { stopTicks: 10, takeTicks: 20 })).not.toHaveProperty('fromPct');
    });
    it('背景執行的括號單：本機記住用了百分比的 program，讀回背景資料時補上記號', () => {
        expect(isPctProgram('bkt-pct-1')).toBe(false);
        rememberPctProgram('bkt-pct-1');
        expect(isPctProgram('bkt-pct-1')).toBe(true);
        expect(isPctProgram('bkt-other')).toBe(false);
    });
    it('多個視窗共用：另一個視窗（彈出的閃電面板）剛記的看得到，這邊再記也不會蓋掉它', () => {
        const store = new Map<string, string>();
        vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
        try {
            rememberPctProgram('mine-1', 1);
            // 另一個視窗直接寫進共用的 storage
            const other = JSON.parse(store.get('shioaji.flash.pctPrograms')!) as [string, number][];
            store.set('shioaji.flash.pctPrograms', JSON.stringify([...other, ['popout-1', 2]]));
            expect(isPctProgram('popout-1')).toBe(true);
            rememberPctProgram('mine-2', 3);
            expect((JSON.parse(store.get('shioaji.flash.pctPrograms')!) as [string, number][]).map(([id]) => id).slice(-3)).toEqual(['mine-1', 'popout-1', 'mine-2']);
        } finally {
            vi.unstubAllGlobals();
        }
    });
    it('存不進 storage（空間滿）：剛記的這個視窗仍讀得到，存著的舊清單也還在', () => {
        const store = new Map<string, string>([['shioaji.flash.pctPrograms', JSON.stringify([['old-1', 1]])]]);
        vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: () => { throw new Error('QuotaExceededError'); } });
        try {
            rememberPctProgram('new-1', 2);
            expect(isPctProgram('new-1')).toBe(true);
            expect(isPctProgram('old-1')).toBe(true);
        } finally {
            vi.unstubAllGlobals();
        }
    });
    it('不設筆數上限：還在跑的單一直記著；只清已結束的，和清單裡已經沒有、記下超過一小時的', () => {
        const store = new Map<string, string>();
        vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
        try {
            const t0 = 1_000_000;
            for (let i = 0; i < 400; i++) rememberPctProgram(`run-${i}`, t0);
            rememberPctProgram('done-1', t0);
            rememberPctProgram('gone-old', t0);
            rememberPctProgram('gone-new', t0 + PCT_PROGRAM_ABSENT_MS);
            // 超過 300 筆，最早的還在
            expect(isPctProgram('run-0')).toBe(true);
            const prog = (id: string) => ({ id }) as OrderProgram;
            const programs = [...Array.from({ length: 400 }, (_, i) => prog(`run-${i}`)), prog('done-1')];
            prunePctPrograms(programs, p => p.id === 'done-1', t0 + PCT_PROGRAM_ABSENT_MS + 1);
            expect(isPctProgram('run-0')).toBe(true);
            expect(isPctProgram('run-399')).toBe(true);
            expect(isPctProgram('done-1')).toBe(false);
            // 清單裡沒有：超過一小時才清（剛送出、清單還沒讀到的不清）
            expect(isPctProgram('gone-old')).toBe(false);
            expect(isPctProgram('gone-new')).toBe(true);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
