// src/lib/post-watch.ts — 名人發文偵測：跟偵測程式拿名單、各平台狀態、新貼文；新貼文送進通知中心
//
// 偵測本身在偵測程式裡跑（contrib/post-watch/watcher.mjs），網頁只負責顯示：
// - 頂欄的標籤一直掛著，所以這裡的輪詢只要網頁開著就在跑：平常每 20 秒拿一次新貼文、每分鐘拿一次狀態；
//   面板開著時每 5 秒兩樣都拿。
// - 新貼文（不含「勾選前的」）記進通知中心（一次很多篇時只記前 3 篇，其餘合成一則），
//   並在右上角跳「氣泡」：面板沒開也會跳；預設不會自己消失、要按 ✕ 才關，也可以設幾秒後自己消失
//   （bubbles、bubbleTtl；存在瀏覽器，F5、別的分頁都還在）。
//   平台讀不到／又讀得到的提醒照舊用一般的跳出提示（幾秒後自己消失）。
//   哪些通知過記在瀏覽器（同一個瀏覽器開兩個分頁不會通知兩次；第一次打開時以前的不通知）。
// - 未讀＝面板沒看過的新貼文，頂欄標籤上顯示幾篇。
// - 面板分「今日最新」（今天偵測到的新貼文）跟「過去 24 小時」（勾選前就發了的、昨天的）；超過 24 小時的不列（splitPosts）。
// - 追蹤名單可以自己新增、修改、刪除（savePerson／deletePerson）；內建的也可以修改（加平台、改名字），按「還原」回到內建的設定（resetPerson），不能刪。
// - 偵測間隔（偵測程式多久去讀一次社群平台）可以選：自動或每 5～60 分鐘（setWatchInterval）；畫面寫實際大約幾分（paceText）。
//   這裡跟偵測程式拿資料的頻率（上面的輪詢）是本機的事，不跟著改。

import { logNotice, notify, type AppNotice } from './trade';

export type PwPlatform = 'fb' | 'threads' | 'ig' | 'x' | 'truth';
export type PwSourceState = 'off' | 'paused' | 'reading' | 'err' | 'cool' | 'ok' | 'wait';

export interface PwSource {
    platform: PwPlatform;
    label: string;
    pageUrl: string;
    /** 修改時帶進輸入框的值（臉書是網址、其他是 @帳號；舊版偵測程式沒有） */
    input?: string;
    state: PwSourceState;
    lastOk: number;
    lastTry: number;
    nextAt: number;
    fails: number;
    error: string;
}

export interface PwPerson {
    id: string;
    name: string;
    intro: string;
    /** 內建名單的分組（台灣財經、國際…）；舊的後端沒有這個欄位 */
    group?: string;
    /** 使用者自己新增的（可以修改、刪除） */
    custom?: boolean;
    /** 內建的（可以修改、還原，不能刪）；舊的後端沒有這個欄位＝內建的不能改 */
    builtin?: boolean;
    /** 內建的改過（跟內建的設定不一樣） */
    edited?: boolean;
    selected: boolean;
    sources: PwSource[];
}

export const CUSTOM_GROUP = '自己新增';
export const OTHER_GROUP = '其他';

/** 追蹤名單分組：內建的照名單裡第一次出現的順序，自己新增的放最後一組 */
export function groupPeople(people: PwPerson[]): { title: string; people: PwPerson[] }[] {
    const out: { title: string; people: PwPerson[] }[] = [];
    const byTitle = new Map<string, PwPerson[]>();
    for (const p of people) {
        const title = p.custom ? CUSTOM_GROUP : p.group?.trim() || OTHER_GROUP;
        let list = byTitle.get(title);
        if (!list) {
            list = [];
            byTitle.set(title, list);
            out.push({ title, people: list });
        }
        list.push(p);
    }
    const c = out.findIndex((g) => g.title === CUSTOM_GROUP);
    if (c >= 0 && c !== out.length - 1) out.push(...out.splice(c, 1));
    return out;
}

export interface PwPlatformInfo {
    id: PwPlatform;
    label: string;
    placeholder: string;
}

/** 偵測間隔：'auto'＝時段表，或固定幾分鐘 */
export type PwIntervalValue = 'auto' | number;

export interface PwIntervalInfo {
    value: PwIntervalValue;
    /** 可以選的分鐘數 */
    choices: number[];
    /** IG 最快幾分鐘一次 */
    igMin: number;
    /** 各平台最快幾分鐘一次（不管選什麼；舊版偵測程式沒有，就只看 igMin） */
    floors?: Partial<Record<PwPlatform, number>>;
    /** 「自動」是什麼節奏（給畫面寫） */
    autoText: string;
    /** 每個平台現在實際大約多久一次（毫秒；含勾的人多時拉長） */
    current: Partial<Record<PwPlatform, number>>;
    /** 只照設定（一個人時）的間隔：比 current 短＝人多拉長了 */
    plain: Partial<Record<PwPlatform, number>>;
    /** 只含人多拉長、不含被擋放慢的間隔：current 比這個長＝被擋過、自動放慢了（舊版偵測程式沒有） */
    byLoad?: Partial<Record<PwPlatform, number>>;
    /** 被擋過、正在放慢的平台：1＝加倍、2＝4 倍（舊版偵測程式沒有） */
    slow?: Partial<Record<PwPlatform, number>>;
}

export interface PwView {
    now: number;
    paused: boolean;
    seq: number;
    selected: string[];
    people: PwPerson[];
    /** 新增追蹤的人要填的平台（舊版偵測程式沒有：不能新增） */
    platforms?: PwPlatformInfo[];
    custom?: { count: number; max: number };
    /** 偵測間隔（舊版偵測程式沒有：不能設定） */
    interval?: PwIntervalInfo;
    /** AI 解讀的設定狀態（舊版偵測程式沒有；金鑰只給後 4 碼） */
    ai?: PwAiView;
}

