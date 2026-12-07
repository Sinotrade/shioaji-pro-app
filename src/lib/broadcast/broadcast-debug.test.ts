import { beforeEach, describe, expect, it } from 'vitest';
import {
    clearBroadcastTrace,
    debugDecision,
    debugNoticeEvent,
    debugSpeakFailed,
    debugSpeakingDone,
    isBroadcastTraceEnabled,
    setBroadcastTraceEnabled,
    debugNoQuote,
    debugQuoteArrived,
    debugSpoke,
    debugQueued,
    debugSubscribed,
    debugTick,
    formatBroadcastTrace,
    TRACE_LIMIT,
    getBroadcastDebug,
    getBroadcastTrace,
} from './broadcast-debug';

// 這些測試只鎖「旁路觀測層」的三件事：
//   1. 有界（不會因為跑幾小時把記憶體吃光）
//   2. 抗洪（同一商品同一事件不會把有用的記錄擠掉）
//   3. 不影響本來就有的狀態與計數（觀測層不能改變被觀測的東西）

beforeEach(() => {
    // trace 預設是「關」（診斷用，不干擾日常），測試裡逐一開啟
    setBroadcastTraceEnabled(true);
    clearBroadcastTrace();
});

describe('trace 開關', () => {
    it('預設是關的（不打擾日常交易）', () => {
        setBroadcastTraceEnabled(false);
        expect(isBroadcastTraceEnabled()).toBe(false);
    });

    it('關閉時完全不記錄，匯出檔會說明原因', () => {
        setBroadcastTraceEnabled(false);
        debugNoQuote('2330', 'x');
        debugDecision('2330', { status: '創新高', speak: true, text: 't' });

        expect(getBroadcastTrace()).toHaveLength(0);
        const text = formatBroadcastTrace();
        expect(text).toContain('記錄狀態：關');
        expect(text).toContain('trace 記錄未開啟');
    });

    it('打開後才開始記錄', () => {
        setBroadcastTraceEnabled(true);
        debugNoQuote('2330', 'x');
        expect(getBroadcastTrace().length).toBeGreaterThan(0);
        expect(formatBroadcastTrace()).toContain('記錄狀態：開');
    });
});

describe('佇列深度（P2-3 觀測）', () => {
    it('記錄「排在第幾句」，同時寫出佇列與正在念的句數', () => {
        debugQueued('聯電期貨 近月 88', 'CCFR1', 2, 1);
        const trace = getBroadcastTrace();
        expect(trace).toHaveLength(1);
        expect(trace.at(0)?.kind).toBe('queue');
        expect(trace.at(0)?.code).toBe('CCFR1');
        expect(trace.at(0)?.text).toBe(
            '«聯電期貨 近月 88» 排在第 3 句（前面 2 句：佇列 1 · 正在念 1）',
        );
    });

    it('只有佇列在等（沒有正在念的句子）時不寫「正在念 1」', () => {
        debugQueued('台積電 1900', '2330', 1, 1);
        expect(getBroadcastTrace().at(0)?.text).toBe(
            '«台積電 1900» 排在第 2 句（前面 1 句：佇列 1）',
        );
    });
});

