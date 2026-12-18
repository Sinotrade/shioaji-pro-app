// contrib/post-watch/watcher.mjs — 名人發文偵測：排程、判斷新貼文、跨平台同一則、存檔、圖片轉送（有測試）
//
// 偵測在偵測程式裡跑（網頁不能跨網域讀社群網站）：勾選的人 × 各平台照排程讀公開頁（contrib/post-watch/sites.mjs），
// 新貼文放進列表，網頁定時來拿（feed）。只轉原文與連結，不做任何解讀。
//
// 名單：內建的（contrib/post-watch/people.mjs）＋使用者自己新增的（存在存檔的 custom，代號 u- 開頭，可以改、可以刪）。
// 內建的也可以改名字、備註、加減平台（存在存檔的 edits，按「還原」回到內建的設定），但不能刪。
//
// 什麼算新貼文：
// - 照貼文編號認，不照時間認；讀到的全部記成「看過」（每個來源留最近 400 個編號）。
// - 剛勾選一個人（或新加一個平台、換了帳號）的第一次讀取：全部記成看過，24 小時內的最多 10 篇放進列表、標成「勾選前的」，不通知。
// - 之後：沒看過的才算新的；超過 24 小時的、一次超過 6 篇的部分只記成看過（重開機補讀時不洗版）。
// - 網頁上分「今日最新」（今天偵測到的新貼文）跟「過去 24 小時」（勾選前的、昨天的）；超過 24 小時的不列。
// - 同一個人同一段文字發在好幾個平台只算一則（只比文字、不比時間相近：同一時間在不同平台各寫各的是不同貼文），
//   後到的併進先到的那篇，記成「也發在」。沒有文字的不比，照樣列出。不同人的貼文不併。
//
// 讀取節奏（intervalMs；用戶在面板「偵測間隔」選，存在存檔的 interval）：
// - 「自動」（預設）：平日 08:30～13:50 每 10 分、01:00～07:00 每 30 分、其他每 15 分（台北時間）；
//   或固定每 5／10／15／30／60 分。IG、X 不管選什麼至少 20 分；每次再晚 2～40 秒。
// - 同一個 IP 一小時讀同一個平台的次數有上限：Threads 每個勾選的來源至少分到 1 分、臉書與 IG、X 3 分
//   （勾 20 個人：Threads 每人至少 20 分一次，臉書、IG、X 60 分），勾的人多時自動拉長，畫面寫實際大約幾分。
// - 改了設定馬上重排：沒在讀、沒在退避的來源，下次＝上次讀的時間＋新間隔（不早於現在、錯開幾秒）。
// - 同一個平台一次只讀一個帳號，兩個請求之間至少隔 15～25 秒。
// - 讀不到：那個來源先停 15 分、每多失敗一次加倍、最多 6 小時；被要求登入或 429 時整個平台一起停（同一個 IP）。
// - 整個平台被擋過就自動放慢：每一段被擋的第一次，那個平台每個來源分到的時間加倍（最多 4 倍）；
//   一整天沒再被擋，下一次讀到時減半一次。放慢程度與被擋那一段的退避都存檔，重開不會忘、不會一開就又去讀。
// - 連續第 3 次讀不到記一則提醒（之後每 12 次再一則），恢復時再一則。
// - 手動「立即檢查」不管間隔，但同一個來源一分鐘內不重讀，平台被擋時照樣等。

import { PLATFORM_ORDER, PLATFORMS, QUOTED_TAG, SHARED_TAG, SiteError, okAccount, okXAccount, parseSourceInput, readSource, sameSource } from './sites.mjs';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const RULES = {
    POSTS_KEEP: 300,
    SEEN_KEEP: 400,
    ALERTS_KEEP: 60,
    FEED_LIMIT: 150,
    TEXT_MAX: 4000,
    NEW_MAX_AGE_MS: DAY,
    NEW_MAX_PER_READ: 6,
    FIRST_MAX_AGE_MS: DAY,
    FIRST_PER_SOURCE: 10,
    CUSTOM_MAX: 20,
    NAME_MAX: 20,
    INTRO_MAX: 40,
    BACKOFF_BASE_MS: 15 * MIN,
    BACKOFF_MAX_MS: 6 * HOUR,
    MANUAL_GAP_MS: MIN,
    SITE_GAP_MS: 15 * SEC,
    SITE_GAP_JITTER_MS: 10 * SEC,
    FAIL_ALERT_AT: 3,
    FAIL_REPEAT: 12,
    FB_DEEP_EVERY_MS: 2 * HOUR,
    TICK_MS: 5 * SEC,
    START_DELAY_MS: 8 * SEC,
    JITTER_MIN_MS: 2 * SEC,
    JITTER_MAX_MS: 40 * SEC,
    // 不管選什麼，這幾個平台至少隔這麼久（IG 最容易要求登入；X 對沒登入的讀取限制多、沒有長期實測）
    MIN_GAP_MS: { ig: 20 * MIN, x: 20 * MIN },
    // 用戶可以選的偵測間隔（分鐘）；'auto'＝下面的時段表。最短 5 分（實測過最密的是 10 分、一個人），最長 60 分（再長漏貼文）
    INTERVAL_CHOICES: [5, 10, 15, 30, 60],
    // 同一個 IP 一小時讀同一個平台的次數上限：每個勾選的來源至少分到這麼久（Threads 一小時最多 60 次、臉書與 IG、X 20 次）。
    // 臉書：沒登入一小時讀 40 次左右，一個晚上就被要求登入，所以跟 IG 一樣 3 分
    SHARE_MS: { fb: 3 * MIN, threads: MIN, ig: 3 * MIN, x: 3 * MIN },
    // 整個平台被擋過（要求登入、429）：每個來源分到的時間加倍幾次為止（2＝最多 4 倍）、多久沒再被擋減半一次
    SLOW_MAX_LEVEL: 2,
    SLOW_DECAY_MS: DAY,
};

export const AUTO_TEXT = '平日盤中每 10 分鐘、凌晨 1～7 點每 30 分鐘、其他時間每 15 分鐘';

/** 偵測間隔的設定值認不認得：'auto' 或 INTERVAL_CHOICES 裡的分鐘數 */
export const okInterval = (v) => v === 'auto' || RULES.INTERVAL_CHOICES.includes(v);

