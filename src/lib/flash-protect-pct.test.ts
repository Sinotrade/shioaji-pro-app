// 閃電下單自動停損停利的百分比：換成合法跳動點的檔數（跨級距、最接近、至少 1 檔）、送單前的檢查、存檔、文字
import { describe, expect, it, vi } from 'vitest';

// 級距表：'loaded' 這個規則當作已經載入（每檔 1），其他規則還沒載入；不去連網路
vi.mock('./tick-bands', () => ({
    bandTickFor: (rule: string) => (rule === 'loaded' ? 1 : undefined),
    prefetchTickBands: () => undefined,
}));

import { draftProtect, unitHint } from '../components/flash-protect';
import { resolveProtectTicks } from './flash-protect-ticks';
import {
    DEFAULT_PROTECT,
    flashProtectPlan,
    flashProtectProblem,
    flashProtectText,
    normalizeFlashProtect,
    type FlashProtect,
} from './flash-trigger';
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
        expect(resolveProtectTicks(p, { contract: tmf, refPrice: 0, action: 'Buy' })).toMatch('還沒有參考價');
        const banded = { code: 'CDFL6', security_type: 'FUT', exchange: 'TAIFEX', tick: 1, tick_rule: 'notyet' } as unknown as C;
        expect(resolveProtectTicks(p, { contract: banded, refPrice: 1000, action: 'Buy' })).toMatch('跳動點級距載入中');
        const loaded = { ...banded, tick_rule: 'loaded' } as unknown as C;
        expect(resolveProtectTicks(p, { contract: loaded, refPrice: 1000, action: 'Buy' })).toEqual({ stopTicks: 10, takeTicks: 20 });
        // 往上要走超過 20 萬檔：不送，寫原因
        expect(resolveProtectTicks(pct({ takeUnit: 'pct', takePct: 1000 }), { contract: tmf, refPrice: 23000, action: 'Buy' })).toMatch('換不出合法的價');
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
    it('百分比 0.01 以上不設上限、最多 2 位小數；停利百分比留空要有移動停損（同檔數的規則）', () => {
        expect(flashProtectProblem(pct({ stopUnit: 'pct', stopPct: 1.23 }))).toBeNull();
        expect(flashProtectProblem(pct({ stopUnit: 'pct', stopPct: 99.99 }))).toBeNull();
        expect(flashProtectProblem(pct({ stopUnit: 'pct', stopPct: 150 }))).toBeNull();
        expect(flashProtectProblem(pct({ takeUnit: 'pct', takePct: 500 }))).toBeNull();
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
        expect(flashProtectText(pct({ takeUnit: 'pct', takePct: null, trail: { activateTicks: 0, distanceTicks: 5, stepTicks: 1 } }))).toBe('損 10 檔・移動停損拉回 5 檔');
    });
    it('設定框：選 % 的那一格填百分比；檔數那一格不合法也不擋（留著換回檔數用）', () => {
        const base = { on: true, stop: '10', take: '20', trail: false, activate: '0', distance: '' };
        expect(draftProtect({ ...base, stopUnit: 'pct', stopPct: '1.5', takeUnit: 'pct', takePct: '3' })).toMatchObject({ stopUnit: 'pct', stopPct: 1.5, takeUnit: 'pct', takePct: 3, stopTicks: 10 });
        expect(draftProtect({ ...base, stop: '', stopUnit: 'pct', stopPct: '2' })).toMatchObject({ stopUnit: 'pct', stopPct: 2, stopTicks: DEFAULT_PROTECT.stopTicks });
        expect(draftProtect({ ...base, stopUnit: 'pct', stopPct: '' })).toMatch('停損百分比要填');
        expect(draftProtect({ ...base, stopUnit: 'pct', stopPct: '99.99' })).toMatchObject({ stopUnit: 'pct', stopPct: 99.99 });
        expect(draftProtect({ ...base, takeUnit: 'pct', takePct: '' })).toMatch('移動停損'); // 停利留空要開移動停損
        expect(draftProtect({ ...base, stopUnit: 'tick', stopPct: '1.5' })).toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: null });
    });
});

