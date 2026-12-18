import { expect, it, vi } from 'vitest';
import { createWebSpeechEngine, rateToSpeed } from './web-speech-engine';

it('maps the abstract rate scale (-10~20) onto the Web Speech speed', () => {
    expect(rateToSpeed(0)).toBeCloseTo(1);
    expect(rateToSpeed(4)).toBeCloseTo(1.4);
    expect(rateToSpeed(10)).toBeCloseTo(2); // 舊上限：2.0 倍（既有設定值不受影響）
    expect(rateToSpeed(20)).toBeCloseTo(3); // 新上限：3.0 倍
    expect(rateToSpeed(-10)).toBeCloseTo(0.1);
});

it('clamps out-of-range rates instead of passing them through', () => {
    expect(rateToSpeed(99)).toBeCloseTo(3);
    expect(rateToSpeed(-99)).toBeCloseTo(0.1);
});

it('keeps the speed inside the range the Web Speech API accepts', () => {
    for (let rate = -20; rate <= 20; rate++) {
        const speed = rateToSpeed(rate);
        expect(speed).toBeGreaterThanOrEqual(0.1);
        expect(speed).toBeLessThanOrEqual(3);
    }
});

it('notifies subscribers when the voice list arrives late (Chromium / WebView2)', () => {
    // 桌面版（WebView2 158 實測）首次 getVoices() 回空陣列，之後才發 voiceschanged。
    // 面板若只讀一次清單，「語音選擇」就永遠不會出現 —— 這個測試鎖住訂閱行為。
    const listeners = new Map<string, () => void>();
    let voices: { voiceURI: string; name: string; lang: string; localService: boolean }[] = [];
    const synth = {
        getVoices: () => voices,
        addEventListener: (type: string, cb: () => void) => {
            listeners.set(type, cb);
        },
        speak: () => {},
        cancel: () => {},
        speaking: false,
        paused: false,
    };
    // 這個 repo 的測試跑在 node 環境（未安裝 jsdom），因此直接注入 globalThis.window
    const g = globalThis as unknown as { window?: unknown };
    const hadWindow = 'window' in g;
    const originalWindow = g.window;
    g.window = {
        speechSynthesis: synth,
        SpeechSynthesisUtterance: class {
            constructor(public text: string) {}
            rate = 1;
        },
    };

    try {
        const engine = createWebSpeechEngine();
        const seen: string[][] = [];
        const unsubscribe =
            engine.subscribeVoices?.((list) => {
                seen.push(list.map((v) => v.name));
            }) ?? (() => {});

        // 訂閱當下就回呼一次（此時系統還沒載入語音）
        expect(seen).toEqual([[]]);

        voices = [{ voiceURI: 'hanhan', name: 'Microsoft Hanhan', lang: 'zh-TW', localService: true }];
        listeners.get('voiceschanged')?.();
        expect(seen.at(-1)).toEqual(['Microsoft Hanhan']);

        // 解除訂閱後不再更新
        unsubscribe();
        voices = [{ voiceURI: 'yating', name: 'Microsoft Yating', lang: 'zh-TW', localService: true }];
        listeners.get('voiceschanged')?.();
        expect(seen.at(-1)).toEqual(['Microsoft Hanhan']);
    } finally {
        if (hadWindow) g.window = originalWindow;
        else delete g.window;
    }
});

type FakeVoice = { voiceURI: string; name: string; lang: string; localService: boolean };
const LOCAL_ZH: FakeVoice = { voiceURI: 'hanhan', name: 'Microsoft Hanhan', lang: 'zh-TW', localService: true };
const CLOUD_ZH: FakeVoice = { voiceURI: 'google-zh', name: 'Google 國語', lang: 'zh-TW', localService: false };

