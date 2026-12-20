// src/lib/broadcast/broadcast-hub.ts — 語音播報的中樞。
//
// 負責四件事：
//   1. 記錄「要播報哪些商品」（行情類；清單由唯一的語音播報面板提供）
//   2. 為這些商品訂閱行情（沿用 quote-ownership 的 retain/release 計數）
//   3. 接上三類事件來源：行情 tick、成交／委託回報、通知／條件單
//   4. 把事件送進規則層 → 佇列 → 語音引擎
//
// 為什麼做成 module singleton：語音出口只有一個，多個來源共用同一個
// 佇列才能做全域去重（同一商品同句話只念一次）。
//
// 三類事件都是「開關控制」，預設全部關閉（見 broadcast-settings.ts）。

import { useSyncExternalStore } from 'react';
import { getCachedContract, ensureContract } from '../contracts-cache';
import { orderNumberOf, type OrderEventReport } from '../order-report';
import { retainQuote } from '../quote-ownership';
import { getAliasFor, getQuote, onOrderEvent, subscribeQuoteStore } from '../stream';
import { onNotice, type AppNotice } from '../trade';
import { getAccountState } from '../account-store';
import { getPrivacyMoney } from '../privacy';
import { isChildWindow } from '../window-role';
import { getTtsEngine } from '../tts';
import type { TtsEngine } from '../tts';
import type { ContractInfo } from '../types/contract';
import type { QuoteTypeName } from '../types/market';
import { BroadcastQueue, STALE_AFTER_MS } from './broadcast-queue';
import {
    debugContract,
    debugDecision,
    debugDealEvent,
    debugMarketOrderSkipped,
    debugNoQuote,
    debugNoticeEvent,
    debugNoticeEchoWait,
    debugCancelEcho,
    debugQuoteArrived,
    debugSubscribed,
    debugSwitches,
    debugTestAnnouncement,
    debugTick,
    forgetBroadcastTarget,
} from './broadcast-diagnostics';
import {
    protectBroadcastText,
    resolveBroadcastText,
} from './broadcast-privacy';
import {
    describeOrderVoice,
    describeNoticeVoice,
    isMarketNewOrder,
    stripSpeechSymbols,
} from './broadcast-events';
import {
    createSymbolState,
    evaluateBroadcast,
    type SymbolBroadcastState,
} from './broadcast-rule';
import { takeIntent, type IntentAccount } from './broadcast-intent';
import { toSpeakName } from './broadcast-name';
import {
    getBroadcastSettings,
    subscribeBroadcastSettings,
} from './broadcast-settings';

export interface BroadcastLogEntry {
    code: string;
    name: string;
    /** 帳號已遮；金額保留標記 —— 顯示前用 resolveBroadcastText() 依目前的遮金額開關處理 */
    text: string;
    at: number;
}

const LOG_LIMIT = 50;

// 播報狀態、診斷與佇列去重一律以「面板填的代號」當 key（例如 TXFR1），
// 不用解析後的合約代碼（TXFK6）—— 兩者混用時，訂閱健康檢查看不到 tick，
// 會誤報「已訂閱但沒有即時報價」，診斷頁也會多出一個未解析的商品。
const states = new Map<string, SymbolBroadcastState>();
const contractNames = new Map<string, string>();
// 每筆訂閱記住它的合約代碼：移除時要連帶清掉同一個 key 的播報狀態
// 與行情 store 的 listener（少解除 listener 會造成「移除商品後仍持續播報」）
const subscriptions = new Map<
    string,
    { release: () => void; unsubscribe: () => void; contractCode: string }
>();
// 正在解析合約、尚未完成訂閱的代號。
// 沒有這層的話，「移除 → 立刻加回來」會讓兩個 attach 同時進行 → 重複訂閱。
const attaching = new Set<string>();
// 「訂閱了卻沒資料」的判定計時器
const noQuoteTimers = new Map<string, ReturnType<typeof setTimeout>>();
// 收到過 tick 的商品（面板代號）：「已訂閱但沒有即時報價」的判定只看這裡，不靠診斷層
const tickSeen = new Set<string>();
/** 訂閱後多久還沒收到 tick 就判定「這個環境沒有這種商品的即時報價」 */
const NO_QUOTE_GRACE_MS = 8000;
// 這個陣列的參考值必須在沒有新播報時保持穩定 —— useSyncExternalStore
// 每次 render 都會比對 getSnapshot 的結果，參考值一直變會造成無限重繪。
let log: BroadcastLogEntry[] = [];
const listeners = new Set<() => void>();

let queue: BroadcastQueue | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function getQueue(): BroadcastQueue {
    if (!queue) {
        queue = new BroadcastQueue(
            createSettingsAwareEngine(),
            Date.now,
            STALE_AFTER_MS,
            // 紀錄在「**開始播報**」時寫 —— 面板的「最近播報」要立刻反映
            // 現在正在念什麼，時間戳才是開始的時間。
            // 冷卻／去重擋下的句子進不了佇列，所以不會出現在清單裡。
            (text, symbolCode) => {
                pushLog({
                    code: symbolCode,
                    name: symbolCode
                        ? contractNames.get(symbolCode) ||
                          getCachedContract(symbolCode)?.name ||
                          symbolCode
                        : '測試',
                    text,
                    at: Date.now(),
                });
            },
        );
    }
    return queue;
}

/**
 * 把「目前的全域設定」（語速、語音）注入每次發聲 ——
 * 使用者在設定面板調整語速後，下一句就用新語速，不用重開面板。
 *
 * rate 傳的是面板滑桿的語速刻度（-10~20）；實際播放倍率由各 engine 自行換算。
 */
function createSettingsAwareEngine(): TtsEngine {
    const engine = getTtsEngine();
    return {
        id: engine.id,
        get available() {
            return engine.available;
        },
        get reason() {
            return engine.reason;
        },
        get speaking() {
            return engine.speaking;
        },
        listVoices: () => engine.listVoices(),
        cancelAll: () => engine.cancelAll(),
        probe: () => engine.probe(),
        speak: (text, options) => {
            const settings = getBroadcastSettings();
            // 念的這一刻才依「現在」的遮金額開關處理：排隊中途打開遮金額，這句也會遮
            return engine.speak(resolveBroadcastText(text), {
                rate: options?.rate ?? settings.rate,
                volume: options?.volume ?? 1,
                voiceUri: options?.voiceUri || settings.voiceUri || undefined,
                // 診斷回呼要透傳，否則 queue 收不到「開始發聲 / 沒開始」的通知
                onStart: options?.onStart,
                onNoStart: options?.onNoStart,
                onBlocked: options?.onBlocked,
            });
        },
    };
}

function emit() {
    listeners.forEach((l) => l());
}

function pushLog(entry: BroadcastLogEntry) {
    log = [entry, ...log].slice(0, LOG_LIMIT);
    emit();
}

// ---- 行情清單（由唯一的語音播報面板提供）----

