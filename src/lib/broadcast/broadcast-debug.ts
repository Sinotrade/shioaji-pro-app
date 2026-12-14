// src/lib/broadcast/broadcast-debug.ts — 語音播報的主題化除錯記錄器。
//
// 為什麼需要這個：
//   「沒播報」在使用者端看起來只有一句話，但背後可能是六種完全不同的原因：
//     1. 總開關關著
//     2. 該類事件的開關關著
//     3. 商品清單是空的 / 商品沒加
//     4. 報價根本沒進來（沒訂閱到、或合約沒解析）
//     5. 有進來，但這次沒有狀態詞（價格在區間內正常波動）→ 本來就不該念
//     6. 有狀態詞，但被冷卻／去重／過時丟棄擋下
//   沒有這層可見性，使用者只能說「沒聲音」，開發者只能猜。
//
// 設計：這是**旁路的觀測層**，不影響播報行為。
//   - 不改變規則層的判定結果，只「旁註」原因
//   - 面板上有一個除錯區塊顯示即時狀態
//   - `dumpBroadcastDebug()` 可把完整快照丟到 console

import { useSyncExternalStore } from 'react';
import { getBroadcastSettings } from './broadcast-settings';
import { rateToSpeed } from '../tts/web-speech-engine';
import { getApiBase, isTauri } from '../runtime';
import { isChildWindow } from '../window-role';
import { resolveBroadcastText } from './broadcast-privacy';

/**
 * 為什麼這次沒有播報。
 *
 * 注意：**「沒有狀態詞」不是不播報的原因** ——
 * 沒有狀態詞時**照樣會播**（「台積電 1900.0」），只是受冷卻限制。
 * 所以未播報只有兩種原因。
 */
export type BroadcastSkipReason =
    | 'first-tick' // 第一筆 tick，只用來定基準
    | 'cooldown' // 被冷卻擋下（一定是「無狀態詞的一般播報」）
    | 'plain-off'; // 沒有狀態詞，且「一般報價」沒打開

export interface BroadcastTargetDebug {
    code: string;
    name: string;
    /** 合約是否解析成功 */
    contractResolved: boolean;
    /** 解析失敗的原因 */
    contractError?: string;
    /** 合約的 code / target_code（訂閱用哪一個要看這裡） */
    contractCode?: string;
    contractTargetCode?: string | null;
    /** 已訂閱的報價種類 */
    subscribedTypes: string[];
    /** 訂閱成立的時間（用來判斷「訂閱了卻一直沒資料」） */
    subscribedAt?: number;
    /**
     * 已訂閱但一直收不到即時報價。
     *
     * 這不是訂閱失敗（伺服器端 desired=true、matched），而是**當下沒有這種商品的
     * 即時成交**：即時行情只在開盤時段推送（台股盤中 09:00–13:30、盤後定價 14:00–14:30；
     * 期貨另有夜盤），收盤後只剩一次性的 snapshot。
     * 模擬環境與正式環境的行情覆蓋**相同**——不要把「模擬」當成沒有 tick 的原因。
     * 使用者看到「沒聲音」時，必須能分辨「沒開關」與「沒有資料可念」。
     */
    noQuote?: boolean;
    noQuoteReason?: string;
    /** 收到的 tick 數 */
    tickCount: number;
    lastTickAt?: number;
    lastPrice?: number;
    lastHigh?: number;
    lastLow?: number;
    /** 最近一次判定的狀態詞（空字串 = 一般報價，無狀態詞） */
    lastStatus?: string;
    /** 最近一次被擋下的原因 */
    lastSkipReason?: BroadcastSkipReason;
    /** 最近一次被擋下的時間 */
    lastSkipAt?: number;
    /** 最近一次真正播報的句子 */
    lastSpokeText?: string;
    lastSpokeAt?: number;
    /** 被擋下的累計次數（分原因） */
    blocked: { cooldown: number };
}

export interface BroadcastDebugState {
    /** 開關的實際值（不是 UI 顯示，是真的從 settings 讀出來的） */
    switches: {
        enabled: boolean;
        quote: boolean;
        deal: boolean;
        notice: boolean;
    };
    /** 佇列現況 */
    queue: {
        pending: number;
        speakingText?: string;
        speakingSince?: number;
    };
    counters: {
        ticks: number;
        decisions: number;
        spoke: number;
        /** 無狀態詞的一般播報（會被冷卻限制） */
        generalQuotes: number;
        blockedCooldown: number;
        droppedStale: number;
        duplicateSuppressed: number;
        dealEvents: number;
        noticeEvents: number;
        testAnnouncements: number;
    };
    targets: Record<string, BroadcastTargetDebug>;
    /**
     * 發聲是否真的開始。Chromium 在頁面取得「使用者互動」之前會把
     * `speechSynthesis.speak()` 靜默丟棄（不觸發 onstart、也不觸發 onerror），
     * 使用者看到的是「log 有播報、但沒有聲音」。
     */
    speech: { blocked: boolean; noStartCount: number };
}

function emptyTarget(code: string): BroadcastTargetDebug {
    return {
        code,
        name: code,
        contractResolved: false,
        subscribedTypes: [],
        tickCount: 0,
        blocked: { cooldown: 0 },
    };
}

