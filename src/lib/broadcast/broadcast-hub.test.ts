// src/lib/broadcast/broadcast-hub.test.ts — 中樞的訂閱生命週期。
//
// 這裡測的是**整合層**：訂閱、解除訂閱、移除商品後還會不會繼續播報。
// 純函式層（broadcast-rule / broadcast-queue）測不到這一段 —— 而這正是
// 「移除播報商品後仍然持續播報」這個 bug 藏身的地方。

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractInfo } from '../types/contract';
import type { AppNotice } from '../trade';
import {
    normalizeOrderEvent,
    type DealReport,
    type OrderEventReport,
    type OrderReport,
} from '../order-report';

const mocks = vi.hoisted(() => ({
    listeners: new Map<string, Set<() => void>>(),
    quotes: new Map<string, unknown>(),
    contracts: new Map<string, unknown>(),
    /** 目前被 retain 住的行情訂閱數 */
    retained: 0,
    speak: vi.fn(async (_text: string) => {}),
    cancelAll: vi.fn(),
    orderListeners: new Set<(ev: OrderEventReport) => void>(),
    noticeListeners: new Set<(n: AppNotice) => void>(),
    /** 實際合約代碼 → 面板代號（MXFL6 → MXFR1），模擬 stream 的 codeAlias */
    aliases: new Map<string, string>(),
    child: false,
}));

vi.mock('../window-role', () => ({
    isChildWindow: () => mocks.child,
}));

vi.mock('../account-store', () => ({
    getAccountState: () => ({ accounts: [] }),
}));

vi.mock('../stream', () => ({
    getAliasFor: (code: string) => mocks.aliases.get(code),
    getQuote: (code: string) => mocks.quotes.get(code),
    onOrderEvent: (cb: (ev: OrderEventReport) => void) => {
        mocks.orderListeners.add(cb);
        return () => mocks.orderListeners.delete(cb);
    },
    subscribeQuoteStore: (code: string, cb: () => void) => {
        let set = mocks.listeners.get(code);
        if (!set) {
            set = new Set();
            mocks.listeners.set(code, set);
        }
        set.add(cb);
        return () => {
            set!.delete(cb);
        };
    },
}));

vi.mock('../contracts-cache', () => ({
    ensureContract: async (code: string) => {
        const c = mocks.contracts.get(code);
        if (!c) throw new Error(`unknown contract: ${code}`);
        return c;
    },
    getCachedContract: (code: string) => mocks.contracts.get(code),
}));

vi.mock('../quote-ownership', () => ({
    retainQuote: () => {
        mocks.retained++;
        return () => {
            mocks.retained--;
        };
    },
}));

vi.mock('../trade', () => ({
    onNotice: (cb: (n: AppNotice) => void) => {
        mocks.noticeListeners.add(cb);
        return () => mocks.noticeListeners.delete(cb);
    },
}));

vi.mock('../tts', () => ({
    getTtsEngine: () => ({
        id: 'test',
        available: true,
        reason: undefined,
        speaking: false,
        listVoices: () => [],
        cancelAll: mocks.cancelAll,
        probe: async () => ({ available: true }),
        speak: mocks.speak,
    }),
}));

// 面板填的是近月代號（TXFR1），實際合約代碼是 TXFK6 —— 代號不一致是常見情況。
const contract: ContractInfo = {
    code: 'TXFK6',
    security_type: 'FUT',
    exchange: 'TAIFEX',
    target_code: 'TXFR1',
    name: '臺股期貨 近月',
    currency: 'TWD',
    limit_up: 0,
    limit_down: 0,
    reference: 0,
    day_trade: '',
    update_date: '',
    category: '',
    margin_trading_balance: 0,
    short_selling_balance: 0,
};

function fireTick(code: string) {
    mocks.listeners.get(code)?.forEach((cb) => cb());
}

function setTick(code: string, price: number) {
    mocks.quotes.set(code, { tick: { close: price, high: price, low: price } });
}

// ---- 回報 fake 的統一入口 ----
//
// 這裡的假回報一律經過正式路徑 normalizeOrderEvent()，用生產 wire 形狀
// （{ state, data: { FuturesOrder | FuturesDeal | ... } }，同 src/lib/fixtures/*.json）
// 產生 OrderEventReport；不手寫 OrderReport／DealReport。
//
// 為什麼（PR #513 審查發現）：手寫物件漏欄位、欄位名打錯（例如多了一個型別上不存在的
// unitText），而 mock 監聽器收 unknown，TypeScript 完全不會叫；正式環境才會出現的形狀
// （期貨回報 code 只帶根代碼、raw 包在 data.FuturesOrder 底下）就永遠測不到。
type OrderWireFake = Partial<Omit<OrderReport, 'kind' | 'raw'>> & {
    fullCode?: string;
    account?: { broker_id: string; account_id: string };
};
type DealWireFake = Partial<Omit<DealReport, 'kind' | 'raw'>> & {
    fullCode?: string;
    brokerId?: string;
    accountId?: string;
    exchangeSeq?: string;
};
type WireMarket = 'stock' | 'futures' | 'us';
const WIRE_STATE: Record<WireMarket, { order: string; deal: string }> = {
    futures: { order: 'FuturesOrder', deal: 'FuturesDeal' },
    stock: { order: 'StockOrder', deal: 'StockDeal' },
    us: { order: 'IntlOrder', deal: 'IntlDeal' },
};

function mustNormalize(payload: unknown): OrderEventReport {
    const ev = normalizeOrderEvent(payload);
    if (!ev) throw new Error('測試 fake 不是合法的回報 payload（normalizeOrderEvent 回 null）');
    return ev;
}

function orderEvent(market: WireMarket, over: OrderWireFake = {}): OrderEventReport {
    const state = WIRE_STATE[market].order;
    const failed = over.failed === true;
    return mustNormalize({
        state,
        data: {
            [state]: {
                operation: {
                    op_type: over.opType ?? 'New',
                    op_code: failed
                        ? (over.opCode && over.opCode !== '00' ? over.opCode : '99')
                        : (over.opCode ?? '00'),
                    op_msg: over.opMsg ?? '',
                },
                order: {
                    id: over.id ?? '',
                    seqno: over.seqno ?? '',
                    ordno: over.ordno ?? '',
                    ...(over.account ? { account: over.account } : {}),
                    action: over.action,
                    price: over.price ?? 0,
                    quantity: over.quantity ?? 0,
                    order_type: over.orderType ?? 'ROD',
                    price_type: over.priceType ?? 'LMT',
                    oc_type: over.ocType ?? 'Auto',
                    order_cond: over.orderCond ?? (market === 'stock' ? 'Cash' : ''),
                    order_lot: over.orderLot ?? (market === 'stock' ? 'Common' : ''),
                },
                status: {
                    order_quantity: over.orderQuantity ?? 0,
                    cancel_quantity: over.cancelQuantity ?? 0,
                    modified_price: over.modifiedPrice ?? 0,
                    exchange_ts: over.ts ?? 0,
                },
                contract: {
                    code: over.code ?? '',
                    full_code: over.fullCode ?? '',
                    ...(over.name ? { name: over.name } : {}),
                },
                event_id: over.eventId ?? '',
            },
        },
    });
}

function dealEvent(market: WireMarket, over: DealWireFake = {}): OrderEventReport {
    const state = WIRE_STATE[market].deal;
    return mustNormalize({
        state,
        data: {
            [state]: {
                code: over.code ?? '',
                action: over.action,
                price: over.price ?? 0,
                quantity: over.quantity ?? 0,
                seqno: over.seqno ?? '',
                ordno: over.ordno ?? '',
                trade_id: over.tradeId ?? '',
                order_lot: over.orderLot ?? (market === 'stock' ? 'Common' : ''),
                ts: over.ts ?? 0,
                event_id: over.eventId ?? '',
                full_code: over.fullCode ?? '',
                exchange_seq: over.exchangeSeq ?? '',
                ...(over.brokerId ? { broker_id: over.brokerId } : {}),
                ...(over.accountId ? { account_id: over.accountId } : {}),
            },
        },
    });
}

// 佇列的 pump 是「await speak → 下一句」的非同步鏈；兩個 0ms tick 在機器負載高時
// 不夠跑完（曾觀察到同一批測試偶發失敗）。放寬到 6 個 tick，讓它穩定收斂。
// 這批測試會驅動真正的佇列 pump（await speak → 下一句），而佇列是模組層單例。
// 在整套測試平行跑、機器同時在建置時，主機偶發停頓會讓預設 5 秒逾時誤判
// （實測：同一輪有 3 支同時失敗、其中一支回報 5021ms）。放寬到 15 秒，
// 正常情況仍是數十毫秒完成。
const TEST_TIMEOUT = { timeout: 15000 };