/** 「自動」的時段表（台北時間，沒有夏令時間） */
export function autoIntervalMs(t) {
    const d = new Date(t + 8 * HOUR);
    const wd = d.getUTCDay();
    const hm = d.getUTCHours() * 60 + d.getUTCMinutes();
    if (hm >= 60 && hm < 7 * 60) return 30 * MIN;
    if (wd >= 1 && wd <= 5 && hm >= 8 * 60 + 30 && hm < 13 * 60 + 50) return 10 * MIN;
    return 15 * MIN;
}

/**
 * 每個來源多久讀一次：setting＝用戶選的（'auto' 或分鐘數；不認得的當 'auto'），load＝這個平台勾了幾個來源，
 * slow＝這個平台被擋過、放慢了幾級（每級加倍，最多 SLOW_MAX_LEVEL 級）。
 * 取「選的間隔」「IG、X 至少 20 分」「這個平台每個來源分到的時間 × 來源數 × 放慢的倍數」三個裡最長的。
 */
export function intervalMs(platform, t, setting = 'auto', load = 1, slow = 0) {
    const base = okInterval(setting) && setting !== 'auto' ? setting * MIN : autoIntervalMs(t);
    const floor = RULES.MIN_GAP_MS[platform] ?? 0;
    const level = Math.min(RULES.SLOW_MAX_LEVEL, Math.max(0, Math.trunc(Number(slow)) || 0));
    const share = (RULES.SHARE_MS[platform] ?? MIN) * Math.max(1, load) * 2 ** level;
    return Math.max(base, floor, share);
}

// ── 同一則貼文發在不同平台 ───────────────────────────────────────────────────
const SHORT_LEN = 6; // 文字很短（「我錯了」這種）：一小時內才算同一則
const SHORT_WINDOW_MS = HOUR;
const WINDOW_MS = 12 * HOUR;
const NEAR_MIN_LEN = 12; // 至少這麼長，才比「幾乎一樣」（被截短、接著寫、改了幾個字）
const NEAR_SCORE = 0.9;
const TAG_CUT = new RegExp(`\\n?(?:${SHARED_TAG}|${QUOTED_TAG})`);

/** 比對用的文字：只留本人寫的部分，拿掉網址、空白、標點、表情符號，英文轉小寫；整篇只有符號時退一步用去掉空白的原字 */
export function textKey(text) {
    let t = String(text || '');
    const cut = t.search(TAG_CUT);
    if (cut >= 0) t = t.slice(0, cut);
    t = t.normalize('NFKC').toLowerCase().replace(/https?:\/\/\S+/g, '');
    const kept = t.replace(/[^\p{L}\p{N}]+/gu, '');
    return kept || t.replace(/\s+/g, '');
}

function bigrams(s) {
    const chars = Array.from(s);
    const out = new Map();
    for (let i = 0; i + 1 < chars.length; i += 1) {
        const g = chars[i] + chars[i + 1];
        out.set(g, (out.get(g) ?? 0) + 1);
    }
    return out;
}

/** 兩段文字有多像（0～1）：相鄰兩個字的組合重疊多少 */
export function similarity(a, b) {
    const x = bigrams(a);
    const y = bigrams(b);
    let total = 0;
    let both = 0;
    for (const n of x.values()) total += n;
    for (const [g, n] of y) {
        total += n;
        both += Math.min(n, x.get(g) ?? 0);
    }
    return total === 0 ? 0 : (2 * both) / total;
}

export function sameText(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    const short = a.length <= b.length ? a : b;
    const long = a.length <= b.length ? b : a;
    if (Array.from(short).length < NEAR_MIN_LEN) return false;
    if (long.startsWith(short)) return true;
    if (short.length / long.length < 0.8) return false;
    return similarity(a, b) >= NEAR_SCORE;
}

/** 是不是「同一則貼文發在不同平台」（呼叫端只拿同一個人的貼文來比） */
export function isSamePost(a, b) {
    if (a.platform === b.platform) return false;
    const ka = textKey(a.text);
    const kb = textKey(b.text);
    if (!sameText(ka, kb)) return false;
    const gap = Math.abs(a.at - b.at);
    if (!Number.isFinite(gap)) return false;
    const short = Math.min(Array.from(ka).length, Array.from(kb).length) < SHORT_LEN;
    return gap <= (short ? SHORT_WINDOW_MS : WINDOW_MS);
}

// ── 名單與存檔的格式檢查 ─────────────────────────────────────────────────────

export function okPerson(p) {
    if (!p || typeof p.id !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(p.id) || typeof p.name !== 'string' || !p.name.trim()) return false;
    if (!Array.isArray(p.sources) || p.sources.length === 0) return false;
    return p.sources.every((s) => {
        if (!s || !PLATFORMS[s.platform]) return false;
        if (s.platform === 'fb') {
            try {
                const u = new URL(s.url);
                return u.protocol === 'https:' && PLATFORMS.fb.host.test(u.hostname);
            } catch {
                return false;
            }
        }
        return s.platform === 'x' ? okXAccount(s.account) : okAccount(s.account);
    });
}

function okPost(p) {
    return (
        p && Number.isInteger(p.key) && p.key > 0 && Number.isInteger(p.rev) && typeof p.person === 'string' && !!PLATFORMS[p.platform] &&
        typeof p.id === 'string' && typeof p.text === 'string' && Number.isFinite(p.at) && Array.isArray(p.images) && Array.isArray(p.also)
    );
}

function okAlert(a) {
    return a && Number.isInteger(a.seq) && (a.kind === 'down' || a.kind === 'up') && typeof a.person === 'string' && !!PLATFORMS[a.platform];
}

// ── 偵測本體 ───────────────────────────────────────────────────────────────

/**
 * opt：file（存檔位置）、people（名單）、readFileJson／writeFileJson（偵測程式給的）、log；
 *      測試用：fetchImpl、now、random、sleep、timers
 */
