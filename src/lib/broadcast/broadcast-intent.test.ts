import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    INTENT_SAFETY_MS,
    clearIntents,
    tagNextReport,
    takeIntent,
    voiceIntentSend,
} from './broadcast-intent';

// 這裡鎖的是「語意不由時鐘決定」這個規則：
// 反手／平倉是下單交易，回報慢到也必須保住語意；只有確定沒送出才清。

beforeEach(() => {
    clearIntents();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('一次性意圖登記簿', () => {
    it('取用一次後就消失（不會套到下一筆單）', () => {
        tagNextReport({ code: 'MXFL6', label: '反手' });
        expect(takeIntent('MXFL6')).toBe('反手');
        expect(takeIntent('MXFL6')).toBeUndefined();
    });

    it('回報晚 11 秒才到，語意仍要保留（不能再有 10 秒時效）', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-05T02:00:00+08:00'));
        tagNextReport({ code: 'MXFL6', label: '反手' });
        // 券商／連線延遲：11 秒後第一筆回報才進來（實測上限約 40ms，這裡刻意遠超）
        vi.setSystemTime(new Date('2026-12-05T02:00:11+08:00'));
        expect(takeIntent('MXFL6')).toBe('反手');
    });

    it('只有超過安全上限（10 分鐘、永遠沒有回報的殘留）才視為沒標', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-05T02:00:00+08:00'));
        tagNextReport({ code: 'MXFL6', label: '反手' });
        vi.setSystemTime(new Date(2026, 11, 5, 2, 0, 0, 0).getTime() + INTENT_SAFETY_MS + 1000);
        expect(takeIntent('MXFL6')).toBeUndefined();
    });

    it('確定沒送出時撤回會清掉，不會誤標下一筆', () => {
        const release = tagNextReport({ code: 'MXFL6', label: '反手' });
        release();
        expect(takeIntent('MXFL6')).toBeUndefined();
    });

    it('待標記最多 20 筆（不是語音佇列，與播報延遲無關）', () => {
        for (let i = 0; i < 25; i += 1) {
            tagNextReport({ code: `C${i}`, label: '反手' });
        }
        // 最舊的 5 筆被丟掉（C0–C4），之後的還在
        expect(takeIntent('C0')).toBeUndefined();
        expect(takeIntent('C4')).toBeUndefined();
        expect(takeIntent('C5')).toBe('反手');
        expect(takeIntent('C24')).toBe('反手');
    });

    it('同一商品可以有兩筆待取用標記（拆單兩腳），先進先出', () => {
        // 股票平倉會拆成「整張＋零股」兩筆委託，兩腳各自標記
        tagNextReport({ code: '2330', label: '平倉' });
        tagNextReport({ code: '2330', label: '平倉' });
        expect(takeIntent('2330')).toBe('平倉');
        expect(takeIntent('2330')).toBe('平倉');
        expect(takeIntent('2330')).toBeUndefined();
    });

    it('撤回只撤自己那一筆（失敗的那一腳），不影響同商品其他標記', () => {
        tagNextReport({ code: '2330', label: '平倉' });
        const second = tagNextReport({ code: '2330', label: '反手' });
        tagNextReport({ code: '2330', label: '平倉' });
        second();
        expect(takeIntent('2330')).toBe('平倉');
        expect(takeIntent('2330')).toBe('平倉');
        expect(takeIntent('2330')).toBeUndefined();
    });

    it('標記以帳戶＋商品為 key：同商品別的帳戶的回報拿不走', () => {
        const a = { broker_id: '9A95', account_id: '1111111' };
        const b = { broker_id: '9A95', account_id: '2222222' };
        tagNextReport({ code: 'MXFL6', label: '反手', account: a });
        expect(takeIntent('MXFL6', [], b)).toBeUndefined();
        expect(takeIntent('MXFL6')).toBeUndefined();
        expect(takeIntent('MXFL6', [], a)).toBe('反手');
    });

    it('voiceIntentSend：送出前一刻才標記；原本的檢查丟例外就不標', () => {
        const acct = { broker_id: 'b', account_id: 'a' };
        const blocked = voiceIntentSend({ code: 'MXFL6', label: '反手', account: acct }, () => {
            throw new Error('待對帳');
        });
        expect(() => blocked.beforeSend()).toThrow('待對帳');
        expect(takeIntent('MXFL6', [], acct)).toBeUndefined();

        const ok = voiceIntentSend({ code: 'MXFL6', label: '反手', account: acct });
        // 還沒走到送出前：沒有標記（確認視窗開著的期間不能被別的回報拿走）
        expect(takeIntent('MXFL6', [], acct)).toBeUndefined();
        ok.beforeSend();
        ok.beforeSend(); // 重走一次不會多標
        ok.settle(Object.assign(new Error('unknown'), { mutationOutcomeUnknown: true }));
        // 結果未知：保留語意
        expect(takeIntent('MXFL6', [], acct)).toBe('反手');
        expect(takeIntent('MXFL6', [], acct)).toBeUndefined();

        const notSent = voiceIntentSend({ code: 'MXFL6', label: '反手', account: acct });
        notSent.beforeSend();
        notSent.settle(Object.assign(new Error('risk'), { mutationNotStarted: true }));
        expect(takeIntent('MXFL6', [], acct)).toBeUndefined();
    });

    it('面板代號與實際合約代碼都能配到（aliases）', () => {
        tagNextReport({ code: 'MXFR1', label: '平倉' });
        expect(takeIntent('MXFL6', ['MXFR1'])).toBe('平倉');
    });
});
