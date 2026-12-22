// src/lib/tts/web-speech-engine.ts — Web Speech API 實作。
//
// 支援環境：Chrome / Edge / WebView2（Windows）、Safari / WKWebView（macOS）。
// 不支援環境：Linux WebKitGTK（speechSynthesis 為 undefined）→ 回報不可用。
//
// 為什麼自己管佇列而不直接用 speechSynthesis 的內建佇列：
// 上層的「逾時丟棄（排隊超過 10 秒就不念）」需要知道一句話「幾點被要求念」
// 與「幾點真的念出來」，瀏覽器的內建佇列不給這個資訊。佇列放在上層
// （broadcast-queue.ts），engine 只負責單純地把一句話念完。

import type { TtsEngine, TtsProbe, TtsSpeakOptions, TtsVoice } from './tts-engine';

/**
 * 面板滑桿的語速刻度（-10~20，0 = 正常）→ Web Speech 的播放倍率（1 = 正常）。
 * 滑桿刻度每格對應約 10% 的播放速度變化。
 *
 * 為什麼放在 engine 裡而不是共用層：各平台的「語速」語意不同
 * （Web Speech 是倍率、WinRT 是 -10~10 的整數、sherpa 是 length_scale），
 * 映射是平台相關的，必須各做各的。
 */
export function rateToSpeed(rate: number): number {
    // 刻度上限 20 → 倍率 3.0；舊刻度 10 → 2.0，所以放寬不影響既有設定值。
    const normalized = Math.min(20, Math.max(-10, rate));
    return Math.min(3, Math.max(0.1, 1 + normalized * 0.1));
}

/**
 * 送出 speak() 後等多久還沒 onstart 就判定「沒真的發聲」。
 *
 * Chromium 在頁面尚未取得使用者互動前會靜默丟棄 speak()：不觸發 onstart、
 * 也不觸發 onerror。若不設時限，佇列會永遠 `await` 在第一句上，之後所有
 * 播報都排隊不動 —— 這正是「log 有播報、卻沒有聲音，切換總開關後才好」的成因。
 */
const SPEAK_START_TIMEOUT_MS = 1500;

/**
 * 只取**本機**語音（`localService === true`）。
 *
 * 雲端語音（例如 Chrome 的「Google 國語」、Edge 的「… Online (Natural)」）會把
 * 要念的文字送到語音服務商；播報內容有商品、價格、委託與成交，不能離開這台電腦。
 * 所以清單、自動挑選與使用者先前存的選擇，一律只在本機語音裡找。
 */
function getVoices(synth: SpeechSynthesis): SpeechSynthesisVoice[] {
    try {
        return (synth.getVoices() ?? []).filter((v) => v.localService === true);
    } catch {
        return [];
    }
}

const NO_LOCAL_VOICE = '系統沒有可用的本機語音（雲端語音會把播報內容送出，不使用）';

function pickVoice(
    voices: SpeechSynthesisVoice[],
    voiceUri?: string,
): SpeechSynthesisVoice | null {
    if (voiceUri) {
        const exact = voices.find((v) => v.voiceURI === voiceUri);
        if (exact) return exact;
    }
    // 優先繁中，其次任何中文，最後才 fallback 到第一個語音
    return (
        voices.find((v) => /^zh[-_]TW/i.test(v.lang)) ??
        voices.find((v) => /^zh/i.test(v.lang)) ??
        voices[0] ??
        null
    );
}

function unavailable(reason: string): TtsEngine {
    return {
        id: 'web-speech',
        available: false,
        reason,
        probe: async () => ({ available: false, reason }),
        speak: async () => undefined,
        cancelAll: () => undefined,
        speaking: false,
        listVoices: () => [],
    };
}