let quoteCodes: string[] = [];
// onTick 是熱路徑（盤中每秒數十筆）→ 用快取 Set，不要每個 tick 都 new Set(quoteCodes)
let quoteCodeSet: Set<string> = new Set();

/** 設定要播報行情的商品清單（單一設定中心，不分面板） */
export function setBroadcastQuoteCodes(codes: string[]) {
    const next = [...new Set(codes.filter(Boolean))];
    if (next.length === quoteCodes.length && next.every((c, i) => c === quoteCodes[i])) {
        return;
    }
    quoteCodes = next;
    quoteCodeSet = new Set(next);
    sync();
}

/** 清空行情清單（面板卸載時） */
export function clearBroadcastQuoteCodes() {
    if (quoteCodes.length === 0) return;
    quoteCodes = [];
    quoteCodeSet = new Set();
    sync();
}

/** 目前要播報行情的商品 */
export function getBroadcastQuoteCodes(): string[] {
    return [...quoteCodes];
}

// ---- 訂閱管理 ----

function desiredCodes(): Set<string> {
    return quoteCodeSet;
}

function sync() {
    const desired = desiredCodes();

    for (const [code, entry] of subscriptions) {
        if (desired.has(code)) continue;
        entry.release();
        // ★ 解除行情 store 的 listener。
        // 少了這行，只要還有其他元件持有這檔商品的行情訂閱（例如自選清單），
        // tick 就會繼續進來 → 被移除的商品會一直播報下去。
        entry.unsubscribe();
        subscriptions.delete(code);
        const timer = noQuoteTimers.get(code);
        if (timer) {
            clearTimeout(timer);
            noQuoteTimers.delete(code);
        }
        // 這檔商品的播報狀態也一併清掉，下次加入時重新從第一筆開始
        states.delete(code);
        states.delete(entry.contractCode);
        contractNames.delete(code);
        tickSeen.delete(code);
        forgetBroadcastTarget(code);
    }

    for (const code of desired) {
        if (subscriptions.has(code)) continue;
        // 已經在解析中的不要重複 attach（否則會有兩份 listener）
        if (attaching.has(code)) continue;
        void attach(code);
    }
}

async function attach(code: string) {
    attaching.add(code);
    let resolved = false;
    // 與已訂閱的代號是同一檔商品而合併：不要在 finally 重新 sync（會無限重試）
    let merged = false;
    try {
        let contract: ContractInfo;
        try {
            contract = await ensureContract(code);
        } catch (e) {
            // 解析不到合約（代號打錯 / 尚未開盤）→ 稍後再試
            debugContract(code, {
                name: code,
                resolved: false,
                error: e instanceof Error ? e.message : String(e),
            });
            scheduleRetry();
            return;
        }
        resolved = true;
        debugContract(code, {
            name: contract.name || code,
            resolved: true,
            contractCode: contract.code,
            contractTargetCode: contract.target_code ?? null,
        });
        if (!desiredCodes().has(code)) return;
        // 同一檔商品用不同代號加了兩次（例如 TXFR1 與 TXFK6）→ 只訂一份，
        // 否則兩份狀態與去重各自獨立，同一筆行情會念兩次。
        // 另一個代號移除時 sync() 會重新 attach 這個代號。
        const twin = [...subscriptions].find(
            ([other, entry]) => other !== code && entry.contractCode === contract.code,
        );
        if (twin) {
            merged = true;
            debugContract(code, {
                name: contract.name || code,
                resolved: false,
                error: `與 ${twin[0]} 是同一檔商品，只播報一次`,
            });
            return;
        }
        contractNames.set(code, contract.name || code);

        const type: QuoteTypeName = contract.security_type === 'IND' ? 'Quote' : 'Tick';
        const release = retainQuote(contract, type);
        const unsubscribe = subscribeQuoteStore(contract.code, () => {
            onTick(contract, code);
        });
        debugSubscribed(code, [type]);
        // 「訂閱了卻一直沒資料」要講清楚：伺服器端可能訂閱成功（desired=true），
        // 也可能是該商品當下沒有成交（冷門期貨／非活躍時段）→ 上游沒有即時成交可推。
        // 沒有這段，使用者只會看到「沒聲音」，分不出是沒開關還是沒資料。
        const timer = setTimeout(() => {
            noQuoteTimers.delete(code);
            if (!subscriptions.has(code) || tickSeen.has(code)) return;
            debugNoQuote(
                code,
                '已訂閱但沒有即時報價 —— 可能是該商品當下沒有成交，或不在交易時段（台股盤中 09:00–13:30、盤後定價 14:00–14:30；期貨另有夜盤），語音播報不會有聲',
            );
        }, NO_QUOTE_GRACE_MS);
        noQuoteTimers.set(code, timer);
        // 以「面板填的代號」當 key：合約代碼可能跟輸入不同（target_code 别名）
        subscriptions.set(code, { release, unsubscribe, contractCode: contract.code });
    } finally {
        attaching.delete(code);
        // 解析期間商品被移除又加回來 → 這次 attach 會在「已不在清單」時放棄，
        // 要補一次同步，否則這檔商品會停在「沒訂閱」的狀態。
        // 合約解析失敗時不在這裡重試（否則會立刻打轉），交給 scheduleRetry。
        if (
            resolved &&
            !merged &&
            desiredCodes().has(code) &&
            !subscriptions.has(code)
        ) {
            sync();
        }
    }
}

function scheduleRetry() {
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
        retryTimer = null;
        sync();
    }, 5000);
}

// ---- 事件來源 1/3：行情 tick ----

function onTick(contract: ContractInfo, panelCode: string) {
    // 這檔商品可能已經被移出播報清單：
    //   - 解除 listener 與清單更新之間有時間差
    //   - 其他元件（例如自選清單）仍持有它的行情訂閱時，tick 還是會進來
    // 被移出清單的商品就不該再播報 —— 這是解除 listener 之外的第二道防線。
    if (!quoteCodeSet.has(panelCode)) return;
    const settings = getBroadcastSettings();
    // 開關狀態要在任何 early return 之前先記錄，
    // 否則面板看不出「為什麼沒播報」。
    debugSwitches({
        enabled: settings.enabled,
        quote: settings.quoteEnabled,
        deal: settings.dealEnabled,
        notice: settings.noticeEnabled,
    });
    const quote = getQuote(contract.code);
    const tick = quote?.tick;
    const index = quote?.index;

    const price = Number(tick?.close ?? index?.close ?? 0);
    if (!Number.isFinite(price) || price <= 0) return;
    if (tick?.simtrade) return;

    const high = Number(tick?.high ?? index?.high ?? price);
    const low = Number(tick?.low ?? index?.low ?? price);

    // 「報價有沒有進來」與播報開關無關：總開關關著時報價照樣在進來，
    // 不能因此被判成「已訂閱但沒有即時報價」。
    const code = panelCode;
    tickSeen.add(code);
    debugTick(code, price, high, low);
    debugQuoteArrived(code);

    if (!settings.enabled || !settings.quoteEnabled) return;

    const state = states.get(code) ?? createSymbolState();
    const decision = evaluateBroadcast(
        state,
        {
            price,
            high: Number.isFinite(high) ? high : price,
            low: Number.isFinite(low) ? low : price,
            chgType: tick?.chg_type,
        },
        { limitUp: contract.limit_up, limitDown: contract.limit_down },
        toSpeakName(contract.name || contract.code),
        {
            cooldownMs: settings.cooldownSec * 1000,
            now: Date.now(),
            plainQuotes: settings.quotePlainEnabled,
        },
    );
    states.set(code, decision.state);
    debugDecision(code, {
        status: decision.status,
        speak: decision.speak,
        reason: decision.reason,
        text: decision.text,
    });
    if (!decision.speak) return;

    // 行情類以商品代號去重（同一商品的同一句話不重複播報）
    getQueue().enqueue(decision.text, { symbolCode: code });
}