export interface PwAiProvider {
    id: string;
    label: string;
    /** 要自己填網址（相容 OpenAI 的其他家） */
    needsBase: boolean;
    /** 沒選模型時用的（Claude 是 claude-opus-5-5；其他家要從清單選） */
    model: string;
}

/** 外文貼文翻譯：off 不翻譯｜manual 按了才翻（預設）｜auto 新貼文是外文就自動翻 */
export type PwTrMode = 'off' | 'manual' | 'auto';

export interface PwAiView {
    providers: PwAiProvider[];
    provider: string;
    model: string;
    baseUrl: string;
    auto: boolean;
    /** 外文貼文翻譯（舊版偵測程式沒有：沒有翻譯） */
    tr?: PwTrMode;
    /** 解讀時一起看貼文附圖（舊的偵測程式沒有這一格） */
    images?: boolean;
    dailyMax: number;
    usedToday: number;
    hasKey: boolean;
    keyTail: string;
    /** 自訂的解讀格式（空白＝預設） */
    prompt: string;
    defaultPrompt: string;
    /** 選了一家、有金鑰、有模型：可以解讀 */
    ready: boolean;
    /** 排隊中＋正在解讀的篇數 */
    busy: number;
}

export interface PwAiInput {
    provider: string;
    /** 有填才換；空白＝沿用存著的（換了 AI 公司或網址會被清掉） */
    key?: string;
    model: string;
    baseUrl?: string;
    auto: boolean;
    /** 沒給＝照舊（舊版偵測程式不認得這一格，只有新版才送） */
    tr?: PwTrMode;
    /** 解讀時一起看貼文附圖（舊的偵測程式沒有這一格） */
    images?: boolean;
    dailyMax: number;
    prompt: string;
}

export interface PwAiSaveResult {
    ok: boolean;
    errors?: Record<string, string>;
    keyCleared?: boolean;
    error?: string;
    ai?: PwAiView;
}

/** 貼文上的 AI 解讀：解讀中、解讀好了（誰的哪個模型）、失敗（原因） */
export interface PwPostAi {
    state: 'pending' | 'done' | 'error';
    text?: string;
    error?: string;
    note?: string;
    provider?: string;
    model?: string;
    at: number;
    auto?: boolean;
}

export interface PwPersonInput {
    id?: string;
    name: string;
    intro: string;
    links: Partial<Record<PwPlatform, string>>;
}

export interface PwSaveResult {
    ok: boolean;
    id?: string;
    /** 逐格的錯誤（name／intro／fb／threads／ig），_ 是整體的 */
    errors?: Record<string, string>;
    error?: string;
    view?: PwView;
}

export interface PwPost {
    key: number;
    rev: number;
    person: string;
    platform: PwPlatform;
    id: string;
    url: string;
    text: string;
    at: number;
    images: string[];
    video: boolean;
    cover: string;
    also: { platform: PwPlatform; url: string; id: string }[];
    found: number;
    initial: boolean;
    /** 已經拿掉了（人刪掉、平台換了帳號）：從畫面上移掉 */
    gone?: boolean;
    /** AI 解讀（按了「AI 解讀」或自動解讀才有） */
    ai?: PwPostAi;
    /** AI 翻譯（外文貼文按了「翻譯」或自動翻譯才有；形狀跟解讀一樣） */
    tr?: PwPostAi;
}

export interface PwAlert {
    seq: number;
    at: number;
    kind: 'down' | 'up';
    person: string;
    platform: PwPlatform;
    text: string;
    fails?: number;
}

export interface PwFeed {
    seq: number;
    posts: PwPost[];
    alerts: PwAlert[];
}

const BASE = '/postwatch';

/** 偵測程式沒有這個模組的後端（偵測程式還沒重開、或不是透過偵測程式開的網頁） */
export class PwNoBackend extends Error {}

async function readJson<T>(res: Response): Promise<T> {
    // 偵測程式沒載入這個模組：GET 回 405（沒有模組認得的路徑）；不是透過偵測程式開的網頁：404 拿到網頁本身
    if (res.status === 405 || (res.status === 404 && !(res.headers.get('content-type') ?? '').includes('json'))) {
        throw new PwNoBackend('偵測程式還沒載入');
    }
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
}