export function createWebSpeechEngine(): TtsEngine {
    if (typeof window === 'undefined') {
        return unavailable('無瀏覽器環境，語音播報不可用');
    }
    const synth = window.speechSynthesis;
    const UtteranceCtor = window.SpeechSynthesisUtterance;
    if (!synth || !UtteranceCtor) {
        // Linux WebKitGTK 走這條路：語音要靠原生引擎，不是這裡能救的
        return unavailable(
            '此平台的 webview 未實作 Web Speech API（Linux WebKitGTK），語音播報需要原生語音引擎',
        );
    }

    // ── Chromium 的語音自動播放限制 ──────────────────────────────────────
    // 頁面取得「使用者互動」之前，`speechSynthesis.speak()` 不會發出聲音。
    // 實測（2026-12-02，Edge/Chromium）：9 次送出全部以
    //   `onerror: not-allowed` 在 11–29ms 內失敗（不是靜默丟棄）；
    // 使用者點一下畫面後，同一個引擎立刻正常（52ms／158ms 內開始發聲）。
    // 少數環境可能完全不回報，所以仍有下面的 1500ms 逾時保護。
    //
    // 解法：把「使用者在 app 裡的第一下點擊／按鍵」當成解鎖時機，趁那一瞬間
    // 念一句無聲的字，之後真正的播報才會有聲音。用 capture 階段攔，確保在任何
    // 元件處理事件之前就執行（那一下可能被 stopPropagation 吃掉）。
    const UNLOCK_EVENTS = ['pointerdown', 'keydown', 'touchstart'] as const;
    let unlocked =
        typeof navigator !== 'undefined' &&
        navigator.userActivation?.hasBeenActive === true;
    const unlockSpeech = () => {
        if (unlocked) return;
        unlocked = true;
        for (const type of UNLOCK_EVENTS) {
            window.removeEventListener(type, unlockSpeech, true);
        }
        try {
            // 同樣只用本機語音：沒有本機語音就不暖機（不交給可能是雲端的預設語音）
            const local = pickVoice(getVoices(synth));
            if (!local) return;
            // volume 0 的短句：只為了取得播放許可，聽不到聲音
            const warmup = new UtteranceCtor(' ');
            warmup.volume = 0;
            warmup.voice = local;
            synth.speak(warmup);
        } catch {
            // 解鎖失敗不影響主流程；後續 speak() 仍會照常嘗試
        }
    };
    if (
        !unlocked &&
        typeof window !== 'undefined' &&
        typeof window.addEventListener === 'function'
    ) {
        for (const type of UNLOCK_EVENTS) {
            window.addEventListener(type, unlockSpeech, true);
        }
    }

    let voices = getVoices(synth);
    // 第一句常常比 voiceschanged 早到（子視窗剛開時清單一定是空的）。
    // 等的是事件本身，不是輪詢、也不是猜一個時間；1.5 秒上限只是為了不讓佇列無限等。
    // 實測依據：[popout] 錯誤通知「平倉未送出」
    // 語音數=0 → speak() 立刻 no-local-voice（4ms）→ 錯誤通知整個沒聲音（違反「錯誤必須念」）。
    //
    // 只等一次載入（voiceWaitSpent）：真的沒有本機語音的環境（只有雲端語音、或
    // addEventListener 不發事件）若每句都等 1.5 秒，整條佇列會被拖慢，
    // 所以等滿一次 1.5 秒之後就回到原本的快速失敗。
    // 這「一次」是**同一次載入**（voicesReady 共用）：等待中被插播取消的句子不算用掉，
    // 插播進來的急件接著等同一個載入，清單一到就念（否則急件會立刻 no-local-voice）。
    let voicesLoaded = voices.length > 0;
    let voiceWaitSpent = false;
    let voicesReady: Promise<void> | null = null;
    let markVoicesReady: (() => void) | null = null;
    // 等待中的句子也要能被插播取消：cancelAll() 會把 generation 加一並放行
    // cancelWaiters，等待結束後發現 generation 變了就不出聲 —— 否則急件先念、
    // 舊句隨後才出聲，變成兩句同時發聲（broadcast-queue 明訂不可）。
    let generation = 0;
    let cancelWaiters: (() => void)[] = [];
    const VOICE_BACKSTOP_MS = 1500;
    const loadVoicesOnce = (): Promise<void> => {
        if (voicesReady) return voicesReady;
        voicesReady = new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
                voiceWaitSpent = true;
                finish();
            }, VOICE_BACKSTOP_MS);
            const finish = () => {
                clearTimeout(timer);
                markVoicesReady = null;
                voicesReady = null;
                resolve();
            };
            markVoicesReady = finish;
        });
        return voicesReady;
    };
    const waitForVoices = (): Promise<void> => {
        if (voicesLoaded || voiceWaitSpent) return Promise.resolve();
        const ready = loadVoicesOnce();
        return new Promise<void>((resolve) => {
            const done = () => {
                cancelWaiters = cancelWaiters.filter((w) => w !== done);
                resolve();
            };
            cancelWaiters.push(done);
            void ready.then(done);
        });
    };
    const voiceListeners = new Set<(list: TtsVoice[]) => void>();
    const mapVoices = (list: SpeechSynthesisVoice[]): TtsVoice[] =>
        list.map((v) => ({ uri: v.voiceURI, name: v.name, lang: v.lang }));
    const currentVoices = (): TtsVoice[] => mapVoices(voices.length ? voices : getVoices(synth));

    // Chromium／WebView2 的 getVoices() 常常一開始是空的，等 voiceschanged 再補。
    // 補上之後要主動通知訂閱者，否則 UI 只會停在「沒有語音可選」。
    synth.addEventListener?.('voiceschanged', () => {
        voices = getVoices(synth);
        // 只有真的拿到本機語音才算「已載入」；若這一波只有雲端語音（會被過濾掉），
        // 之後仍然值得再等下一次事件。
        voicesLoaded = voices.length > 0;
        const list = currentVoices();
        for (const cb of voiceListeners) cb(list);
        // 只有雲端語音的這一波不放行：本機語音可能下一波才到，交給 1.5 秒上限
        if (voicesLoaded) markVoicesReady?.();
    });

    let current: { utterance: SpeechSynthesisUtterance; resolve: () => void } | null =
        null;

    return {
        id: 'web-speech',
        available: true,

        get speaking() {
            return current !== null;
        },

        listVoices(): TtsVoice[] {
            return currentVoices();
        },

        subscribeVoices(cb: (list: TtsVoice[]) => void): () => void {
            voiceListeners.add(cb);
            // 訂閱時先給目前結果：清單可能早已載入完成
            cb(currentVoices());
            return () => {
                voiceListeners.delete(cb);
            };
        },

        async probe(): Promise<TtsProbe> {
            // Web Speech 的可用性在建構時就定了（speechSynthesis 存不存在），
            // probe 只是把結論原樣交出去；未來原生引擎才需要真的去查檔案。
            // 沒有本機語音＝念不出來（不用雲端語音），要如實回報不可用
            const list = voices.length ? voices : getVoices(synth);
            return list.length
                ? { available: true }
                : { available: false, reason: NO_LOCAL_VOICE };
        },

        async speak(text: string, options?: TtsSpeakOptions): Promise<void> {
            // 清單還沒載入就先等 voiceschanged（已載入時完全不下中斷點，行為不變）。
            // sentAt 取在等待之前：trace 的「送出後 Nms」才會包含等語音的時間，
            // 否則等滿 1.5 秒逾時之後只會記成「4ms 就失敗」，看不出真正花了多久。
            const sentAt = Date.now();
            const gen = generation;
            if (!(voices.length || getVoices(synth).length)) await waitForVoices();
            // 等待期間被插播取消（cancelAll 換了 generation）→ 這一句不該再出聲，
            // 否則急件先念、這一句接著念，兩句會疊在一起。
            if (gen !== generation) throw new Error('interrupted');
            return new Promise<void>((resolve, reject) => {
                if (!text.trim()) {
                    resolve();
                    return;
                }
                // 一定要指定一個本機語音：不指定時瀏覽器用預設語音，預設語音可能是雲端的
                if (!voices.length) voices = getVoices(synth);
                const voice = pickVoice(voices, options?.voiceUri);
                if (!voice) {
                    reject(new Error('no-local-voice'));
                    return;
                }
                const utterance = new UtteranceCtor(text);
                utterance.lang = 'zh-TW';
                utterance.rate = rateToSpeed(options?.rate ?? 0);
                utterance.volume = options?.volume ?? 1;
                utterance.voice = voice;

                const settle = () => {
                    if (current?.utterance === utterance) current = null;
                };

                // 沒等到 onstart 就當成「沒有真的發聲」：回報原因並放掉佇列，
                // 否則整個播報會卡在這一句上（使用者只看到 log 一直長）。
                let started = false;
                const noStartTimer = setTimeout(() => {
                    if (started) return;
                    options?.onNoStart?.(SPEAK_START_TIMEOUT_MS);
                    settle();
                    try {
                        synth.cancel();
                    } catch {
                        // 取消失敗不影響下面的 reject
                    }
                    reject(new Error('no-start'));
                }, SPEAK_START_TIMEOUT_MS);

                utterance.onstart = () => {
                    started = true;
                    clearTimeout(noStartTimer);
                    options?.onStart?.(Date.now() - sentAt);
                };
                utterance.onend = () => {
                    clearTimeout(noStartTimer);
                    settle();
                    resolve();
                };
                utterance.onerror = (event) => {
                    clearTimeout(noStartTimer);
                    // 不要靜默吞掉：把原因往上拋。語音失敗（瀏覽器未啟用語音、
                    // 找不到語音、被系統打斷）使用者只會覺得「沒聲音」，
                    // 只有把 reason 傳到上層，診斷層才寫得出「為什麼沒念」。
                    const reason =
                        (event as SpeechSynthesisErrorEvent).error || 'tts-error';
                    console.warn('[tts] 語音播放失敗', reason, event);
                    // not-allowed＝瀏覽器還沒給播放許可（通常是頁面尚無互動）。
                    // 這條路徑很快就有答案，直接回報讓 UI 立刻提示，不必等逾時。
                    if (reason === 'not-allowed') {
                        options?.onBlocked?.(reason, Date.now() - sentAt);
                    }
                    settle();
                    reject(new Error(reason));
                };

                // cancelAll() 會呼叫這個 resolve（取消不是錯誤，要正常收斂）
                current = {
                    utterance,
                    resolve: () => {
                        clearTimeout(noStartTimer);
                        settle();
                        resolve();
                    },
                };
                synth.speak(utterance);
            });
        },

        cancelAll() {
            // 先換 generation：還在等語音清單的那一句會因此放棄，不再出聲
            // （若只 resolve 等待、不換 generation，那一句還是會接著念，變成兩句同時發聲）。
            generation += 1;
            const waiting = cancelWaiters;
            cancelWaiters = [];
            for (const resolve of waiting) resolve();
            try {
                synth.cancel();
            } catch {
                // 某些環境 cancel 會丟例外，忽略即可（下面照樣收斂 Promise）
            }
            // cancel 後瀏覽器不一定會觸發 onend —— 在這裡直接收斂，
            // 否則上層的佇列會卡在 await 上，後面的播報全部停擺。
            const pending = current;
            current = null;
            pending?.resolve();
        },
    };
}