// ---- 事件來源 2/3：成交／委託回報 ----

// ---- 平倉（ocType=Cover）的 ordno 備忘 ----
//
// 成交回報沒有 oc_type 欄位，只能靠同一個委託書號回查「這筆是平倉」。
// 沒有這層，平倉成交會被念成「買進 MXFL6 1 口」，聽不出是新倉還是出場
// （實測 2026-12-05 01:02:33 的平倉就是這樣被念掉的）。
const ocTypeByOrdno = new Map<string, string>();
// 下單端標記的語意（反手／股票平倉）同樣要跟著委託書號走，成交句才會一致
const labelByOrdno = new Map<string, string>();
// 股票的商品名稱也要跟著委託書號走：成交回報（DealReport）沒有 name 欄位，
// 只能沿用同一筆委託解析出來的名字。
const nameByOrdno = new Map<string, string>();
const ORDNO_MEMO = 200;

type Rec = Record<string, unknown>;
const asRec = (v: unknown): Rec | undefined =>
    v && typeof v === 'object' ? (v as Rec) : undefined;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** 回報的原始內容（SSE 包在 data.StockOrder 等之下；同 portfolio-projection 的 reportBody） */
function reportBody(ev: OrderEventReport): Rec | undefined {
    const raw = asRec(ev.raw);
    const data = asRec(raw?.data);
    const prefix = ev.market === 'stock' ? 'Stock' : ev.market === 'us' ? 'Intl' : 'Futures';
    return data ? asRec(data[`${prefix}${ev.kind === 'deal' ? 'Deal' : 'Order'}`]) : raw;
}

/**
 * 期貨回報的完整代碼（contract.full_code，例如 QEFI6）。正式環境的期貨委託回報
 * `code` 可能只有商品根代碼（QEF），下單端標記用的是完整代碼 → 兩個都要能對上。
 */
function reportFullCode(ev: OrderEventReport): string | undefined {
    if (ev.market !== 'futures') return undefined;
    const body = reportBody(ev);
    const src = ev.kind === 'order' ? asRec(body?.contract) : body;
    const full = str(src?.full_code);
    return full && full !== ev.code ? full : undefined;
}

/**
 * 回報所屬的帳戶：委託回報在 order.account，成交回報在最外層的 broker_id／account_id。
 * 帳號只拿來當 key，不會念出來、也不會寫進 trace。
 */
function reportAccount(ev: OrderEventReport): IntentAccount | null {
    const body = reportBody(ev);
    const src = ev.kind === 'order' ? asRec(asRec(body?.order)?.account) : body;
    const broker_id = str(src?.broker_id);
    const account_id = str(src?.account_id);
    return broker_id && account_id ? { broker_id, account_id } : null;
}

/**
 * 委託書號只在「同一帳戶、同一交易日」內唯一：兩個帳戶（含跨市場的股票／期貨／美股）
 * 撞號是可能的（審查發現），所以用「市場 + 帳戶 + 書號」當 key。
 */
function ordnoKey(ev: OrderEventReport, ordno = ev.ordno): string {
    if (!ordno) return '';
    const acct = reportAccount(ev);
    return `${ev.market}:${acct ? `${acct.broker_id}:${acct.account_id}` : '-'}:${ordno}`;
}

/** 回查委託的備忘：整串書號優先，其次是正式環境期貨成交去掉後綴的委託書號（#561） */
const recallByOrdno = (map: Map<string, string>, ev: OrderEventReport) =>
    ev.ordno ? map.get(ordnoKey(ev)) ?? map.get(ordnoKey(ev, orderNumberOf(ev))) : undefined;

/**
 * 急件去重用的事件識別：同一筆回報重複處理才算重複。
 * 優先用 event_id（Shioaji 1.7.6+）；成交沒有 event_id 時用交易所序號。
 * 都沒有就不去重 —— 文字相同的兩筆成交是兩件事，寧可多念不可漏念。
 */
function reportEventKey(ev: OrderEventReport): string | undefined {
    if (ev.eventId) return `${ev.kind}:${ev.market}:${ev.eventId}`;
    if (ev.kind !== 'deal') return undefined;
    const seq = str(reportBody(ev)?.exchange_seq);
    if (!seq) return undefined;
    const acct = reportAccount(ev);
    return `deal:${ev.market}:${acct ? `${acct.broker_id}:${acct.account_id}` : '-'}:${ev.ordno}:${seq}`;
}

function rememberByOrdno(map: Map<string, string>, ordno: string, value: string) {
    if (!ordno || !value) return;
    map.set(ordno, value);
    if (map.size > ORDNO_MEMO) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
    }
}

// 用 ev.kind 而不是 `'ocType' in ev`：屬性存在性判斷會隨型別演進（例如日後
// DealReport 補上 ocType 欄位）而靜默改變語意，kind 是明確的判別欄位。
function resolveOcType(ev: OrderEventReport): string | undefined {
    if (ev.kind === 'order') {
        rememberByOrdno(ocTypeByOrdno, ordnoKey(ev), ev.ocType);
        return ev.ocType;
    }
    return recallByOrdno(ocTypeByOrdno, ev);
}

/**
 * 回報事件的 trace 摘要（種類／代號／名稱／合約快取／委託書號）。
 *
 * `order` 的 payload 帶 `contract.name`（股票有、期貨為空，見 order-report.ts）；
 * `deal` 的 `DealReport` 根本沒有 name 欄位。播報句目前一律用代號，所以
 * 「股票被念成 2330」到底是不是「回報沒帶名字」造成的，只能靠這一行分辨。
 *
 * `cache=` 是第二個問題的答案：合約快取裡有沒有這檔的名字。
 * 2026-12-07 10:02 的 trace 證實股票回報的 `name` 是空的（sidecar 沒帶），
 * 所以下一步只能改用快取 —— 但「快取當下有名字嗎」先前沒有觀測點，
 * 這欄補上之後才能決定要不要 async `ensureContract()` 補查。
 *
 * 三種可能的組合：
 *   name=（空） cache=台積電   → 快取已有名字，直接取用即可（零 async）
 *   name=（空） cache=（無）    → 需要背景 ensureContract 補查
 *   name=台積電 cache=…        → 回報本身有名字（目前實測沒有）
 */