const postJson = (f: typeof fetch, path: string, body: unknown) =>
    f(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const fetchView = async (f: typeof fetch = fetch) => readJson<PwView>(await f(BASE, { cache: 'no-store' }));
export const fetchFeed = async (after: number, f: typeof fetch = fetch) => readJson<PwFeed>(await f(`${BASE}/feed?after=${Math.max(0, Math.floor(after))}`, { cache: 'no-store' }));
export const postSelect = async (ids: string[], f: typeof fetch = fetch) => readJson<PwView>(await postJson(f, '/select', { ids }));
export const postPaused = async (paused: boolean, f: typeof fetch = fetch) => readJson<PwView>(await postJson(f, '/settings', { paused }));
export const postCheck = async (person: string, f: typeof fetch = fetch) =>
    readJson<{ queued: number; skipped: number; msg: string; view: PwView }>(await postJson(f, '/check', person ? { person } : {}));
export const postPerson = async (input: PwPersonInput, f: typeof fetch = fetch) => readJson<PwSaveResult>(await postJson(f, '/person', input));
export const postDeletePerson = async (id: string, f: typeof fetch = fetch) => readJson<PwSaveResult>(await postJson(f, '/person/delete', { id }));
export const postResetPerson = async (id: string, f: typeof fetch = fetch) => readJson<PwSaveResult>(await postJson(f, '/person/reset', { id }));

export const postInterval = async (interval: PwIntervalValue, f: typeof fetch = fetch) => readJson<PwView>(await postJson(f, '/settings', { interval }));
export const postAiSettings = async (input: PwAiInput, f: typeof fetch = fetch) => readJson<PwAiSaveResult>(await postJson(f, '/ai/settings', input));
export const postAiModels = async (input: Partial<PwAiInput>, f: typeof fetch = fetch) =>
    readJson<{ ok: boolean; models?: string[]; error?: string }>(await postJson(f, '/ai/models', input));
export const postAiExplain = async (key: number, f: typeof fetch = fetch) => readJson<{ ok: boolean; error?: string }>(await postJson(f, '/ai/explain', { key }));
export const postAiTranslate = async (key: number, f: typeof fetch = fetch) => readJson<{ ok: boolean; error?: string }>(await postJson(f, '/ai/translate', { key }));
export const postAiDeleteKey = async (f: typeof fetch = fetch) => readJson<{ ok: boolean; ai?: PwAiView }>(await postJson(f, '/ai/key/delete', {}));

/** 舊版偵測程式（偵測程式還沒重開）沒有 AI 解讀 */
export const OLD_BACKEND_AI_MSG = '偵測程式是舊版：重開偵測程式（contrib/post-watch）後才有 AI 解讀';
/** AI 解讀的頁尾：誰產生的、不是投資建議 */
export const AI_DISCLAIMER = '用你自己的 AI 金鑰產生，可能有錯，只供參考，不是投資建議';
/** 舊版偵測程式（偵測程式還沒重開）沒有翻譯 */
export const OLD_BACKEND_TR_MSG = '偵測程式是舊版：重開偵測程式（contrib/post-watch）後才有 AI 翻譯';
/** AI 翻譯的頁尾 */
export const TR_DISCLAIMER = 'AI 翻譯，可能有錯，以原文為準';
/** 氣泡裡 AI 解讀的頁尾（地方小，短版；完整的在面板） */
export const AI_DISCLAIMER_SHORT = 'AI 產生，可能有錯，不是投資建議';
/** 解讀中超過這麼久還沒回來：當作中斷了（偵測程式重開之類），氣泡改放「再試一次」、不再加快拿 */
export const AI_STALE_MS = 5 * 60_000;

/**
 * 這篇是不是外文（要不要放「翻譯」）：去掉網址、@帳號、#標籤後，至少 12 個字母，而且漢字不到三成；
 * 有日文的假名（5 個以上）也算外文。跟偵測程式的 needsTranslation（contrib/post-watch/ai.mjs）同一條規則。
 */
export function isForeign(text: string): boolean {
    const s = String(text ?? '')
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/[@#][\p{L}\p{N}_.]+/gu, ' ');
    const letters = (s.match(/\p{L}/gu) ?? []).length;
    if (letters < 12) return false;
    if ((s.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []).length >= 5) return true;
    const han = (s.match(/\p{Script=Han}/gu) ?? []).length;
    return han / letters < 0.3;
}

/** 舊版偵測程式（偵測程式還沒重開）沒有新增／刪除的路徑：POST 回 404 */
export const OLD_BACKEND_MSG = '偵測程式是舊版：重開偵測程式（contrib/post-watch）後才能新增或刪除';
/** 舊版偵測程式不認得偵測間隔：只送間隔回 400「設定格式不對」、回來的 view 沒有 interval */
export const OLD_BACKEND_INTERVAL_MSG = '偵測程式是舊版：重開偵測程式（contrib/post-watch）後才能設定';

/** 貼文附圖經偵測程式轉送（社群網站的圖片伺服器不給別的網站直接嵌） */
export const imageUrl = (u: string) => `${BASE}/img?u=${encodeURIComponent(u)}`;

// ── 文字 ──────────────────────────────────────────────────────────────────

export const PLATFORM_LABEL: Record<PwPlatform, string> = { fb: 'FB', threads: 'Threads', ig: 'IG', x: 'X', truth: 'Truth' };

/** 「FB（Threads、IG 也有）」 */
export function platformLine(p: Pick<PwPost, 'platform' | 'also'>): string {
    const main = PLATFORM_LABEL[p.platform] ?? p.platform;
    const also = p.also.map((a) => PLATFORM_LABEL[a.platform] ?? a.platform);
    return also.length ? `${main}（${also.join('、')} 也有）` : main;
}

/** 沒有文字的貼文寫什麼 */
export function emptyTextLabel(p: Pick<PwPost, 'video' | 'images' | 'cover'>): string {
    if (p.video) return '沒有文字，是一支影片';
    if (p.images.length > 0) return '沒有文字，只有圖片';
    return '沒有文字';
}

/** 一行節錄：換行與多餘空白壓成一個空白 */
export function snippet(text: string, n = 60): string {
    const one = text.replace(/\s+/g, ' ').trim();
    const chars = Array.from(one);
    return chars.length > n ? `${chars.slice(0, n).join('')}…` : one;
}

const pad = (n: number) => String(n).padStart(2, '0');
const tpe = (ms: number) => new Date(ms + 8 * 3_600_000);

/** 台北時間 HH:mm */
export function fmtClock(ms: number): string {
    const d = tpe(ms);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** 台北時間 YYYY/M/D HH:mm:ss */
export function fmtFull(ms: number): string {
    const d = tpe(ms);
    return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** 剛剛／N 分鐘前／N 小時前（今天）／M/D HH:mm */
export function fmtAgo(at: number, now: number): string {
    const s = Math.max(0, Math.round((now - at) / 1000));
    if (s < 60) return '剛剛';
    if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`;
    if (s < 6 * 3600) return `${Math.floor(s / 3600)} 小時前`;
    const d = tpe(at);
    const today = tpe(now);
    const sameDay = d.getUTCFullYear() === today.getUTCFullYear() && d.getUTCMonth() === today.getUTCMonth() && d.getUTCDate() === today.getUTCDate();
    return sameDay ? `今天 ${fmtClock(at)}` : `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${fmtClock(at)}`;
}

/**
 * 卡片上的時間：6 小時內寫「14:32・12 分鐘前」（看得到幾點發的，也知道多久了）；
 * 更早的今天寫「今天 09:05」、之前的寫「12/15 21:40」
 */
export function fmtWhen(at: number, now: number): string {
    const ago = fmtAgo(at, now);
    const s = Math.max(0, Math.round((now - at) / 1000));
    return s < 6 * 3600 ? `${fmtClock(at)}・${ago}` : ago;
}

const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
/** 台北時間的第幾天（比較是不是同一天用） */
export const tpeDay = (ms: number) => Math.floor((ms + 8 * HOUR_MS) / DAY_MS);

/**
 * 分兩堆：今日最新＝今天（台北時間）發的、偵測到的新貼文；過去 24 小時＝其餘 24 小時內的（勾選前就發了的、昨天的）。
 * 超過 24 小時的都不列。順序照傳進來的（從新到舊）。
 */
export function splitPosts(posts: PwPost[], now: number): { today: PwPost[]; recent: PwPost[] } {
    const today: PwPost[] = [];
    const recent: PwPost[] = [];
    const day = tpeDay(now);
    for (const p of posts) {
        if (p.gone) continue;
        if (!p.initial && tpeDay(p.at) === day) today.push(p);
        else if (now - p.at <= DAY_MS) recent.push(p);
    }
    return { today, recent };
}

const minutesOf = (ms: number) => Math.max(1, Math.round(ms / 60_000));

/**
 * 偵測間隔寫成給人看的一行：「現在大約：FB、Threads 每 10 分鐘，IG 每 20 分鐘」（同樣分鐘數的平台併在一起）。
 * platforms＝要寫的平台（勾選的人用到的；沒有就三個都寫）。人多拉長、IG 有下限時另外補一句。
 */
export function paceText(iv: PwIntervalInfo, platforms: PwPlatform[]): string {
    const list = platforms.length ? platforms : (Object.keys(iv.current) as PwPlatform[]);
    const groups = new Map<number, string[]>();
    for (const pf of list) {
        const ms = iv.current[pf];
        if (!ms) continue;
        const m = minutesOf(ms);
        groups.set(m, [...(groups.get(m) ?? []), PLATFORM_LABEL[pf] ?? pf]);
    }
    const parts = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([m, names]) => `${names.join('、')} 每 ${m} 分鐘`);
    let out = `現在大約：${parts.join('，')}`;
    const notes: string[] = [];
    // 選的比平台下限還密：「IG、X 最快 20 分鐘一次」（同樣下限的併在一起）
    const floors: Partial<Record<PwPlatform, number>> = iv.floors ?? { ig: iv.igMin };
    if (typeof iv.value === 'number') {
        const byFloor = new Map<number, string[]>();
        for (const pf of list) {
            const f = floors[pf];
            if (f && (iv.value as number) < f) byFloor.set(f, [...(byFloor.get(f) ?? []), PLATFORM_LABEL[pf] ?? pf]);
        }
        for (const [f, names] of [...byFloor.entries()].sort((a, b) => a[0] - b[0])) notes.push(`${names.join('、')} 最快 ${f} 分鐘一次`);
    }
    // 人多拉長看 byLoad（舊版偵測程式沒有 byLoad：照 current）；比 byLoad 還長的是被擋過、自動放慢的
    const byLoad = iv.byLoad ?? iv.current;
    if (list.some((pf) => (byLoad[pf] ?? 0) > (iv.plain[pf] ?? 0))) notes.push('追蹤的人多，已自動拉長');
    const slowed = iv.byLoad ? list.filter((pf) => (iv.current[pf] ?? 0) > (byLoad[pf] ?? Infinity)).map((pf) => PLATFORM_LABEL[pf] ?? pf) : [];
    if (slowed.length) notes.push(`${slowed.join('、')} 被擋過，已自動放慢`);
    if (notes.length) out += `（${notes.join('；')}）`;
    return out;
}

/** 名單上每個平台的狀態寫成一行 */
export function sourceStateText(s: PwSource, now: number): string {
    const next = s.nextAt > now ? `${fmtClock(s.nextAt)} 再看` : '馬上看';
    switch (s.state) {
        case 'off':
            return '沒有勾選';
        case 'paused':
            return '暫停中';
        case 'reading':
            return '讀取中…';
        case 'wait':
            return '等第一次讀取';
        case 'ok':
            return `${fmtClock(s.lastOk)} 讀到・${next}`;
        case 'cool':
            return `平台暫停讀取：${s.error || '被擋'}（${next}）`;
        case 'err':
            return `讀不到：${s.error || '原因不明'}（${s.fails >= 2 ? `連續 ${s.fails} 次，` : ''}${next}）`;
        default:
            return '';
    }
}

/** 一篇新貼文的通知：標題寫誰在哪裡發文，內文是節錄＋網址（網址直接印出來） */
export function postNotice(p: PwPost, name: string): AppNotice {
    const body = p.text.trim() ? snippet(p.text, 60) : emptyTextLabel(p);
    return { kind: 'info', title: `${name} 在 ${platformLine(p)} 發文`, body: `${body}　${p.url}` };
}

export function alertNotice(a: PwAlert, name: string): AppNotice {
    const where = `${name} 的 ${PLATFORM_LABEL[a.platform] ?? a.platform}`;
    if (a.kind === 'up') return { kind: 'info', title: `名人發文：${where} 又讀得到了`, body: '' };
    return { kind: 'err', title: `名人發文：${where} 連續 ${a.fails ?? 3} 次讀不到`, body: `${a.text}（其他平台照常；這個平台上才有的貼文會漏掉）` };
}

// ── 存在瀏覽器的小東西（讀不到就照預設） ─────────────────────────────────────────
const LS_NOTIFIED = 'sj-postwatch-notified';
const LS_READ = 'sj-postwatch-read';
const LS_POPUP = 'sj-postwatch-popup';
const LS_BUBBLES = 'sj-postwatch-bubbles';
const LS_BUBBLE_TTL = 'sj-postwatch-bubble-ttl';

function lsGet(k: string): string | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage.getItem(k);
    } catch {
        return null;
    }
}
function lsSet(k: string, v: string) {
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(k, v);
    } catch {
        // 存不了就算了（無痕視窗之類）
    }
}
function lsNum(k: string): number | null {
    const v = lsGet(k);
    if (v === null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

// ── 共用的輪詢（頂欄標籤、面板一起用） ─────────────────────────────────────────

/**
 * 右上角的一個氣泡＝一篇新貼文。found（偵測到的時間）確認還是同一篇：跨平台併在一起時網址、平台編號會換，key 跟 found 不會。
 * at＝跳出來的時間（設了「幾秒後自己消失」時從這裡算；舊版記的沒有，當作 0＝早就跳了）
 */
export interface PwBubble {
    key: number;
    found: number;
    at: number;
}

/** 氣泡幾秒後自己消失：0＝不會，要按 X 才關（預設） */
export const BUBBLE_TTL_CHOICES = [0, 5, 10, 15, 30, 60, 120, 300, 600];

/** 選單上的字：0 寫「不會自己消失」，其他寫幾秒或幾分鐘 */
export function bubbleTtlLabel(sec: number): string {
    if (sec <= 0) return '不會自己消失（要按 X 才關）';
    return sec < 60 ? `${sec} 秒後自己消失` : `${sec / 60} 分鐘後自己消失`;
}

export interface PwSnapshot {
    status: 'loading' | 'ok' | 'nobackend' | 'error';
    error: string;
    view: PwView | null;
    /** 照發文時間從新到舊 */
    posts: PwPost[];
    alerts: PwAlert[];
    /** 偵測程式的流水號：下次只拿比它新的 */
    seq: number;
    /** 面板看過的最大貼文編號 */
    readKey: number;
    unread: number;
    /** 新貼文要不要在右上角跳氣泡（通知中心一律記） */
    popup: boolean;
    /** 右上角還開著的氣泡（舊到新）：按 ✕ 才拿掉（或設了幾秒後自己消失）；存在瀏覽器，F5、別的分頁都看得到 */
    bubbles: PwBubble[];
    /** 氣泡幾秒後自己消失；0＝不會（預設） */
    bubbleTtl: number;
    /** 拿到第一份貼文了（已讀線從這時候才準） */
    fed: boolean;
}

/** BUBBLE_KEEP：最多記幾個還沒關的氣泡（更舊的直接放掉，通知中心、面板裡還有）；BUBBLE_SHOW：一次疊幾個，其餘寫「還有幾則」 */
export const PW_POLL = { FEED_MS: 20_000, VIEW_MS: 60_000, DETAIL_MS: 5_000, NOBACKEND_MS: 60_000, KEEP: 300, POPUP_MAX: 3, BUBBLE_KEEP: 30, BUBBLE_SHOW: 3 };

const INITIAL: PwSnapshot = { status: 'loading', error: '', view: null, posts: [], alerts: [], seq: 0, readKey: 0, unread: 0, popup: true, bubbles: [], bubbleTtl: 0, fed: false };

/** 瀏覽器裡記的「幾秒後自己消失」：不在選單裡的當作 0 */
function lsTtl(): number {
    const n = lsNum(LS_BUBBLE_TTL);
    return n !== null && BUBBLE_TTL_CHOICES.includes(n) ? n : 0;
}

/** 瀏覽器裡記的氣泡；格式不對的丟掉 */
function lsBubbles(): PwBubble[] | null {
    const raw = lsGet(LS_BUBBLES);
    if (raw === null) return null;
    try {
        const arr: unknown = JSON.parse(raw);
        if (!Array.isArray(arr)) return [];
        const ok = (b: unknown): b is PwBubble =>
            !!b && typeof b === 'object' && Number.isFinite((b as PwBubble).key) && Number.isFinite((b as PwBubble).found);
        return arr
            .filter(ok)
            .map((b) => ({ key: b.key, found: b.found, at: Number.isFinite(b.at) ? b.at : 0 }))
            .slice(-PW_POLL.BUBBLE_KEEP);
    } catch {
        return [];
    }
}

let snap: PwSnapshot = { ...INITIAL, popup: lsGet(LS_POPUP) !== '0', bubbles: lsBubbles() ?? [], bubbleTtl: lsTtl() };
const listeners = new Set<() => void>();
let fetcher: typeof fetch = (input, init) => fetch(input, init);
let timer: ReturnType<typeof setTimeout> | null = null;
let busy = false;
let again = false;
let detail = 0;
let lastViewAt = 0;

function emit(next: Partial<PwSnapshot>) {
    snap = { ...snap, ...next };
    listeners.forEach((l) => l());
}

const unreadOf = (posts: PwPost[], readKey: number) => posts.filter((p) => p.key > readKey && !p.initial).length;
const nameOf = (id: string) => snap.view?.people.find((p) => p.id === id)?.name ?? id;

function schedule(ms: number) {
    if (listeners.size === 0) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
        timer = null;
        void poll();
    }, ms);
}

// ── 右上角的氣泡 ──

/** 現在記著的氣泡：先看瀏覽器裡的（別的分頁可能剛關掉或加了），讀不到才用手上這份 */
const currentBubbles = () => lsBubbles() ?? snap.bubbles;

function saveBubbles(list: PwBubble[]) {
    const seen = new Set<number>();
    const next = list.filter((b) => !seen.has(b.key) && !!seen.add(b.key)).slice(-PW_POLL.BUBBLE_KEEP);
    lsSet(LS_BUBBLES, JSON.stringify(next));
    emit({ bubbles: next });
}

/** 關掉一個氣泡（只有按 ✕ 才會關） */
export function closeBubble(key: number) {
    saveBubbles(currentBubbles().filter((b) => b.key !== key));
}

/** 氣泡全部關掉 */
export function closeAllBubbles() {
    saveBubbles([]);
}

// 氣泡上按「設定 AI 解讀」（還沒設定時）：面板開著就馬上跳到設定；面板還沒開的，等面板打開時再跳
let aiSetupAsked = false;
const aiSetupListeners = new Set<() => void>();
export function requestAiSetup() {
    if (aiSetupListeners.size === 0) aiSetupAsked = true; // 面板還沒開：記著，打開時再跳
    aiSetupListeners.forEach((l) => l());
}
/** 面板用：有沒有人要設定 AI（拿了就清掉） */
export function takeAiSetupRequest(): boolean {
    const asked = aiSetupAsked;
    aiSetupAsked = false;
    return asked;
}
export function onAiSetupRequest(l: () => void): () => void {
    aiSetupListeners.add(l);
    return () => {
        aiSetupListeners.delete(l);
    };
}

/** 試跳一則（設定裡的按鈕，先看看氣泡長什麼樣子）：勾選中的人最新的那篇；沒有貼文回 false */
export function previewBubble(): boolean {
    const on = snap.view ? new Set(snap.view.people.filter((p) => p.selected).map((p) => p.id)) : null;
    const p = snap.posts.find((x) => !x.gone && (!on || on.has(x.person)));
    if (!p) return false;
    saveBubbles([...currentBubbles().filter((b) => b.key !== p.key), { key: p.key, found: p.found, at: Date.now() }]);
    return true;
}

/** 別的分頁關了氣泡、改了要不要跳：這個分頁跟著變（key＝null 是整個存放區被清掉） */
export function syncPostWatchStorage(key: string | null) {
    if (key === null || key === LS_BUBBLES) emit({ bubbles: lsBubbles() ?? [] });
    if (key === null || key === LS_POPUP) emit({ popup: lsGet(LS_POPUP) !== '0' });
    if (key === null || key === LS_BUBBLE_TTL) emit({ bubbleTtl: lsTtl() });
}

/** 氣泡幾秒後自己消失（0＝不會，要按 X 才關）：不在選單裡的不收 */
export function setBubbleTtl(sec: number) {
    if (!BUBBLE_TTL_CHOICES.includes(sec)) return;
    lsSet(LS_BUBBLE_TTL, String(sec));
    emit({ bubbleTtl: sec });
}

/**
 * 這個氣泡什麼時候該自己消失（毫秒時間）；null＝還不用算（AI 解讀中：等解讀好了，從好的那一刻再算整段時間，
 * 免得解讀還沒出來氣泡就不見了）
 */
function bubbleDue(b: PwBubble, p: PwPost | undefined, ttlMs: number, now: number): number | null {
    const r = p?.ai;
    if (r?.state === 'pending' && now - r.at < AI_STALE_MS) return null;
    const aiAt = r && r.state !== 'pending' ? r.at : 0;
    return Math.max(b.at, aiAt) + ttlMs;
}

/**
 * 設了「幾秒後自己消失」：時間到的氣泡拿掉（跟按 X 一樣，別的分頁也跟著關）。
 * 回下一個要到期的時間（毫秒）；沒設、沒有要到期的回 null。氣泡畫面用它排下一次檢查。
 */
export function expireBubbles(now = Date.now()): number | null {
    const ttlMs = snap.bubbleTtl * 1000;
    if (ttlMs <= 0) return null;
    const byKey = new Map(snap.posts.map((p) => [p.key, p]));
    const had = currentBubbles();
    const keep: PwBubble[] = [];
    let next: number | null = null;
    for (const b of had) {
        const due = bubbleDue(b, byKey.get(b.key), ttlMs, now);
        if (due !== null && due <= now) continue;
        keep.push(b);
        if (due !== null && (next === null || due < next)) next = due;
    }
    if (keep.length !== had.length) saveBubbles(keep);
    return next;
}
const onStorage = (e: StorageEvent) => syncPostWatchStorage(e.key);

/** 右上角要顯示的氣泡：還找得到的同一篇貼文、勾選中的人（取消勾選的先不顯示）；新的在前面 */
export function bubblePosts(s: Pick<PwSnapshot, 'bubbles' | 'posts' | 'view'>): PwPost[] {
    const byKey = new Map(s.posts.map((p) => [p.key, p]));
    const on = s.view ? new Set(s.view.people.filter((p) => p.selected).map((p) => p.id)) : null;
    const out: PwPost[] = [];
    for (const b of s.bubbles) {
        const p = byKey.get(b.key);
        if (p && p.found === b.found && !p.gone && (!on || on.has(p.person))) out.push(p);
    }
    return out.sort((a, b) => b.at - a.at || b.key - a.key);
}

/** 氣泡上的貼文正在 AI 解讀／翻譯（還沒逾時）：拿新貼文改快，好了馬上出現在氣泡裡 */
function bubbleWaiting(): boolean {
    const t = Date.now();
    const busyAi = (r?: PwPostAi) => r?.state === 'pending' && t - r.at < AI_STALE_MS;
    return bubblePosts(snap).some((p) => busyAi(p.ai) || busyAi(p.tr));
}

function announce(posts: PwPost[], alerts: PwAlert[]) {
    // 新貼文：通知中心照記（一次很多篇只記前 3 篇，其餘合成一則）；跳出來的是右上角的氣泡（要按 ✕ 才關）
    const show = posts.slice(0, PW_POLL.POPUP_MAX);
    for (const p of show) logNotice(postNotice(p, nameOf(p.person)));
    if (posts.length > show.length) logNotice({ kind: 'info', title: `名人發文：另外還有 ${posts.length - show.length} 篇新貼文`, body: '打開「名人發文」面板看全部' });
    if (snap.popup && posts.length > 0) {
        // 同一個編號以前記過的（偵測程式資料重來過留下的）換成這一篇
        const keys = new Set(posts.map((p) => p.key));
        const at = Date.now();
        saveBubbles([...currentBubbles().filter((b) => !keys.has(b.key)), ...posts.map((p) => ({ key: p.key, found: p.found, at }))]);
    }
    // 平台讀不到／又讀得到：照舊跳一般的提示（幾秒後自己消失）
    const send = (n: AppNotice) => (snap.popup ? notify(n) : logNotice(n));
    for (const a of alerts.slice(-PW_POLL.POPUP_MAX)) send(alertNotice(a, nameOf(a.person)));
}

function absorbFeed(f: PwFeed) {
    if (f.seq < snap.seq) {
        // 偵測程式那邊的資料重新開始了（存檔被清掉）：整份重拿，通知與已讀的記號跟著退回去
        lsSet(LS_NOTIFIED, String(f.seq));
        lsSet(LS_READ, String(f.seq));
        saveBubbles([]); // 編號重新開始了，舊的氣泡對不上
        emit({ posts: [], alerts: [], seq: 0, readKey: f.seq, unread: 0 });
        again = true;
        return;
    }
    const byKey = new Map(snap.posts.map((p) => [p.key, p]));
    for (const p of f.posts) {
        if (p.gone) byKey.delete(p.key); // 拿掉了（人刪掉、換了帳號）
        else byKey.set(p.key, p);
    }
    const posts = [...byKey.values()].sort((a, b) => b.at - a.at || b.key - a.key).slice(0, PW_POLL.KEEP);
    const alerts = [...snap.alerts, ...f.alerts].slice(-50);
    const top = Math.max(0, ...f.posts.map((p) => p.key), ...f.alerts.map((a) => a.seq));

    let notified = lsNum(LS_NOTIFIED);
    if (notified === null) {
        // 第一次用：以前的貼文不通知
        notified = top;
        lsSet(LS_NOTIFIED, String(top));
    }
    const freshPosts = f.posts.filter((p) => p.key > (notified as number) && !p.initial && !p.gone).sort((a, b) => a.key - b.key);
    const freshAlerts = f.alerts.filter((a) => a.seq > (notified as number));
    if (top > notified) lsSet(LS_NOTIFIED, String(top));
    if (freshPosts.length || freshAlerts.length) announce(freshPosts, freshAlerts);

    // 氣泡那篇已經不在了（人刪掉、換了帳號、太舊被擠掉）就跟著拿掉；
    // 比這個分頁拿到的還新的（別的分頁先拿到、先跳了）留著，等這個分頁拿到
    const had = currentBubbles();
    const keep = had.filter((b) => b.key > f.seq || posts.some((p) => p.key === b.key && p.found === b.found));
    if (keep.length !== had.length) saveBubbles(keep);
    else if (had !== snap.bubbles && JSON.stringify(had) !== JSON.stringify(snap.bubbles)) emit({ bubbles: had });

    let readKey = lsNum(LS_READ);
    if (readKey === null) {
        readKey = top;
        lsSet(LS_READ, String(top));
    }
    emit({ posts, alerts, seq: f.seq, readKey, unread: unreadOf(posts, readKey), fed: true });
}

async function poll() {
    if (busy) {
        again = true;
        return;
    }
    busy = true;
    again = false;
    let noBackend = false;
    try {
        const t = Date.now();
        if (detail > 0 || !snap.view || t - lastViewAt >= PW_POLL.VIEW_MS) {
            const view = await fetchView(fetcher);
            lastViewAt = Date.now();
            emit({ view, status: 'ok', error: '' });
        }
        absorbFeed(await fetchFeed(snap.seq, fetcher));
        if (snap.status !== 'ok') emit({ status: 'ok', error: '' });
    } catch (e) {
        if (e instanceof PwNoBackend) {
            emit({ status: 'nobackend', error: e.message });
            noBackend = true;
        } else {
            // 一時連不上：畫面留著上一次的，只記原因
            emit({ status: snap.view ? 'ok' : 'error', error: e instanceof Error ? e.message : String(e) });
        }
    } finally {
        busy = false;
        // 面板開著、或氣泡上的貼文正在 AI 解讀：5 秒一次；平常 20 秒
        const wait = noBackend ? PW_POLL.NOBACKEND_MS : detail > 0 || bubbleWaiting() ? PW_POLL.DETAIL_MS : PW_POLL.FEED_MS;
        schedule(again ? 0 : wait);
    }
}

export function subscribePostWatch(l: () => void) {
    listeners.add(l);
    if (listeners.size === 1) {
        schedule(0);
        if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
    }
    return () => {
        listeners.delete(l);
        if (listeners.size > 0) return;
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
    };
}

export const getPostWatch = () => snap;

/** 面板開著：輪詢改快、馬上拿一次；回傳關掉時呼叫的函式 */
export function watchDetail(): () => void {
    detail += 1;
    schedule(0);
    return () => {
        detail = Math.max(0, detail - 1);
    };
}

/** 面板看過了：未讀歸零 */
export function markPostsRead() {
    const top = snap.posts.reduce((m, p) => Math.max(m, p.key), snap.readKey);
    if (top === snap.readKey && snap.unread === 0) return;
    lsSet(LS_READ, String(top));
    emit({ readKey: top, unread: unreadOf(snap.posts, top) });
}

export function setPopup(on: boolean) {
    lsSet(LS_POPUP, on ? '1' : '0');
    emit({ popup: on });
}

async function act<T>(run: () => Promise<T>, after: (r: T) => PwView | null): Promise<string> {
    try {
        const r = await run();
        const view = after(r);
        if (view) emit({ view, status: 'ok', error: '' });
        schedule(1500);
        return '';
    } catch (e) {
        if (e instanceof PwNoBackend) emit({ status: 'nobackend', error: e.message });
        return e instanceof Error ? e.message : String(e);
    }
}

/** 勾選哪些人（回傳錯誤訊息，成功是空字串） */
export const selectPeople = (ids: string[]) => act(() => postSelect(ids, fetcher), (v) => v);
export const setWatchPaused = (paused: boolean) => act(() => postPaused(paused, fetcher), (v) => v);
export async function checkNow(person = ''): Promise<string> {
    let msg = '';
    const err = await act(
        () => postCheck(person, fetcher),
        (r) => {
            if (r.msg) msg = r.msg;
            else if (r.queued === 0 && r.skipped > 0) msg = '剛剛看過了，一分鐘後再試';
            return r.view;
        },
    );
    return err || msg;
}

/** 新增或修改自己追蹤的人：成功時畫面換成新的名單；失敗時回傳逐格的錯誤 */
export async function savePerson(input: PwPersonInput): Promise<PwSaveResult> {
    try {
        const r = await postPerson(input, fetcher);
        if (r.view) emit({ view: r.view, status: 'ok', error: '' });
        if (r.ok) schedule(1500);
        return r;
    } catch (e) {
        if (e instanceof PwNoBackend) emit({ status: 'nobackend', error: e.message });
        const m = e instanceof Error ? e.message : String(e);
        return { ok: false, error: m === 'not found' ? OLD_BACKEND_MSG : m };
    }
}

/** 改偵測間隔（回傳錯誤訊息，成功是空字串）；舊版偵測程式（偵測程式還沒重開）回「要重開」 */
export async function setWatchInterval(value: PwIntervalValue): Promise<string> {
    try {
        const v = await postInterval(value, fetcher);
        emit({ view: v, status: 'ok', error: '' });
        schedule(1500);
        return v.interval ? '' : OLD_BACKEND_INTERVAL_MSG;
    } catch (e) {
        if (e instanceof PwNoBackend) emit({ status: 'nobackend', error: e.message });
        const m = e instanceof Error ? e.message : String(e);
        return m === '設定格式不對' ? OLD_BACKEND_INTERVAL_MSG : m;
    }
}

/** 畫面上的 AI 設定換成新的（名單其他部分不動） */
function emitAi(ai: PwAiView | undefined) {
    if (ai && snap.view) emit({ view: { ...snap.view, ai } });
}

const notFoundMsg = (e: unknown, old: string) => {
    if (e instanceof PwNoBackend) emit({ status: 'nobackend', error: e.message });
    const m = e instanceof Error ? e.message : String(e);
    return m === 'not found' ? old : m;
};

/** 存 AI 解讀的設定：成功時畫面換成新的設定；失敗時回傳逐格的錯誤 */
export async function saveAiSettings(input: PwAiInput): Promise<PwAiSaveResult> {
    try {
        const r = await postAiSettings(input, fetcher);
        emitAi(r.ai);
        return r;
    } catch (e) {
        return { ok: false, error: notFoundMsg(e, OLD_BACKEND_AI_MSG) };
    }
}

/** 讀這家 AI 可以用的模型（順便確認金鑰）；沒貼新的金鑰時用存著的 */
export async function listAiModels(input: Partial<PwAiInput>): Promise<{ ok: boolean; models?: string[]; error?: string }> {
    try {
        return await postAiModels(input, fetcher);
    } catch (e) {
        return { ok: false, error: notFoundMsg(e, OLD_BACKEND_AI_MSG) };
    }
}

/** 解讀一篇（回傳錯誤訊息，成功是空字串）；結果掛在貼文上，下一次拿新貼文時拿到 */
export async function explainPost(key: number): Promise<string> {
    try {
        const r = await postAiExplain(key, fetcher);
        if (r.ok) schedule(800); // 馬上拿一次：卡片換成「解讀中」
        return r.ok ? '' : r.error || '沒有送出';
    } catch (e) {
        return notFoundMsg(e, OLD_BACKEND_AI_MSG);
    }
}

/** 翻譯一篇外文貼文（回傳錯誤訊息，成功是空字串）；結果掛在貼文的 tr 上，下一次拿新貼文時拿到 */
export async function translatePost(key: number): Promise<string> {
    try {
        const r = await postAiTranslate(key, fetcher);
        if (r.ok) schedule(800); // 馬上拿一次：卡片換成「翻譯中」
        return r.ok ? '' : r.error || '沒有送出';
    } catch (e) {
        return notFoundMsg(e, OLD_BACKEND_TR_MSG);
    }
}

/** 刪掉存著的 AI 金鑰（回傳錯誤訊息，成功是空字串） */
export async function deleteAiKey(): Promise<string> {
    try {
        const r = await postAiDeleteKey(fetcher);
        emitAi(r.ai);
        return r.ok ? '' : '刪不掉';
    } catch (e) {
        return notFoundMsg(e, OLD_BACKEND_AI_MSG);
    }
}

/** 刪掉自己新增的人（回傳錯誤訊息，成功是空字串） */
export async function deletePerson(id: string): Promise<string> {
    try {
        const r = await postDeletePerson(id, fetcher);
        if (r.view) emit({ view: r.view, status: 'ok', error: '' });
        schedule(500); // 馬上拿一次：他的貼文從畫面上移掉
        return r.ok ? '' : r.error || '刪不掉';
    } catch (e) {
        if (e instanceof PwNoBackend) emit({ status: 'nobackend', error: e.message });
        const m = e instanceof Error ? e.message : String(e);
        return m === 'not found' ? OLD_BACKEND_MSG : m;
    }
}

/** 內建的人還原成內建的設定（回傳錯誤訊息，成功是空字串） */
export async function resetPerson(id: string): Promise<string> {
    try {
        const r = await postResetPerson(id, fetcher);
        if (r.view) emit({ view: r.view, status: 'ok', error: '' });
        schedule(500); // 馬上拿一次：拿掉的平台的貼文從畫面上移掉
        return r.ok ? '' : r.error || '還原不了';
    } catch (e) {
        if (e instanceof PwNoBackend) emit({ status: 'nobackend', error: e.message });
        const m = e instanceof Error ? e.message : String(e);
        return m === 'not found' ? OLD_BACKEND_MSG : m;
    }
}

/** 測試用：換掉網路、清空狀態 */
export function __resetPostWatch(f?: typeof fetch) {
    if (timer) clearTimeout(timer);
    timer = null;
    busy = false;
    again = false;
    detail = 0;
    lastViewAt = 0;
    listeners.clear();
    fetcher = f ?? ((input, init) => fetch(input, init));
    snap = { ...INITIAL, popup: lsGet(LS_POPUP) !== '0', bubbles: lsBubbles() ?? [], bubbleTtl: lsTtl() };
}

/** 這個瀏覽器用過名人發文了嗎（拿到過一次新貼文清單）：官方頂欄看這個決定要不要掛標籤與氣泡 */
export const postWatchUsed = () => lsGet(LS_NOTIFIED) !== null;