function withSynth<T>(utterances: { utterance: any }[], run: () => T, voices: FakeVoice[] = [LOCAL_ZH]): T {
    const synth = {
        getVoices: () => voices,
        addEventListener: () => {},
        speak: (u: unknown) => {
            utterances.push({ utterance: u });
        },
        cancel: () => {},
        speaking: false,
        paused: false,
    };
    const g = globalThis as unknown as { window?: unknown };
    const hadWindow = 'window' in g;
    const originalWindow = g.window;
    g.window = {
        speechSynthesis: synth,
        addEventListener: () => {},
        removeEventListener: () => {},
        SpeechSynthesisUtterance: class {
            constructor(public text: string) {}
            rate = 1;
            volume = 1;
            lang = '';
            voice: unknown = null;
            onstart: (() => void) | null = null;
            onend: (() => void) | null = null;
            onerror: ((e: unknown) => void) | null = null;
        },
    };
    try {
        return run();
    } finally {
        if (hadWindow) g.window = originalWindow;
        else delete g.window;
    }
}

it('回報 onStart 的延遲（送出 → 開始發聲）', async () => {
    const sent: { utterance: any }[] = [];
    const started: number[] = [];
    await withSynth(sent, async () => {
        const engine = createWebSpeechEngine();
        const done = engine.speak('測試', {
            onStart: (ms) => started.push(ms),
        });
        const u = sent[0]!.utterance;
        u.onstart();
        u.onend();
        await done;
    });
    expect(started).toHaveLength(1);
    expect(started[0]).toBeGreaterThanOrEqual(0);
});

it('沒等到 onstart 就 reject(no-start) 並回報 onNoStart，佇列不會卡住', async () => {
    vi.useFakeTimers();
    try {
        const sent: { utterance: any }[] = [];
        const noStart: number[] = [];
        const outcome = withSynth(sent, () => {
            const engine = createWebSpeechEngine();
            const promise = engine.speak('測試', {
                onNoStart: (ms) => noStart.push(ms),
            });
            // 完全不觸發 onstart，模擬瀏覽器靜默丟棄 speak()
            vi.advanceTimersByTime(1600);
            return promise.then(
                () => 'resolved',
                (err: Error) => err.message,
            );
        });
        await expect(outcome).resolves.toBe('no-start');
        expect(noStart).toEqual([1500]);
    } finally {
        vi.useRealTimers();
    }
});

it('第一次使用者互動時念一句無聲語音解鎖（Chromium 自動播放限制）', () => {
    const spoken: { text: string; volume: number; voice?: unknown }[] = [];
    const added = new Map<string, () => void>();
    const removed: string[] = [];
    const synth = {
        getVoices: () => [LOCAL_ZH],
        addEventListener: () => {},
        speak: (u: { text: string; volume: number; voice?: unknown }) => {
            spoken.push({ text: u.text, volume: u.volume, voice: u.voice });
        },
        cancel: () => {},
        speaking: false,
        paused: false,
    };
    const g = globalThis as unknown as { window?: unknown };
    const hadWindow = 'window' in g;
    const originalWindow = g.window;
    g.window = {
        speechSynthesis: synth,
        addEventListener: (type: string, cb: () => void) => {
            added.set(type, cb);
        },
        removeEventListener: (type: string) => {
            removed.push(type);
        },
        SpeechSynthesisUtterance: class {
            constructor(public text: string) {}
            rate = 1;
            volume = 1;
            lang = '';
            voice: unknown = null;
            onstart: (() => void) | null = null;
            onend: (() => void) | null = null;
            onerror: ((e: unknown) => void) | null = null;
        },
    };
    try {
        createWebSpeechEngine();
        // 三種互動事件都掛上了
        expect([...added.keys()].sort()).toEqual(['keydown', 'pointerdown', 'touchstart']);
        expect(spoken).toHaveLength(0); // 還沒互動前不發聲

        added.get('pointerdown')?.();
        // 解鎖時送出一句音量 0 的短句，並移除監聽
        expect(spoken).toHaveLength(1);
        expect(spoken[0]!.volume).toBe(0);
        expect(spoken[0]!.voice).toBe(LOCAL_ZH); // 暖機也指定本機語音
        expect(removed.sort()).toEqual(['keydown', 'pointerdown', 'touchstart']);

        // 再一次互動不會重複解鎖
        added.get('pointerdown')?.();
        expect(spoken).toHaveLength(1);
    } finally {
        if (hadWindow) g.window = originalWindow;
        else delete g.window;
    }
});