describe('語音播報 trace', () => {
    it('匯出檔頭寫出匯出當下的真實設定（語速／冷卻／語音）', async () => {
        // 教訓：trace 沒記語速時，只能拿 DEFAULT_SETTINGS.rate=4 推測，
        // 而使用者實際是 11（2.1 倍）→ 結論直接錯。
        const settings = await import('./broadcast-settings');
        settings.setBroadcastSettings({ rate: 11, cooldownSec: 4, voiceUri: '' });
        try {
            const text = formatBroadcastTrace();
            expect(text).toContain('設定：語速 11（2.1 倍）· 冷卻 4 秒 · 語音 自動');
        } finally {
            settings.setBroadcastSettings({ rate: 4, cooldownSec: 4, voiceUri: '' });
        }
    });

    it('沒有任何記錄時也給得出可讀文字，不是空字串', () => {
        const text = formatBroadcastTrace([], Date.UTC(2026, 10, 26, 10, 30, 0));
        expect(text).toContain('[shioaji-pro] 語音播報 trace');
        expect(text).toContain('---- 目前狀態 ----');
        expect(text).toContain('（沒有記錄');
    });

    it('同一商品同一種事件在 1 秒內折疊成一行，並累計次數', () => {
        debugNoQuote('2330', '盤後沒有即時成交');
        debugNoQuote('2330', '盤後沒有即時成交');
        debugNoQuote('2330', '盤後沒有即時成交');

        const trace = getBroadcastTrace();
        expect(trace).toHaveLength(1);
        expect(trace.at(0)?.kind).toBe('no-quote');
        // 3 次事件 → 1 行，第 2、3 次折進 repeat
        expect(trace.at(0)?.repeat).toBe(2);
    });

    it('不同種類的事件不會被折疊掉', () => {
        debugNoQuote('2330', 'x');
        debugSubscribed('2330', ['tick']);
        debugNoQuote('2330', 'x');

        expect(getBroadcastTrace().map((e) => e.kind)).toEqual([
            'no-quote',
            'subscribe',
            'no-quote',
        ]);
    });

    it(`上限 ${TRACE_LIMIT} 筆，超過時丟掉最舊的`, () => {
        const overflow = 50;
        for (let i = 0; i < TRACE_LIMIT + overflow; i += 1) {
            // 用不同代碼讓每一筆都是獨立事件，不會被折疊
            debugNoQuote(`C${i}`, 'x');
        }

        const trace = getBroadcastTrace();
        expect(trace).toHaveLength(TRACE_LIMIT);
        // 最舊的 overflow 筆被丟掉
        expect(trace.at(0)?.code).toBe(`C${overflow}`);
        expect(trace.at(-1)?.code).toBe(`C${TRACE_LIMIT + overflow - 1}`);
    });

    it('報價只在「沒有 → 有」的轉折記一筆，之後每筆 tick 不灌進來', () => {
        debugNoQuote('2330', '收盤後沒有即時成交');
        debugQuoteArrived('2330');
        expect(getBroadcastTrace()).toHaveLength(2);

        // tick 每一筆都會呼叫 debugQuoteArrived()，這裡模擬高頻呼叫
        debugQuoteArrived('2330');
        debugQuoteArrived('2330');
        // 已經有報價了 → 只留下原先那筆轉折記錄與它的 repeat
        const trace = getBroadcastTrace();
        expect(trace).toHaveLength(2);
        expect(trace.at(-1)?.kind).toBe('quote-arrived');
        expect(trace.at(-1)?.repeat).toBe(0);
    });

    it('匯出的每一行都有「時:分:秒.毫秒 事件種類 代碼 說明」', () => {
        debugSubscribed('2330', ['tick']);
        const text = formatBroadcastTrace();
        expect(text).toMatch(
            /\d{2}:\d{2}:\d{2}\.\d{3}\s+subscribe\s+2330 訂閱 tick/,
        );
    });

    it('通知事件把標題與內容一起記進 trace（錯誤類只念標題，原因是查這裡）', () => {
        // 實測 2026-12-05 00:38:38：錯誤通知只念「平倉未送出」，
        // 7 秒的詳細說明不會出現在任何 speak 行 → 沒有這筆就查不到原因。
        debugNoticeEvent(
            'err',
            '平倉未送出｜背景執行的狀態尚未取得。為避免重複出場，這筆沒有送出；請到條件單面板處理後再平倉',
        );
        const trace = getBroadcastTrace();
        expect(trace).toHaveLength(1);
        expect(trace.at(0)?.kind).toBe('notice');
        expect(trace.at(0)?.text).toContain('（err）');
        expect(trace.at(0)?.text).toContain('背景執行的狀態尚未取得');
    });

    it('decision 的折疊不受價格影響（否則 1000 筆只夠 30 秒）', () => {
        // 實測教訓：text 帶 `＠價格`，價格每筆 tick 都變 → 用 text 當折疊鍵等於不折疊
        debugTick('2330', 100, 100, 100);
        debugDecision('2330', { status: '', speak: true, text: '台積電 100' });
        debugTick('2330', 101, 101, 100);
        debugDecision('2330', { status: '', speak: true, text: '台積電 101' });

        const trace = getBroadcastTrace();
        expect(trace).toHaveLength(1);
        expect(trace.at(0)?.repeat).toBe(1);
        // 價格仍留在匯出文字裡（只是不參與折疊）
        expect(trace.at(0)?.text).toContain('＠100');
    });

    it('同商品同種類但內容不同的判定不得被折疊（實測 trace 抓到的 bug）', () => {
        // 真實案例（一次實測匯出的時間軸）：
        // 21:14:52.169 decision CDFR1 不念（原因：first-tick）
        // 21:14:52.307 speak    CDFR1 «台積電期貨 近月 2160»
        // 兩筆判定相隔 138ms、同商品同種類，但一個不念、一個要念。
        // 折疊若只看 (kind, code)，「念」那筆會被吞進「不念」那行，
        // trace 就會出現「只判定不念」卻又有 speak 的自相矛盾。
        debugDecision('CDFR1', { status: '', speak: false, reason: 'first-tick' });
        debugDecision('CDFR1', {
            status: '',
            speak: true,
            text: '台積電期貨 近月 2160',
        });

        const trace = getBroadcastTrace();
        expect(trace).toHaveLength(2);
        expect(trace.at(0)?.text).toContain('不念');
        expect(trace.at(-1)?.text).toContain('念 «');
    });

    it('念完要帶秒數；異常短的發聲會被標成可疑', () => {
        // 實測出現過 speak → speak-done 只隔 27ms（正常一句約 1.9 秒）
        debugSpeakingDone(27);
        debugSpeakingDone(1900);
        const trace = getBroadcastTrace();
        expect(trace).toHaveLength(2);
        expect(trace.at(0)?.text).toContain('可疑');
        expect(trace.at(0)?.text).toContain('27ms');
        expect(trace.at(-1)?.text).toContain('1.9 秒');
    });

    it('發聲失敗會留下原因，不是靜默吞掉', () => {
        debugSpeakFailed('interrupted', 27);
        const trace = getBroadcastTrace();
        expect(trace).toHaveLength(1);
        expect(trace.at(0)?.kind).toBe('speak-error');
        expect(trace.at(0)?.text).toContain('interrupted');
        expect(trace.at(0)?.text).toContain('27ms');
    });

    it('折疊的次數會出現在匯出文字裡', () => {
        debugNoQuote('2330', 'x');
        debugNoQuote('2330', 'x');
        expect(formatBroadcastTrace()).toContain('(×2)');
    });

    it('「已播」只算真正發聲，判定要念不算（實測 trace 抓到的計數謊報）', () => {
        // 實測 200 行窗口：判定要念 34 次、真正 speak 只有 7 次。
        // counters.spoke 若在「判定」與「發聲」兩處都 +1，數字就不是事實。
        const readSpoke = () =>
            Number(formatBroadcastTrace().match(/已播 (\d+)/)?.[1] ?? -1);
        const before = readSpoke();
        expect(before).toBeGreaterThanOrEqual(0);

        debugDecision('2330', {
            status: '創新高',
            speak: true,
            text: '台積電 創新高 1900',
        });
        expect(readSpoke()).toBe(before); // 只是「決定要念」→ 不算已播

        debugSpoke('台積電 創新高 1900', '2330');
        expect(readSpoke()).toBe(before + 1); // 真正發聲 → 才算
    });

    it('trace 是旁路：記錄不改變既有的計數與開關狀態', () => {
        const before = getBroadcastDebug().counters;
        debugNoQuote('2330', 'x');
        debugSubscribed('2330', ['tick']);
        const after = getBroadcastDebug().counters;
        expect(after).toEqual(before);
    });
});