function describeDealTrace(ev: OrderEventReport): string {
    const parts = [`kind=${ev.kind}`];
    if (ev.kind === 'order') {
        parts.push(`op=${ev.opType}`);
        // qty＝這次回報帶的委託量；work＝`status.order_quantity`（當下有效口數）。
        // 2026-12 實測：5 口 → 減 2 口 → 改價，該念「3 口」；而伺服器最終狀態的
        // order_quantity 會回到原始 5 口（取消後 order_quantity=5、cancel_quantity=5）
        // ——只有**事件當下**的值算數。
        // 注意：order-report 的 num() 把「缺欄位」轉成 0，所以 `work=0` 代表
        // 「沒帶」或「真的是 0」，trace 分不出來（型別上都是 number，不要寫成 ？）。
        parts.push(`qty=${ev.quantity} work=${ev.orderQuantity}`);
    }
    parts.push(`code=${ev.code}`);
    // priceType／price：市價單是 price_type=MKT、price=0（2026-12-14 以
    // POST /order/trades 查到 ordno 252FF2：price=0.0、price_type=MKT、order_type=IOC；
    // 對照組 252FF6：price=37288、price_type=LMT）。
    // 市價跳過生效後委託句不再出現，沒有這一欄「市價被跳過」就只剩推論、沒有正面證據；
    // 反過來若哪天市價漏跳過，這一行也會直接指出來。
    if (ev.kind === 'order')
        parts.push(`ptype=${ev.priceType || '？'} price=${ev.price}`);
    parts.push(
        ev.kind === 'order'
            ? `name=${ev.name?.trim() || '（空）'}`
            : 'name=（DealReport 無此欄位）',
    );
    parts.push(`cache=${getCachedContract(ev.code)?.name?.trim() || '（無）'}`);
    if (ev.ordno) parts.push(`ordno=${ev.ordno}`);
    return parts.join(' ');
}

/**
 * 商品要念的文字（預設是代號）。
 *
 * 只有**股票**換成合約名稱，依據 2026-12-07 的實測：
 *   ① 股票回報的 `name` 是空的（sidecar 的 StockOrder payload 沒帶 contract.name）
 *   ② 合約快取裡有名字（`cache=台積電`／`cache=長榮`，下單面板載入過合約）
 *   ③ 成交回報（DealReport）沒有 name 欄位 → 只能沿用同一筆委託的 ordno 備忘
 *   ④ 期貨快取常缺、名字又含年月（「小型臺指期貨 202612」），念出來太長
 *
 * 所以解析順序：回報 name → 同 ordno 備忘 → 合約快取 → 代號；
 * 期貨與美股一律維持代號（美股代號本身就是給人看的符號）。
 */
function resolveSpeakCodeText(ev: OrderEventReport): string {
    if (ev.market !== 'stock') return ev.code;
    const raw =
        (ev.kind === 'order' ? ev.name?.trim() : '') ||
        recallByOrdno(nameByOrdno, ev) ||
        getCachedContract(ev.code)?.name?.trim() ||
        '';
    const spoken = raw ? toSpeakName(raw) : '';
    // 記在 ordno 上，讓同一筆的成交句沿用（成交回報沒有名稱可用）
    if (spoken && ev.kind === 'order') rememberByOrdno(nameByOrdno, ordnoKey(ev), spoken);
    return spoken || ev.code;
}

function onOrderEventReport(ev: OrderEventReport) {
    const settings = getBroadcastSettings();
    debugDealEvent(describeDealTrace(ev));
    // 語意備忘一律先處理，**不受播報開關影響**：
    //   ①開關決定「要不要念」，不是「要不要記」。先前把 takeIntent 放在開關之後，
    //     成交播報關著（預設值）時標記永遠沒人取用 → 殘留到之後被打開，同一商品的
    //     下一筆一般新倉會被念成「反手委託 買進 …」（審查發現）。
    //   ②只有「新委託回報」能消耗標記：Cancel／UpdatePrice／Reject、其他商品的回報
    //     都不是這筆單，不能把標記搶走（否則舊單成交會被念成反手）。
    const ocType = resolveOcType(ev);
    let label: string | undefined;
    if (ev.kind === 'order' && ev.opType === 'New' && !ev.failed && !['Unknown', 'Ended', 'InProgress', 'ReleaseFailed'].includes(ev.outcome)) {
        const full = reportFullCode(ev);
        const aliases = [getAliasFor(ev.code), full, full ? getAliasFor(full) : undefined]
            .filter((c): c is string => !!c);
        // 只取同一帳戶的標記：同商品另一個帳戶的單不能把「反手」拿走
        label = takeIntent(ev.code, aliases, reportAccount(ev));
        if (label) rememberByOrdno(labelByOrdno, ordnoKey(ev), label);
    } else if (ev.kind === 'deal') {
        // 成交回報沒有 oc_type 也沒有標記，只能靠同一個 ordno 回查
        label = recallByOrdno(labelByOrdno, ev);
    }
    if (!settings.enabled || !settings.dealEnabled) return;
    const text = stripSpeechSymbols(
        describeOrderVoice(ev, { ocType, label, codeText: resolveSpeakCodeText(ev) }) ?? '',
    );
    if (!text) return;
    // 市價新委託不念：市價單是為了搶成交，成交回報幾乎立刻到（實測 2026-12-10
    // 09:20:08 只差 17ms、09:16:31 差 313ms）→ 委託句不是被砍成半句就是根本沒
    // 發聲。只念成交那一句＝「一次操作一句」。
    // 語意（平倉／反手）與商品名已在上面解析並記在 ordno 上，成交句仍會沿用。
    // 失敗／改價／改量／取消不是「市價新委託」（見 isMarketNewOrder），照常念。
    if (isMarketNewOrder(ev)) {
        // 回報「已經到了」，只是刻意不念委託句（成交那一句負責）。
        // 「已送出」通知是同一件事的另一種說法，要能配到這筆才不會補念
        // ——實測：委託句被跳過，
        // 但「平倉單已送出，CDFL6 市價賣 1 口」照念，9.2 秒後又念成交。
        const fullCode = reportFullCode(ev);
        markMarketReportSkipped(ev.code, fullCode);
        dropHeldEchoesFor(ev.code, fullCode);
        debugMarketOrderSkipped(ev.code);
        return;
    }
    // 不帶 symbolCode → 不做「同商品同句話」去重。
    // 兩筆一樣價位的成交是兩件事，都要念。
    // （SSE 重播的重複由 stream 層的 eventId 去重處理，不靠這裡。）
    //
    const fullCode = reportFullCode(ev);
    markReportSpoken(ev.code, fullCode);
    // 取消屬於「下單交易」：這一句已經講了「取消…」，同一次操作的「刪單結果」
    // 通知就不必再念（見 takeSpokenCancelEcho）。失敗的取消不記 —— 那時念的是
    // 「刪單失敗…」，不代表原委託已刪除。
    // 正式環境期貨回報 code 可能只有根代碼（QEF），通知寫完整代碼（QEFI6）→ 兩個都記
    if (ev.kind === 'order' && ev.opType === 'Cancel' && !ev.failed)
        markCancelReportSpoken(ev.code, fullCode);
    dropHeldEchoesFor(ev.code, fullCode);
    // interrupt：委託／成交是最高優先。行情播報在盤中幾乎不間斷（實測 4 秒冷卻下
    // 仍有句子在念），若排隊尾端，成交可能延後數秒才念（實測 23:47:26 的成交
    // 等到 23:47:33 才發聲，中間被一則通知擋住）。這裡直接插播並打斷目前這句。
    getQueue().enqueue(text, { interrupt: true, dedupeKey: reportEventKey(ev) });
}