export function createWatcher(opt) {
    const {
        file,
        people,
        readFileJson,
        writeFileJson,
        log = () => {},
        fetchImpl = fetch,
        now = Date.now,
        random = Math.random,
        sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
        timers = { setInterval, clearInterval, setTimeout, clearTimeout },
        // 有新貼文（不是勾選前的）時叫一次：AI 自動解讀用（contrib/post-watch/ai.mjs）
        onNewPosts = () => {},
    } = opt;
    // 內建的名單（u- 開頭的代號留給使用者自己新增的）
    const builtin = new Map();
    for (const p of people) {
        if (okPerson(p) && !p.id.startsWith('u-') && !builtin.has(p.id)) builtin.set(p.id, p);
        else log(`名人發文偵測：名單裡的「${p?.name ?? p?.id ?? '?'}」格式不對，略過`);
    }
    let st = load();
    const runs = new Map();
    const sites = new Map();
    const inflight = new Set();
    let ticker = null;
    let saveTimer = null;
    let started = false;

    // 內建的人也可以改（名字、備註、平台）：改過的存在 st.edits[代號]，讀的時候蓋在內建的上面；按「還原」就拿掉
    const withEdit = (p) => {
        const e = st.edits[p.id];
        return e ? { ...p, name: e.name, intro: e.intro, sources: e.sources } : p;
    };
    const personById = (id) => (builtin.has(id) ? withEdit(builtin.get(id)) : (st.custom.find((p) => p.id === id) ?? null));
    const allPeople = () => [...[...builtin.values()].map(withEdit), ...st.custom];
    const isCustom = (id) => st.custom.some((p) => p.id === id);

    /** 存檔裡使用者自己新增的人：格式不對的、代號重複的不收；同一個平台只留第一個 */
    function loadCustom(list) {
        const out = [];
        if (!Array.isArray(list)) return out;
        for (const p of list) {
            if (!okPerson(p) || !p.id.startsWith('u-') || out.some((x) => x.id === p.id)) continue;
            const sources = [];
            for (const s of p.sources) {
                if (sources.some((x) => x.platform === s.platform)) continue;
                sources.push(s.platform === 'fb' ? { platform: 'fb', url: s.url } : { platform: s.platform, account: s.account });
            }
            out.push({
                id: p.id,
                name: String(p.name).trim().slice(0, 2 * RULES.NAME_MAX),
                intro: typeof p.intro === 'string' ? p.intro.slice(0, 2 * RULES.INTRO_MAX) : '',
                sources,
                added: Number(p.added) || 0,
            });
        }
        return out;
    }

    /** 存檔裡改過的內建的人：只收內建名單裡有的代號、格式對的；同一個平台只留第一個 */
    function loadEdits(raw) {
        const out = {};
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
        for (const [id, e] of Object.entries(raw)) {
            if (!builtin.has(id) || !e || typeof e !== 'object' || !okPerson({ id, name: e.name, sources: e.sources })) continue;
            const sources = [];
            for (const s of e.sources) {
                if (sources.some((x) => x.platform === s.platform)) continue;
                sources.push(s.platform === 'fb' ? { platform: 'fb', url: s.url } : { platform: s.platform, account: s.account });
            }
            out[id] = {
                name: String(e.name).trim().slice(0, 2 * RULES.NAME_MAX),
                intro: typeof e.intro === 'string' ? e.intro.slice(0, 2 * RULES.INTRO_MAX) : '',
                sources,
            };
        }
        return out;
    }

    function load() {
        const d = readFileJson(file) || {};
        const custom = loadCustom(d.custom);
        const known = (id) => typeof id === 'string' && (builtin.has(id) || custom.some((x) => x.id === id));
        const posts = Array.isArray(d.posts) ? d.posts.filter(okPost).slice(-RULES.POSTS_KEEP) : [];
        // AI 解讀（ai）、AI 翻譯（tr）：上次關掉時還在處理的（或格式不對的）拿掉，可以再按一次
        for (const p of posts) {
            for (const f of ['ai', 'tr']) if (p[f] && (typeof p[f] !== 'object' || p[f].state === 'pending')) delete p[f];
        }
        const alerts = Array.isArray(d.alerts) ? d.alerts.filter(okAlert).slice(-RULES.ALERTS_KEEP) : [];
        const seen = {};
        if (d.seen && typeof d.seen === 'object') {
            for (const [k, v] of Object.entries(d.seen)) if (Array.isArray(v)) seen[k] = v.filter((x) => typeof x === 'string').slice(0, RULES.SEEN_KEEP);
        }
        const deepAt = {};
        if (d.deepAt && typeof d.deepAt === 'object') for (const [k, v] of Object.entries(d.deepAt)) if (Number.isFinite(v)) deepAt[k] = v;
        // 平台被擋過的放慢程度（level 1～SLOW_MAX_LEVEL；at＝最後一次被擋或減半的時間）、被擋那一段的退避：重開還在
        const slow = {};
        const cool = {};
        for (const pf of PLATFORM_ORDER) {
            const sv = d.slow && typeof d.slow === 'object' ? d.slow[pf] : null;
            const level = Math.trunc(Number(sv?.level));
            if (level >= 1 && level <= RULES.SLOW_MAX_LEVEL && Number.isFinite(sv?.at)) slow[pf] = { level, at: sv.at };
            const cv = d.cool && typeof d.cool === 'object' ? d.cool[pf] : null;
            const fails = Math.trunc(Number(cv?.fails));
            if (fails >= 1 && Number.isFinite(cv?.until)) cool[pf] = { until: cv.until, fails: Math.min(fails, 60), reason: typeof cv.reason === 'string' ? cv.reason.slice(0, 300) : '' };
        }
        const seq =Math.max(Number(d.seq) || 0, 0, ...posts.map((p) => p.rev), ...alerts.map((a) => a.seq));
        return {
            v: 1,
            selected: Array.isArray(d.selected) ? [...new Set(d.selected.filter(known))] : [],
            paused: d.paused === true,
            // 偵測間隔：舊的存檔沒有、或不認得的值，一律當「自動」
            interval: okInterval(d.interval) ? d.interval : 'auto',
            seq,
            posts,
            alerts,
            seen,
            deepAt,
            slow,
            cool,
            // 下一次讀到時當成「第一次讀」（剛勾選的人）：存起來，偵測程式在讀到之前重開也照樣
            fresh: Array.isArray(d.fresh) ? d.fresh.filter((k) => typeof k === 'string') : [],
            custom,
            edits: loadEdits(d.edits),
        };
    }

    function saveNow() {
        if (saveTimer) {
            timers.clearTimeout(saveTimer);
            saveTimer = null;
        }
        try {
            writeFileJson(file, st);
        } catch (e) {
            log(`名人發文偵測：存檔失敗（${e?.code || e?.message || e}）`);
        }
    }

    function scheduleSave() {
        if (!saveTimer) saveTimer = timers.setTimeout(saveNow, SEC);
    }

    /** AI 的結果（解讀 ai、翻譯 tr）掛在貼文上；v＝null 拿掉。改版號，網頁下一次拿新貼文時就會拿到 */
    function setPostField(key, field, v) {
        const p = st.posts.find((x) => x.key === key && !x.gone);
        if (!p) return false;
        if (v) p[field] = v;
        else delete p[field];
        p.rev = ++st.seq;
        scheduleSave();
        return true;
    }

    const jitter = () => RULES.JITTER_MIN_MS + Math.floor(random() * (RULES.JITTER_MAX_MS - RULES.JITTER_MIN_MS));

    function runOf(key) {
        let r = runs.get(key);
        if (!r) {
            r = { fails: 0, lastTry: 0, lastOk: 0, nextAt: 0, error: '', kind: '', alerted: false, reading: false };
            runs.set(key, r);
        }
        return r;
    }

    function siteOf(platform) {
        let s = sites.get(platform);
        if (!s) {
            // 重開前還在被擋：照存檔接著等（不會一開就又去讀）
            const c = st.cool[platform];
            s = { busy: false, lastReq: 0, gap: 0, coolUntil: c?.until || 0, coolFails: c?.fails || 0, coolReason: c?.reason || '' };
            sites.set(platform, s);
        }
        return s;
    }

    const sourcesOf = (person) => person.sources.map((src) => ({ key: `${person.id}/${src.platform}`, person, platform: src.platform, src }));
    const selectedSources = () =>
        st.selected.flatMap((id) => {
            const p = personById(id);
            return p ? sourcesOf(p) : [];
        });
    /** 讀的時候這個人被刪掉、或那個平台換了帳號：讀到的不算 */
    const stillCurrent = (s) => !!personById(s.person.id)?.sources.some((x) => sameSource(x, s.src));
    /** 這個平台勾了幾個來源（同一個 IP 一小時讀幾次照這個分攤） */
    const loadOf = (platform) => selectedSources().filter((s) => s.platform === platform).length;
    /** 這個平台被擋過、放慢了幾級（0＝沒有） */
    const slowOf = (platform) => st.slow[platform]?.level || 0;
    /** 照現在的設定、時段、勾的人數、被擋過的放慢，這個平台每個來源多久讀一次 */
    const paceMs = (platform, t) => intervalMs(platform, t, st.interval, loadOf(platform), slowOf(platform));

    /** 下一次讀到時當成「剛勾選」：勾選前的不通知；一兩秒後讀第一次 */
    function startFresh(key, t, i) {
        const r = runOf(key);
        Object.assign(r, { fails: 0, error: '', kind: '', alerted: false });
        if (!r.reading) r.nextAt = t + SEC + i * 1500 + Math.floor(random() * 2 * SEC);
        if (!st.fresh.includes(key)) st.fresh.push(key);
    }

    /** 一個來源不要了（人刪掉、平台拿掉或換帳號）：看過的編號、讀取狀態都清掉 */
    function forgetSource(key) {
        delete st.seen[key];
        delete st.deepAt[key];
        runs.delete(key);
        st.fresh = st.fresh.filter((k) => k !== key);
    }

    /** 從列表拿掉：留一個空殼、rev 變大，網頁下次拿到就會從畫面上移掉 */
    function markGone(p) {
        Object.assign(p, { gone: true, id: '', url: '', text: '', images: [], cover: '', video: false, also: [], rev: ++st.seq });
    }

    /** 一個人的某個平台拿掉：只發在那裡的貼文拿掉；併在一起的，換下一個平台當主要的 */
    function dropPlatformPosts(personId, platform) {
        for (const p of st.posts) {
            if (p.gone || p.person !== personId) continue;
            if (p.platform === platform) {
                if (p.also.length === 0) {
                    markGone(p);
                    continue;
                }
                const [next, ...rest] = p.also;
                Object.assign(p, { platform: next.platform, url: next.url, id: next.id, also: rest, rev: ++st.seq });
            } else if (p.also.some((a) => a.platform === platform)) {
                p.also = p.also.filter((a) => a.platform !== platform);
                p.rev = ++st.seq;
            }
        }
    }

    function newId(t) {
        for (let n = 0; ; n += 1) {
            const id = `u-${t.toString(36)}${Math.floor(random() * 36 ** 3).toString(36)}${n > 0 ? n.toString(36) : ''}`;
            if (!personById(id)) return id;
        }
    }

    const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

    function pushAlert(a, t) {
        st.alerts.push({ seq: ++st.seq, at: t, ...a });
        if (st.alerts.length > RULES.ALERTS_KEEP) st.alerts.splice(0, st.alerts.length - RULES.ALERTS_KEEP);
    }

    function findTwin(personId, p) {
        for (let i = st.posts.length - 1; i >= 0; i -= 1) {
            const x = st.posts[i];
            if (x.gone || x.person !== personId || x.platform === p.platform || x.also.some((a) => a.platform === p.platform)) continue;
            if (isSamePost(x, p)) return x;
        }
        return null;
    }

    function addPost(person, p, initial, t) {
        if (st.posts.some((x) => !x.gone && (x.id === p.id || x.also.some((a) => a.id === p.id)))) return null;
        const twin = findTwin(person.id, p);
        if (twin) {
            const rank = (pf) => PLATFORM_ORDER.indexOf(pf);
            if (rank(p.platform) < rank(twin.platform)) {
                // 各平台分開讀、誰先讀到不一定：排前面的平台（臉書 → Threads → IG）換成主要那一篇，原本的記成「也發在」
                twin.also.push({ platform: twin.platform, url: twin.url, id: twin.id });
                const images = p.images.length > 0 ? p.images.slice(0, 4) : twin.images;
                Object.assign(twin, { platform: p.platform, url: p.url, id: p.id, text: String(p.text || '').slice(0, RULES.TEXT_MAX), at: p.at, images, video: !!p.video, cover: p.cover || twin.cover });
            } else {
                twin.also.push({ platform: p.platform, url: p.url, id: p.id });
                if (twin.images.length === 0 && p.images.length > 0) twin.images = p.images.slice(0, 4);
                if (!twin.cover && p.cover) twin.cover = p.cover;
            }
            twin.also.sort((a, b) => rank(a.platform) - rank(b.platform));
            twin.rev = ++st.seq;
            return null;
        }
        const key = ++st.seq;
        const post = {
            key,
            rev: key,
            person: person.id,
            platform: p.platform,
            id: p.id,
            url: p.url,
            text: String(p.text || '').slice(0, RULES.TEXT_MAX),
            at: p.at,
            images: (p.images || []).slice(0, 4),
            video: !!p.video,
            cover: p.cover || '',
            also: [],
            found: t,
            initial: !!initial,
        };
        st.posts.push(post);
        if (st.posts.length > RULES.POSTS_KEEP) st.posts.splice(0, st.posts.length - RULES.POSTS_KEEP);
        return post;
    }

    /** 這次讀到的貼文（從新到舊）：記成看過、挑出要列出來的 */
    function absorb(s, posts, t) {
        const before = st.seen[s.key];
        const first = !Array.isArray(before) || st.fresh.includes(s.key);
        const seen = new Set(before || []);
        const unseen = posts.filter((p) => !seen.has(p.id));
        st.seen[s.key] = [...unseen.map((p) => p.id), ...(before || [])].slice(0, RULES.SEEN_KEEP);
        st.fresh = st.fresh.filter((k) => k !== s.key);
        const pick = first
            ? unseen.filter((p) => t - p.at <= RULES.FIRST_MAX_AGE_MS).slice(0, RULES.FIRST_PER_SOURCE)
            : unseen.filter((p) => t - p.at <= RULES.NEW_MAX_AGE_MS).slice(0, RULES.NEW_MAX_PER_READ);
        // 舊的先加：列表的順序照發文先後
        const added = [];
        for (const p of [...pick].reverse()) {
            const post = addPost(s.person, p, first, t);
            if (post) added.push(post);
        }
        return added;
    }

    /** 整個平台被擋：這一段被擋的第一次（raise）放慢一級；還在擋的話只把計時從現在重算（一整天沒再被擋才減半） */
    function slowDown(platform, t, raise) {
        const cur = slowOf(platform);
        const level = raise ? Math.min(RULES.SLOW_MAX_LEVEL, cur + 1) : cur;
        if (level === 0) return;
        st.slow[platform] = { level, at: t };
        if (level > cur) {
            const each = ((RULES.SHARE_MS[platform] ?? MIN) * 2 ** level) / MIN;
            log(`名人發文偵測：${PLATFORMS[platform].label} 被擋，之後自動放慢（每個追蹤的來源至少分到 ${each} 分鐘）`);
        }
    }

    function succeed(s, t) {
        const r = runOf(s.key);
        const wasAlerted = r.alerted;
        // 被擋過：一整天沒再被擋，放慢減半一次（先算，這次排下一次就照新的）
        const sl = st.slow[s.platform];
        if (sl && t - sl.at >= RULES.SLOW_DECAY_MS) {
            if (sl.level <= 1) delete st.slow[s.platform];
            else st.slow[s.platform] = { level: sl.level - 1, at: t };
            log(`名人發文偵測：${PLATFORMS[s.platform].label} 一整天沒被擋，讀取的放慢${sl.level <= 1 ? '取消' : '減半'}`);
        }
        Object.assign(r, { fails: 0, error: '', kind: '', lastOk: t, alerted: false, nextAt: t + paceMs(s.platform, t) + jitter() });
        const pf = siteOf(s.platform);
        pf.coolFails = 0;
        pf.coolReason = '';
        delete st.cool[s.platform];
        if (wasAlerted) {
            pushAlert({ kind: 'up', person: s.person.id, platform: s.platform, text: `${PLATFORMS[s.platform].label} 又讀得到了` }, t);
            log(`名人發文偵測：${s.person.name} 的 ${PLATFORMS[s.platform].label} 又讀得到了`);
        }
    }

    function failed(s, e, t) {
        const r = runOf(s.key);
        const kind = e instanceof SiteError ? e.kind : 'net';
        const msg = String(e?.message || e).slice(0, 300);
        r.fails += 1;
        r.error = msg;
        r.kind = kind;
        const wait = Math.min(RULES.BACKOFF_MAX_MS, RULES.BACKOFF_BASE_MS * 2 ** (r.fails - 1));
        // 退避不會因為設定得比較密而縮短
        r.nextAt = t + Math.max(wait, paceMs(s.platform, t)) + jitter();
        if (kind === 'login' || kind === 'rate') {
            // 同一個 IP：一個帳號被擋，同平台的其他帳號一起停
            const pf = siteOf(s.platform);
            slowDown(s.platform, t, pf.coolFails === 0);
            pf.coolFails += 1;
            pf.coolUntil = Math.max(pf.coolUntil, t + Math.min(RULES.BACKOFF_MAX_MS, RULES.BACKOFF_BASE_MS * 2 ** (pf.coolFails - 1)));
            pf.coolReason = msg;
            st.cool[s.platform] = { until: pf.coolUntil, fails: pf.coolFails, reason: msg };
        }
        if (r.fails === 1) log(`名人發文偵測：${s.person.name} 的 ${PLATFORMS[s.platform].label} 讀不到：${msg}`);
        const alert = r.fails === RULES.FAIL_ALERT_AT || (r.fails > RULES.FAIL_ALERT_AT && (r.fails - RULES.FAIL_ALERT_AT) % RULES.FAIL_REPEAT === 0);
        if (alert) {
            r.alerted = true;
            pushAlert({ kind: 'down', person: s.person.id, platform: s.platform, text: msg, fails: r.fails }, t);
        }
    }

    async function readOne(s) {
        const r = runOf(s.key);
        r.reading = true;
        const t0 = now();
        r.lastTry = t0;
        try {
            const seenIds = new Set(st.seen[s.key] || []);
            const res = await readSource(s.platform, s.src, {
                fetchImpl,
                now: t0,
                sleep,
                random,
                seen: (id) => seenIds.has(id),
                deepDue: t0 - (st.deepAt[s.key] || 0) >= RULES.FB_DEEP_EVERY_MS,
            });
            const t = now();
            if (!stillCurrent(s)) return;
            if (res.deep || res.deepError) st.deepAt[s.key] = t;
            // 讀的時候被取消勾選：讀到的不收（下次勾選時當成第一次讀）
            if (st.selected.includes(s.person.id)) {
                const added = absorb(s, res.posts, t).filter((p) => !p.initial);
                if (added.length > 0) {
                    try {
                        onNewPosts(added);
                    } catch (e) {
                        log(`名人發文偵測：新貼文的後續處理失敗：${e?.message || e}`);
                    }
                }
            }
            succeed(s, t);
        } catch (e) {
            if (stillCurrent(s)) failed(s, e, now());
        } finally {
            r.reading = false;
            scheduleSave();
        }
    }

    /** 每 5 秒：該讀的來源，平台有空、沒被擋、離上一個請求夠久，就開始讀（一個平台一次一個） */
    function tick() {
        if (st.paused) return 0;
        const t = now();
        const due = selectedSources()
            .filter((s) => {
                const r = runOf(s.key);
                return !r.reading && t >= r.nextAt;
            })
            .sort((a, b) => runOf(a.key).nextAt - runOf(b.key).nextAt);
        let n = 0;
        for (const s of due) {
            const pf = siteOf(s.platform);
            if (pf.busy || t < pf.coolUntil || t - pf.lastReq < pf.gap) continue;
            pf.busy = true;
            pf.lastReq = t;
            pf.gap = RULES.SITE_GAP_MS + Math.floor(random() * RULES.SITE_GAP_JITTER_MS);
            n += 1;
            const job = readOne(s).finally(() => {
                pf.busy = false;
                inflight.delete(job);
            });
            inflight.add(job);
        }
        return n;
    }

    function sourceView(person, src, t) {
        const key = `${person.id}/${src.platform}`;
        const r = runs.get(key);
        const pf = siteOf(src.platform);
        const selected = st.selected.includes(person.id);
        const cooling = t < pf.coolUntil;
        let state = 'off';
        if (selected) {
            if (st.paused) state = 'paused';
            else if (r?.reading) state = 'reading';
            else if (r?.fails) state = 'err';
            else if (cooling) state = 'cool';
            else if (r?.lastOk) state = 'ok';
            else state = 'wait';
        }
        return {
            platform: src.platform,
            label: PLATFORMS[src.platform].label,
            pageUrl: PLATFORMS[src.platform].pageUrl(src),
            input: PLATFORMS[src.platform].input(src),
            state,
            lastOk: r?.lastOk || 0,
            lastTry: r?.lastTry || 0,
            nextAt: selected && !st.paused ? Math.max(r?.nextAt || 0, cooling ? pf.coolUntil : 0) : 0,
            fails: r?.fails || 0,
            error: r?.error || (cooling ? pf.coolReason : ''),
        };
    }

    function view() {
        const t = now();
        return {
            now: t,
            paused: st.paused,
            seq: st.seq,
            selected: [...st.selected],
            people: allPeople().map((p) => ({
                id: p.id,
                name: p.name,
                intro: p.intro || '',
                // 內建名單的分組（台灣財經、國際…）；自己新增的畫面上另外一組
                group: isCustom(p.id) ? '' : (typeof p.group === 'string' ? p.group : ''),
                custom: isCustom(p.id),
                // 內建的（可以修改、還原，不能刪）；edited＝改過，跟內建的不一樣
                builtin: !isCustom(p.id),
                edited: !isCustom(p.id) && !!st.edits[p.id],
                selected: st.selected.includes(p.id),
                sources: p.sources.map((src) => sourceView(p, src, t)),
            })),
            // 新增追蹤的人：各平台那一格的提示、自己新增的上限
            platforms: PLATFORM_ORDER.filter((pf) => PLATFORMS[pf].form !== false).map((pf) => ({ id: pf, label: PLATFORMS[pf].label, placeholder: PLATFORMS[pf].placeholder })),
            custom: { count: st.custom.length, max: RULES.CUSTOM_MAX },
            // 偵測間隔：選的值、可以選的、每個平台現在實際大約多久一次（current，含人多拉長與被擋放慢）、只照設定的（plain）、
            // 只含人多拉長的（byLoad）、被擋過正在放慢的平台（slow：1＝加倍、2＝4 倍）
            interval: {
                value: st.interval,
                choices: [...RULES.INTERVAL_CHOICES],
                igMin: RULES.MIN_GAP_MS.ig / MIN,
                // 各平台最快幾分鐘一次（不管選什麼）
                floors: Object.fromEntries(Object.entries(RULES.MIN_GAP_MS).map(([pf, ms]) => [pf, ms / MIN])),
                autoText: AUTO_TEXT,
                current: Object.fromEntries(PLATFORM_ORDER.map((pf) => [pf, paceMs(pf, t)])),
                plain: Object.fromEntries(PLATFORM_ORDER.map((pf) => [pf, intervalMs(pf, t, st.interval, 1)])),
                byLoad: Object.fromEntries(PLATFORM_ORDER.map((pf) => [pf, intervalMs(pf, t, st.interval, loadOf(pf))])),
                slow: Object.fromEntries(Object.entries(st.slow).map(([pf, v]) => [pf, v.level])),
            },
        };
    }

    /**
     * 改偵測間隔（'auto' 或 INTERVAL_CHOICES 的分鐘數；數字字串也收）。改了馬上重排：
     * 沒在讀、沒在退避、讀過的來源，下次＝上次讀的時間＋新間隔，不早於現在、錯開幾秒（不一次全部衝出去）。
     * 退避中的、整個平台被擋的照原本的時間（不會因為設定變密而提早）。
     */
    function setPace(value) {
        const v = typeof value === 'string' && /^\d{1,3}$/.test(value) ? Number(value) : value;
        if (!okInterval(v)) return { ok: false, error: `偵測間隔只能選自動，或每 ${RULES.INTERVAL_CHOICES.join('／')} 分鐘` };
        st.interval = v;
        const t = now();
        let i = 0;
        const srcs = selectedSources().sort((a, b) => runOf(a.key).nextAt - runOf(b.key).nextAt);
        for (const s of srcs) {
            const r = runOf(s.key);
            if (r.reading || r.fails > 0 || !r.lastTry) continue;
            const want = r.lastTry + paceMs(s.platform, t) + jitter();
            r.nextAt = Math.max(want, t + SEC + i * 2 * SEC);
            i += 1;
        }
        saveNow();
        log(`名人發文偵測：偵測間隔改成${v === 'auto' ? '自動' : `每 ${v} 分鐘`}`);
        return { ok: true, view: view() };
    }

    function selectIds(ids) {
        const next = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && !!personById(id)))];
        const t = now();
        let i = 0;
        for (const id of next) {
            if (st.selected.includes(id)) continue;
            for (const s of sourcesOf(personById(id))) startFresh(s.key, t, i++);
        }
        st.selected = next;
    }

    /** 改了平台以後：拿掉的平台不再讀、那個平台的貼文拿掉；新加的（有勾選時）當成剛勾選，第一次讀不通知 */
    function applySources(id, before, t) {
        const p = personById(id);
        const after = p ? p.sources : [];
        for (const old of before) {
            if (after.some((x) => sameSource(x, old))) continue;
            forgetSource(`${id}/${old.platform}`);
            dropPlatformPosts(id, old.platform);
        }
        if (p && st.selected.includes(id)) {
            let i = 0;
            for (const s of sourcesOf(p)) if (!before.some((x) => sameSource(x, s.src))) startFresh(s.key, t, i++);
        }
    }

    /**
     * 新增或修改追蹤對象（自己新增的、內建的都可以改；內建的改過存在 st.edits）。input：{ id?（修改時）, name, intro, links: { fb, threads, ig, x } }
     * 回傳 { ok: true, id, view } 或 { ok: false, errors: { name|intro|fb|threads|ig|_: 訊息 } }
     */
    function savePerson(input) {
        const t = now();
        const id = typeof input?.id === 'string' ? input.id : '';
        const isBuiltin = !!id && builtin.has(id);
        const editing = id && !isBuiltin ? st.custom.find((p) => p.id === id) : null;
        if (id && !isBuiltin && !editing) return { ok: false, errors: { _: '找不到這個人（可能已經刪掉了）' } };
        if (!id && st.custom.length >= RULES.CUSTOM_MAX) return { ok: false, errors: { _: `自己新增的最多 ${RULES.CUSTOM_MAX} 位，先刪掉不追蹤的再加` } };
        const errors = {};
        const name = clean(input?.name);
        const intro = clean(input?.intro);
        if (!name) errors.name = '請填名字';
        else if (Array.from(name).length > RULES.NAME_MAX) errors.name = `名字最多 ${RULES.NAME_MAX} 個字`;
        if (Array.from(intro).length > RULES.INTRO_MAX) errors.intro = `備註最多 ${RULES.INTRO_MAX} 個字`;
        const links = input?.links && typeof input.links === 'object' ? input.links : {};
        const sources = [];
        for (const pf of PLATFORM_ORDER) {
            const r = parseSourceInput(pf, links[pf]);
            if (!r.ok) errors[pf] = r.error;
            else if (r.source) sources.push(r.source);
        }
        if (sources.length === 0 && !PLATFORM_ORDER.some((pf) => errors[pf])) errors._ = '至少填一個平台';
        for (const p of allPeople()) {
            if (p.id === id) continue;
            if (!errors.name && p.name.toLowerCase() === name.toLowerCase()) errors.name = '名單裡已經有這個名字';
            for (const src of sources) {
                if (!errors[src.platform] && p.sources.some((x) => sameSource(x, src))) errors[src.platform] = `這個帳號已經在名單裡（${p.name}）`;
            }
        }
        if (Object.keys(errors).length > 0) return { ok: false, errors };

        if (isBuiltin) {
            const orig = builtin.get(id);
            const before = personById(id).sources;
            // 改回跟內建一模一樣＝沒改過
            const same =
                name === orig.name &&
                intro === (orig.intro || '') &&
                sources.length === orig.sources.length &&
                sources.every((x) => orig.sources.some((o) => sameSource(o, x)));
            if (same) delete st.edits[id];
            else st.edits[id] = { name, intro, sources };
            applySources(id, before, t);
            saveNow();
            log(`名人發文偵測：修改內建的「${orig.name}」（${sources.map((x) => PLATFORMS[x.platform].label).join('、')}）`);
            return { ok: true, id, view: view() };
        }
        if (!editing) {
            const pid = newId(t);
            st.custom.push({ id: pid, name, intro, sources, added: t });
            selectIds([...st.selected, pid]); // 加了就開始追蹤
            saveNow();
            log(`名人發文偵測：新增追蹤「${name}」（${sources.map((x) => PLATFORMS[x.platform].label).join('、')}）`);
            return { ok: true, id: pid, view: view() };
        }
        const before = editing.sources;
        Object.assign(editing, { name, intro, sources });
        applySources(editing.id, before, t);
        saveNow();
        return { ok: true, id: editing.id, view: view() };
    }

    function deletePerson(id) {
        const i = st.custom.findIndex((p) => p.id === id);
        if (i < 0) return { ok: false, error: builtin.has(id) ? '內建的人不能刪：取消勾選就不會再讀' : '找不到這個人（可能已經刪掉了）', view: view() };
        const [p] = st.custom.splice(i, 1);
        st.selected = st.selected.filter((x) => x !== id);
        for (const src of p.sources) forgetSource(`${id}/${src.platform}`);
        for (const post of st.posts) if (post.person === id && !post.gone) markGone(post);
        st.alerts = st.alerts.filter((a) => a.person !== id);
        saveNow();
        log(`名人發文偵測：刪掉「${p.name}」`);
        return { ok: true, view: view() };
    }

    /** 內建的人還原成內建的設定（名字、備註、平台）；拿掉的平台不再讀、貼文拿掉 */
    function resetPerson(id) {
        if (!builtin.has(id)) return { ok: false, error: isCustom(id) ? '自己新增的沒有內建的設定可以還原' : '找不到這個人（可能已經刪掉了）', view: view() };
        if (!st.edits[id]) return { ok: true, view: view() };
        const before = personById(id).sources;
        delete st.edits[id];
        applySources(id, before, now());
        saveNow();
        log(`名人發文偵測：「${builtin.get(id).name}」還原成內建的設定`);
        return { ok: true, view: view() };
    }

    return {
        start() {
            if (started) return;
            started = true;
            const t = now();
            let i = 0;
            for (const s of selectedSources()) runOf(s.key).nextAt = t + RULES.START_DELAY_MS + i++ * 2 * SEC + Math.floor(random() * 5 * SEC);
            ticker = timers.setInterval(() => tick(), RULES.TICK_MS);
        },
        stop() {
            if (ticker) timers.clearInterval(ticker);
            ticker = null;
            started = false;
            saveNow();
        },
        tick,
        /** 測試用：等正在讀的都讀完 */
        idle: () => Promise.all([...inflight]),
        view,
        /** 新貼文與提醒：rev（貼文）／seq（提醒）大於 after 的；after＝0 時只給最新的 FEED_LIMIT 篇 */
        feed(after = 0) {
            const a = Number.isFinite(after) ? after : 0;
            let posts = st.posts.filter((p) => p.rev > a);
            if (posts.length > RULES.FEED_LIMIT) posts = posts.slice(-RULES.FEED_LIMIT);
            return { seq: st.seq, posts, alerts: st.alerts.filter((x) => x.seq > a) };
        },
        select(ids) {
            selectIds(ids);
            saveNow();
            return view();
        },
        /** AI 解讀用：一篇貼文（照 key）與它的人；拿掉的、找不到的回 null */
        postInfo(key) {
            const p = st.posts.find((x) => x.key === key && !x.gone);
            if (!p) return null;
            const person = personById(p.person);
            return { post: p, name: person?.name || p.person, intro: person?.intro || '' };
        },
        /** AI 解讀的結果掛在貼文上（ai＝null 拿掉）：改版號，網頁下一次拿新貼文時就會拿到 */
        setPostAi(key, ai) {
            return setPostField(key, 'ai', ai);
        },
        /** AI 翻譯的結果掛在貼文上（tr＝null 拿掉）：跟解讀一樣改版號 */
        setPostTr(key, tr) {
            return setPostField(key, 'tr', tr);
        },
        savePerson,
        deletePerson,
        resetPerson,
        setPace,
        setPaused(paused) {
            st.paused = !!paused;
            saveNow();
            return view();
        },
        /** 立即檢查（personId 空白＝全部勾選的人） */
        checkNow(personId = '') {
            if (st.paused) return { queued: 0, skipped: 0, msg: '偵測暫停中' };
            const t = now();
            let queued = 0;
            let skipped = 0;
            for (const s of selectedSources()) {
                if (personId && s.person.id !== personId) continue;
                const r = runOf(s.key);
                if (r.reading || t - r.lastTry < RULES.MANUAL_GAP_MS) {
                    skipped += 1;
                    continue;
                }
                r.nextAt = Math.min(r.nextAt, t);
                queued += 1;
            }
            tick();
            return { queued, skipped, msg: '' };
        },
        /** 圖片轉送只給列表裡有的圖（不當成開放的轉送站） */
        imageAllowed(u) {
            if (typeof u !== 'string' || !u.startsWith('https://') || u.length > 2000) return false;
            let host;
            try {
                host = new URL(u).hostname;
            } catch {
                return false;
            }
            if (!IMG_HOST.test(host)) return false;
            return st.posts.some((p) => p.images.includes(u) || p.cover === u);
        },
    };
}

