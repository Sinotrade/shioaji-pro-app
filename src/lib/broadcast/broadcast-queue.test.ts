import { expect, it, vi } from 'vitest';
import { BroadcastQueue, URGENT_DEDUP_MS } from './broadcast-queue';
import { clearBroadcastTrace, getBroadcastTrace } from './broadcast-debug';
import {
    loadBroadcastDiagnostics,
    setBroadcastDiagnosticsEnabled,
} from './broadcast-diagnostics';
import type { TtsEngine } from '../tts';

function makeEngine() {
    const spoken: string[] = [];
    let speaking = false;
    let settle: (() => void) | null = null;
    const engine: TtsEngine = {
        id: 'fake',
        available: true,
        probe: async () => ({ available: true }),
        get speaking() {
            return speaking;
        },
        speak(text: string) {
            spoken.push(text);
            speaking = true;
            return new Promise<void>((resolve) => {
                settle = () => {
                    speaking = false;
                    settle = null;
                    resolve();
                };
            });
        },
        cancelAll() {
            settle?.();
        },
        listVoices: () => [],
    };
    return { engine, spoken, finish: () => settle?.() };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

// 診斷層是選配：打開開關並等它載入，佇列的記錄點才會轉給它
async function setBroadcastTraceEnabled(on: boolean) {
    setBroadcastDiagnosticsEnabled(on);
    if (on) await loadBroadcastDiagnostics();
}

it('does not repeat the exact same sentence for one symbol', async () => {
    const { engine, spoken } = makeEngine();
    const queue = new BroadcastQueue(engine);
    queue.enqueue('台積電 1900.0', { symbolCode: '2330' });
    queue.enqueue('台積電 1900.0', { symbolCode: '2330' });
    expect(spoken).toEqual(['台積電 1900.0']);
});

it('announces the same sentence for different symbols', async () => {
    const { engine, spoken, finish } = makeEngine();
    const queue = new BroadcastQueue(engine);
    queue.enqueue('漲停', { symbolCode: '2330' });
    queue.enqueue('漲停', { symbolCode: '2317' });
    // 語音是序列的：第二句排在第一句後面
    expect(spoken).toEqual(['漲停']);
    finish();
    await flush();
    expect(spoken).toEqual(['漲停', '漲停']);
});

it('排隊時 trace 記下「排在第幾句」（P2-3 用來分辨誰在排）', async () => {
    await setBroadcastTraceEnabled(true);
    clearBroadcastTrace();
    const { engine, spoken, finish } = makeEngine();
    const queue = new BroadcastQueue(engine);
    queue.enqueue('第一句', { symbolCode: '1111' }); // 立刻念 → 不需排隊，不記錄
    queue.enqueue('第二句', { symbolCode: '2222' }); // 正在念 1 句
    queue.enqueue('第三句', { symbolCode: '3333' }); // 正在念 1 句 ＋ 佇列 1 句
    expect(spoken).toEqual(['第一句']);

    const queueLines = getBroadcastTrace()
        .filter((e) => e.kind === 'queue')
        .map((e) => e.text);
    expect(queueLines).toEqual([
        '«第二句» 排在第 2 句（前面 1 句：佇列 0 · 正在念 1）',
        '«第三句» 排在第 3 句（前面 2 句：佇列 1 · 正在念 1）',
    ]);
    // 開始念的那一行帶「待播 N」：N = 念完這句之後還剩幾句
    const spokenLines = getBroadcastTrace()
        .filter((e) => e.kind === 'speak')
        .map((e) => e.text);
    expect(spokenLines).toEqual(['«第一句» · 待播 0']);

    finish();
    await flush();
});

it('一句發聲失敗不會讓後面的句子停擺（失敗要記錄，不可靜默吞掉）', async () => {
    const spoken: string[] = [];
    const engine: TtsEngine = {
        id: 'fake-failing',
        available: true,
        probe: async () => ({ available: true }),
        get speaking() {
            return false;
        },
        speak(text: string) {
            spoken.push(text);
            // 模擬 Web Speech 的 onerror（例如被系統打斷）
            return text.includes('失敗')
                ? Promise.reject(new Error('interrupted'))
                : Promise.resolve();
        },
        cancelAll() {},
        listVoices: () => [],
    };
    const queue = new BroadcastQueue(engine);
    queue.enqueue('這句會失敗', { symbolCode: '2330' });
    queue.enqueue('這句要念出來', { symbolCode: '2317' });
    await flush();
    await flush();
    await flush();
    expect(spoken).toEqual(['這句會失敗', '這句要念出來']);
});

it('被過時丟棄的句子不會讓下一次同句話被誤擋（去重記憶不可記錄未念出的句子）', async () => {
    const spoken: string[] = [];
    // 用物件持有器而不是 let：TS 的控制流分析看不到 Promise executor 內的
    // 賦值，`let release: (() => void) | null` 在呼叫端會被窄化成 null。
    const gate: { release: (() => void) | null } = { release: null };
    const engine: TtsEngine = {
        id: 'fake-blocking',
        available: true,
        probe: async () => ({ available: true }),
        get speaking() {
            return gate.release !== null;
        },
        speak(text: string) {
            spoken.push(text);
            return new Promise<void>((resolve) => {
                gate.release = () => {
                    gate.release = null;
                    resolve();
                };
            });
        },
        cancelAll() {},
        listVoices: () => [],
    };
    let now = 0;
    const queue = new BroadcastQueue(engine, () => now, 10_000);

    queue.enqueue('第一句', { symbolCode: 'X' }); // pump 開始念，卡住
    await flush();
    queue.enqueue('第二句', { symbolCode: 'Y' }); // 排隊中，且被寫進去重記憶
    now = 20_000; // 放置超過 10 秒
    gate.release?.();
    await flush();
    await flush();
    expect(spoken).toEqual(['第一句']); // 「第二句」被過時丟棄

    // 重新排「從未真正念過」的第二句 → 必須念出來
    now = 21_000;
    queue.enqueue('第二句', { symbolCode: 'Y' });
    gate.release?.();
    await flush();
    expect(spoken).toContain('第二句');
});

it('drops a queued announcement that went stale while waiting', async () => {
    let now = 0;
    const { engine, spoken, finish } = makeEngine();
    const queue = new BroadcastQueue(engine, () => now);
    queue.enqueue('第一句', { symbolCode: '2330' });
    queue.enqueue('第二句', { symbolCode: '2317' });
    expect(spoken).toEqual(['第一句']);

    now = 11_000; // 排隊超過 10 秒 → 市場早就變了，不念
    finish();
    await flush();
    expect(spoken).toEqual(['第一句']);
});

it('interrupts the current speech and drops the backlog for an urgent message', async () => {
    const { engine, spoken } = makeEngine();
    const queue = new BroadcastQueue(engine);
    queue.enqueue('普通句', { symbolCode: '2330' });
    queue.enqueue('排隊句', { symbolCode: '2317' });
    expect(spoken).toEqual(['普通句']);

    queue.enqueue('急件', { symbolCode: '2330', interrupt: true });
    await flush();
    expect(spoken).toEqual(['普通句', '急件']);
});

it('keeps the dedup memory across an interrupt', async () => {
    const { engine, spoken } = makeEngine();
    const queue = new BroadcastQueue(engine);
    queue.enqueue('台積電 1900.0', { symbolCode: '2330' });
    queue.enqueue('急件', { symbolCode: '2330', interrupt: true });
    await flush();
    expect(spoken).toEqual(['台積電 1900.0', '急件']);

    // 記憶還在 → 同一句話不會再念一次
    queue.enqueue('台積電 1900.0', { symbolCode: '2330' });
    await flush();
    expect(spoken).toEqual(['台積電 1900.0', '急件']);
});

it('插播會在 trace 留下「清掉幾句、打斷哪一句」的證據（實測靠這行驗打斷）', async () => {
    await setBroadcastTraceEnabled(true);
    clearBroadcastTrace();
    try {
        const { engine, spoken } = makeEngine();
        const queue = new BroadcastQueue(engine);
        queue.enqueue('小型台積電期貨 近月 2227', { symbolCode: 'QFFR1' });
        queue.enqueue('聯電期貨 近月 91.3', { symbolCode: 'CCFR1' });
        queue.enqueue('委託 賣出 MXFL6 1 口 40499', { interrupt: true });
        await flush();

        const line = getBroadcastTrace().find((e) => e.kind === 'interrupt');
        expect(line?.text).toContain('清掉排隊 1 句');
        expect(line?.text).toContain('打斷正在念的「小型台積電期貨 近月 2227」');
        expect(line?.text).toContain('«委託 賣出 MXFL6 1 口 40499»');
        // 記錄不影響行為：急件照樣念，被清掉的排隊句不念
        expect(spoken).toEqual(['小型台積電期貨 近月 2227', '委託 賣出 MXFL6 1 口 40499']);
    } finally {
        await setBroadcastTraceEnabled(false);
        clearBroadcastTrace();
    }
});

it('沒有句子在念時插播，trace 也寫得出原因（不是靜靜地什麼都沒有）', async () => {
    await setBroadcastTraceEnabled(true);
    clearBroadcastTrace();
    try {
        const { engine } = makeEngine();
        const queue = new BroadcastQueue(engine);
        queue.enqueue('急件', { interrupt: true });

        const line = getBroadcastTrace().find((e) => e.kind === 'interrupt');
        expect(line?.text).toContain('沒有排隊中的句子');
        expect(line?.text).toContain('目前沒有句子在念');
    } finally {
        await setBroadcastTraceEnabled(false);
        clearBroadcastTrace();
    }
});

it('同一個事件（相同 dedupeKey）重複排入只念一次（重複回報不會跳針）', async () => {
    // 實測依據 tools/broadcast-trace-20261207-085902.txt 行 937–943：
    // 同一筆回報在 3ms 內處理兩次，兩個相同的「委託 賣出 …」都走插播，
    // 第二句把第一句換掉（只念 5ms）→ 聽起來是跳針。
    const { engine, spoken, finish } = makeEngine();
    let clock = 1_000;
    const queue = new BroadcastQueue(engine, () => clock);
    const cancelAll = vi.spyOn(engine, 'cancelAll');

    queue.enqueue('委託 賣出 TXFL6 1 口 市價', { interrupt: true, dedupeKey: 'order:e1' });
    // 第一次插播本來就會 cancelAll（合法），之後的清除才代表「重複也被打斷」
    cancelAll.mockClear();
    // 正在念的同一事件再插播一次 → 直接丟，連打斷都不做
    clock += 3;
    queue.enqueue('委託 賣出 TXFL6 1 口 市價', { interrupt: true, dedupeKey: 'order:e1' });
    expect(spoken).toEqual(['委託 賣出 TXFL6 1 口 市價']);
    expect(cancelAll).not.toHaveBeenCalled();

    // 念完了，但還在窗內 → 仍然不重念
    finish();
    await flush();
    clock += 1_000;
    queue.enqueue('委託 賣出 TXFL6 1 口 市價', { interrupt: true, dedupeKey: 'order:e1' });
    await flush();
    expect(spoken).toEqual(['委託 賣出 TXFL6 1 口 市價']);

    // 窗外 → 當成新事件
    clock += URGENT_DEDUP_MS + 1;
    queue.enqueue('委託 賣出 TXFL6 1 口 市價', { interrupt: true, dedupeKey: 'order:e1' });
    await flush();
    expect(spoken).toEqual(['委託 賣出 TXFL6 1 口 市價', '委託 賣出 TXFL6 1 口 市價']);
    finish();
    await flush();
});

it('兩筆同價同量的成交（文字相同、事件不同）3ms 內到也要各念一次', async () => {
    const { engine, spoken, finish } = makeEngine();
    let clock = 1_000;
    const queue = new BroadcastQueue(engine, () => clock);

    queue.enqueue('成交 買進 TXFL6 1 口 23000', { interrupt: true, dedupeKey: 'deal:e1' });
    clock += 3;
    queue.enqueue('成交 買進 TXFL6 1 口 23000', { interrupt: true, dedupeKey: 'deal:e2' });
    await flush();
    finish();
    await flush();
    expect(spoken).toEqual(['成交 買進 TXFL6 1 口 23000', '成交 買進 TXFL6 1 口 23000']);
    finish();
    await flush();
});

it('沒有事件識別的急件不做文字去重：使用者連下兩張同條件單不能被吃掉', async () => {
    const { engine, spoken, finish } = makeEngine();
    let clock = 1_000;
    const queue = new BroadcastQueue(engine, () => clock);

    queue.enqueue('委託 賣出 TXFL6 1 口 市價', { interrupt: true });
    clock += 3;
    queue.enqueue('委託 賣出 TXFL6 1 口 市價', { interrupt: true });
    await flush();
    // 急件不打斷急件：第二張排在第一張念完之後
    expect(spoken).toEqual(['委託 賣出 TXFL6 1 口 市價']);
    finish();
    await flush();
    expect(spoken).toEqual(['委託 賣出 TXFL6 1 口 市價', '委託 賣出 TXFL6 1 口 市價']);
    finish();
    await flush();
});

it('ignores an empty announcement', () => {
    const { engine, spoken } = makeEngine();
    const queue = new BroadcastQueue(engine);
    queue.enqueue('   ', { symbolCode: '2330' });
    expect(spoken).toEqual([]);
});

it('reports a message when it starts speaking, not after it finishes', async () => {
    const { engine, spoken, finish } = makeEngine();
    const onSpeak = vi.fn();
    const queue = new BroadcastQueue(engine, Date.now, 10_000, onSpeak);
    queue.enqueue('台積電 1900.0，創新高', { symbolCode: '2330' });
    // 還在念 → 面板已經要看到「現在正在播這一句」（時間戳 = 開始時間）
    expect(onSpeak).toHaveBeenCalledWith('台積電 1900.0，創新高', '2330');
    // 念完不會再回報一次
    finish();
    await flush();
    expect(onSpeak).toHaveBeenCalledTimes(1);
});

it('does not report a message that was dropped as stale', async () => {
    let now = 0;
    const { engine, spoken, finish } = makeEngine();
    const onSpeak = vi.fn();
    const queue = new BroadcastQueue(engine, () => now, 10_000, onSpeak);
    queue.enqueue('第一句', { symbolCode: '2330' });
    queue.enqueue('第二句', { symbolCode: '2317' });
    now = 11_000;
    finish();
    await flush();
    expect(spoken).toEqual(['第一句']);
    expect(onSpeak).toHaveBeenCalledTimes(1);
    expect(onSpeak).toHaveBeenCalledWith('第一句', '2330');
});

it('does not report a message that was dropped by an interrupt', async () => {
    const { engine, spoken } = makeEngine();
    const onSpeak = vi.fn();
    const queue = new BroadcastQueue(engine, Date.now, 10_000, onSpeak);
    queue.enqueue('普通句', { symbolCode: '2330' });
    queue.enqueue('排隊句', { symbolCode: '2317' });
    // 急件清掉排隊 → 排隊句從來沒被念過 → 不該出現在「最近播報」
    queue.enqueue('急件', { symbolCode: '2330', interrupt: true });
    await flush();
    expect(onSpeak).not.toHaveBeenCalledWith('排隊句', '2317');
    expect(onSpeak).toHaveBeenCalledWith('急件', '2330');
});

it('發聲失敗（例如 not-allowed）的句子不留去重記憶，解鎖後同一句還能再念', async () => {
    let fail = true;
    const spoken: string[] = [];
    const { engine } = makeEngine();
    engine.speak = async (text: string) => {
        if (fail) throw new Error('not-allowed');
        spoken.push(text);
    };
    const queue = new BroadcastQueue(engine);
    queue.enqueue('台積電 1100 漲停', { symbolCode: '2330' });
    await flush();
    expect(spoken).toEqual([]);

    fail = false;
    queue.enqueue('台積電 1100 漲停', { symbolCode: '2330' });
    await flush();
    expect(spoken).toEqual(['台積電 1100 漲停']);
});

it('被急件或 clear() 丟掉、沒念出來的句子不留去重記憶', async () => {
    const { engine, spoken, finish } = makeEngine();
    const queue = new BroadcastQueue(engine);
    queue.enqueue('台積電 1900.0', { symbolCode: '2330' }); // 正在念
    queue.enqueue('聯電 50.0', { symbolCode: '2303' }); // 排隊中
    queue.enqueue('急件', { interrupt: true }); // 丟掉排隊中的聯電
    await flush();
    expect(spoken).toEqual(['台積電 1900.0', '急件']);
    finish();
    await flush();

    queue.enqueue('聯電 50.0', { symbolCode: '2303' });
    await flush();
    expect(spoken).toEqual(['台積電 1900.0', '急件', '聯電 50.0']);
});

it('念行情時同時到兩筆成交（文字相同、事件不同）：第二筆不會把第一筆清掉，兩筆都念完', async () => {
    const { engine, spoken, finish } = makeEngine();
    const queue = new BroadcastQueue(engine);
    queue.enqueue('台積電 1900.0', { symbolCode: '2330' });
    queue.enqueue('一般句', { symbolCode: '2317' });
    // 同一個同步批次裡到達（第一筆還沒開始念）
    queue.enqueue('買進 MXFL6 1 口 40800', { interrupt: true, dedupeKey: 'e-1' });
    queue.enqueue('買進 MXFL6 1 口 40800', { interrupt: true, dedupeKey: 'e-2' });
    await flush();
    expect(spoken).toEqual(['台積電 1900.0', '買進 MXFL6 1 口 40800']);
    // 第一筆念到一半，第三筆急件來：不打斷正在念的急件，排在後面
    queue.enqueue('賣出 MXFL6 1 口 40810', { interrupt: true, dedupeKey: 'e-3' });
    await flush();
    expect(spoken).toEqual(['台積電 1900.0', '買進 MXFL6 1 口 40800']);
    finish();
    await flush();
    finish();
    await flush();
    finish();
    await flush();
    expect(spoken).toEqual([
        '台積電 1900.0',
        '買進 MXFL6 1 口 40800',
        '買進 MXFL6 1 口 40800',
        '賣出 MXFL6 1 口 40810',
    ]);
});