let state: BroadcastDebugState = {
    switches: { enabled: false, quote: false, deal: false, notice: false },
    queue: { pending: 0 },
    counters: {
        ticks: 0,
        decisions: 0,
        spoke: 0,
        generalQuotes: 0,
        blockedCooldown: 0,
        droppedStale: 0,
        duplicateSuppressed: 0,
        dealEvents: 0,
        noticeEvents: 0,
        testAnnouncements: 0,
    },
    targets: {},
    speech: { blocked: false, noStartCount: 0 },
};

const listeners = new Set<() => void>();

/**
 * `state` 永遠是最新值；`snapshot` 是給 React 看的，**只在 flush 時才換參考值**。
 *
 * 為什麼要分兩個：行情 tick 是高頻的（每秒數十筆），若每次都 emit，
 * 診斷面板本身就會造成重繪風暴——那是在「診斷工具造成問題」。
 * 所以：狀態照收，通知節流到 250ms。
 */
let snapshot: BroadcastDebugState = state;
let lastEmit = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

const EMIT_INTERVAL_MS = 250;

function emit() {
    listeners.forEach((l) => l());
}

function flush() {
    flushTimer = null;
    lastEmit = Date.now();
    snapshot = state;
    emit();
}

function scheduleEmit() {
    const wait = EMIT_INTERVAL_MS - (Date.now() - lastEmit);
    if (wait <= 0) {
        flush();
        return;
    }
    if (flushTimer) return;
    flushTimer = setTimeout(flush, wait);
}

function update(mutate: (draft: BroadcastDebugState) => void) {
    // 淺層複製：只替換被改到的欄位
    const next: BroadcastDebugState = {
        ...state,
        switches: { ...state.switches },
        queue: { ...state.queue },
        counters: { ...state.counters },
        targets: { ...state.targets },
    };
    mutate(next);
    state = next;
    scheduleEmit();
}

function target(code: string): BroadcastTargetDebug {
    return state.targets[code] ?? emptyTarget(code);
}

// ---- 時間軸 trace（實測用） ----
//
// 為什麼快照不夠：
//   上面的 state 回答的是「現在是什麼狀態」，實測時真正要回答的是
//   「剛剛依序發生了什麼」——tick 有沒有進來、判定為什麼不念、
//   是不是被冷卻擋掉。快照看不到順序，順序才是診斷的線索。
//
// 設計約束（與上面同一原則：旁路觀測，不影響播報行為）：
//   - 不改任何判定結果，只在既有記錄點旁註一行
//   - 有界：最多 TRACE_LIMIT 筆，超過丟最舊的（實測可能連續跑數小時）
//   - 抗洪：同一個 (kind, code) 在 TRACE_COLLAPSE_MS 內只留一筆並累計次數。
//     tick 每秒數十筆，不折疊的話 200 筆只夠存幾秒，等於沒有記錄。

export type BroadcastTraceKind =
    | 'switch'
    | 'contract'
    | 'subscribe'
    | 'decision'
    | 'speak'
    | 'speak-call'
    | 'speak-start'
    | 'speak-nostart'
    | 'speak-done'
    | 'speak-error'
    | 'no-quote'
    | 'quote-arrived'
    | 'deal'
    | 'notice'
    | 'notice-wait'
    | 'cancel-echo'
    | 'test'
    | 'dropped'
    | 'duplicate'
    | 'queue'
    | 'interrupt';

export interface BroadcastTraceEntry {
    /** 第一次發生的時間（ms epoch） */
    at: number;
    kind: BroadcastTraceKind;
    code?: string;
    text: string;
    /** 被折疊掉的相同事件數（0 = 只有這一筆） */
    repeat: number;
    /** 'popout' = 由子視窗轉送過來（見下方跨視窗匯流）；主視窗自己不標 */
    from?: 'popout';
    /**
     * 折疊鍵（選填）。沒給就用 text。
     * 為什麼需要：decision 的 text 帶了當下價格（`＠1900`），價格每筆 tick 都變，
     * 用 text 當折疊鍵等於完全不折疊 —— 1000 筆只夠 30～100 秒（審查實測）。
     */
    key?: string;
}

// 200 筆在實測中只夠記 2.5 分鐘（冷卻／去重的雜訊佔絕大多數：
// 一次實測約 2 分半就把 200 筆寫滿，匯出時已滿 200/200、最早只回到 2 分半前）。
// 2000 筆約 200KB，對記憶體無感；1000 筆實測只夠 13 分鐘（decision 佔 53%），
// 一次完整的實測流程會被截掉最早的證據，所以放寬到 2000。
export const TRACE_LIMIT = 2000;
const TRACE_COLLAPSE_MS = 1000;

let trace: BroadcastTraceEntry[] = [];

// ---- trace 開關（診斷用，**預設關**）----
//
// 為什麼預設關：trace 是「查問題時才需要」的東西，平常交易沒必要一直記錄。
// 關閉時 pushTrace 直接 return —— 不取時間、不配置物件，成本趨近 0。
// 刻意用獨立的 localStorage key，而不是混進播報設定（broadcast-settings）：
// 它是開發／診斷旗標，不是使用者要調的產品設定，也不該進設定檔契約。
const TRACE_STORAGE_KEY = 'shioaji-pro.broadcast.trace-enabled';