// ---- 「已送出」通知的重複抑制 ----
//
// 一個平倉動作會同時產生 委託回報＋成交回報＋「平倉單已送出」通知。
// 實測 2026-12-05 01:02:33：三句裡兩句講同一件事，還把行情壓掉 10 秒。
// 規則：通知若只是複述剛剛已念過的回報（同商品、3 秒內、標題為「…已送出」）就不念。
// 只在「真的念過同商品回報」時才抑制 —— 沒有回報可念的流程不能失去唯一的那次確認。
const REPORT_ECHO_MS = 3000;
const recentReportAt = new Map<string, number>();

function markReportSpoken(code: string, fullCode?: string) {
    if (!code) return;
    const now = Date.now();
    for (const [c, at] of recentReportAt) {
        if (now - at > REPORT_ECHO_MS) recentReportAt.delete(c);
    }
    recentReportAt.set(code, now);
    // 正式環境期貨回報 code 可能只有根代碼（QEF），通知寫完整代碼（QEFI6）
    if (fullCode) {
        recentReportAt.set(fullCode, now);
        const fullAlias = getAliasFor(fullCode);
        if (fullAlias) recentReportAt.set(fullAlias, now);
    }
    // 回報帶的是**實際合約代碼**（MXFL6），通知寫的是**面板代號**（MXFR1）。
    // 只記實際代碼，通知就配不到 → 重複念（實測 2026-12-05 01:25:07：
    // 回報 MXFL6、通知「MXFR1 1 @ 市價（送出中 #0C805B）」，抑制失效，多念 4.2 秒）。
    // alias 由 stream 的 codeAlias 提供（契約解析時 registerCodeAlias 建立）。
    const alias = getAliasFor(code);
    if (alias) recentReportAt.set(alias, now);
}

/**
 * 文案裡是否真的提到這個代號。
 *
 * 為什麼不能只用 includes：4 碼台股代號（2330、2317）本來就常出現在
 * 數量／價格／金額裡，子字串比對會讓「已送出」通知被無關商品吞掉
 * （審查發現）。要求前後不是英數才算命中。
 *
 * 刻意不用 RegExp（要跳脫代號裡的符號，反而容易寫錯）：直接掃 indexOf。
 */
function mentionsCode(text: string, code: string): boolean {
    if (!code) return false;
    const isWordChar = (ch: string) => ch !== '' && /[0-9A-Za-z]/.test(ch);
    for (let i = text.indexOf(code); i >= 0; i = text.indexOf(code, i + 1)) {
        const before = i > 0 ? (text[i - 1] ?? '') : '';
        const after = text[i + code.length] ?? '';
        if (!isWordChar(before) && !isWordChar(after)) return true;
    }
    return false;
}

function echoesSpokenReport(title: string, body: string): boolean {
    // 只有「已送出」這類確認句會與回報重複；「未送出／未成立」是錯誤，不在此列
    if (!title.endsWith('已送出')) return false;
    const now = Date.now();
    for (const [code, at] of recentReportAt) {
        if (
            now - at <= REPORT_ECHO_MS &&
            (mentionsCode(title, code) || mentionsCode(body, code))
        ) {
            return true;
        }
    }
    return false;
}

// 市價新委託被刻意跳過：回報已到、但選擇只念成交那一句。
// 通知端要把這種「已到但不念」也算成「回報已經來了」，否則「已送出」確認句會補念一句。
const recentMarketSkipAt = new Map<string, number>();

function markMarketReportSkipped(code: string, fullCode?: string) {
    if (!code) return;
    const now = Date.now();
    for (const [c, at] of recentMarketSkipAt) {
        if (now - at > REPORT_ECHO_MS) recentMarketSkipAt.delete(c);
    }
    // 與 markReportSpoken 同一個理由：回報帶實際合約代碼，通知寫面板代號
    for (const c of reportCodes(code, fullCode)) recentMarketSkipAt.set(c, now);
}

/** 回報可對到的所有代號：回報 code、期貨完整代碼、兩者的面板別名（去重） */
function reportCodes(code: string, fullCode?: string): string[] {
    const out = [code, getAliasFor(code), fullCode, fullCode ? getAliasFor(fullCode) : undefined]
        .filter((c): c is string => !!c);
    return [...new Set(out)];
}

function echoesSkippedMarketReport(title: string, body: string): boolean {
    if (!title.endsWith('已送出')) return false;
    const now = Date.now();
    for (const [code, at] of recentMarketSkipAt) {
        if (
            now - at <= REPORT_ECHO_MS &&
            (mentionsCode(title, code) || mentionsCode(body, code))
        ) {
            return true;
        }
    }
    return false;
}

// ---- 「操作完成確認句」的辨識（送單／改量／改價／取消共用）----
//
// 這幾類通知都只是複述「剛剛那個操作發生了」，而回報那一句已經講過同一件事，
// 所以兩條規則（子視窗不念 ack、取消不重複）必須用**同一組標題判斷**，
// 否則兩邊會漂移（2026-12-14 就是這樣漏掉 popout 的取消確認）。
//
// 實測過的標題寫法（同一功能、上游文案不一致）：
//   ⚡ 「賣出已送出」／「改量已送出」／「改價已送出」   ← 送出類（含市價）
//   主視窗「刪單結果」／「批次刪單結果」              ← 取消類
//   子視窗「刪單」（body 才是「已確認取消 N 筆」）    ← 取消類（實測）
// 錯誤類（「刪單失敗」「未送出」「未成立」）一律不在此列：那是最後一次確認，必須念。
function isCancelAckTitle(title: string): boolean {
    return title === '刪單' || title.endsWith('刪單結果');
}

function isOperationAckTitle(title: string): boolean {
    return title.endsWith('已送出') || isCancelAckTitle(title);
}