it('not-allowed 會立刻回報 onBlocked（不必等 1.5 秒逾時）', async () => {
    const sent: { utterance: any }[] = [];
    const blocked: { reason: string; latency: number }[] = [];
    const outcome = await withSynth(sent, async () => {
        const engine = createWebSpeechEngine();
        const promise = engine.speak('測試', {
            onBlocked: (reason, latencyMs) =>
                blocked.push({ reason, latency: latencyMs }),
        });
        // Chromium 實測：約 11–29ms 後以 not-allowed 失敗
        sent[0]!.utterance.onerror({ error: 'not-allowed' });
        return promise.then(
            () => 'resolved',
            (err: Error) => err.message,
        );
    });
    expect(outcome).toBe('not-allowed');
    expect(blocked).toHaveLength(1);
    expect(blocked[0]!.reason).toBe('not-allowed');
    expect(blocked[0]!.latency).toBeGreaterThanOrEqual(0);
});

it('語音清單只列本機語音（localService）；雲端語音不出現', () => {
    const names = withSynth([], () => createWebSpeechEngine().listVoices().map((v) => v.name), [CLOUD_ZH, LOCAL_ZH]);
    expect(names).toEqual(['Microsoft Hanhan']);
});

it('先前存的是雲端語音：改用本機語音念，不送到雲端', async () => {
    const sent: { utterance: any }[] = [];
    await withSynth(sent, async () => {
        const engine = createWebSpeechEngine();
        const done = engine.speak('測試', { voiceUri: CLOUD_ZH.voiceURI });
        sent[0]!.utterance.onend();
        await done;
    }, [CLOUD_ZH, LOCAL_ZH]);
    expect(sent[0]!.utterance.voice).toBe(LOCAL_ZH);
});

it('只有雲端語音時不念（不交給瀏覽器預設語音）', async () => {
    const sent: { utterance: any }[] = [];
    const outcome = await withSynth(sent, async () => {
        const engine = createWebSpeechEngine();
        const probe = await engine.probe();
        // 念不出來就如實回報不可用（面板顯示「語音不可用」與原因）
        expect(probe.available).toBe(false);
        expect(probe.reason).toContain('本機語音');
        return engine.speak('測試').then(() => 'resolved', (err: Error) => err.message);
    }, [CLOUD_ZH]);
    expect(outcome).toBe('no-local-voice');
    expect(sent).toHaveLength(0);
});

it('只有雲端語音時，第一次互動也不送暖機句（空白也不交給雲端語音）', () => {
    const spoken: unknown[] = [];
    const added = new Map<string, () => void>();
    const synth = {
        getVoices: () => [CLOUD_ZH],
        addEventListener: () => {},
        speak: (u: unknown) => {
            spoken.push(u);
        },
        cancel: () => {},
        speaking: false,
        paused: false,
    };
    const g = globalThis as unknown as { window?: unknown };
    const hadWindow = 'window' in g;
    const originalWindow = g.window;
    g.window = {
        speechSynthesis: synth,
        addEventListener: (type: string, cb: () => void) => {
            added.set(type, cb);
        },
        removeEventListener: () => {},
        SpeechSynthesisUtterance: class {
            constructor(public text: string) {}
            volume = 1;
            voice: unknown = null;
        },
    };
    try {
        createWebSpeechEngine();
        added.get('pointerdown')?.();
        expect(spoken).toHaveLength(0);
    } finally {
        if (hadWindow) g.window = originalWindow;
        else delete g.window;
    }
});