function readTraceEnabled(): boolean {
    try {
        return globalThis.localStorage?.getItem(TRACE_STORAGE_KEY) === '1';
    } catch {
        // 沒有 localStorage（測試環境、隱私模式）→ 當成關閉
        return false;
    }
}

let traceEnabled = readTraceEnabled();

export function isBroadcastTraceEnabled(): boolean {
    return traceEnabled;
}

export function setBroadcastTraceEnabled(on: boolean) {
    traceEnabled = on;
    try {
        globalThis.localStorage?.setItem(TRACE_STORAGE_KEY, on ? '1' : '0');
    } catch {
        // 存不起來不影響本次 session 的行為
    }
}

/** 實際寫入一筆（本地事件與轉送事件共用；折疊時 `from` 也必須相同才算同一件事） */
function appendTrace(entry: {
    at: number;
    kind: BroadcastTraceKind;
    code?: string;
    text: string;
    from?: 'popout';
    key?: string;
}) {
    const last = trace[trace.length - 1];
    const key = entry.key ?? entry.text;
    if (
        last &&
        last.kind === entry.kind &&
        last.code === entry.code &&
        (last.key ?? last.text) === key &&
        last.from === entry.from &&
        entry.at - last.at < TRACE_COLLAPSE_MS
    ) {
        // 就地更新（不重建整個陣列）：trace 開啟時每個事件都會走到這裡，
        // 原本的 [...trace, x].slice(-1000) 是每筆 2 次配置、複製 ~2000 個指標
        // （實測 4.1µs vs 可變寫入 0.24µs）。
        trace[trace.length - 1] = { ...last, repeat: last.repeat + 1 };
        return;
    }
    trace.push({ ...entry, repeat: 0 });
    if (trace.length > TRACE_LIMIT) trace.splice(0, trace.length - TRACE_LIMIT);
}

function pushTrace(
    kind: BroadcastTraceKind,
    text: string,
    code?: string,
    key?: string,
) {
    if (!traceEnabled) return;
    const now = Date.now();
    // 折疊的判斷必須含 text：同商品同種類但**內容不同**的兩筆是兩件事。
    // 真實案例：21:14:52.169「不念（first-tick）」與 21:14:52.307「念 «…2160»」
    // 相隔 138ms；只看 (kind, code) 會把「念」吞進「不念」，匯出檔就出現
    // 「只判定不念」卻又有 speak 的自相矛盾。
    appendTrace({ at: now, kind, code, text, key });
    // 子視窗把每一筆送給主視窗，讓一份 trace.txt 同時包含兩個視窗的發聲。
    // （子視窗自己沒有廣播面板可以按匯出，見 CHANGELIST 5.6.1）
    postRelay({ at: now, kind, code, text, key });
}

// ---- 跨視窗 trace 匯流（子視窗 → 主視窗）----
//
// 為什麼需要：trace 是模組層記憶體，每個 WebView 各記各的；而 popout 不可能
// 開廣播面板（POPOUT_TYPES 不含 broadcast）→ 子視窗的發聲在匯出檔裡完全看不到。
// 實測（2026-12-05）：多視窗「一個動作幾句」因此無法用 trace 驗證，只能靠耳朵。
//
// 用 repo 既有的 BroadcastChannel 模式（bracket.ts / combo-pick.ts / option-intent 等）。
const RELAY_CHANNEL = `sj-broadcast-trace:${getApiBase()}`;
const CHILD_WINDOW = isChildWindow();
let relay: BroadcastChannel | null = null;

function postRelay(entry: {
    at: number;
    kind: BroadcastTraceKind;
    code?: string;
    text: string;
    key?: string;
}) {
    if (!CHILD_WINDOW || !relay) return;
    try {
        relay.postMessage(entry);
    } catch {
        // 匯流失敗不影響本視窗的 trace（診斷功能不能因為跨視窗而失效）
    }
}

function initRelay() {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
        relay = new BroadcastChannel(RELAY_CHANNEL);
    } catch {
        relay = null;
        return;
    }
    if (CHILD_WINDOW) return; // 子視窗只送不收
    relay.onmessage = (e: MessageEvent<unknown>) => {
        const d = e.data as {
            at?: unknown;
            kind?: unknown;
            code?: unknown;
            text?: unknown;
            key?: unknown;
        } | null;
        if (!d || typeof d.text !== 'string' || typeof d.kind !== 'string') return;
        if (typeof d.at !== 'number' || !Number.isFinite(d.at)) return;
        // 與本地路徑同語意：記錄關閉時不寫入。否則匯出檔頭印「記錄狀態：關」
        // 卻有一整段時間軸，診斷結論會自相矛盾（審查發現）。
        if (!traceEnabled) return;
        appendTrace({
            at: d.at,
            kind: d.kind as BroadcastTraceKind,
            code: typeof d.code === 'string' ? d.code : undefined,
            text: d.text,
            from: 'popout',
            key: typeof d.key === 'string' ? d.key : undefined,
        });
    };
}

initRelay();