// ---- 「刪單結果」通知的重複抑制（一次取消一句）----
//
// 一次取消會產生兩個聲音：
//   委託回報 op=Cancel  → «取消賣出 MXFL6 1 口»
//   通知 ok「刪單結果」 → «刪單結果，已確認取消 1 筆。»
// 取消屬於「下單交易」，與送單、改量、改價同一個原則：**回報已經講過這件事，
// 通知就不念**（送單／改量／改價的對應規則見 echoesSpokenReport）。
//
// 實測：兩次取消都是兩句 ——
//   取消 ①取消句 2.0s ②刪單結果 4.2s → 耳朵被佔 6.2 秒
//   取消 ①取消句 2.0s ②刪單結果 2.1s → 耳朵被佔 4.2 秒
//   兩次取消共 4 句 10.4 秒（全場發聲時間的 28%）。
//   同一個病因也讓行情句排在後面：最長等待 3352ms 就是在等這一段 ——
//   11:07:48.320 判定的 «台積電期貨 近月 2047» 排到第 3 句，51.672 才出聲。
//
// 只在「真的念過取消回報」時才抑制：回報鏈路壞掉（例如委託回報訂閱失敗）時，
// 刪單結果是唯一那次確認，不能吞掉。
const recentCancelReports: Array<{ codes: string[]; at: number }> = [];

function markCancelReportSpoken(code: string, fullCode?: string) {
    if (!code) return;
    const now = Date.now();
    while (recentCancelReports.length > 0 && now - recentCancelReports[0]!.at > REPORT_ECHO_MS)
        recentCancelReports.shift();
    // 與 markReportSpoken 同一個理由：回報帶實際合約代碼，通知可能寫面板代號
    recentCancelReports.push({ codes: reportCodes(code, fullCode), at: now });
    debugCancelEcho(
        code,
        `記下取消回報（待配 ${recentCancelReports.length} 筆 · 窗 ${REPORT_ECHO_MS / 1000} 秒）`,
    );
}

/** 文案裡有沒有像商品代號的 token（4～8 碼英數：2330／MXFL6／AAPL）。 */
function hasCodeLikeToken(text: string): boolean {
    const isWordChar = (ch: string) => ch !== '' && /[0-9A-Za-z]/.test(ch);
    let i = 0;
    while (i < text.length) {
        if (!isWordChar(text[i] ?? '')) {
            i += 1;
            continue;
        }
        let j = i;
        while (j < text.length && isWordChar(text[j] ?? '')) j += 1;
        const len = j - i;
        if (len >= 4 && len <= 8) return true;
        i = j;
    }
    return false;
}

/**
 * 這則通知是不是在複述剛剛念過的取消回報？是的話消耗一筆配對。
 *
 * 實測兩份 trace 的 body 不一樣（同一個功能、上游文案不一致）：
 *   `MXFL6 @37,399：已確認取消 1 筆。`   ← 帶代號
 *   `已確認取消 1 筆。`                  ← 沒代號
 * 所以不能只靠代號比對（第二種會漏）：
 *   ① 配得到代號 → 就是那筆
 *   ② 整段文案沒有代號 → 配最舊的那筆，一對一消耗（「全部刪單」N 筆取消
 *      會產生 N 則通知，各消耗一筆，不會一則吞掉全部）
 *   • 文案帶的是**別的**代號 → 不是這筆取消的結果，不抑制
 */
function takeSpokenCancelEcho(title: string, body: string, consumeOnly = false): boolean {
    // 只有取消類的完成句是回報的重複；「刪單失敗」是另一件事，不在此列
    if (!isCancelAckTitle(title)) return false;
    const spoken = `${title}，${body}`;
    const now = Date.now();
    while (recentCancelReports.length > 0 && now - recentCancelReports[0]!.at > REPORT_ECHO_MS)
        recentCancelReports.shift();
    if (recentCancelReports.length === 0) {
        debugCancelEcho(spoken, '沒有可配的取消回報 → 照念');
        return false;
    }
    const text = `${title} ${body}`;
    // 一則通知可能彙總多筆取消（批次刪單、閃電下單同價位多筆）：文案的
    // 「已確認取消 N 筆」就是這則通知對應幾筆回報。沒寫就當 1 筆。
    const confirmed = /已確認取消\s*(\d+)\s*筆/.exec(body);
    // 錯誤類沒寫確認筆數（例如「找不到可刪的委託，沒有送出」）＝沒有取消成功，不消耗
    const want = confirmed ? Number(confirmed[1]) : consumeOnly ? 0 : 1;
    const matched = recentCancelReports.filter((m) =>
        m.codes.some((code) => mentionsCode(text, code)),
    );
    if (matched.length === 0 && hasCodeLikeToken(text)) {
        debugCancelEcho(spoken, '文案帶的是別的代號，配不到取消回報 → 照念');
        return false;
    }
    // 有代號 → 只配那個代號的；整段文案沒有代號（實測確實有）→ 依序配最舊的
    const pool = matched.length > 0 ? matched : [...recentCancelReports];
    const taken = pool.slice(0, want);
    for (const m of taken) recentCancelReports.splice(recentCancelReports.indexOf(m), 1);
    const by = taken.map((m) => m.codes.join('／')).join('、') || '？';
    if (taken.length === 0) {
        debugCancelEcho(spoken, '已確認取消 0 筆，不配對 → 照念');
        return false;
    }
    // 錯誤類（部分失敗）照念，但已確認的那幾筆回報已經有了交代，配對要消耗掉
    if (consumeOnly) {
        debugCancelEcho(spoken, `錯誤類照念，消耗 ${taken.length} 筆取消回報（${by}）`);
        return false;
    }
    debugCancelEcho(
        spoken,
        matched.length > 0
            ? `配到取消回報 ${by} → 不念`
            : `文案沒有代號，配最舊的 ${taken.length} 筆取消回報（${by}）→ 不念`,
    );
    return true;
}

// ---- 「已送出」確認句先等回報 ----
//
// 一個改量／改價／平倉動作會同時產生通知與回報，**順序不固定**：
//   回報先到 → 通知被 echoesSpokenReport() 擋掉（既有規則，正常）
//   通知先到 → 通知已經開始念，回報一到就插播打斷 → 使用者只聽到碎片
// 實測都是後者：
//   通知開念 → 27ms 後插播 → 只念 29ms
//   通知開念 → 33ms 後插播 → 只念 35ms
// 所以確認句先等一個窗；窗內等到回報就不念（不能失去唯一那次確認的是「等不到」的情形）。
// 窗長與回聲抑制共用 REPORT_ECHO_MS，避免出現「抑制窗 3 秒、等待窗 1 秒」兩套時間。
const ECHO_WINDOW_TEXT = `${REPORT_ECHO_MS / 1000} 秒`;

interface HeldEchoNotice {
    title: string;
    body: string;
    text: string;
    timer: ReturnType<typeof setTimeout>;
}
const heldEchoNotices = new Set<HeldEchoNotice>();