// ── 貼文附圖：社群網站的圖片伺服器不給別的網站直接嵌，由偵測程式代拿（只拿列表裡有的、限大小、放記憶體） ──

// 臉書、IG、Threads 的圖片伺服器，和 X 的（pbs.twimg.com；同網域的影片、網頁素材伺服器不收）；
// Truth Social 的小圖（static-assets-N.truthsocial.com）與存檔的原圖（truth-archive.＊.linodeobjects.com）
const IMG_HOST = /(^|\.)(fbcdn\.net|cdninstagram\.com)$|^pbs\.twimg\.com$|^static-assets(-\d+)?\.truthsocial\.com$|^truth-archive\.[a-z0-9-]+\.linodeobjects\.com$/i;

export function createImageCache({ fetchImpl = fetch, maxItems = 60, maxBytes = 4 * 1024 * 1024, timeoutMs = 20_000, maxConcurrent = 3, now = Date.now } = {}) {
    const cache = new Map(); // 網址 → { type, buf }（最近用過的放後面）
    const failedAt = new Map(); // 網址 → 失敗時間（10 分鐘內不重拿）
    const waiting = [];
    let active = 0;

    async function slot() {
        if (active < maxConcurrent) {
            active += 1;
            return;
        }
        await new Promise((r) => waiting.push(r));
        active += 1;
    }
    function release() {
        active -= 1;
        waiting.shift()?.();
    }

    async function load(url) {
        const res = await fetchImpl(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            },
            redirect: 'follow',
            signal: AbortSignal.timeout(timeoutMs),
        });
        let finalHost = '';
        try {
            finalHost = new URL(res.url || url).hostname;
        } catch {
            // 照原網址
        }
        if (finalHost && !IMG_HOST.test(finalHost)) throw new Error('圖片被轉到別的網站');
        if (!res.ok) throw new Error(`圖片回應 ${res.status}`);
        const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(type)) throw new Error('不是圖片');
        if (Number(res.headers.get('content-length') || 0) > maxBytes) throw new Error('圖片太大');
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > maxBytes) throw new Error('圖片太大');
        return { type, buf };
    }

    return {
        async get(url) {
            const hit = cache.get(url);
            if (hit) {
                cache.delete(url);
                cache.set(url, hit);
                return hit;
            }
            const bad = failedAt.get(url);
            if (bad && now() - bad < 10 * MIN) return null;
            await slot();
            try {
                const img = await load(url);
                cache.set(url, img);
                while (cache.size > maxItems) cache.delete(cache.keys().next().value);
                failedAt.delete(url);
                return img;
            } catch {
                failedAt.set(url, now());
                if (failedAt.size > 500) failedAt.delete(failedAt.keys().next().value);
                return null;
            } finally {
                release();
            }
        },
    };
}