describe('設定框每一列最後的換算：% 寫大約幾檔、檔數寫大約幾 %', () => {
    it('用 %：照現價換成檔數；往上往下各照各的跳動點', () => {
        expect(unitHint({ contract: tmf, price: 23000 }, 'pct', '1', -1)).toBe('≈230 檔');
        expect(unitHint({ contract: tmf, price: 48212 }, 'pct', '3', 1)).toBe('≈1,446 檔');
        // 100 元：往上 1%＝101（0.5 一檔，2 檔）；往下 1%＝99（0.1 一檔，10 檔）
        expect(unitHint({ contract: stock, price: 100 }, 'pct', '1', 1)).toBe('≈2 檔');
        expect(unitHint({ contract: stock, price: 100 }, 'pct', '1', -1)).toBe('≈10 檔');
    });
    it('用檔數：照現價走幾檔是幾 %；不到 0.01% 多留一位', () => {
        expect(unitHint({ contract: tmf, price: 48212 }, 'tick', '12', 1)).toBe('≈0.02%');
        expect(unitHint({ contract: tmf, price: 48212 }, 'tick', '4', -1)).toBe('≈0.008%');
        expect(unitHint({ contract: stock, price: 100 }, 'tick', '10', -1)).toBe('≈1%');
        expect(unitHint({ contract: stock, price: 100 }, 'tick', '2', 1)).toBe('≈1%');
        // 往下走到 0 以下：不寫
        expect(unitHint({ contract: stock, price: 0.05 }, 'tick', '9', -1)).toBe('');
    });
    it('沒有報價、沒填好、0 就不寫', () => {
        expect(unitHint({ contract: tmf, price: null }, 'pct', '1', -1)).toBe('');
        expect(unitHint(undefined, 'tick', '4', -1)).toBe('');
        expect(unitHint({ contract: tmf, price: 23000 }, 'pct', '', -1)).toBe('');
        expect(unitHint({ contract: tmf, price: 23000 }, 'tick', '0', 1)).toBe('');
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
            .toMatch('移動出場的回吐 150% 會到 0 以下');
        expect(resolveProtectTicks(trailP({ activate: 1000, distance: 1 }), { contract: tmf, refPrice: 23000, action: 'Buy' })).toMatch('移動出場的啟動 1000% 換不出合法的價');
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
    it('檢查：啟動 0 以上、回吐 0.01 以上、最多 2 位小數；沒開移動出場的百分比不管', () => {
        expect(flashProtectProblem(trailP({ activate: 0, distance: 0.5 }))).toBeNull();
        expect(flashProtectProblem(trailP({ activate: 0, distance: 0 }))).toMatch('移動出場的回吐百分比');
        expect(flashProtectProblem(trailP({ activate: -1, distance: 1 }))).toMatch('移動出場的啟動百分比');
        expect(flashProtectProblem(trailP({ activate: 0, distance: 0.001 }))).toMatch('移動出場的回吐百分比');
        expect(flashProtectProblem(pct({ activateUnit: 'pct', distanceUnit: 'pct' }))).toBeNull();
        expect(resolveProtectTicks(pct({ activateUnit: 'pct', distanceUnit: 'pct' }), { contract: null, refPrice: null, action: 'Buy' })).toEqual({ stopTicks: 10, takeTicks: 20 });
    });

    it('啟動、回吐各選各的單位：用 % 的那一格照參考價換，用檔數的那一格照設定', () => {
        const tr = { activateTicks: 20, distanceTicks: 7, stepTicks: 1 };
        // 啟動 20 檔、回吐 0.2%：只有回吐帶 % 給引擎
        const distOnly = pct({ trail: tr, distanceUnit: 'pct', distancePct: 0.2 });
        expect(resolveProtectTicks(distOnly, { contract: tmf, refPrice: 23000, action: 'Buy' }))
            .toEqual({ stopTicks: 10, takeTicks: 20, trail: { activateTicks: 20, distanceTicks: 46, stepTicks: 1, distancePct: 0.2 } });
        expect(flashProtectText(distOnly)).toBe('損 10 檔・利 20 檔・移動停損拉回 0.2%');
        // 啟動 0.5%、回吐 7 檔：回吐照檔數，不帶 %
        const actOnly = pct({ trail: tr, activateUnit: 'pct', activatePct: 0.5 });
        expect(resolveProtectTicks(actOnly, { contract: tmf, refPrice: 23000, action: 'Buy' }))
            .toEqual({ stopTicks: 10, takeTicks: 20, trail: { activateTicks: 115, distanceTicks: 7, stepTicks: 1 } });
        expect(flashProtectText(actOnly)).toBe('損 10 檔・利 20 檔・移動停損拉回 7 檔');
        // 用檔數的那一格一樣要合法（不會因為另一格用 % 就不檢查）
        expect(flashProtectProblem(pct({ trail: { ...tr, distanceTicks: 0 }, activateUnit: 'pct', activatePct: 1 }))).toBe('移動停損的啟動與拉回檔數要填正整數');
        expect(flashProtectProblem(actOnly)).toBeNull();
    });
    it('存檔讀回：舊設定的「每 N 檔移動」不管存什麼都改成每一跳動點；不合法的讀回來不能開；文字寫拉回多少', () => {
        const saved = { on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 1, stepTicks: 1 },
            activateUnit: 'pct', activatePct: 0, distanceUnit: 'pct', distancePct: 0.5 };
        expect(normalizeFlashProtect(saved)).toEqual(saved);
        // 舊設定的「每 N 檔移動」（例：每 2 檔）讀進來改成每一跳動點，設定照樣開著；多的欄位不留
        expect(normalizeFlashProtect({ ...saved, trail: { activateTicks: 20, distanceTicks: 10, stepTicks: 2 }, stepPct: 0.1 }))
            .toEqual({ ...saved, trail: { activateTicks: 20, distanceTicks: 10, stepTicks: 1 } });
        expect(normalizeFlashProtect({ on: true, stopTicks: 10, takeTicks: null, trail: { activateTicks: 5, distanceTicks: 3 } }))
            .toEqual({ on: true, stopTicks: 10, takeTicks: null, trail: { activateTicks: 5, distanceTicks: 3, stepTicks: 1 } });
        expect(normalizeFlashProtect({ ...saved, distancePct: 0 })).toMatchObject({ on: false, distanceUnit: 'pct' });
        // 只有啟動用 %：回吐照檔數存
        const act = { on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 4, stepTicks: 1 }, activateUnit: 'pct', activatePct: 0.5 };
        expect(normalizeFlashProtect(act)).toEqual(act);
        const p = normalizeFlashProtect(saved)!;
        expect(flashProtectText(p)).toBe('損 10 檔・利 20 檔・移動停損拉回 0.5%');
        expect(flashProtectText(p, { stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 115, stepTicks: 1, distancePct: 0.5 } }))
            .toBe('損 10 檔・利 20 檔・移動停損拉回 0.5%（約 115 檔）');
        expect(flashProtectText(pct({ trail: { activateTicks: 0, distanceTicks: 5, stepTicks: 1 } }))).toBe('損 10・利 20 檔・移動停損拉回 5 檔');
    });
    it('設定框：啟動、回吐各選各的單位；選 % 填百分比，檔數那一格不合法也不擋；送出的一律每一跳動點', () => {
        const base = { on: true, stop: '10', take: '20', trail: true, activate: '0', distance: '' };
        const both = { activateUnit: 'pct', distanceUnit: 'pct' } as const;
        expect(draftProtect({ ...base, ...both, activatePct: '0', distancePct: '0.5' }))
            .toMatchObject({ trail: { activateTicks: 0, distanceTicks: 1, stepTicks: 1 }, ...both, activatePct: 0, distancePct: 0.5 });
        expect(draftProtect({ ...base, ...both, distance: '5', activatePct: '1', distancePct: '2' }))
            .toMatchObject({ trail: { activateTicks: 0, distanceTicks: 5, stepTicks: 1 }, activatePct: 1, distancePct: 2 });
        expect(draftProtect({ ...base, ...both, activatePct: '0', distancePct: '' })).toBe('移動出場：回吐要填 0.01 以上的 %');
        expect(draftProtect({ ...base, ...both, activatePct: '', distancePct: '0.5' })).toBe('移動出場：啟動要填 0 以上的 %');
        expect(draftProtect({ ...base, ...both, activatePct: '0', distancePct: '0' })).toMatch('移動出場的回吐百分比');
        // 混用：啟動 20 檔、回吐 0.3%（回吐的檔數那一格空著，先放 1）；啟動 0.5%、回吐 4 檔
        expect(draftProtect({ ...base, activate: '20', distanceUnit: 'pct', distancePct: '0.3' }))
            .toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 20, distanceTicks: 1, stepTicks: 1 }, distanceUnit: 'pct', distancePct: 0.3 });
        expect(draftProtect({ ...base, distance: '4', activateUnit: 'pct', activatePct: '0.5' }))
            .toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 4, stepTicks: 1 }, activateUnit: 'pct', activatePct: 0.5 });
        expect(draftProtect({ ...base, activate: '', distanceUnit: 'pct', distancePct: '0.3' })).toBe('移動出場：啟動要填 0 以上的整數');
        expect(draftProtect({ ...base, activate: '20', distance: '10' })).toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 20, distanceTicks: 10, stepTicks: 1 } });
        expect(draftProtect({ ...base, distance: '' })).toBe('移動出場：回吐要填 1 以上的整數');
        expect(draftProtect({ ...base, activate: '', distance: '5' })).toBe('移動出場：啟動要填 0 以上的整數');
        expect(draftProtect({ ...base, distance: '5', distanceUnit: 'tick', distancePct: '0.5' })).toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: { activateTicks: 0, distanceTicks: 5, stepTicks: 1 } });
        expect(draftProtect({ ...base, ...both, trail: false, distancePct: '0.5' })).toEqual({ on: true, stopTicks: 10, takeTicks: 20, trail: null });
    });
});