/**
 * 連續幾次等不到回報就停止等待（自適應，不寫死秒數）。
 *
 * 實測 2026-12-09 15:46–15:56：整場 0 筆回報，5 個 echo 通知全部等到逾時才念 ——
 * 等回報在回報鏈路壞掉時沒有好處，只是把每句延後一個窗。連續 miss 到 3 次就認定
 * 「回報沒在流」，先不再等；收到任何回報就恢復。
 */
const ECHO_WAIT_MISS_LIMIT = 3;
let echoWaitMissStreak = 0;
let echoWaitSuspended = false;

function holdEchoNotice(title: string, body: string, text: string) {
    const entry: HeldEchoNotice = { title, body, text, timer: 0 as never };
    entry.timer = setTimeout(() => {
        heldEchoNotices.delete(entry);
        // 邊界：回報剛好在到期前一刻到，這裡再確認一次
        if (echoesSpokenReport(title, body) || echoesSkippedMarketReport(title, body)) {
            debugNoticeEchoWait(text, '窗到期但回報已到 → 不念');
            return;
        }
        // 開關可能在窗內被關掉，念之前再確認一次
        const now = getBroadcastSettings();
        if (!now.enabled || !now.noticeEnabled) return;
        echoWaitMissStreak += 1;
        if (!echoWaitSuspended && echoWaitMissStreak >= ECHO_WAIT_MISS_LIMIT) {
            echoWaitSuspended = true;
            debugNoticeEchoWait(
                text,
                `連續 ${echoWaitMissStreak} 次等不到回報 → 之後不再等（收到回報就恢復）`,
            );
        }
        debugNoticeEchoWait(text, '窗到期仍無回報 → 念');
        getQueue().enqueue(text, {});
    }, REPORT_ECHO_MS);
    heldEchoNotices.add(entry);
}

/** 這個代號的回報已經到了 → 還在等的那張確認句不必再等 */
function dropHeldEchoesFor(code: string, fullCode?: string) {
    if (!code) return;
    // 收到回報 → 等待機制恢復
    echoWaitMissStreak = 0;
    if (echoWaitSuspended) {
        echoWaitSuspended = false;
        debugNoticeEchoWait('（收到回報）', '恢復「通知先等回報」');
    }
    if (heldEchoNotices.size === 0) return;
    for (const entry of [...heldEchoNotices]) {
        const hit = reportCodes(code, fullCode).some(
            (c) => mentionsCode(entry.title, c) || mentionsCode(entry.body, c),
        );
        if (!hit) continue;
        clearTimeout(entry.timer);
        heldEchoNotices.delete(entry);
        debugNoticeEchoWait(entry.text, '被回報取代 → 不念');
    }
}

/**
 * 關掉播報時清掉「等回報」相關的狀態：還在等的確認句、配對、連續 miss 計數。
 * 否則關掉後 3 秒內再打開，上一輪的確認句會在新的一輪念出來。
 */
function clearEchoState() {
    for (const entry of heldEchoNotices) clearTimeout(entry.timer);
    heldEchoNotices.clear();
    recentCancelReports.length = 0;
    recentMarketSkipAt.clear();
    recentReportAt.clear();
    echoWaitMissStreak = 0;
    echoWaitSuspended = false;
}

// ---- 事件來源 3/3：通知／條件單 ----

// 通知文字可能帶 secretMoney／secretAccount 標記（#268），也可能直接寫出帳號
//（例如分倉送單的 `broker_id-account_id`）。規則見 broadcast-privacy.ts：
// 帳號一律遮（不跟隱私開關走），金額跟遮金額開關、在念／顯示／匯出的那一刻才決定。

/**
 * 通知文字念出來的樣子（帳號一律遮，金額依遮金額開關）。
 *
 * `privacy.priv` 保留在參數裡只為相容：帳號不論隱私模式開關都遮。
 */
export function speakableNoticeText(
    text: string,
    privacy: { priv?: boolean; privMoney: boolean; accountIds?: readonly string[] } = {
        privMoney: getPrivacyMoney(),
        accountIds: getAccountState().accounts.map((a) => a.account_id),
    },
): string {
    const accountIds = privacy.accountIds ?? [];
    return resolveBroadcastText(protectNoticeText(text, accountIds), {
        privMoney: privacy.privMoney,
        accountIds,
    });
}

/** 通知進播報層時的處理：帳號遮掉、金額留標記、去掉念不出來的符號 */
function protectNoticeText(text: string, accountIds?: readonly string[]): string {
    // ⚡／⏹ 這類符號是給畫面看的；念出來只會變成停頓或雜音
    return stripSpeechSymbols(protectBroadcastText(text, accountIds));
}

function onNoticeReport(n: AppNotice) {
    const settings = getBroadcastSettings();
    // 存進佇列／紀錄／trace 的是「帳號已遮、金額留標記」的文字，
    // 念、顯示、匯出時才依當下的遮金額開關處理（中途打開也會遮）
    const title = protectNoticeText(n.title ?? '');
    const body = protectNoticeText(n.body ?? '');
    // 子視窗（popout）不念「已送出」這類確認句：通知只在產生它的視窗觸發
    // （見 ensureBroadcastSources 的註解），子視窗的 recentReportAt 永遠不會有
    // 主視窗剛播過的紀錄 → echoesSpokenReport() 在子視窗必然回 false。
    //
    // 實測證據 tools/broadcast-trace-20261207-084800.txt：
    //   行 368 [popout] notice（ok）：賣出已送出｜TXFR1 1 市價      ← 沒有「不念」標記
    //   行 369 [popout] speak «賣出已送出，TXFR1 1 市價»           ← 子視窗自己念
    //   同一個動作主視窗已在行 363 念「委託 賣出 …」、行 374 念成交。
    // 回報本來就只由主視窗念，所以子視窗這句確認是多餘的第 3 句。
    //
    // 取消類同理（2026-12 實測）：popout 取消時標題是「刪單」，
    // 舊條件只認「已送出」→ 子視窗照念，結果**兩個視窗同時發聲互相打斷**：
    //   [popout] «刪單，MXFR1 37,228：…» → no-start（1500ms 沒開始，整句沒念）
    //   主視窗  «取消賣出 MXFL6 1 口»     → interrupted（1561ms，只出聲 1365ms／正常 2.0s）
    // 所以 ack 的判斷一律走 isOperationAckTitle()，與 takeSpokenCancelEcho 同一組。
    // 錯誤類（未送出／未成立／刪單失敗）不在此列：那是子視窗才知道的失敗，必須念。
    // 確認句只認成功／一般通知；錯誤類（例如 flash-order 找不到可刪委託時的
    // { kind: 'err', title: '⚡ 刪單' }）就算標題一樣也是失敗，一律照念、不消耗配對。
    const ackKind = n.kind !== 'err' && n.kind !== 'warn';
    const childAck = isChildWindow() && ackKind && isOperationAckTitle(title);
    const skip = childAck
        ? '不念（子視窗不念操作確認句；回報由主視窗播報）'
        : echoesSpokenReport(title, body)
          ? '不念（同一商品 3 秒內剛播過委託／成交回報）'
          : echoesSkippedMarketReport(title, body)
            ? '不念（市價新委託已跳過，成交那一句會念）'
            : takeSpokenCancelEcho(title, body, !ackKind)
              ? '不念（同一筆取消的回報剛念過，取消確認不重複）'
              : undefined;
    // 「已送出」確認句：沒被上面任何一條擋下時，決定先等回報或直接念。
    // 這是**念**的路徑，不能混進 skip（否則 skip 有值就直接 return，暫停等待後確認句整句被吞）。
    const sentAck = !skip && ackKind && title.endsWith('已送出');
    const holdForReport = sentAck && !echoWaitSuspended;
    const note =
        skip ??
        (holdForReport
            ? `先不念：等回報（最多 ${ECHO_WINDOW_TEXT}）`
            : sentAck
              ? `不等（連續 ${ECHO_WAIT_MISS_LIMIT} 次沒回報）→ 直接念`
              : undefined);
    // 先記 trace 再判斷開關（與原本一致：關著也要看得到「有通知進來、只是不念」）。
    // 記的是已處理隱私的全文 —— 錯誤類只念標題，原因要能在這裡查到。
    debugNoticeEvent(n.kind, body ? `${title}｜${body}` : title, note);
    if (!settings.enabled || !settings.noticeEnabled) return;
    if (skip) {
        // 只在真的會念（通知播報開著）時才留這行 console；總開關關著時
        // 每次通知都印一行會讓人誤以為播報在運作（審查發現）。
        console.info('[Broadcast][NoticeSkip]', resolveBroadcastText(title), resolveBroadcastText(body));
        return;
    }
    const text = describeNoticeVoice({ kind: n.kind, title, body });
    if (!text) return;
    // 確認句先等一下再念。回報常在幾十毫秒內後到（實測 17／27／31／33／194ms），
    // 先念就會被插播切成碎片（實測只念出 29ms／35ms），使用者只聽到半句。
    if (holdForReport) {
        holdEchoNotice(title, body, text);
        return;
    }
    getQueue().enqueue(text, {});
}