async function flush() {
    for (let i = 0; i < 6; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
}

describe('broadcast-hub 的訂閱生命週期', TEST_TIMEOUT, () => {
    beforeEach(async () => {
        vi.resetModules();
        mocks.listeners.clear();
        mocks.quotes.clear();
        mocks.contracts.clear();
        mocks.speak.mockClear();
        mocks.cancelAll.mockClear();
        mocks.orderListeners.clear();
        mocks.noticeListeners.clear();
        mocks.child = false;
        mocks.retained = 0;
        mocks.contracts.set('TXFR1', contract);
    });

    it('移除商品後就不再播報（即使還有其他元件持有這檔商品的行情訂閱）', async () => {
        const hub = await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({
            enabled: true,
            quoteEnabled: true,
            cooldownSec: 0,
        });

        hub.setBroadcastQuoteCodes(['TXFR1']);
        await flush();

        // 第一筆 tick 只定基準、不播報
        setTick('TXFK6', 100);
        fireTick('TXFK6');
        await flush();
        expect(mocks.speak).not.toHaveBeenCalled();

        // 第二筆 tick → 播報
        setTick('TXFK6', 101);
        fireTick('TXFK6');
        await flush();
        expect(mocks.speak).toHaveBeenCalledTimes(1);

        // 移除商品
        hub.setBroadcastQuoteCodes([]);
        await flush();

        // 之後的 tick 不應再播報。
        // 關鍵：自選清單可能還持有這檔商品的行情訂閱 → tick 仍會進來。
        // 移除後的第一筆 tick 只會重設基準（不播報），所以要送兩筆才看得出來：
        // 第二筆會再次觸發「最高價」狀態 → 被移除的商品又開始播報。
        setTick('TXFK6', 102);
        fireTick('TXFK6');
        await flush();
        setTick('TXFK6', 103);
        fireTick('TXFK6');
        await flush();
        expect(mocks.speak).toHaveBeenCalledTimes(1);
    });

    it('移除商品時會解除行情 store 的訂閱（不留 listener 洩漏）', async () => {
        const hub = await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({
            enabled: true,
            quoteEnabled: true,
            cooldownSec: 0,
        });

        hub.setBroadcastQuoteCodes(['TXFR1']);
        await flush();
        expect(mocks.listeners.get('TXFK6')?.size).toBe(1);
        expect(mocks.retained).toBe(1);

        hub.setBroadcastQuoteCodes([]);
        await flush();

        expect(mocks.listeners.get('TXFK6')?.size ?? 0).toBe(0);
        expect(mocks.retained).toBe(0);
    });

    it('移除商品後重新加入會從新的基準開始（不會沿用舊的最高／最低價基準）', async () => {
        const hub = await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({
            enabled: true,
            quoteEnabled: true,
            cooldownSec: 0,
        });

        hub.setBroadcastQuoteCodes(['TXFR1']);
        await flush();
        setTick('TXFK6', 100);
        fireTick('TXFK6');
        await flush();

        hub.setBroadcastQuoteCodes([]);
        await flush();

        hub.setBroadcastQuoteCodes(['TXFR1']);
        await flush();

        // 重新加入後的第一筆 tick 只定基準 → 不播報
        setTick('TXFK6', 200);
        fireTick('TXFK6');
        await flush();
        expect(mocks.speak).not.toHaveBeenCalled();
    });
});

describe('broadcast-hub 的診斷 key', TEST_TIMEOUT, () => {
    beforeEach(() => {
        vi.resetModules();
        mocks.listeners.clear();
        mocks.quotes.clear();
        mocks.contracts.clear();
        mocks.contracts.set('TXFR1', contract);
    });

    it('代號與合約代碼不同時（TXFR1 → TXFK6），tick 記在面板代號上，不誤報沒有報價', async () => {
        const hub = await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        // 診斷層是選配：打開並載入後才有商品狀態可看
        const diag = await import('./broadcast-diagnostics');
        diag.setBroadcastDiagnosticsEnabled(true);
        const debug = await diag.loadBroadcastDiagnostics();
        settings.setBroadcastSettings({ enabled: true, quoteEnabled: true, cooldownSec: 0 });
        hub.setBroadcastQuoteCodes(['TXFR1']);
        await flush();
        setTick('TXFK6', 100);
        fireTick('TXFK6');
        // 診斷快照每 250ms 才換一次參考值
        await new Promise((resolve) => setTimeout(resolve, 300));
        const targets = debug.getBroadcastDebug().targets;
        expect(targets.TXFR1?.tickCount).toBe(1);
        expect(targets.TXFK6).toBeUndefined();
        diag.setBroadcastDiagnosticsEnabled(false);
    });

    it('先加商品、之後才打開診斷：商品狀態要顯示合約 OK 與已訂閱（不是「合約=失敗 · 訂閱=無」）', async () => {
        const hub = await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        const diag = await import('./broadcast-diagnostics');
        diag.setBroadcastDiagnosticsEnabled(false);
        settings.setBroadcastSettings({ enabled: true, quoteEnabled: true, cooldownSec: 0 });
        hub.setBroadcastQuoteCodes(['TXFR1']);
        await flush();
        // 報價已經在進來（實測：報價進來曾把合約／訂閱快照一起清掉）
        setTick('TXFK6', 100);
        fireTick('TXFK6');
        setTick('TXFK6', 101);
        fireTick('TXFK6');
        // 播報期間才打開診斷
        diag.setBroadcastDiagnosticsEnabled(true);
        const debug = await diag.loadBroadcastDiagnostics();
        await new Promise((resolve) => setTimeout(resolve, 300));
        const t = debug.getBroadcastDebug().targets.TXFR1;
        expect(t?.contractResolved).toBe(true);
        expect(t?.subscribedTypes).toEqual(['Tick']);
        diag.setBroadcastDiagnosticsEnabled(false);
    });

    it('總開關關著時報價照樣進來：不能被判成「已訂閱但沒有即時報價」', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const hub = await import('./broadcast-hub');
            const settings = await import('./broadcast-settings');
            const diag = await import('./broadcast-diagnostics');
            settings.setBroadcastSettings({ enabled: false, quoteEnabled: true });
            hub.setBroadcastQuoteCodes(['TXFR1']);
            await vi.advanceTimersByTimeAsync(0);
            setTick('TXFK6', 100);
            fireTick('TXFK6');
            await vi.advanceTimersByTimeAsync(9_000);
            expect(diag.getBroadcastStatus().noQuote).toEqual([]);
            hub.clearBroadcastQuoteCodes();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('broadcast-hub 的同商品別名', TEST_TIMEOUT, () => {
    beforeEach(() => {
        vi.resetModules();
        mocks.listeners.clear();
        mocks.quotes.clear();
        mocks.contracts.clear();
        mocks.speak.mockClear();
        mocks.retained = 0;
        mocks.contracts.set('TXFR1', contract);
        mocks.contracts.set('TXFK6', contract);
    });

    it('同一檔商品用兩個代號加入時只訂一份、只念一次；移除其一後另一個接手', async () => {
        const hub = await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, quoteEnabled: true, cooldownSec: 0 });
        hub.setBroadcastQuoteCodes(['TXFR1', 'TXFK6']);
        await flush();
        expect(mocks.retained).toBe(1);
        expect(mocks.listeners.get('TXFK6')?.size).toBe(1);

        setTick('TXFK6', 100);
        fireTick('TXFK6');
        setTick('TXFK6', 101);
        fireTick('TXFK6');
        await flush();
        expect(mocks.speak).toHaveBeenCalledTimes(1);

        hub.setBroadcastQuoteCodes(['TXFK6']);
        await flush();
        await flush();
        expect(mocks.retained).toBe(1);
        expect(mocks.listeners.get('TXFK6')?.size).toBe(1);
    });
});

describe('broadcast-hub 的事件來源與總開關', TEST_TIMEOUT, () => {
    beforeEach(() => {
        vi.resetModules();
        mocks.speak.mockClear();
        mocks.cancelAll.mockClear();
        mocks.orderListeners.clear();
        mocks.noticeListeners.clear();
        mocks.child = false;
    });

    it('回報只在主視窗接（避免每個視窗各念一次）；通知每個視窗接自己的', async () => {
        mocks.child = true;
        await import('./broadcast-hub');
        expect(mocks.orderListeners.size).toBe(0);
        expect(mocks.noticeListeners.size).toBe(1);

        vi.resetModules();
        mocks.noticeListeners.clear();
        mocks.child = false;
        await import('./broadcast-hub');
        expect(mocks.orderListeners.size).toBe(1);
        expect(mocks.noticeListeners.size).toBe(1);
    });

    it('關掉總開關會打斷正在念的句子並清空佇列', async () => {
        const hub = await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true });
        hub.broadcastMessage('測試一');
        hub.broadcastMessage('測試二');
        expect(mocks.cancelAll).not.toHaveBeenCalled();

        settings.setBroadcastSettings({ enabled: false });
        expect(mocks.cancelAll).toHaveBeenCalledTimes(1);
        await flush();
        // 第二句已被清掉，不會在關閉後才念出來
        expect(mocks.speak).toHaveBeenCalledTimes(1);
    });
});