/**
 * 子視窗剛開、getVoices() 一定是空的（Chromium／WebView2 要等 voiceschanged）。
 * 實測證據（子視窗第一個播報事件）：
 *   [popout] notice（err）平倉未送出 → speak-call 語音數=0
 *   → speak-error no-local-voice（4ms）→ 錯誤通知整個沒聲音（違反 G-1：錯誤必須念）
 */
function emptyThenLateVoices() {
    let voices: FakeVoice[] = [];
    const listeners = new Map<string, () => void>();
    const sent: { utterance: any }[] = [];
    const synth = {
        getVoices: () => voices,
        addEventListener: (type: string, cb: () => void) => {
            listeners.set(type, cb);
        },
        speak: (u: unknown) => {
            sent.push({ utterance: u });
        },
        cancel: () => {},
        speaking: false,
        paused: false,
    };
    const g = globalThis as unknown as { window?: unknown };
    const hadWindow = 'window' in g;
    const originalWindow = g.window;
    g.window = {
        speechSynthesis: synth,
        addEventListener: () => {},
        removeEventListener: () => {},
        SpeechSynthesisUtterance: class {
            constructor(public text: string) {}
            rate = 1;
            volume = 1;
            lang = '';
            voice: unknown = null;
            onstart: (() => void) | null = null;
            onend: (() => void) | null = null;
            onerror: ((e: unknown) => void) | null = null;
        },
    };
    return {
        sent,
        arrive(next: FakeVoice[]) {
            voices = next;
            listeners.get('voiceschanged')?.();
        },
        restore() {
            if (hadWindow) g.window = originalWindow;
            else delete g.window;
        },
    };
}

it('語音清單還沒載入時，第一句會等 voiceschanged 才念（不再變成 no-local-voice）', async () => {
    const h = emptyThenLateVoices();
    try {
        const engine = createWebSpeechEngine();
        const done = engine.speak('平倉未送出');
        const settled = done.then(
            () => 'resolved',
            (err: Error) => err.message,
        );
        await Promise.resolve();
        await Promise.resolve();
        // 還在等清單：沒有送出 utterance，也還沒有失敗
        expect(h.sent).toHaveLength(0);

        h.arrive([LOCAL_ZH]);
        await Promise.resolve();
        await Promise.resolve();
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0]!.utterance.voice).toBe(LOCAL_ZH);

        h.sent[0]!.utterance.onend();
        await expect(settled).resolves.toBe('resolved');
    } finally {
        h.restore();
    }
});

it('等不到 voiceschanged 時，1.5 秒後仍回報 no-local-voice（不會無限等）', async () => {
    vi.useFakeTimers();
    const h = emptyThenLateVoices();
    try {
        const engine = createWebSpeechEngine();
        let outcome: string | undefined;
        const done = engine.speak('測試').then(
            () => {
                outcome = 'resolved';
            },
            (err: Error) => {
                outcome = err.message;
            },
        );
        await Promise.resolve();
        await Promise.resolve();
        // 關鍵斷言：時間還沒到就「尚未結算」＝真的在等語音清單。
        // （舊版實作沒有等待，這裡已經 reject no-local-voice；只斷言最終結果的測試
        //   抓不到「等待被移除」這類回歸。）
        expect(outcome).toBeUndefined();
        vi.advanceTimersByTime(1600);
        await done;
        expect(outcome).toBe('no-local-voice');
        expect(h.sent).toHaveLength(0);
    } finally {
        h.restore();
        vi.useRealTimers();
    }
});