// ---- 啟動 ----

let sourcesStarted = false;

/**
 * 跨模組實例的接管紀錄（掛在 globalThis，不是模組層）。
 *
 * vite 熱更新會重新執行這個模組：舊實例的訂閱還掛在 wire 上，新實例的
 * `sourcesStarted` 又是 false → 不接管就會變成「每筆回報處理兩次」。
 */
const SOURCES_GUARD = '__sjBroadcastSources';

/**
 * 訂閱三類事件來源。冪等。
 *
 * 語音播報是 app 級能力，不該因為面板被關掉就不播 ——
 * 所以訂閱在模組載入時就建立，而不是由面板掛載時啟動。
 */
export function ensureBroadcastSources(child = false) {
    if (sourcesStarted) return;
    sourcesStarted = true;

    // 開發時 vite 熱更新會重新執行這個模組 → `sourcesStarted` 隨新模組歸零、
    // 但舊模組的訂閱還掛在 wire 上，於是每筆回報被處理兩次（實測
    // tools/broadcast-trace-20261207-085902.txt 行 937/941、981/985：
    // 同一句「委託 賣出 …」在 1–3ms 內被排入兩次）。
    // 用 window 上的接管紀錄先解除上一代的訂閱，確保永遠只有一份。
    const scope = globalThis as unknown as Record<string, { dispose: Array<() => void> } | undefined>;
    const previous = scope[SOURCES_GUARD];
    if (previous) {
        for (const dispose of previous.dispose) {
            try {
                dispose();
            } catch (err) {
                // 解除失敗不該讓整個播報層掛掉，但也不能靜默：留一行 warn。
                console.warn('[Broadcast][Sources] 解除上一代訂閱失敗', err);
            }
        }
    }

    const dispose: Array<() => void> = [];
    // 回報經共用 wire 轉送到每個視窗 → 只在主視窗接，避免每個視窗各念一次。
    // 通知（notify）只在產生它的視窗觸發（例如閃電下單 popout 的檢核失敗），
    // 所以每個視窗都接自己的通知。
    if (!child) dispose.push(onOrderEvent((ev) => onOrderEventReport(ev)));
    dispose.push(onNotice((n) => onNoticeReport(n)));
    // 關掉總開關要立刻安靜：清掉排隊中的句子並打斷正在念的那一句，
    // 否則關閉後最多還會再念 10 秒的舊佇列。
    let wasEnabled = getBroadcastSettings().enabled;
    dispose.push(
        subscribeBroadcastSettings(() => {
            const enabled = getBroadcastSettings().enabled;
            if (wasEnabled && !enabled) stopBroadcast();
            wasEnabled = enabled;
        }),
    );
    scope[SOURCES_GUARD] = { dispose };
}

/** 清空佇列並打斷目前的語音（關閉總開關時） */
export function stopBroadcast() {
    clearEchoState();
    if (!queue) return;
    queue.clear();
    getTtsEngine().cancelAll();
}

// popout／托盤視窗也會載入這個模組，且共用同一條行情／回報 wire：
// 子視窗只接自己視窗的通知，回報由主視窗念（設定跨視窗同步見 broadcast-settings）。
ensureBroadcastSources(isChildWindow());

// ---- 手動播報 ----

/** 把當前開關狀態同步到除錯面板（面板掛載時呼叫一次） */
export function syncBroadcastDebugSwitches() {
    const s = getBroadcastSettings();
    debugSwitches({
        enabled: s.enabled,
        quote: s.quoteEnabled,
        deal: s.dealEnabled,
        notice: s.noticeEnabled,
    });
}

/** 立刻播一句話（測試用），會打斷目前的語音 */
export function broadcastUrgent(text: string) {
    debugTestAnnouncement();
    getQueue().enqueue(text, { interrupt: true });
}

/** 依目前的設定念一句話（測試用；不受總開關限制，使用者明確要求念的） */
export function broadcastMessage(text: string) {
    debugTestAnnouncement();
    getQueue().enqueue(text, {});
}

// ---- 播報紀錄 ----

export function getBroadcastLog(): BroadcastLogEntry[] {
    // 回傳同一個參考值（不要複製）—— useSyncExternalStore 靠它判斷有沒有變動
    return log;
}

export function subscribeBroadcastLog(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** 播報紀錄（面板用；最新在前） */
export function useBroadcastLog(): BroadcastLogEntry[] {
    return useSyncExternalStore(
        subscribeBroadcastLog,
        getBroadcastLog,
        getBroadcastLog,
    );
}

/** 目前這檔商品的名稱（給面板顯示用） */
export function getBroadcastContractName(code: string): string {
    const contract = getCachedContract(code);
    return contract?.name || code;
}