describe('speakableNoticeText', TEST_TIMEOUT, () => {
    // 與 lib/privacy.ts 的 secretMoney／secretAccount 相同的標記字元
    const money = (s: string) => `\u2061${s}\u2063`;
    const account = (s: string) => `\u2062${s}\u2063`;

    // 每個測試都拿全新的 hub／settings 模組。
    // 為什麼：這個 describe 原本沒有 beforeEach，測試之間共用模組層狀態
    //（佇列、settings、recentReportAt…），所以「哪個測試先跑」會決定誰紅。
    // 實測 `--sequence.shuffle`：seed 42／777 各讓不同測試失敗；CI（Linux、比本機快 6 倍）
    // 踩到第三個子案例（期貨回報完全沒進佇列 → speak 0 次）。
    beforeEach(async () => {
        vi.resetModules();
        mocks.orderListeners.clear();
        mocks.noticeListeners.clear();
        mocks.speak.mockClear();
        mocks.cancelAll.mockClear();
        mocks.contracts.clear();
        mocks.child = false;
        await import('./broadcast-hub'); // 重新訂閱（reset 之後才 import）
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: false, dealEnabled: false });
        await flush();
    });

    it('隱私模式關閉時：金額念原值，帳號仍一律遮（不跟隱私開關走）', async () => {
        const { speakableNoticeText } = await import('./broadcast-hub');
        const text = `當日虧損 ${money('-5000')}，帳號 ${account('9801234')}`;
        expect(
            speakableNoticeText(text, { priv: false, privMoney: false }),
        ).toBe('當日虧損 -5000，帳號 （已隱藏）');
    });

    it('分倉送單的「分公司-帳號」沒有標記、也不在帳戶清單時照樣遮', async () => {
        const { speakableNoticeText } = await import('./broadcast-hub');
        const out = speakableNoticeText('分倉送出 9A95-9801234 買 1 口', {
            priv: false,
            privMoney: false,
        });
        expect(out).not.toContain('9801234');
        expect(out).toBe('分倉送出 9A95-（已隱藏） 買 1 口');
        // 已知帳戶清單裡的帳號即使單獨出現也遮
        expect(
            speakableNoticeText('帳戶 1234567 已登入', { privMoney: false, accountIds: ['1234567'] }),
        ).toBe('帳戶 （已隱藏） 已登入');
    });

    it('遮金額中途打開：排隊中的句子念出來時也遮，紀錄與 trace 匯出也跟著遮', async () => {
        const hub = await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        const privacy = await import('../privacy');
        const { resolveBroadcastText } = await import('./broadcast-privacy');
        const diag = await import('./broadcast-diagnostics');
        diag.setBroadcastDiagnosticsEnabled(true);
        const dbg = await diag.loadBroadcastDiagnostics();
        dbg.clearBroadcastTrace();
        privacy.setPrivacyMoney(false);
        try {
            settings.setBroadcastSettings({ enabled: true, noticeEnabled: true });
            // 第一句佔住發聲，第二句（帶金額）排隊
            let release: () => void = () => undefined;
            mocks.speak.mockClear();
            mocks.speak.mockImplementationOnce(
                () => new Promise<void>((r) => { release = r; }),
            );
            hub.broadcastMessage('第一句');
            for (const cb of mocks.noticeListeners)
                cb({ kind: 'info', title: '當日損益', body: `損益 ${money('-5000')}，帳號 ${account('9801234')}` });
            await flush();
            // 排隊中途打開遮金額
            privacy.setPrivacyMoney(true);
            release();
            await flush();
            const spokenTexts = mocks.speak.mock.calls.map((c) => String(c[0]));
            const second = spokenTexts.find((t) => t.includes('損益'));
            expect(second).toBeDefined();
            expect(second).not.toContain('5000');
            expect(second).not.toContain('9801234');
            // 最近播報：存的是保留標記的文字，顯示時依目前開關遮
            const entry = hub.getBroadcastLog().find((e) => e.text.includes('損益'));
            expect(entry).toBeDefined();
            expect(entry!.text).not.toContain('9801234');
            expect(resolveBroadcastText(entry!.text)).not.toContain('5000');
            // trace 匯出：帳號一律遮、金額依匯出當下的開關
            const exported = dbg.formatBroadcastTrace();
            expect(exported).not.toContain('9801234');
            expect(exported).not.toContain('5000');
            expect(exported).not.toMatch(/[\u2061-\u2063]/);
        } finally {
            privacy.setPrivacyMoney(false);
            diag.setBroadcastDiagnosticsEnabled(false);
            dbg.clearBroadcastTrace();
        }
    });

    it('遮金額／隱私模式開啟時不念出敏感片段', async () => {
        const { speakableNoticeText } = await import('./broadcast-hub');
        const text = `當日虧損 ${money('-5000')}，帳號 ${account('9801234')}`;
        const out = speakableNoticeText(text, { priv: true, privMoney: true });
        expect(out).not.toContain('5000');
        expect(out).not.toContain('9801234');
        expect(out).not.toContain('•');
        expect(out).toBe('當日虧損 （已隱藏），帳號 （已隱藏）');
    });

    it('委託／成交回報是最高優先：會插播並打斷正在念的句子', async () => {
        const hub = await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        mocks.speak.mockClear();
        mocks.cancelAll.mockClear();

        const ev = dealEvent('futures', {
            code: 'MXFL6',
            action: 'Sell',
            price: 40530,
            quantity: 1,
        });
        for (const cb of mocks.orderListeners) cb(ev);
        await flush();

        // 插播語意（queue.interrupt）：清掉排隊的一般句子、打斷正在念的一般句子；
        // 這裡沒有句子在念，所以不必 cancel（打斷的細節由 broadcast-queue.test 驗）
        expect(mocks.speak).toHaveBeenCalledWith(
            expect.stringContaining('40530'),
            expect.anything(),
        );

        // 收尾：把開關關掉並讓佇列跑完，避免影響同檔後續測試
        settings.setBroadcastSettings({ enabled: false });
        await flush();
        await flush();
    });

    it('同一筆委託的「已送出」通知不再念（回報已經念過同一件事）', async () => {
        const hub = await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();

        for (const cb of mocks.orderListeners)
            cb(dealEvent('futures', {
                code: 'MXFL6',
                action: 'Buy',
                price: 40900,
                quantity: 1,
                ordno: 'O1',
            }));
        await flush();
        const afterDeal = mocks.speak.mock.calls.length;
        expect(afterDeal).toBeGreaterThan(0);

        // 實測 2026-12-05 01:02:34：這則通知讓同一個平倉動作變成 3 句
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '⏹ 平倉單已送出', body: 'MXFL6 市價買 1 口' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterDeal);

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    /** 取消回報（兩次實測的實際內容：原始量 5、取消 1 口） */
    function cancelReport(code: string, ordno: string, fullCode?: string) {
        return orderEvent('futures', {
            opType: 'Cancel',
            opCode: '00',
            failed: false,
            code,
            fullCode,
            action: 'Sell',
            price: 37388,
            quantity: 5,
            cancelQuantity: 1,
            modifiedPrice: 0,
            ordno,
            ocType: 'Auto',
        });
    }

    it('取消回報念過後，「刪單結果」通知不再念（一次取消一句）', async () => {
        // 實測：同一次取消念了兩句 ——
        // ①«取消賣出 MXFL6 1 口» 2.0s ②«刪單結果，MXFL6 @37,399：已確認取消 1 筆。» 4.2s
        // 取消屬於下單交易：回報已經講過，通知不必再講一次。
        const diag = await import('./broadcast-diagnostics');
        await import('./broadcast-hub');
        const dbg = await diag.loadBroadcastDiagnostics();
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        diag.setBroadcastDiagnosticsEnabled(true);
        dbg.clearBroadcastTrace();
        mocks.speak.mockClear();

        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'C1'));
        await flush();
        expect(mocks.speak).toHaveBeenCalledWith(
            expect.stringContaining('取消'),
            expect.anything(),
        );
        const afterCancel = mocks.speak.mock.calls.length;

        // 實際文案：帶代號與價格
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: 'MXFL6 @37,399：已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel);
        // trace 要留下配對決策（cancel-echo），否則事後分不出「靠代號配到」還是「根本沒得配」
        expect(
            dbg.getBroadcastTrace().some(
                (e) =>
                    e.kind === 'cancel-echo' &&
                    e.text.includes('MXFL6') &&
                    e.text.includes('不念'),
            ),
        ).toBe(true);

        settings.setBroadcastSettings({ enabled: false });
        diag.setBroadcastDiagnosticsEnabled(false);
        dbg.clearBroadcastTrace();
        await flush();
    });

    it('「刪單結果」body 沒有代號時也抑制（實測文案就是這種）', async () => {
        // 實際文案是「刪單結果｜已確認取消 1 筆。」—— 沒有代號、沒有價格，
        // 只靠代號比對的抑制會漏掉這一種。而它比取消句還少資訊，更不該重複念。
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();

        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'C2'));
        await flush();
        const afterCancel = mocks.speak.mock.calls.length;

        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: '已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel);

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('沒有對應取消回報的「刪單結果」照樣念（回報鏈路壞掉時唯一的確認）', async () => {
        // 委託回報訂閱失敗時（實測）不會有取消句，
        // 這時刪單結果是唯一那次確認 —— 不能被抑制規則吞掉。
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();

        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: '已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak).toHaveBeenCalledWith(
            expect.stringContaining('刪單結果'),
            expect.anything(),
        );

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('「刪單結果」講的是別筆單的代號時不抑制', async () => {
        // 手動取消 MXFL6 之後，另一筆 TXFL6 的刪單結果（可能是別的視窗／Agent 取消的）
        // 不是同一件事，不能被剛念過的取消回報吞掉。
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();

        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'C3'));
        await flush();
        const afterCancel = mocks.speak.mock.calls.length;

        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: 'TXFL6 @40,530：已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel + 1);
        expect(mocks.speak.mock.calls.at(-1)?.[0]).toContain('刪單結果');

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('連續兩筆取消 → 兩則無代號的刪單結果各消耗一筆，第三則照念', async () => {
        // 「全部刪單」會產生多筆取消回報（每筆都念）與多則刪單結果 ——
        // 配對要一對一，不能一則通知把之後的取消都吞掉，也不能一筆取消吞掉多則。
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();

        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'C4'));
        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'C5'));
        await flush();
        const afterCancels = mocks.speak.mock.calls.length;
        expect(afterCancels).toBe(2);

        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: '已確認取消 1 筆。' });
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: '已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancels);

        // 第三則沒有對應的取消回報（例如別的視窗取消的）→ 要念
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: '已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancels + 1);

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('取消回報超過抑制窗才到的「刪單結果」照樣念', async () => {
        // 窗長與「已送出」共用 REPORT_ECHO_MS（3 秒）。超窗就不是同一件事的重複，
        // 該念（寧可多念一次，也不要吞掉延遲送達的確認）。
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();

        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'C6'));
        await flush();
        const afterCancel = mocks.speak.mock.calls.length;

        await new Promise((resolve) => setTimeout(resolve, 3100));
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: '已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel + 1);

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('回報是實際合約代碼、通知是面板代號時也能抑制（MXFL6 vs MXFR1）', async () => {
        // 實測 2026-12-05 01:25:07：回報 code=MXFL6、通知 body「MXFR1 1 @ 市價（送出中 #0C805B）」。
        // 字串相等比對配不到 → 通知又念了一次、還念了 4.2 秒（含單號）。
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();
        mocks.aliases.set('MXFL9', 'MXFR9');

        for (const cb of mocks.orderListeners)
            cb(dealEvent('futures', {
                code: 'MXFL9',
                action: 'Sell',
                price: 40854,
                quantity: 1,
                ordno: 'O5',
            }));
        await flush();
        const afterDeal = mocks.speak.mock.calls.length;
        expect(afterDeal).toBeGreaterThan(0);

        for (const cb of mocks.noticeListeners)
            cb({
                kind: 'ok',
                title: '⚡ 賣出已送出',
                body: 'MXFR9 1 @ 市價（送出中 #0C805B）',
            });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterDeal);

        mocks.aliases.clear();
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('沒有對應回報的「已送出」通知照樣念（不能失去唯一那次確認）', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        await flush();
        mocks.speak.mockClear();

        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '⏹ 平倉單已送出', body: '2330 市價賣 2 張' });
        // 確認句現在先等一個窗（回報常在幾十毫秒內後到）→ 等不到回報才念
        await new Promise((resolve) => setTimeout(resolve, 3100));
        await flush();
        expect(mocks.speak).toHaveBeenCalledWith(
            '平倉單已送出，2330 市價賣 2 張',
            expect.anything(),
        );

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('子視窗不念「已送出」確認句（回報由主視窗念），錯誤類照念', async () => {
        // 實測依據 tools/broadcast-trace-20261207-084800.txt 行 368–374：
        // popout 內下單時通知只在 popout 觸發，而 popout 的 recentReportAt 沒有
        // 主視窗的紀錄 → 舊的抑制判斷必然失效，一個動作會多念第三句。
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        await flush();
        mocks.child = true;
        mocks.speak.mockClear();

        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '⚡ 賣出已送出', body: 'TXFR1 1 市價' });
        await flush();
        expect(mocks.speak).not.toHaveBeenCalled();

        // 「未送出」是子視窗才知道的失敗，不能被上面的規則吞掉
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'err', title: '⏹ 平倉未送出', body: '背景執行的狀態尚未取得。' });
        await flush();
        expect(mocks.speak).toHaveBeenCalledWith('平倉未送出', expect.anything());

        mocks.child = false;
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('子視窗的取消確認（標題「刪單」）也不念；「刪單失敗」照念', async () => {
        // 實測（popout 內取消一筆）：
        //   [popout] notice（ok）：刪單｜MXFR1 37,228：已確認取消 1 筆。   ← 標題是「刪單」
        //   [popout] speak «刪單，MXFR1 37,228：已確認取消 1 筆。»
        //   → 兩個視窗同時發聲：popout 那句 no-start（1500ms 沒開始）、
        //     主視窗 «取消賣出 MXFL6 1 口» 被 interrupted 切在 1365ms（正常 2.0 秒）。
        // 舊條件只認「已送出」→ 這類 ack 在子視窗完全沒被擋。
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        await flush();
        mocks.child = true;
        mocks.speak.mockClear();

        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單', body: 'MXFR1 37,228：已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak).not.toHaveBeenCalled();

        // 「刪單失敗」是子視窗才知道的失敗，不能被這條規則吞掉
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'err', title: '刪單失敗', body: '委託狀態已改變，請重新整理。' });
        await flush();
        expect(mocks.speak).toHaveBeenCalledWith('刪單失敗', expect.anything());

        mocks.child = false;
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('子視窗「刪單」是錯誤通知（kind=err，沒有送出）時照念，不當成確認句', async () => {
        // flash-order 找不到可刪的委託時發 { kind: 'err', title: '⚡ 刪單' } —— 是失敗，不是確認
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        await flush();
        mocks.child = true;
        mocks.speak.mockClear();
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'err', title: '⚡ 刪單', body: 'MXFR1 @ 37,228：找不到這個價位可刪的委託，沒有送出' });
        await flush();
        expect(mocks.speak).toHaveBeenCalledWith('刪單', expect.anything());
        mocks.child = false;
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('主視窗剛念過取消回報，錯誤類「刪單」通知仍照念（不消耗配對）', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();
        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'E1'));
        await flush();
        const afterCancel = mocks.speak.mock.calls.length;
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'err', title: '⚡ 刪單', body: 'MXFL6 @ 37,399：找不到這個價位可刪的委託，沒有送出' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel + 1);
        // 配對沒被錯誤通知消耗：這筆取消自己的確認句仍被抑制
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: 'MXFL6 @37,399：已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel + 1);
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('一則刪單通知只消耗「已確認取消 N 筆」的 N 筆：別筆的取消確認仍被抑制', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();
        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'N1'));
        for (const cb of mocks.orderListeners) cb(cancelReport('TXFL6', 'N2'));
        for (const cb of mocks.orderListeners) cb(cancelReport('2330', 'N3'));
        await flush();
        const afterCancel = mocks.speak.mock.calls.length;
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '批次刪單結果', body: '已確認取消 2 筆。' });
        await flush();
        // 第三筆（2330）自己的確認句：還有配對可消耗 → 不念
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: '2330：已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel);
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('部分失敗的批次（kind=err）照念，但已確認的那幾筆配對要消耗掉，不留著吞下一則', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();
        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'P1'));
        for (const cb of mocks.orderListeners) cb(cancelReport('TXFL6', 'P2'));
        await flush();
        const afterCancel = mocks.speak.mock.calls.length;
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'err', title: '批次刪單結果', body: '已確認取消 2 筆；失敗或結果未知 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel + 1);
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: '已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel + 2);
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('閃電下單同價位刪多筆（一則「⚡ 刪單」N 筆）消耗 N 筆配對', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();
        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'F1'));
        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'F2'));
        await flush();
        const afterCancel = mocks.speak.mock.calls.length;
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '⚡ 刪單', body: 'MXFL6 @ 37,399：已確認取消 2 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel);
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: '已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel + 1);
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('「批次刪單結果」一則通知對應多筆取消：配對全部消耗，不殘留去吞下一則', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();
        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'B1'));
        for (const cb of mocks.orderListeners) cb(cancelReport('TXFL6', 'B2'));
        await flush();
        const afterCancel = mocks.speak.mock.calls.length;
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '批次刪單結果', body: '已確認取消 2 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel);
        // 下一則沒有代號的刪單結果沒有對應的取消回報 → 必須念
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: '已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel + 1);
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('正式環境期貨取消回報 code 只有根代碼（QEF）時，「刪單結果」寫 QEFI6 也能配對', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();
        for (const cb of mocks.orderListeners)
            cb(cancelReport('QEF', 'Q9', 'QEFI6'));
        await flush();
        const afterCancel = mocks.speak.mock.calls.length;
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單結果', body: 'QEFI6 @39,999：已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel);
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('主視窗收到「刪單」通知時，也吃取消回報的回聲抑制', async () => {
        // 與上一支同一個缺陷的另一半：抑制規則若只認「刪單結果」，
        // 上游換個標題寫法（「刪單」）就會漏；兩條規則共用 isOperationAckTitle()。
        // 代號照真機：回報帶合約代碼 MXFL6、通知寫面板代號 MXFR1（靠 codeAlias 配對，
        // 契約解析時由 stream 的 registerCodeAlias 建立）。
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        await flush();
        mocks.speak.mockClear();
        mocks.aliases.set('MXFL6', 'MXFR1');

        for (const cb of mocks.orderListeners) cb(cancelReport('MXFL6', 'C8'));
        await flush();
        const afterCancel = mocks.speak.mock.calls.length;
        expect(afterCancel).toBeGreaterThan(0);

        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '刪單', body: 'MXFR1 37,228：已確認取消 1 筆。' });
        await flush();
        expect(mocks.speak.mock.calls.length).toBe(afterCancel);

        mocks.aliases.delete('MXFL6');
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('確認句先等回報——通知先到、33ms 後回報到，只念回報那一句', async () => {
        // 實測依據：通知「改量已送出…」開始念 → 33ms 後回報插播 → 只念 35ms 被切掉
        // （另一筆同樣情形只念 29ms）
        const diag = await import('./broadcast-diagnostics');
        await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        diag.setBroadcastDiagnosticsEnabled(true);
        const dbg = await diag.loadBroadcastDiagnostics();
        dbg.clearBroadcastTrace();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            await vi.advanceTimersByTimeAsync(0);
            mocks.speak.mockClear();

            for (const cb of mocks.noticeListeners)
                cb({ kind: 'info', title: '改量已送出', body: 'MXFL6 3；等待回報確認' });
            await vi.advanceTimersByTimeAsync(0);
            // 還在等待窗內：一句都還沒念（所以不可能被插播切成碎片）
            expect(mocks.speak).not.toHaveBeenCalled();
            // trace 要寫出「在等回報」，否則事後分不出延遲是排隊還是刻意等
            expect(
                dbg
                    .getBroadcastTrace()
                    .some((e) => e.kind === 'notice' && e.text.includes('先不念：等回報')),
            ).toBe(true);

            // 33ms 後回報到了
            for (const cb of mocks.orderListeners)
                cb(orderEvent('futures', {
                    opType: 'UpdateQty',
                    opCode: '00',
                    failed: false,
                    code: 'MXFL6',
                    name: '',
                    action: 'Buy',
                    price: 37688,
                    quantity: 5,
                    orderQuantity: 3,
                    ordno: 'Q1',
                    ocType: 'Auto',
                    cancelQuantity: 2,
                    modifiedPrice: 0,
                }));
            await vi.advanceTimersByTimeAsync(30);
            expect(mocks.speak).toHaveBeenCalledTimes(1);
            // 念的是「回報那一句」，不是等待中的確認句（文案本身由改量／改價各自決定，
            // 這裡不綁死動詞，免得兩張 PR 的文案調整互相打架）
            expect(mocks.speak.mock.calls[0]![0]).toContain('MXFL6');
            expect(mocks.speak.mock.calls[0]![0]).not.toContain('已送出');

            // 等待窗走完：確認句不念（回報已經取代它）
            await vi.advanceTimersByTimeAsync(3300);
            expect(mocks.speak).toHaveBeenCalledTimes(1);
            expect(
                dbg
                    .getBroadcastTrace()
                    .some((e) => e.kind === 'notice-wait' && e.text.includes('被回報取代')),
            ).toBe(true);
        } finally {
            vi.useRealTimers();
            settings.setBroadcastSettings({ enabled: false });
            diag.setBroadcastDiagnosticsEnabled(false);
            dbg.clearBroadcastTrace();
            await flush();
        }
    });

    it('等不到回報時，1 秒後確認句照常念（不能失去唯一那次確認）', async () => {
        await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            await vi.advanceTimersByTimeAsync(0);
            mocks.speak.mockClear();
            for (const cb of mocks.noticeListeners)
                cb({ kind: 'info', title: '改價已送出', body: 'MXFL6 37666；等待回報確認' });
            await vi.advanceTimersByTimeAsync(0);
            expect(mocks.speak).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(3300);
            expect(mocks.speak).toHaveBeenCalledWith(
                expect.stringContaining('改價已送出'),
                expect.anything(),
            );
        } finally {
            vi.useRealTimers();
            settings.setBroadcastSettings({ enabled: false });
            await flush();
        }
    });

    it('關掉再打開播報：關之前還在等回報的確認句不會在新的一輪念出來', async () => {
        await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            await vi.advanceTimersByTimeAsync(0);
            mocks.speak.mockClear();
            for (const cb of mocks.noticeListeners)
                cb({ kind: 'info', title: '改價已送出', body: 'MXFL6 37555' });
            await vi.advanceTimersByTimeAsync(500);
            settings.setBroadcastSettings({ enabled: false });
            await vi.advanceTimersByTimeAsync(500);
            settings.setBroadcastSettings({ enabled: true });
            await vi.advanceTimersByTimeAsync(3300);
            expect(mocks.speak).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
            settings.setBroadcastSettings({ enabled: false });
            await flush();
        }
    });

    it('連續 3 次等不到回報後不再等：下一則「已送出」立刻念，不能被吞掉', async () => {
        await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            await vi.advanceTimersByTimeAsync(0);
            for (let i = 0; i < 3; i += 1) {
                for (const cb of mocks.noticeListeners)
                    cb({ kind: 'info', title: '改價已送出', body: `MXFL6 3766${i}` });
                await vi.advanceTimersByTimeAsync(3300);
            }
            mocks.speak.mockClear();
            for (const cb of mocks.noticeListeners)
                cb({ kind: 'info', title: '改量已送出', body: 'MXFL6 2 口' });
            await vi.advanceTimersByTimeAsync(0);
            expect(mocks.speak).toHaveBeenCalledWith(
                expect.stringContaining('改量已送出'),
                expect.anything(),
            );
        } finally {
            // 收到任何回報就恢復等待，避免影響同檔後續測試
            for (const cb of mocks.orderListeners)
                cb(dealEvent('futures', { code: 'MXFL6', action: 'Sell', price: 1, quantity: 1 }));
            await vi.advanceTimersByTimeAsync(0);
            vi.useRealTimers();
            settings.setBroadcastSettings({ enabled: false });
            await flush();
        }
    });

    it('市價新委託被跳過後，「已送出」通知也不念（成交那句才是那一次操作的聲音）', async () => {
        // 實測依據：
        //   op=New ptype=MKT → dropped（市價跳過委託句）
        //   通知「平倉單已送出，CDFL6 市價賣 1 口」照念 → 9.2 秒後又念成交
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            await vi.advanceTimersByTimeAsync(0);
            mocks.speak.mockClear();

            for (const cb of mocks.orderListeners)
                cb(orderEvent('futures', {
                    opType: 'New',
                    opCode: '00',
                    failed: false,
                    code: 'CDFL6',
                    name: '',
                    action: 'Sell',
                    price: 0,
                    quantity: 1,
                    orderQuantity: 1,
                    ordno: 'M9',
                    ocType: 'Cover',
                    priceType: 'MKT',
                    cancelQuantity: 0,
                    modifiedPrice: 0,
                }));
            await vi.advanceTimersByTimeAsync(0);
            expect(mocks.speak).not.toHaveBeenCalled(); // 委託句被市價規則跳過

            for (const cb of mocks.noticeListeners)
                cb({ kind: 'ok', title: '⏹ 平倉單已送出', body: 'CDFL6 市價賣 1 口' });
            await vi.advanceTimersByTimeAsync(3300);
            // 確認句也不念 → 這筆市價單在成交回報之前完全不出聲（刻意取捨）
            expect(mocks.speak).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
            settings.setBroadcastSettings({ enabled: false });
            await flush();
        }
    });

    it('模組被重新執行（熱更新）時會接管舊訂閱，同一筆回報只處理一次', async () => {
        // 實測依據 tools/broadcast-trace-20261207-085902.txt：
        // 08:46/08:47 每筆回報 2 筆，改了 hub、熱更新之後 08:57/08:58 變 4 筆
        // （同一句在 1–3ms 內被排入兩次）→ 舊模組的訂閱沒有被解除。
        await import('./broadcast-hub');
        expect(mocks.orderListeners.size).toBe(1);

        vi.resetModules(); // 模擬 vite 熱更新：模組重跑、模組層變數歸零
        await import('./broadcast-hub');
        await flush();
        expect(mocks.orderListeners.size).toBe(1);
        expect(mocks.noticeListeners.size).toBe(1);

        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        await flush();
        mocks.speak.mockClear();

        for (const cb of mocks.orderListeners)
            cb(orderEvent('futures', {
                opType: 'New',
                opCode: '00',
                failed: false,
                code: 'MXFL6',
                action: 'Buy',
                price: 39999,
                quantity: 1,
                ordno: 'O1',
                ocType: 'Auto',
                cancelQuantity: 0,
                modifiedPrice: 0,
            }));
        await flush();
        expect(mocks.speak).toHaveBeenCalledTimes(1);

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('預約單的書號都是 00000，不沿用別張單的名稱', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        await flush();
        mocks.speak.mockClear();
        for (const [code, name] of [['2603', '長榮'], ['2330', '']] as const)
            for (const cb of mocks.orderListeners)
                cb(orderEvent('stock', {
                    opType: 'New', opCode: '00', failed: false, code, name, action: 'Buy',
                    price: 262, quantity: 1, ordno: '00000', ocType: '', orderLot: 'Common',
                    cancelQuantity: 0, modifiedPrice: 0,
                }));
        await flush();
        const said = mocks.speak.mock.calls.map(c => String(c[0]));
        expect(said.filter(s => s.includes('長榮'))).toHaveLength(1);
    });

    it('股票播報用合約名稱，成交句靠 ordno 備忘（期貨仍念代號）', async () => {
        // 實測依據 2026-12-07 10:15 的 trace：股票回報 name=（空）、cache=長榮；
        // 成交回報沒有 name 欄位 → 只能沿用同一筆委託的名稱。
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        await flush();
        mocks.contracts.set('2603', { code: '2603', name: '長榮' });
        mocks.contracts.set('MXFL6', { code: 'MXFL6', name: '小型臺指期貨 202612' });
        mocks.speak.mockClear();

        for (const cb of mocks.orderListeners)
            cb(orderEvent('stock', {
                opType: 'New',
                opCode: '00',
                failed: false,
                code: '2603',
                name: '',
                action: 'Buy',
                price: 262,
                quantity: 1,
                ordno: 'S9',
                ocType: '',
                orderLot: 'Common',
                cancelQuantity: 0,
                modifiedPrice: 0,
            }));
        await flush();
        expect(mocks.speak).toHaveBeenCalledWith(
            '委託 買進 長榮 1 張 262',
            expect.anything(),
        );

        mocks.speak.mockClear();
        for (const cb of mocks.orderListeners)
            cb(dealEvent('stock', {
                code: '2603',
                action: 'Buy',
                price: 262.5,
                quantity: 1,
                ordno: 'S9',
                orderLot: 'Common',
            }));
        await flush();
        expect(mocks.speak).toHaveBeenCalledWith(
            '買進 長榮 1 張 262.5',
            expect.anything(),
        );

        // 期貨即使快取有名字，仍念代號（名稱含年月，念出來太長）
        mocks.speak.mockClear();
        for (const cb of mocks.orderListeners)
            cb(orderEvent('futures', {
                opType: 'New',
                opCode: '00',
                failed: false,
                code: 'MXFL6',
                name: '',
                action: 'Buy',
                price: 39999,
                quantity: 1,
                ordno: 'F9',
                ocType: 'Auto',
                cancelQuantity: 0,
                modifiedPrice: 0,
            }));
        await flush();
        expect(mocks.speak).toHaveBeenCalledWith(
            '委託 買進 MXFL6 1 口 39999',
            expect.anything(),
        );

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('trace 記下回報的 name 與合約快取（判斷名字該從哪裡來）', async () => {
        // 起因：使用者回報股票 2330 被念成「2330」而不是「台積電」（2026-12-07 09:45）。
        // 這一行是判斷「回報沒帶名字」還是「有名字但播報沒用」的唯一依據。
        const diag = await import('./broadcast-diagnostics');
        await import('./broadcast-hub');
        diag.setBroadcastDiagnosticsEnabled(true);
        const dbg = await diag.loadBroadcastDiagnostics();
        dbg.clearBroadcastTrace();
        try {
            for (const cb of mocks.orderListeners)
                cb(orderEvent('stock', {
                    opType: 'New',
                    opCode: '00',
                    failed: false,
                    code: '2330',
                    name: '台積電',
                    action: 'Buy',
                    price: 0,
                    quantity: 1,
                    ordno: 'S1',
                    ocType: '',
                    orderLot: 'Common',
                    cancelQuantity: 0,
                    modifiedPrice: 0,
                }));
            for (const cb of mocks.orderListeners)
                cb(orderEvent('futures', {
                    opType: 'New',
                    opCode: '00',
                    failed: false,
                    code: 'MXFL6',
                    name: '',
                    action: 'Buy',
                    price: 0,
                    quantity: 1,
                    ordno: 'F1',
                    ocType: 'Auto',
                    cancelQuantity: 0,
                    modifiedPrice: 0,
                }));
            for (const cb of mocks.orderListeners)
                cb(dealEvent('stock', {
                    code: '2330',
                    action: 'Buy',
                    price: 2190,
                    quantity: 1,
                    ordno: 'S1',
                    orderLot: 'Common',
                }));

            const lines = dbg
                .getBroadcastTrace()
                .filter((e) => e.kind === 'deal')
                .map((e) => e.text);
            expect(lines[0]).toContain('code=2330');
            expect(lines[0]).toContain('name=台積電'); // 股票委託回報有名字
            expect(lines[1]).toContain('name=（空）'); // 期貨沒有名字 → 念代號是必然
            expect(lines[2]).toContain('name=（DealReport 無此欄位）'); // 成交回報根本沒有 name

            // cache= 是「快取有沒有名字」的觀測點：決定修法要不要 async ensureContract。
            // 這三筆送出時 2330 還沒進快取 → （無）
            expect(lines[0]).toContain('cache=（無）');
            expect(lines[2]).toContain('cache=（無）');

            // 快取有名字之後（例如使用者開過 2330 的圖或下單面板）→ cache=台積電
            mocks.contracts.set('2330', { code: '2330', name: '台積電' });
            for (const cb of mocks.orderListeners)
                cb(orderEvent('stock', {
                    opType: 'New',
                    opCode: '00',
                    failed: false,
                    code: '2330',
                    name: '',
                    action: 'Sell',
                    price: 0,
                    quantity: 1,
                    ordno: 'S2',
                    ocType: '',
                    orderLot: 'Common',
                    cancelQuantity: 0,
                    modifiedPrice: 0,
                }));
            const after = dbg
                .getBroadcastTrace()
                .filter((e) => e.kind === 'deal')
                .map((e) => e.text);
            expect(after[after.length - 1]).toContain('name=（空）');
            expect(after[after.length - 1]).toContain('cache=台積電');
        } finally {
            diag.setBroadcastDiagnosticsEnabled(false);
            dbg.clearBroadcastTrace();
        }
    });

    it('trace 記下委託量與當下有效口數（改價要念 3 口，不是原始 5 口）', async () => {
        // 2026-12 實測：5 口 → 減量 2 口 → 改價，回報念「3 口」。
        // 這兩欄是「事件當下」的量；伺服器最終狀態的 order_quantity 會回到 5 口，
        // 所以 trace 不記下來就只能回頭查 server，事後無法自證。
        const diag = await import('./broadcast-diagnostics');
        await import('./broadcast-hub');
        diag.setBroadcastDiagnosticsEnabled(true);
        const dbg = await diag.loadBroadcastDiagnostics();
        dbg.clearBroadcastTrace();
        try {
            for (const cb of mocks.orderListeners)
                cb(orderEvent('futures', {
                    opType: 'New',
                    opCode: '00',
                    failed: false,
                    code: 'MXFL6',
                    name: '',
                    action: 'Buy',
                    price: 37288,
                    quantity: 5,
                    orderQuantity: 5,
                    ordno: '252FF6',
                    ocType: 'Auto',
                    cancelQuantity: 0,
                    modifiedPrice: 0,
                }));
            for (const cb of mocks.orderListeners)
                cb(orderEvent('futures', {
                    opType: 'UpdatePrice',
                    opCode: '00',
                    failed: false,
                    code: 'MXFL6',
                    name: '',
                    action: 'Buy',
                    price: 37299,
                    quantity: 5,
                    orderQuantity: 3,
                    ordno: '252FF6',
                    ocType: 'Auto',
                    cancelQuantity: 2,
                    modifiedPrice: 37299,
                }));

            const lines = dbg
                .getBroadcastTrace()
                .filter((e) => e.kind === 'deal')
                .map((e) => e.text);
            expect(lines[0]).toContain('op=New');
            expect(lines[0]).toContain('qty=5 work=5');
            expect(lines[1]).toContain('op=UpdatePrice');
            expect(lines[1]).toContain('qty=5 work=3'); // 原始 5 口、當下有效 3 口
        } finally {
            diag.setBroadcastDiagnosticsEnabled(false);
            dbg.clearBroadcastTrace();
        }
    });

    it('成交回報靠同一張委託書號回查出「平倉」', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        mocks.speak.mockClear();

        for (const cb of mocks.orderListeners)
            cb(orderEvent('futures', {
                opType: 'New',
                opCode: '00',
                failed: false,
                code: 'MXFL6',
                action: 'Buy',
                price: 39999,
                quantity: 1,
                ordno: 'O9',
                ocType: 'Cover',
                cancelQuantity: 0,
                modifiedPrice: 0,
            }));
        await flush();
        for (const cb of mocks.orderListeners)
            cb(dealEvent('futures', {
                code: 'MXFL6',
                action: 'Buy',
                price: 40900,
                quantity: 1,
                ordno: 'O9',
            }));
        await flush();

        const texts = mocks.speak.mock.calls.map((c) => String(c[0]));
        expect(texts.some((t) => t.includes('平倉委託 買進 MXFL6 1 口 39999'))).toBe(true);
        expect(texts.some((t) => t.includes('平倉買進 MXFL6 1 口 40900'))).toBe(true);

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('下單端標記「反手」會帶到委託與成交兩句，且只作用一次', async () => {
        const settings = await import('./broadcast-settings');
        const intent = await import('./broadcast-intent');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        mocks.speak.mockClear();
        intent.clearIntents();

        intent.tagNextReport({ code: 'MXFL7', label: '反手' });
        for (const cb of mocks.orderListeners)
            cb(orderEvent('futures', {
                opType: 'New',
                opCode: '00',
                failed: false,
                code: 'MXFL7',
                action: 'Buy',
                price: 39999,
                quantity: 2,
                ordno: 'R1',
                ocType: 'Auto',
                cancelQuantity: 0,
                modifiedPrice: 0,
            }));
        await flush();
        for (const cb of mocks.orderListeners)
            cb(dealEvent('futures', {
                code: 'MXFL7',
                action: 'Buy',
                price: 40849,
                quantity: 2,
                ordno: 'R1',
            }));
        await flush();

        const texts = mocks.speak.mock.calls.map((c) => String(c[0]));
        expect(texts.some((t) => t === '反手委託 買進 MXFL7 2 口 39999')).toBe(true);
        expect(texts.some((t) => t === '反手買進 MXFL7 2 口 40849')).toBe(true);

        // 一次性：下一筆同商品的一般新倉不能再被標成反手
        mocks.speak.mockClear();
        for (const cb of mocks.orderListeners)
            cb(orderEvent('futures', {
                opType: 'New',
                opCode: '00',
                failed: false,
                code: 'MXFL7',
                action: 'Buy',
                price: 39999,
                quantity: 1,
                ordno: 'R2',
                ocType: 'Auto',
                cancelQuantity: 0,
                modifiedPrice: 0,
            }));
        await flush();
        const again = mocks.speak.mock.calls.map((c) => String(c[0]));
        expect(again.some((t) => t.startsWith('反手'))).toBe(false);

        intent.clearIntents();
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('「反手」標記只給同一帳戶的回報；委託書號備忘也分帳戶', async () => {
        const settings = await import('./broadcast-settings');
        const intent = await import('./broadcast-intent');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        mocks.speak.mockClear();
        intent.clearIntents();
        const A = { broker_id: 'F002000', account_id: '1111111' };
        const B = { broker_id: 'F002000', account_id: '2222222' };
        // 回報的原始內容：委託帳戶在 order.account，成交帳戶在最外層
        const order = (acct: typeof A, ordno: string) =>
            orderEvent('futures', {
                opType: 'New', opCode: '00', failed: false,
                code: 'MXFL9', action: 'Buy', price: 39999, quantity: 2, ordno, ocType: 'Auto',
                cancelQuantity: 0, modifiedPrice: 0, eventId: '',
                account: acct,
            });
        const deal = (acct: typeof A, ordno: string, seq: string) =>
            dealEvent('futures', {
                code: 'MXFL9', action: 'Buy', price: 40800,
                quantity: 2, ordno, eventId: '',
                brokerId: acct.broker_id, accountId: acct.account_id, exchangeSeq: seq,
            });
        // 帳戶 A 標了反手，但帳戶 B 同商品的單先回報 → B 不能拿走
        intent.tagNextReport({ code: 'MXFL9', label: '反手', account: A });
        for (const cb of mocks.orderListeners) cb(order(B, 'v000F'));
        await flush();
        for (const cb of mocks.orderListeners) cb(order(A, 'v000F'));
        await flush();
        // 兩個帳戶的委託書號相同（不同帳戶可能撞號）：成交的語意各自對到自己的委託
        for (const cb of mocks.orderListeners) cb(deal(B, 'v000FK1Y', 's1'));
        await flush();
        for (const cb of mocks.orderListeners) cb(deal(A, 'v000FK1Y', 's2'));
        await flush();

        const texts = mocks.speak.mock.calls.map((c) => String(c[0]));
        expect(texts).toContain('委託 買進 MXFL9 2 口 39999');
        expect(texts).toContain('反手委託 買進 MXFL9 2 口 39999');
        expect(texts).toContain('買進 MXFL9 2 口 40800');
        expect(texts).toContain('反手買進 MXFL9 2 口 40800');
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('正式環境期貨委託回報 code 只有根代碼（QEF）時，用 full_code 對到「反手」標記', async () => {
        const settings = await import('./broadcast-settings');
        const intent = await import('./broadcast-intent');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        mocks.speak.mockClear();
        intent.clearIntents();
        intent.tagNextReport({ code: 'QEFI6', label: '反手' });
        for (const cb of mocks.orderListeners)
            cb(orderEvent('futures', {
                opType: 'New', opCode: '00', failed: false,
                code: 'QEF', fullCode: 'QEFI6', action: 'Sell', price: 39999, quantity: 2, ordno: 'Q1', ocType: 'Auto',
                cancelQuantity: 0, modifiedPrice: 0, eventId: '',
            }));
        await flush();
        const texts = mocks.speak.mock.calls.map((c) => String(c[0]));
        expect(texts.some((t) => t.startsWith('反手委託 賣出'))).toBe(true);
        // 標記已被取用，不殘留
        expect(intent.takeIntent('QEFI6')).toBeUndefined();
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('兩筆同價同量的成交（文字相同、事件不同）連續到達都要念', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        mocks.speak.mockClear();
        const fill = (eventId: string) =>
            dealEvent('futures', {
                code: 'MXFL9', action: 'Sell', price: 40700,
                quantity: 1, ordno: 'Y1', eventId,
            });
        for (const cb of mocks.orderListeners) cb(fill('e-1'));
        for (const cb of mocks.orderListeners) cb(fill('e-2'));
        // 同一個事件重複處理才去重
        for (const cb of mocks.orderListeners) cb(fill('e-2'));
        await flush();
        await flush();
        const texts = mocks.speak.mock.calls.map((c) => String(c[0]));
        expect(texts.filter((t) => t === '賣出 MXFL9 1 口 40700')).toHaveLength(2);
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('回報晚 11 秒才到，仍念得出「反手」（語意不由時鐘決定）', async () => {
        const settings = await import('./broadcast-settings');
        const intent = await import('./broadcast-intent');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        mocks.speak.mockClear();
        intent.clearIntents();
        // 只假造 Date，setTimeout 保持真實（佇列的 pump 靠它）
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-05T02:10:00+08:00'));
        try {
            intent.tagNextReport({ code: 'MXFL8', label: '反手' });
            vi.setSystemTime(new Date('2026-12-05T02:10:11+08:00'));
            for (const cb of mocks.orderListeners)
                cb(orderEvent('futures', {
                    opType: 'New',
                    opCode: '00',
                    failed: false,
                    code: 'MXFL8',
                    action: 'Buy',
                    price: 39999,
                    quantity: 2,
                    ordno: 'R8',
                    ocType: 'Auto',
                    cancelQuantity: 0,
                    modifiedPrice: 0,
                }));
            await flush();
            const texts = mocks.speak.mock.calls.map((c) => String(c[0]));
            expect(texts.some((t) => t.startsWith('反手委託'))).toBe(true);
        } finally {
            vi.useRealTimers();
            intent.clearIntents();
            settings.setBroadcastSettings({ enabled: false });
            await flush();
        }
    });

    it('成交播報關著時，下單端的語意標記仍然會被消耗（不會殘留誤標）', async () => {
        const settings = await import('./broadcast-settings');
        const intent = await import('./broadcast-intent');
        // 預設值：dealEnabled 關閉。先前 takeIntent 在開關之後，標記永遠沒人取用，
        // 之後打開成交播報時會被同一商品的其他單吃掉（審查發現）。
        settings.setBroadcastSettings({ enabled: true, dealEnabled: false });
        mocks.speak.mockClear();
        intent.clearIntents();
        intent.tagNextReport({ code: 'MXFL5', label: '反手' });

        for (const cb of mocks.orderListeners)
            cb(orderEvent('futures', {
                opType: 'New',
                opCode: '00',
                failed: false,
                code: 'MXFL5',
                action: 'Buy',
                price: 0,
                quantity: 2,
                ordno: 'X1',
                ocType: 'Auto',
                cancelQuantity: 0,
                modifiedPrice: 0,
            }));
        await flush();

        // 沒有念（開關關著），但標記已被取用
        expect(mocks.speak).not.toHaveBeenCalled();
        expect(intent.takeIntent('MXFL5')).toBeUndefined();

        intent.clearIntents();
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('舊單的 Cancel／改價回報不會搶走語意標記', async () => {
        const settings = await import('./broadcast-settings');
        const intent = await import('./broadcast-intent');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        mocks.speak.mockClear();
        intent.clearIntents();
        intent.tagNextReport({ code: 'MXFL5', label: '反手' });

        // 同商品的舊單先送來一筆刪單回報 → 不是「這筆新單」，不能消耗標記
        for (const cb of mocks.orderListeners)
            cb(orderEvent('futures', {
                opType: 'Cancel',
                opCode: '00',
                failed: false,
                code: 'MXFL5',
                action: 'Buy',
                price: 40849,
                quantity: 1,
                ordno: 'OLD9',
                ocType: 'Auto',
                cancelQuantity: 1,
                modifiedPrice: 0,
            }));
        await flush();
        expect(intent.takeIntent('MXFL5')).toBe('反手'); // 標記還在

        intent.clearIntents();
        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('4 碼股號只認完整代號（23300 不會被當成 2330）', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();

        // 2330 有一筆回報
        for (const cb of mocks.orderListeners)
            cb(dealEvent('stock', { code: '2330', action: 'Sell', price: 1900, quantity: 1000, ordno: 'S9' }));
        await flush();
        mocks.speak.mockClear();

        // 數量裡剛好含 2330（23300）→ 不是同一個商品，不能吞掉這則通知
        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '⚡ 買進已送出', body: '2317 市價買 23300 股' });
        // 同上：等完確認句的等待窗
        await new Promise((resolve) => setTimeout(resolve, 3100));
        await flush();
        expect(mocks.speak).toHaveBeenCalled();

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('4 碼股號是完整代號時仍會抑制（2330 對 2330）', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true, noticeEnabled: true });
        mocks.speak.mockClear();

        for (const cb of mocks.orderListeners)
            cb(dealEvent('stock', { code: '2317', action: 'Sell', price: 100, quantity: 1, ordno: 'T9' }));
        await flush();
        mocks.speak.mockClear();

        for (const cb of mocks.noticeListeners)
            cb({ kind: 'ok', title: '⚡ 賣出已送出', body: '2317 市價賣 1 股' });
        await flush();
        expect(mocks.speak).not.toHaveBeenCalled();

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('委託書號備忘有市場前綴：不同市場撞號不會互相套用語意', async () => {
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        mocks.speak.mockClear();

        // 期貨的平倉委託（ordno 'Z1'）
        for (const cb of mocks.orderListeners)
            cb(orderEvent('futures', {
                opType: 'New',
                opCode: '00',
                failed: false,
                code: 'MXFL4',
                action: 'Buy',
                price: 39999,
                quantity: 1,
                ordno: 'Z1',
                ocType: 'Cover',
                cancelQuantity: 0,
                modifiedPrice: 0,
            }));
        await flush();
        mocks.speak.mockClear();

        // 美股成交回報剛好同一個書號 → 不該被念成「平倉」
        for (const cb of mocks.orderListeners)
            cb(dealEvent('us', { code: 'AAPL', action: 'Buy', price: 190, quantity: 1, ordno: 'Z1' }));
        await flush();
        const texts = mocks.speak.mock.calls.map((c) => String(c[0]));
        expect(texts.some((t) => t.includes('平倉'))).toBe(false);

        settings.setBroadcastSettings({ enabled: false });
        await flush();
    });

    it('通知文案的 emoji 不會被念出來', async () => {
        // 直接驗「進佇列前」的文字產生：通知走 notify()，每個視窗都可能觸發，
        // 用純函式驗比等佇列時序穩定。
        const hub = await import('./broadcast-hub');
        const privacy = { priv: false, privMoney: false, accountIds: [] as string[] };
        expect(hub.speakableNoticeText('⚡ 平倉未送出', privacy)).toBe('平倉未送出');
        expect(hub.speakableNoticeText('⏹ 平倉單已送出，MXFL6 市價買 1 口', privacy)).toBe(
            '平倉單已送出，MXFL6 市價買 1 口',
        );
    });

});

describe('市價新委託不念委託句', TEST_TIMEOUT, () => {
    beforeEach(() => {
        vi.resetModules();
        mocks.speak.mockClear();
        mocks.orderListeners.clear();
        mocks.noticeListeners.clear();
        mocks.child = false;
    });

    const marketNew = (over: OrderWireFake = {}) =>
        orderEvent('futures', {
            opType: 'New',
            opCode: '00',
            failed: false,
            code: 'MXFL6',
            name: '',
            action: 'Buy',
            price: 0,
            quantity: 1,
            ordno: 'M1',
            ocType: 'Auto',
            priceType: 'MKT',
            cancelQuantity: 0,
            modifiedPrice: 0,
            ...over,
        });

    it('市價新委託不發聲，trace 記下「不念（市價新委託…）」與 ptype=MKT', async () => {
        const diag = await import('./broadcast-diagnostics');
        await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        diag.setBroadcastDiagnosticsEnabled(true);
        const dbg = await diag.loadBroadcastDiagnostics();
        dbg.clearBroadcastTrace();
        await flush();
        mocks.speak.mockClear();

        for (const cb of mocks.orderListeners) cb(marketNew());
        await flush();

        expect(mocks.speak).not.toHaveBeenCalled();
        expect(
            dbg
                .getBroadcastTrace()
                .some((e) => e.kind === 'dropped' && e.text.includes('市價新委託')),
        ).toBe(true);
        // 回報行自己也要寫出 priceType／price，否則「市價被跳過」只有推論、沒有正面證據
        const deal = dbg.getBroadcastTrace().find((e) => e.kind === 'deal');
        expect(deal?.text).toContain('ptype=MKT');
        expect(deal?.text).toContain('price=0');

        settings.setBroadcastSettings({ enabled: false });
        diag.setBroadcastDiagnosticsEnabled(false);
        dbg.clearBroadcastTrace();
        await flush();
    });

    it('限價新委託照常念委託句（只有市價才跳過），trace 寫 ptype=LMT', async () => {
        const diag = await import('./broadcast-diagnostics');
        await import('./broadcast-hub');
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ enabled: true, dealEnabled: true });
        diag.setBroadcastDiagnosticsEnabled(true);
        const dbg = await diag.loadBroadcastDiagnostics();
        dbg.clearBroadcastTrace();
        await flush();
        mocks.speak.mockClear();

        for (const cb of mocks.orderListeners)
            cb(marketNew({ ordno: 'M2', price: 38888, priceType: 'LMT' }));
        await flush();

        expect(mocks.speak).toHaveBeenCalledWith(
            '委託 買進 MXFL6 1 口 38888',
            expect.anything(),
        );
        // 對照組：限價照唸，而且回報行寫的是這一組值（ptype=LMT、price=38888）
        const deal = dbg.getBroadcastTrace().find((e) => e.kind === 'deal');
        expect(deal?.text).toContain('ptype=LMT');
        expect(deal?.text).toContain('price=38888');

        settings.setBroadcastSettings({ enabled: false });
        diag.setBroadcastDiagnosticsEnabled(false);
        dbg.clearBroadcastTrace();
        await flush();
    });
});