it('等待中被插播取消：這一句不再出聲，而是 interrupted（避免與急件同時發聲）', async () => {
    // broadcast-queue 的插播靠 engine.cancelAll()：若等待中的句子不能取消，
    // 急件先念、舊句在 voiceschanged 之後接著念 → 兩句疊在一起。
    const h = emptyThenLateVoices();
    try {
        const engine = createWebSpeechEngine();
        let outcome: string | undefined;
        const done = engine.speak('台積電 2045').then(
            () => {
                outcome = 'resolved';
            },
            (err: Error) => {
                outcome = err.message;
            },
        );
        await Promise.resolve();
        await Promise.resolve();
        expect(h.sent).toHaveLength(0); // 還在等語音清單

        engine.cancelAll(); // 急件插播
        h.arrive([LOCAL_ZH]); // 清單到了，但這一句已被取消
        await done;
        expect(outcome).toBe('interrupted');
        expect(h.sent).toHaveLength(0); // 舊句沒有送出 utterance
    } finally {
        h.restore();
    }
});

it('沒有本機語音時只等一次：第二句立刻回報（不讓佇列每句慢 1.5 秒）', async () => {
    vi.useFakeTimers();
    const h = emptyThenLateVoices();
    try {
        const engine = createWebSpeechEngine();
        let first: string | undefined;
        const a = engine.speak('第一句').then(
            () => {
                first = 'resolved';
            },
            (err: Error) => {
                first = err.message;
            },
        );
        vi.advanceTimersByTime(1600);
        await a;
        expect(first).toBe('no-local-voice');

        let second: string | undefined;
        const b = engine.speak('第二句').then(
            () => {
                second = 'resolved';
            },
            (err: Error) => {
                second = err.message;
            },
        );
        await Promise.resolve();
        await Promise.resolve();
        // 不再等：時間只放行 0ms（不推進 1.5 秒）就應該已經結算
        await vi.advanceTimersByTimeAsync(0);
        expect(second).toBe('no-local-voice');
        await b;
        expect(h.sent).toHaveLength(0);
    } finally {
        h.restore();
        vi.useRealTimers();
    }
});

it('等待中被插播：急件那一句仍等同一次語音載入，清單到了就念（不會因等待已用掉而 no-local-voice）', async () => {
    vi.useFakeTimers();
    const h = emptyThenLateVoices();
    try {
        const engine = createWebSpeechEngine();
        const first = engine.speak('台積電 2045').catch((err: Error) => err.message);
        await vi.advanceTimersByTimeAsync(0);
        engine.cancelAll(); // 成交插播
        let urgent: string | undefined;
        const second = engine.speak('成交 賣出 MXFL6').then(
            () => {
                urgent = 'resolved';
            },
            (err: Error) => {
                urgent = err.message;
            },
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(await first).toBe('interrupted');
        expect(urgent).toBeUndefined(); // 還在等同一次語音載入
        h.arrive([LOCAL_ZH]);
        await vi.advanceTimersByTimeAsync(0);
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0]!.utterance.text).toBe('成交 賣出 MXFL6');
        h.sent[0]!.utterance.onend();
        await second;
        expect(urgent).toBe('resolved');
    } finally {
        h.restore();
        vi.useRealTimers();
    }
});

it('voiceschanged 只帶雲端語音時繼續等本機語音（不提早結束等待）', async () => {
    vi.useFakeTimers();
    const h = emptyThenLateVoices();
    try {
        const engine = createWebSpeechEngine();
        let outcome: string | undefined;
        const done = engine.speak('平倉未送出').then(
            () => {
                outcome = 'resolved';
            },
            (err: Error) => {
                outcome = err.message;
            },
        );
        await vi.advanceTimersByTimeAsync(0);
        h.arrive([CLOUD_ZH]);
        await vi.advanceTimersByTimeAsync(0);
        expect(outcome).toBeUndefined();
        h.arrive([CLOUD_ZH, LOCAL_ZH]);
        await vi.advanceTimersByTimeAsync(0);
        expect(h.sent).toHaveLength(1);
        h.sent[0]!.utterance.onend();
        await done;
        expect(outcome).toBe('resolved');
    } finally {
        h.restore();
        vi.useRealTimers();
    }
});