// trace 開關存在 localStorage，但每個視窗只在載入時讀一次 → 主視窗打開記錄時，
// 已經開著的 popout 也要開始記錄，否則「子視窗轉送」永遠沒有資料。
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (e: StorageEvent) => {
        if (e.key !== TRACE_STORAGE_KEY && e.key !== null) return;
        traceEnabled = readTraceEnabled();
    });
}

export function getBroadcastTrace(): BroadcastTraceEntry[] {
    return trace;
}

export function clearBroadcastTrace() {
    // 就地清空：getBroadcastTrace() 回傳的參考值保持穩定（面板與測試都靠它讀長度）
    trace.length = 0;
    // 面板的「已記錄 N 筆」是從 snapshot 讀的；清空後沒有事件就不會重繪，
    // 會停在舊筆數（實測審查發現）。這裡排一次更新。
    flush();
}

function pad2(n: number): string {
    return n < 10 ? `0${n}` : String(n);
}

function clockText(at: number): string {
    const d = new Date(at);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${String(
        d.getMilliseconds(),
    ).padStart(3, '0')}`;
}

function stampText(at: number): string {
    const d = new Date(at);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(
        d.getHours(),
    )}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * 把 trace 變成可直接貼上／存檔的純文字。
 *
 * 為什麼不是 console.table：實測完要把結果貼給別人看，table 一貼就散掉。
 * 這裡刻意連「目前狀態」一起輸出，讓這份檔案單獨看就能診斷，
 * 不必再回頭去猜當時的開關與計數。
 */
export function formatBroadcastTrace(
    entries: BroadcastTraceEntry[] = trace,
    now = Date.now(),
): string {
    // 這裡刻意讀 state 而不是 snapshot：snapshot 是為了 React 重繪穩定而節流
    // （250ms），但匯出是一次性的，讀到節流前的舊值會讓「目前狀態」看起來是空的。
    const s = state;
    const lines: string[] = [];
    lines.push('[shioaji-pro] 語音播報 trace');
    lines.push(`匯出時間：${stampText(now)}`);
    lines.push(
        `記錄狀態：${traceEnabled ? '開' : '關（除錯區的「記錄 trace」打開後才會記錄）'}`,
    );
    lines.push(
        `記錄筆數：${entries.length} / ${TRACE_LIMIT}（同一事件 ${TRACE_COLLAPSE_MS}ms 內折疊，次數記在行尾）`,
    );
    // 跨視窗：子視窗的 trace 由 BroadcastChannel 轉送進來，獨立標記才看得出來源
    if (entries.some((e) => e.from === 'popout')) {
        lines.push('來源：主視窗 ＋ 子視窗（`[popout]` = 由 popout 轉送的發聲）');
    }
    lines.push('');
    lines.push('---- 目前狀態 ----');
    lines.push(
        `開關：總=${s.switches.enabled ? '開' : '關'} 行情=${
            s.switches.quote ? '開' : '關'
        } 成交=${s.switches.deal ? '開' : '關'} 通知=${
            s.switches.notice ? '開' : '關'
        }`,
    );
    lines.push(
        `佇列：待播 ${s.queue.pending}${
            s.queue.speakingText ? ` · 正在念「${s.queue.speakingText}」` : ''
        }`,
    );
    // 匯出當下讀真實設定（不是 DEFAULT_SETTINGS）：
    // 沒有這一行，「為什麼念這麼久／為什麼這麼久才念」只能猜。
    // 實測教訓（2026-12-05）：trace 沒有語速，只能拿預設值推測，結果推錯。
    const cfg = getBroadcastSettings();
    lines.push(
        `設定：語速 ${cfg.rate}（${rateToSpeed(cfg.rate).toFixed(1)} 倍）· 冷卻 ${
            cfg.cooldownSec
        } 秒 · 語音 ${cfg.voiceUri || '自動'}`,
    );
    lines.push(
        `計數：tick ${s.counters.ticks} · 判定 ${s.counters.decisions} · 已播 ${s.counters.spoke} · 一般報價 ${s.counters.generalQuotes} · 冷卻擋 ${s.counters.blockedCooldown} · 去重擋 ${s.counters.duplicateSuppressed} · 過時丟棄 ${s.counters.droppedStale} · 成交 ${s.counters.dealEvents} · 通知 ${s.counters.noticeEvents} · 測試 ${s.counters.testAnnouncements}`,
    );
    const targets = Object.values(s.targets);
    if (targets.length === 0) {
        lines.push('商品：（沒有播報商品）');
    }
    for (const t of targets) {
        lines.push(
            `商品 ${t.code}${t.name && t.name !== t.code ? ` ${t.name}` : ''}：合約${
                t.contractResolved ? 'OK' : `失敗(${t.contractError ?? '?'})`
            } · 訂閱${t.subscribedTypes.join(',') || '（無）'} · tick ${
                t.tickCount
            } · 最後價 ${t.lastPrice ?? '—'} · 最後判定 ${
                t.lastStatus ?? '—'
            } · 未播原因 ${t.lastSkipReason ?? '—'}${
                t.noQuote ? ` · 無即時報價(${t.noQuoteReason ?? '?'})` : ''
            }`,
        );
    }
    lines.push('');
    lines.push('---- 時間軸 ----');
    if (entries.length === 0) {
        lines.push(
            traceEnabled
                ? '（沒有記錄 —— 面板沒開、事件開關沒開，或這段時間沒有 tick／事件）'
                : '（trace 記錄未開啟 —— 除錯區的「記錄 trace」打開後才會開始記錄）',
        );
    } else {
        // 轉送事件比本地事件晚幾毫秒到，照發生時間排序才不會出現「時光倒流」
        const ordered = [...entries].sort((a, b) => a.at - b.at);
        for (const e of ordered) {
            const suffix = e.repeat > 0 ? `  (×${e.repeat + 1})` : '';
            const code = e.code ? ` ${e.code}` : '';
            const origin = e.from === 'popout' ? '[popout] ' : '';
            lines.push(
                `${clockText(e.at)}  ${origin}${e.kind.padEnd(14, ' ')}${code} ${
                    e.text
                }${suffix}`,
            );
        }
    }
    // 去掉每行行尾空白：對齊用的 padEnd 與選填欄位會在行尾留下空白。
    // 記錄裡的句子帳號已遮、金額留標記：匯出這一刻才依遮金額開關處理（中途打開也會遮）
    return resolveBroadcastText(lines.join('\n').replace(/[ \t]+$/gm, ''));
}

/**
 * 面板「匯出 trace」按鈕：存成 .txt。
 *
 * 為什麼用存檔而不是複製到剪貼簿：Edge `--app` 視窗要開 devtools 才看得到
 * console，而 clipboard 在非 https／非使用者手勢下常常沒權限。開頭加 BOM，
 * Windows 記事本才不會把中文顯示成亂碼。
 *
 * 桌面版（Tauri webview）不支援 `<a download>`，跟產業全景匯出一樣走存檔對話框；
 * 網頁版直接下載。使用者取消回傳 null。
 */
export async function downloadBroadcastTrace(): Promise<string | null> {
    flush(); // 確保「目前狀態」是最新值
    const at = Date.now();
    const text = formatBroadcastTrace(trace, at);
    const d = new Date(at);
    const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(
        d.getDate(),
    )}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
    const fileName = `broadcast-trace-${stamp}.txt`;
    const content = `\uFEFF${text}`;
    if (isTauri) {
        const { save } = await import('@tauri-apps/plugin-dialog');
        const path = await save({
            title: '匯出語音播報 trace',
            defaultPath: fileName,
            filters: [{ name: '文字檔', extensions: ['txt'] }],
        });
        if (!path) return null;
        // 與既有匯出（產業全景）走同一條路徑：寫 bytes，不用 writeTextFile。
        // 桌面殼層的 fs 權限只開 write_file（devkit 能力清單只有 fs:allow-write-file），
        // 呼叫 writeTextFile() 需要 write_text_file，會被直接拒絕。
        const { writeFile } = await import('@tauri-apps/plugin-fs');
        const bytes = new TextEncoder().encode(content);
        console.info('[Broadcast][Export] write', path, bytes.length, 'bytes');
        await writeFile(path, bytes);
        return path;
    }
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
    } finally {
        // 同步 revoke 可能讓部分瀏覽器還沒開始下載就失效
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return fileName;
}

// ---- 記錄點 ----

export function debugSwitches(sw: BroadcastDebugState['switches']) {
    const cur = state.switches;
    if (
        cur.enabled === sw.enabled &&
        cur.quote === sw.quote &&
        cur.deal === sw.deal &&
        cur.notice === sw.notice
    ) {
        return; // 沒有變化就不擾動面板
    }
    pushTrace(
        'switch',
        `總=${sw.enabled ? '開' : '關'} 行情=${sw.quote ? '開' : '關'} 成交=${
            sw.deal ? '開' : '關'
        } 通知=${sw.notice ? '開' : '關'}`,
    );
    update((d) => {
        d.switches = { ...sw };
    });
}

export function debugContract(
    code: string,
    info: {
        name: string;
        resolved: boolean;
        error?: string;
        contractCode?: string;
        contractTargetCode?: string | null;
    },
) {
    pushTrace(
        'contract',
        info.resolved
            ? `合約解析 OK（${info.contractCode ?? '?'}）`
            : `合約解析失敗：${info.error ?? '?'}`,
        code,
    );
    update((d) => {
        const t = { ...target(code) };
        t.name = info.name;
        t.contractResolved = info.resolved;
        t.contractError = info.error;
        t.contractCode = info.contractCode;
        t.contractTargetCode = info.contractTargetCode ?? null;
        d.targets[code] = t;
    });
}

export function debugSubscribed(code: string, types: string[]) {
    pushTrace('subscribe', `訂閱 ${types.join(',') || '（無）'}`, code);
    update((d) => {
        const t = { ...target(code) };
        t.subscribedTypes = [...types];
        t.subscribedAt = Date.now();
        d.targets[code] = t;
    });
}

export function debugTick(code: string, price: number, high: number, low: number) {
    update((d) => {
        d.counters.ticks += 1;
        const t = { ...target(code) };
        t.tickCount += 1;
        t.lastTickAt = Date.now();
        t.lastPrice = price;
        t.lastHigh = high;
        t.lastLow = low;
        d.targets[code] = t;
    });
}

export function debugDecision(
    code: string,
    result: {
        status: string;
        speak: boolean;
        reason?: BroadcastSkipReason;
        text?: string;
    },
) {
    // 折疊後每檔每秒最多一行；價格取自同一個 tick 剛寫入的 lastPrice
    const price = state.targets[code]?.lastPrice;
    const priceText = price === undefined ? '' : ` ＠${price}`;
    pushTrace(
        'decision',
        result.speak
            ? `念 «${result.text ?? ''}»${priceText}${
                  result.status ? `（狀態：${result.status}）` : ''
              }`
            : `不念（原因：${result.reason ?? '?'}${priceText}）`,
        code,
        // 折疊鍵不含價格：同一商品的同一種判定要能折疊，否則每筆 tick 都是一行
        `decision|${result.speak}|${result.status}|${result.reason ?? ''}`,
    );
    update((d) => {
        d.counters.decisions += 1;
        const t = { ...target(code) };
        t.lastStatus = result.status || '（一般報價，無狀態詞）';
        if (result.speak) {
            // 這裡刻意**不**計入 counters.spoke、也**不**寫 lastSpokeText：
            // 「判定要念」不等於「真的念了」——進佇列後還可能被去重擋下或過時丟棄。
            // 一次實測的 200 筆窗口中：判定要念 34 次，真正 speak 只有 7 次。若兩處都 +1，面板的「已播」
            // 會把「想播」加進「已播」，使用者看到的數字就不是事實。
            // 這兩個欄位只由 debugSpoke()（佇列真正發聲時）更新。
            if (!result.status) d.counters.generalQuotes += 1;
        } else {
            t.lastSkipReason = result.reason;
            t.lastSkipAt = Date.now();
            if (result.reason === 'cooldown') {
                t.blocked.cooldown += 1;
                d.counters.blockedCooldown += 1;
            }
        }
        d.targets[code] = t;
    });
}

export function debugSpoke(text: string, code: string, pending?: number) {
    // pending：這句開始念的時候，佇列裡還有幾句在等（undefined = 呼叫端沒提供）
    const suffix = pending === undefined ? '' : ` · 待播 ${pending}`;
    pushTrace('speak', `«${text}»${suffix}`, code || undefined);
    update((d) => {
        d.counters.spoke += 1;
        d.queue.speakingText = text;
        d.queue.speakingSince = Date.now();
        if (code) {
            const t = { ...target(code) };
            t.lastSpokeText = text;
            t.lastSpokeAt = Date.now();
            d.targets[code] = t;
        }
    });
}

/**
 * 一句話念完。
 *
 * `elapsedMs` 是「從送出到真的結束」的時間，用來抓「假念完」：
 * 一次實測中出現過 speak → speak-done
 * 只隔 **27ms**，而同一句話正常要 1.9 秒。那種情況多半是被中斷或根本沒發聲，
 * 但沒有秒數就完全看不出來，所以這裡把它寫進 trace。
 */
export function debugSpeakingDone(elapsedMs?: number) {
    if (elapsedMs === undefined) {
        pushTrace('speak-done', '念完');
    } else if (elapsedMs < 300) {
        pushTrace(
            'speak-done',
            `念完，但只花 ${elapsedMs}ms —— 可疑：可能被中斷或沒真的發聲（正常一句約 1～2 秒）`,
        );
    } else {
        pushTrace('speak-done', `念完（${(elapsedMs / 1000).toFixed(1)} 秒）`);
    }
    update((d) => {
        d.queue.speakingText = undefined;
        d.queue.speakingSince = undefined;
    });
}

/**
 * 送出 speak() 之前，把「發聲條件」快照進 trace。
 *
 * 為什麼需要：`speak()` 被瀏覽器丟棄時不會有任何回呼，事後完全看不出原因。
 * 記下當下的 `userActivation.hasBeenActive`、語音數量與 `speechSynthesis` 的
 * paused／speaking 狀態，才能分辨「規則判定不念」與「瀏覽器不讓它念」。
 */
export function debugSpeakCall(text: string, code: string) {
    const nav =
        typeof navigator === 'undefined'
            ? undefined
            : (navigator as Navigator & {
                  userActivation?: { hasBeenActive: boolean };
              });
    const synth =
        typeof window === 'undefined' ? undefined : window.speechSynthesis;
    const facts: string[] = [
        `已互動=${nav?.userActivation ? (nav.userActivation.hasBeenActive ? '是' : '否') : '未知'}`,
        `語音數=${synth ? synth.getVoices().length : '未知'}`,
        `引擎暫停=${synth ? (synth.paused ? '是' : '否') : '未知'}`,
    ];
    pushTrace('speak-call', `«${text}» ${facts.join(' · ')}`, code || undefined);
}

/** 真的開始發聲（onstart）。latency 是「送出 → 開始」的毫秒數。 */
export function debugSpeakStart(latencyMs: number) {
    pushTrace('speak-start', `開始發聲（送出後 ${latencyMs}ms）`);
    update((d) => {
        d.speech.blocked = false;
    });
}

/**
 * 送出後遲遲沒有開始發聲。常見成因：頁面還沒取得使用者互動
 * （Chromium 的語音自動播放限制），或語音引擎忙碌／被系統佔用。
 */
export function debugSpeakNoStart(waitedMs: number) {
    pushTrace(
        'speak-nostart',
        `送出後 ${waitedMs}ms 仍未開始發聲 —— 瀏覽器可能尚未允許語音（先點一下畫面任一處）`,
    );
    update((d) => {
        d.speech.blocked = true;
        d.speech.noStartCount += 1;
    });
}

/**
 * 瀏覽器明確回報「不允許播放」（Web Speech 的 `not-allowed`）。
 *
 * 與 debugSpeakNoStart 的差別：這條有明確錯誤碼、而且來得很快（實測 11–29ms），
 * 所以面板可以立刻顯示「先點一下畫面」的提示，不必等 1.5 秒的逾時判斷。
 */
export function debugSpeakBlocked(reason: string, latencyMs: number) {
    pushTrace(
        'speak-nostart',
        `${reason}（${latencyMs}ms 後失敗）—— 瀏覽器尚未允許語音，先點一下畫面任一處`,
    );
    update((d) => {
        d.speech.blocked = true;
        d.speech.noStartCount += 1;
    });
}

export function debugQueuePending(n: number) {
    update((d) => {
        d.queue.pending = n;
    });
}

/**
 * 這句行情排進佇列時「排在第幾句」。
 *
 * 只在**真的要排隊**時記錄（前面已經有別的句子在等），沒排隊就一行都不寫 ——
 * 否則每句行情都多一行，2000 筆的額度會被吃掉一大半（實測 decision 已佔 4 成）。
 *
 * 為什麼需要：`decision 念 «句»` → `speak-start` 只能算出「等了多久」，
 * 看不出來是「多商品同時判定擠在一起」還是「同一商品自己連續塞爆」。
 * 有這個欄位就能直接讀出佇列深度與誰在排。
 */
export function debugQueued(
    text: string,
    code: string,
    ahead: number,
    queued: number,
) {
    const parts = [`佇列 ${queued}`];
    if (ahead > queued) parts.push('正在念 1');
    pushTrace(
        'queue',
        `«${text}» 排在第 ${ahead + 1} 句（前面 ${ahead} 句：${parts.join(' · ')}）`,
        code || undefined,
    );
}

export function debugSpeakFailed(reason: string, elapsedMs?: number) {
    pushTrace(
        'speak-error',
        `${reason}${elapsedMs === undefined ? '' : `（${elapsedMs}ms 後失敗）`}`,
    );
}

export function debugDroppedStale(code?: string) {
    pushTrace('dropped', '過時丟棄（佇列裡已經不是最新報價）', code);
    update((d) => {
        d.counters.droppedStale += 1;
    });
}

/**
 * 市價新委託不念委託句（F）。
 *
 * 寫成 `dropped` 類而不是新增事件類型：解析工具（tools/parse-broadcast-trace.py）
 * 已經用「dropped <代號> 不念（市價新委託…）」判定 F 有沒有生效，新增種類會讓
 * 那份工具靜默漏判。不動任何計數（旁路不得改變被觀測的東西）。
 */
export function debugMarketOrderSkipped(code?: string) {
    pushTrace('dropped', '不念（市價新委託，等成交回報那一句）', code);
}

export function debugDuplicateSuppressed(code?: string) {
    pushTrace('duplicate', '去重擋下（同商品同句話）', code);
    update((d) => {
        d.counters.duplicateSuppressed += 1;
    });
}

/**
 * 急件（插播）被去重擋下。
 *
 * 實測依據 tools/broadcast-trace-20261207-085902.txt 行 937–943：同一筆回報在 3ms 內
 * 送出兩次，兩個「委託 賣出 …」都走插播路徑 → 第一句被換掉、第二句重念。
 * 與一般去重分開記，才看得出是「重複來源」而不是「行情重複」。
 */
export function debugUrgentSuppressed(text: string) {
    pushTrace('duplicate', '去重擋下（急件：同一句話剛剛已排入）', text);
    update((d) => {
        d.counters.duplicateSuppressed += 1;
    });
}

export function debugNoQuote(code: string, reason: string) {
    pushTrace('no-quote', reason, code);
    update((d) => {
        const t = { ...target(code) };
        t.noQuote = true;
        t.noQuoteReason = reason;
        d.targets[code] = t;
    });
}

export function debugQuoteArrived(code: string) {
    // tick 每一筆都會呼叫這裡，所以只在「之前判定沒報價 → 現在收到了」記一筆
    if (target(code).noQuote) pushTrace('quote-arrived', '報價進來了', code);
    update((d) => {
        const t = { ...target(code) };
        if (!t.noQuote) return;
        t.noQuote = false;
        t.noQuoteReason = undefined;
        d.targets[code] = t;
    });
}

/**
 * 收到一筆成交／委託回報。
 *
 * `detail` 是這筆回報的摘要（種類、代號、名稱、委託書號），由 hub 組好傳進來。
 *
 * 為什麼要記：播報句目前一律用代號（`describeOrderVoice()` 用 `ev.code`），
 * 使用者回報股票「2330 念成 2330 而不是台積電」（2026-12-07 09:45）。
 * 但 trace 先前只寫「收到成交／委託回報」，看不出**回報到底有沒有帶名字** ——
 * 那正是「回報沒帶 name」與「有 name 但播報沒用它」的分界。多這一欄，
 * 下一份 trace 就能正面判定，不必再靠型別推論。
 */
export function debugDealEvent(detail?: string) {
    pushTrace('deal', detail ? `收到成交／委託回報 · ${detail}` : '收到成交／委託回報');
    update((d) => {
        d.counters.dealEvents += 1;
    });
}

/**
 * 通知事件。`detail` 是（已依隱私開關處理過的）標題與內容。
 *
 * 為什麼要記內容：錯誤類通知只念標題，詳細原因不會出現在任何 speak 行，
 * 使用者要查原因就只能靠這一筆。沒有它就變成「念不清楚、也查不到」。
 */
export function debugNoticeEvent(kind?: string, detail?: string, note?: string) {
    const base = detail
        ? `收到通知／條件單事件（${kind ?? '?'}）：${detail}`
        : '收到通知／條件單事件';
    pushTrace('notice', note ? `${base} → ${note}` : base);
    update((d) => {
        d.counters.noticeEvents += 1;
    });
}

/**
 * 「已送出」確認句等回報的結果（B2）。
 *
 * 為什麼要記：確認句現在是「先等一個窗再決定念不念」。只留下「收到通知…」
 * 而沒有後續，分不出「被回報取代」與「漏念」——這一行就是那個分界。
 * 不動任何計數：通知在收到的當下已經計數，這裡只是決策結果。
 */
export function debugNoticeEchoWait(text: string, outcome: string) {
    pushTrace('notice-wait', `«${text}» ${outcome}`);
}

/**
 * 「刪單結果」與取消回報的配對結果（一次取消一句）。
 *
 * 為什麼要單獨記一筆：取消的回報句與「刪單結果」通知是**兩個獨立的聲音來源**，
 * 只留下 `notice … → 不念（同一筆取消的回報剛念過…）` 看不出配對是靠代號、
 * 靠順序（文案沒有代號），還是根本沒有可配的取消回報。
 * 這一行就是「為什麼這則通知念／不念」的分界。
 *
 * 不動任何計數：通知在收到的當下已經計數，這裡只是決策結果。
 */
export function debugCancelEcho(text: string, outcome: string) {
    pushTrace('cancel-echo', `«${text}» ${outcome}`);
}

/**
 * 插播（急件）：清掉排隊中的句子並打斷正在念的那一句。
 *
 * 為什麼要單獨記一筆：這是「下單打斷行情」**唯一能從 trace 驗證的點**。
 * 沒有它，trace 只會看到前一句的 speak-done 秒數偏短 ——
 * 看不出是「被插播打斷」還是「那句話本來就短」。
 */
export function debugInterrupted(info: {
    pendingDropped: number;
    speakingText?: string;
    text: string;
}) {
    const dropped =
        info.pendingDropped > 0
            ? `清掉排隊 ${info.pendingDropped} 句`
            : '沒有排隊中的句子';
    const cut = info.speakingText
        ? `、打斷正在念的「${info.speakingText}」`
        : '、目前沒有句子在念';
    pushTrace('interrupt', `插播：${dropped}${cut} → 立刻念 «${info.text}»`);
    console.info(
        '[Broadcast][Interrupt]',
        dropped,
        resolveBroadcastText(cut),
        '→',
        resolveBroadcastText(info.text),
    );
}

export function debugTestAnnouncement() {
    pushTrace('test', '手動測試播報');
    update((d) => {
        d.counters.testAnnouncements += 1;
    });
}

// ---- 讀取 ----

export function getBroadcastDebug(): BroadcastDebugState {
    // 回傳 snapshot（不是 state）：參考值在 flush 之間保持不變，React 才不會重繪
    return snapshot;
}

export function useBroadcastDebug(): BroadcastDebugState {
    return useSyncExternalStore(
        (l) => {
            listeners.add(l);
            return () => {
                listeners.delete(l);
            };
        },
        getBroadcastDebug,
    );
}

/** 把完整快照丟到 console（面板上的「診斷」按鈕用） */
export function dumpBroadcastDebug() {
    flush(); // 確保是最新值
    const s = getBroadcastDebug();
    console.group('[broadcast] 診斷快照');
    console.log('開關', s.switches);
    console.log('佇列', {
        ...s.queue,
        speakingText: s.queue.speakingText && resolveBroadcastText(s.queue.speakingText),
    });
    console.log('計數', s.counters);
    console.table(
        Object.values(s.targets).map((t) => ({
            代碼: t.code,
            名稱: t.name,
            合約: t.contractResolved ? 'OK' : `失敗:${t.contractError ?? '?'}`,
            訂閱: t.subscribedTypes.join(',') || '（無）',
            tick數: t.tickCount,
            最後價: t.lastPrice ?? '—',
            最後判定: t.lastStatus ?? '—',
            未播原因: t.lastSkipReason ?? '—',
            已播: t.lastSpokeText ? resolveBroadcastText(t.lastSpokeText) : '—',
        })),
    );
    console.groupEnd();
}
