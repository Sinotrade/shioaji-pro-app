// contrib/post-watch/sites.mjs — 名人發文偵測：讀臉書粉專、Threads、IG、X 的公開頁
//
// 做法（每個平台一樣）：用一般瀏覽器開網頁的方式發一個 GET（不登入、不帶 cookie、不帶任何帳號資訊），
// 取出頁面自己內嵌的 <script type="application/json"> 資料，走訪整棵 JSON、照「長相」認出貼文節點
// （不靠固定路徑：外層包裝常變）。讀不到時丟出 SiteError，kind 講明原因：
//   login 要求登入／rate 讀得太頻繁（429）／gone 找不到帳號／changed 沒帶貼文或欄位對不上（可能改版）／net 連不上、逾時
// 被擋時不在這裡重試：由排程（contrib/post-watch/watcher.mjs）退避、讓使用者看得到原因。
//
// 每篇貼文整理成同一個樣子：
//   { id: 'fb_<post_id>'|'th_<pk>'|'ig_<pk>', platform, url, text, at（毫秒）, images: [最多 4 張], video, cover }

export class SiteError extends Error {
    /** @param {'login'|'rate'|'gone'|'changed'|'net'|'bad'} kind */
    constructor(kind, message) {
        super(message);
        this.kind = kind;
    }
}

export const PLATFORMS = {
    fb: {
        key: 'fb',
        label: 'FB',
        name: 'Facebook',
        host: /(^|\.)facebook\.com$/i,
        pageUrl: (s) => String(s.url || ''),
        // 新增追蹤的人：輸入框的提示、編輯時帶出來的值
        placeholder: '粉絲專頁網址，例如 https://www.facebook.com/粉專名稱',
        input: (s) => String(s.url || ''),
    },
    threads: {
        key: 'threads',
        label: 'Threads',
        name: 'Threads',
        host: /(^|\.)threads\.(com|net)$/i,
        pageUrl: (s) => `https://www.threads.com/@${s.account}`,
        placeholder: '@帳號，或個人頁網址',
        input: (s) => `@${s.account}`,
    },
    ig: {
        key: 'ig',
        label: 'IG',
        name: 'Instagram',
        host: /(^|\.)instagram\.com$/i,
        pageUrl: (s) => `https://www.instagram.com/${s.account}/`,
        placeholder: '@帳號，或個人頁網址',
        input: (s) => `@${s.account}`,
    },
    x: {
        key: 'x',
        label: 'X',
        name: 'X',
        host: /(^|\.)(x|twitter)\.com$/i,
        pageUrl: (s) => `https://x.com/${s.account}`,
        placeholder: '@帳號，或個人頁網址',
        input: (s) => `@${s.account}`,
    },
    // Truth Social 官方不給沒登入的程式讀（API 回 403），只讀得到川普：讀公開的存檔 trumpstruth.org 的 RSS（見 TRUTH_ARCHIVE）。
    // 所以「新增追蹤的人」不放這一格（form: false），只有內建名單用。
    truth: {
        key: 'truth',
        label: 'Truth',
        name: 'Truth Social',
        host: /(^|\.)(truthsocial\.com|trumpstruth\.org)$/i,
        pageUrl: (s) => `https://truthsocial.com/@${s.account}`,
        placeholder: '',
        input: (s) => `@${s.account}`,
        form: false,
    },
};

/** 同一則貼文發在好幾個平台時，排前面的當主要那一篇 */
export const PLATFORM_ORDER = ['fb', 'threads', 'ig', 'x', 'truth'];

/** 川普的 Truth Social：公開存檔的 RSS（一般 RSS 閱讀器用的那一份；每則有原文、時間、Truth Social 原始網址） */
export const TRUTH_ARCHIVE = { account: 'realDonaldTrump', feed: 'https://www.trumpstruth.org/feed' };
const TRUTH_ONLY_MSG = 'Truth Social 不給沒登入的程式讀，只有內建的川普讀得到（讀公開的存檔），自己新增的人不能加';

const HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Upgrade-Insecure-Requests': '1',
};
const LOGIN_PATH = /^\/(accounts\/login|login|challenge|checkpoint|i\/flow\/login)(\/|$)/i;
const PAGE_TIMEOUT_MS = 40_000;
const MAX_IMAGES = 4;
const MAX_IMAGE_WIDTH = 1440;
/** 分享、引用別人的貼文：原文接在後面，標清楚不是本人寫的（比對同一則時切掉這段之後） */
export const SHARED_TAG = '［分享的貼文］';
export const QUOTED_TAG = '［引用的貼文］';

/** 帳號只收英數、點、底線（Threads／IG 的帳號規則），避免組出奇怪的網址 */
export function okAccount(a) {
    return typeof a === 'string' && /^[A-Za-z0-9._]{1,30}$/.test(a);
}

/** X 的帳號：英數、底線，最多 15 個字 */
export function okXAccount(a) {
    return typeof a === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(a);
}

/** 名單上兩個來源是不是同一個帳號（不分大小寫） */
export function sameSource(a, b) {
    if (!a || !b || a.platform !== b.platform) return false;
    const k = (s) => String(s.platform === 'fb' ? s.url : s.account).toLowerCase();
    return k(a) === k(b);
}

// ── 使用者自己新增的人：貼進來的網址或帳號整理成固定的樣子 ─────────────────────────
// 只認「個人頁／粉專首頁」：從裡面取出帳號或粉專名稱，網址由這裡重新組（不拿貼進來的網址直接去連）。
// 社團、分享連結、只有貼文編號的網址看不出是誰（或要登入），請對方改貼首頁。

const OWNER_HOSTS = [
    ['fb', /(^|\.)(facebook\.com|fb\.com|fb\.me)$/i],
    ['threads', /(^|\.)threads\.(com|net)$/i],
    ['ig', /(^|\.)(instagram\.com|instagr\.am)$/i],
    ['x', /(^|\.)(x\.com|twitter\.com)$/i],
    ['truth', /(^|\.)truthsocial\.com$/i],
];
const LOOKS_URL = /[/:]|^(www\.|m\.|web\.)?(facebook|fb|threads|instagram|instagr|x|twitter|truthsocial)\.(com|net|me|am)$/i;
const FB_SLUG = /^[A-Za-z0-9][A-Za-z0-9.\-_]{1,79}$/;
const FB_ID = /^\d{5,20}$/;
const URL_PART = /^[A-Za-z0-9%._~-]{1,200}$/;
const FB_NOT_PAGE = new Set([
    'groups', 'share', 'sharer', 'watch', 'events', 'photo', 'photos', 'reel', 'reels', 'marketplace', 'gaming', 'login', 'help', 'settings',
    'hashtag', 'search', 'stories', 'notes', 'media', 'dialog', 'plugins', 'privacy', 'policies', 'business', 'ads', 'friends', 'messages',
    'notifications', 'bookmarks', 'pages', 'fundraisers', 'live', 'videos', 'profile', 'home',
]);
const IG_POST = new Set(['p', 'reel', 'reels', 'tv', 'stories']);
const IG_NOT_PROFILE = new Set([...IG_POST, 'explore', 'accounts', 'direct', 'about', 'legal', 'developer', 'web', 'challenge', 'api', 'oauth', 'emails', 'session']);
const X_NOT_PROFILE = new Set([
    'i', 'home', 'explore', 'search', 'settings', 'messages', 'notifications', 'compose', 'intent', 'share', 'hashtag', 'login', 'logout', 'signup',
    'tos', 'privacy', 'about', 'jobs', 'download', 'account', 'lists', 'bookmarks', 'communities', 'premium', 'grok', 'status',
]);
const FB_HINT = '請貼粉絲專頁的網址，例如 https://www.facebook.com/粉專名稱';
const ACCOUNT_HINT = {
    threads: '請填 @帳號 或 Threads 個人頁網址（https://www.threads.com/@帳號）',
    ig: '請填 @帳號 或 IG 個人頁網址（https://www.instagram.com/帳號/）',
    x: '請填 @帳號 或 X 個人頁網址（https://x.com/帳號）',
};

const fbSource = (url) => ({ ok: true, source: { platform: 'fb', url } });
const bad = (error) => ({ ok: false, error });

function fbFromUrl(u, segs) {
    const first = (segs[0] || '').toLowerCase();
    if (first === 'profile.php') {
        const id = u.searchParams.get('id') || '';
        return FB_ID.test(id) ? fbSource(`https://www.facebook.com/profile.php?id=${id}`) : bad(FB_HINT);
    }
    if (first === 'people' && URL_PART.test(segs[1] || '') && FB_ID.test(segs[2] || '')) return fbSource(`https://www.facebook.com/people/${segs[1]}/${segs[2]}/`);
    if (first === 'p' && URL_PART.test(segs[1] || '')) return fbSource(`https://www.facebook.com/p/${segs[1]}/`);
    if (first === 'groups') return bad('FB 社團要登入才看得到，讀不到：請貼粉絲專頁的網址');
    if (first === 'share' || first === 'sharer' || first === 'l.php') return bad('分享連結看不出是哪個粉專：先用瀏覽器打開，再複製網址列上粉專首頁的網址');
    if (!first || FB_NOT_PAGE.has(first) || first.endsWith('.php') || !FB_SLUG.test(segs[0])) return bad(FB_HINT);
    // 粉專底下任何一頁（貼文、相片、關於）都只取粉專名稱
    return fbSource(`https://www.facebook.com/${segs[0]}/`);
}

/**
 * 使用者在某個平台那一格填的東西 → { ok: true, source }（空白時 source 是 null）或 { ok: false, error }
 * fb：粉專（或公開個人頁）任何一頁的網址，或粉專的英文名稱；threads／ig：@帳號、帳號、個人頁或貼文的網址
 */
export function parseSourceInput(platform, raw) {
    const site = PLATFORMS[platform];
    if (!site) return bad('不支援這個平台');
    const s = String(raw ?? '').trim();
    if (!s) return { ok: true, source: null };
    if (platform === 'truth') return bad(TRUTH_ONLY_MSG);
    if (s.length > 300) return bad(platform === 'fb' ? FB_HINT : ACCOUNT_HINT[platform]);
    if (!LOOKS_URL.test(s)) {
        const acc = s.replace(/^@/, '');
        if (platform === 'fb') return FB_SLUG.test(acc) && !FB_NOT_PAGE.has(acc.toLowerCase()) ? fbSource(`https://www.facebook.com/${acc}/`) : bad(FB_HINT);
        if (platform === 'x') return okXAccount(acc) ? { ok: true, source: { platform, account: acc } } : bad(`帳號只會有英文、數字和底線，最多 15 個字：${ACCOUNT_HINT.x}`);
        return okAccount(acc) ? { ok: true, source: { platform, account: acc } } : bad(`帳號只會有英文、數字、點和底線：${ACCOUNT_HINT[platform]}`);
    }
    let u;
    try {
        u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s.replace(/^\/+/, '')}`);
    } catch {
        return bad(platform === 'fb' ? FB_HINT : ACCOUNT_HINT[platform]);
    }
    const owner = OWNER_HOSTS.find(([, re]) => re.test(u.hostname))?.[0];
    if (!owner) return bad(`這不是 ${site.name} 的網址`);
    if (owner === 'truth') return bad(TRUTH_ONLY_MSG);
    if (owner !== platform) return bad(`這是 ${PLATFORMS[owner].name} 的網址，請填到「${PLATFORMS[owner].label}」那一格`);
    const segs = u.pathname.split('/').filter(Boolean);
    if (platform === 'fb') return fbFromUrl(u, segs);
    const first = segs[0] || '';
    if (platform === 'x') {
        // x.com/帳號、x.com/帳號/status/編號 都只取帳號；x.com/i/status/編號 看不出是誰
        if (first.toLowerCase() === 'i' && segs[1] === 'status') return bad('這是單篇貼文的網址，看不出是誰：請填 @帳號 或個人頁網址');
        if (X_NOT_PROFILE.has(first.toLowerCase()) || !okXAccount(first)) return bad(ACCOUNT_HINT.x);
        return { ok: true, source: { platform, account: first } };
    }
    if (platform === 'threads') {
        const acc = first.startsWith('@') ? first.slice(1) : '';
        return okAccount(acc) ? { ok: true, source: { platform, account: acc } } : bad(ACCOUNT_HINT.threads);
    }
    if (first.toLowerCase() === 'stories' && okAccount(segs[1] || '')) return { ok: true, source: { platform, account: segs[1] } };
    if (IG_POST.has(first.toLowerCase())) return bad('這是單篇貼文的網址，看不出是誰：請填 @帳號 或個人頁網址');
    if (IG_NOT_PROFILE.has(first.toLowerCase()) || !okAccount(first)) return bad(ACCOUNT_HINT.ig);
    return { ok: true, source: { platform, account: first } };
}

/** 開一個公開頁，回傳 HTML。請求前、轉址後都檢查網域是不是那個平台的 */
export async function getPublicHtml(url, platform, fetchImpl = fetch) {
    const site = PLATFORMS[platform];
    let u;
    try {
        u = new URL(url);
    } catch {
        throw new SiteError('bad', `網址不對：${url}`);
    }
    if (!site || u.protocol !== 'https:' || !site.host.test(u.hostname)) throw new SiteError('bad', `不是 ${site?.name ?? platform} 的網址：${u.hostname}`);
    let res;
    try {
        res = await fetchImpl(u.href, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
    } catch (e) {
        const why = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? '等太久沒回應' : String(e?.cause?.code || e?.message || e);
        throw new SiteError('net', `連不上 ${site.name}（${why}）`);
    }
    let final;
    try {
        final = new URL(res.url || u.href);
    } catch {
        final = u;
    }
    if (!site.host.test(final.hostname)) throw new SiteError('changed', `${site.name} 把請求轉到別的網站（${final.hostname}）`);
    if (LOGIN_PATH.test(final.pathname)) throw new SiteError('login', `${site.name} 要求登入（沒登入的瀏覽被擋，通常過一陣子會恢復）`);
    if (res.status === 429) throw new SiteError('rate', `${site.name} 說讀得太頻繁（429），先停一陣子`);
    if (res.status === 404) throw new SiteError('gone', `${site.name} 找不到這個帳號或頁面（404）`);
    if (!res.ok) throw new SiteError(res.status >= 500 ? 'net' : 'changed', `${site.name} 回應 ${res.status}`);
    return await res.text();
}

/** 取出頁面裡內嵌的 JSON 區塊（只解析含有 marker 的那幾塊，省時間） */
export function parseBlobs(html, marker) {
    const out = [];
    const re = /<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
        const body = m[1];
        if (!body.includes(marker)) continue;
        try {
            out.push(JSON.parse(body));
        } catch {
            // 壞掉的區塊跳過
        }
    }
    return out;
}

/** 走訪整棵資料；visit 回 false 就不再往那個物件底下走 */
export function walk(o, visit, depth = 0) {
    if (depth > 90 || o === null || typeof o !== 'object') return;
    if (Array.isArray(o)) {
        for (const v of o) walk(v, visit, depth + 1);
        return;
    }
    if (visit(o) === false) return;
    for (const k in o) walk(o[k], visit, depth + 1);
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v) => (typeof v === 'string' ? v : '');
const httpsUrl = (v) => (typeof v === 'string' && v.startsWith('https://') ? v : '');

// ── IG／Threads 的貼文編號 ─────────────────────────────────────────────────
// 編號前段就是發文時間（毫秒）；網址上那段代碼是編號的 64 進位寫法。IG 公開頁沒有時間欄位，靠這個推。
const IG_EPOCH_MS = 1314220021721n;
const CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function pkFromCode(code) {
    if (typeof code !== 'string' || !code || code.length > 13) return null;
    let n = 0n;
    for (const ch of code) {
        const i = CODE_ALPHABET.indexOf(ch);
        if (i < 0) return null;
        n = n * 64n + BigInt(i);
    }
    return n > 0n ? n.toString() : null;
}

/** 從編號推發文時間；推出來太早（2012 年以前）或在未來一天以上就回 null，不亂猜 */
export function timeFromPk(pk, now = Date.now()) {
    if (typeof pk !== 'string' || !/^\d{6,20}$/.test(pk)) return null;
    const ms = Number((BigInt(pk) >> 23n) + IG_EPOCH_MS);
    if (!Number.isFinite(ms) || ms < Date.UTC(2012, 0, 1) || ms > now + 24 * 60 * 60_000) return null;
    return ms;
}

const byTimeDesc = (a, b) => b.at - a.at;

function uniqueSorted(posts) {
    const byId = new Map();
    for (const p of posts) if (p && !byId.has(p.id)) byId.set(p.id, p);
    return [...byId.values()].sort(byTimeDesc);
}

// ── 臉書粉專 ───────────────────────────────────────────────────────────────
// 沒登入時：粉專首頁只內嵌「最新一篇」；單篇頁另附 recent_posts（十篇，不保證是最新連續的）。
const FB_TIMELINE = new Set(['timeline_list_feed_units']);
const FB_RECENT = new Set(['recent_posts']);

function isStory(o) {
    return o.__typename === 'Story' && (typeof o.post_id === 'string' || typeof o.post_id === 'number') && typeof o.creation_time === 'number' && !!o.comet_sections;
}

/** 只收指定容器底下的貼文節點；認到一篇就不往裡面走（裡面的 attached_story 是分享的別人的貼文） */
function collectStories(root, containers) {
    const out = [];
    const rec = (o, inside, depth) => {
        if (depth > 90 || o === null || typeof o !== 'object') return;
        if (Array.isArray(o)) {
            for (const v of o) rec(v, inside, depth + 1);
            return;
        }
        if (inside && isStory(o)) {
            out.push(o);
            return;
        }
        for (const k in o) rec(o[k], inside || containers.has(k), depth + 1);
    };
    rec(root, false, 0);
    return out;
}

function fbActor(story) {
    const a = Array.isArray(story?.actors) ? story.actors[0] : null;
    return a && a.id != null ? String(a.id) : '';
}

function firstMessageText(o) {
    let text = '';
    walk(o, (x) => {
        if (text) return false;
        const m = x.message;
        if (m && typeof m === 'object' && typeof m.text === 'string' && m.text.trim()) {
            text = m.text;
            return false;
        }
    });
    return text;
}

function fbPhotos(o) {
    const urls = [];
    const seen = new Set();
    walk(o, (x) => {
        if (x.__typename !== 'Photo') return;
        const uri = httpsUrl(x.photo_image?.uri) || httpsUrl(x.viewer_image?.uri) || httpsUrl(x.image?.uri);
        if (!uri) return;
        const key = x.id != null ? String(x.id) : uri;
        if (seen.has(key)) return;
        seen.add(key);
        urls.push(uri);
    });
    return urls;
}

export function fbStoryToPost(story) {
    const postId = story?.post_id != null ? String(story.post_id) : '';
    if (!postId || !/^[\w.-]{1,64}$/.test(postId)) return null;
    const content = story.comet_sections?.content?.story;
    let text = str(content?.message?.text) || str(story.message?.text);
    const attached = story.attached_story ?? content?.attached_story;
    if (attached) {
        const shared = firstMessageText(attached);
        if (shared && shared !== text) text = `${text}${text ? '\n' : ''}${SHARED_TAG} ${shared}`;
    }
    const url = httpsUrl(story.permalink_url) || httpsUrl(content?.wwwURL);
    const photos = fbPhotos(story.attachments);
    let video = /\/(reel|videos|watch)\//i.test(url);
    walk(story.attachments, (x) => {
        if (video) return false;
        if (x.__typename === 'Video') video = true;
    });
    let cover = '';
    if (video) {
        walk(story.attachments, (x) => {
            if (cover) return false;
            const c = httpsUrl(x.thumbnailImage?.uri) || httpsUrl(x.preferred_thumbnail?.image?.uri) || httpsUrl(x.first_frame_thumbnail);
            if (c) {
                cover = c;
                return false;
            }
        });
    }
    return {
        id: `fb_${postId}`,
        platform: 'fb',
        url,
        text,
        at: story.creation_time * 1000,
        images: video ? [] : photos.slice(0, MAX_IMAGES),
        video,
        cover,
    };
}

/** 粉專首頁：最新一篇（偶爾多幾篇）；actor＝粉專的編號（單篇頁拿來排除別人的貼文） */
export function parseFacebookPage(html) {
    const stories = parseBlobs(html, '"creation_time"').flatMap((b) => collectStories(b, FB_TIMELINE));
    if (stories.length === 0) {
        if (html.includes('login_form')) throw new SiteError('login', 'Facebook 公開頁沒有帶貼文（要求登入才給看）');
        throw new SiteError('changed', 'Facebook 公開頁沒有找到貼文（可能改版了，要更新讀取方式）');
    }
    const posts = uniqueSorted(stories.map(fbStoryToPost));
    if (posts.length === 0) throw new SiteError('changed', 'Facebook 公開頁的貼文讀不出來（欄位不如預期，可能改版了）');
    return { posts, actor: fbActor(stories[0]) };
}

/** 單篇頁附的 recent_posts：只留同一個粉專發的 */
export function parseFacebookRecent(html, actor) {
    const stories = parseBlobs(html, '"recent_posts"').flatMap((b) => collectStories(b, FB_RECENT));
    return uniqueSorted(stories.filter((s) => !actor || !fbActor(s) || fbActor(s) === actor).map(fbStoryToPost));
}

// ── Threads ───────────────────────────────────────────────────────────────
// 沒登入時：個人頁內嵌最新的幾篇串文（約 4 篇），每個 thread_items 是一串、第一個是主文。

function author(post) {
    return String(post?.user?.username ?? '').toLowerCase();
}

/** 從好幾種尺寸裡挑一張：寬度不超過 1440 裡最大的 */
function pickImage(cands) {
    if (!Array.isArray(cands)) return '';
    const ok = cands.filter((c) => c && httpsUrl(c.url));
    if (ok.length === 0) return '';
    const sorted = [...ok].sort((a, b) => num(b.width) - num(a.width));
    return String((sorted.find((c) => num(c.width) <= MAX_IMAGE_WIDTH) ?? sorted[sorted.length - 1]).url);
}

export function threadToPost(items, account, now = Date.now()) {
    if (!Array.isArray(items) || items.length === 0) return null;
    const head = items[0]?.post;
    const me = String(account).toLowerCase();
    if (!head || typeof head.code !== 'string' || !/^[\w-]{1,20}$/.test(head.code)) return null;
    if (author(head) !== me) return null;
    const info = head.text_post_app_info ?? {};
    if (info.is_reply === true) return null; // 回別人的留言不算
    const pk = typeof head.pk === 'string' && /^\d+$/.test(head.pk) ? head.pk : pkFromCode(head.code);
    if (!pk) return null;
    const taken = Number(head.taken_at);
    const at = Number.isFinite(taken) && taken > 0 ? taken * 1000 : timeFromPk(pk, now);
    if (at === null) return null;

    let text = str(head.caption?.text);
    // 同一串裡本人接著寫的，接在後面
    for (const it of items.slice(1)) {
        const p = it?.post;
        if (!p || author(p) !== me) break;
        const more = str(p.caption?.text);
        if (more.trim()) text += `${text ? '\n' : ''}${more}`;
    }
    const quoted = info.share_info?.quoted_post ?? info.share_info?.reposted_post;
    if (quoted) {
        const qt = str(quoted.caption?.text);
        if (qt.trim() && qt !== text) {
            const who = author(quoted) ? `@${author(quoted)}：` : '';
            text += `${text ? '\n' : ''}${QUOTED_TAG} ${who}${qt}`;
        }
    }
    const carousel = Array.isArray(head.carousel_media) ? head.carousel_media : [];
    const images = [];
    if (carousel.length > 0) {
        for (const c of carousel) {
            const u = pickImage(c?.image_versions2?.candidates);
            if (u) images.push(u);
        }
    } else {
        const u = pickImage(head.image_versions2?.candidates);
        if (u) images.push(u);
    }
    const hasVideo = Array.isArray(head.video_versions) && !!httpsUrl(head.video_versions[0]?.url);
    const video = carousel.length === 0 && (Number(head.media_type) === 2 || hasVideo);
    return {
        id: `th_${pk}`,
        platform: 'threads',
        url: `https://www.threads.com/@${account}/post/${head.code}`,
        text,
        at,
        images: video ? [] : images.slice(0, MAX_IMAGES),
        video,
        cover: video ? images[0] ?? '' : '',
    };
}

export function parseThreadsProfile(html, account, now = Date.now()) {
    const lists = [];
    for (const b of parseBlobs(html, '"thread_items"')) {
        walk(b, (o) => {
            if (Array.isArray(o.thread_items)) {
                lists.push(o.thread_items);
                return false;
            }
        });
    }
    if (lists.length === 0) {
        throw html.includes('"thread_items"')
            ? new SiteError('changed', 'Threads 公開頁的貼文資料讀不出來（欄位不如預期，可能改版了）')
            : new SiteError('changed', 'Threads 公開頁這次沒有帶貼文（可能被要求登入，或改版了）');
    }
    const posts = uniqueSorted(lists.map((items) => threadToPost(items, account, now)));
    if (posts.length === 0) throw new SiteError('changed', 'Threads 公開頁找不到這個帳號的貼文（欄位不如預期，可能改版了）');
    return posts;
}

// ── IG ────────────────────────────────────────────────────────────────────
// 沒登入時：個人頁內嵌最近 12 篇（置頂的排最前面），每篇有文字、代碼、一張圖；沒有時間欄位，從編號推。

export function igNodeToPost(node, account, now = Date.now()) {
    if (!node || typeof node.code !== 'string' || !/^[\w-]{1,20}$/.test(node.code)) return null;
    const owner = String(node.user?.username ?? node.owner?.username ?? '').toLowerCase();
    if (owner && owner !== String(account).toLowerCase()) return null;
    const pk = typeof node.pk === 'string' && /^\d+$/.test(node.pk) ? node.pk : pkFromCode(node.code);
    const at = pk ? timeFromPk(pk, now) : null;
    if (!pk || at === null) return null;
    const video = Number(node.media_type) === 2;
    const img = httpsUrl(node.display_uri);
    const reel = node.product_type === 'clips';
    return {
        id: `ig_${pk}`,
        platform: 'ig',
        url: `https://www.instagram.com/${reel ? 'reel' : 'p'}/${node.code}/`,
        text: str(node.caption?.text),
        at,
        images: video || !img ? [] : [img],
        video,
        cover: video ? img : '',
    };
}

export function parseInstagramProfile(html, account, now = Date.now()) {
    const nodes = [];
    for (const b of parseBlobs(html, '"caption"')) {
        walk(b, (o) => {
            if (typeof o.code === 'string' && 'caption' in o && (o.pk != null || o.id != null)) {
                nodes.push(o);
                return false;
            }
        });
    }
    if (nodes.length === 0) throw new SiteError('changed', 'IG 公開頁這次沒有帶貼文（沒登入有時會被要求登入，通常過一陣子會恢復；一直這樣就是改版了）');
    const posts = uniqueSorted(nodes.map((n) => igNodeToPost(n, account, now)));
    if (posts.length === 0) throw new SiteError('changed', 'IG 公開頁找不到這個帳號的貼文（欄位不如預期，可能改版了）');
    return posts;
}

// ── X ─────────────────────────────────────────────────────────────────────
// 沒登入時：個人頁（https://x.com/帳號）內嵌「置頂＋最新 4 篇左右」，不含回覆。
// 資料包在串流用的 <script>（$R[...]）裡，是 JS 字串形式的 JSON（時間軸的 instructions）：
// 取出含 tweet_results 的字串、還原成 JSON 再走訪；認到一篇貼文（__typename 'Tweet'）就不往裡面走
// （裡面的 quoted_tweet_results 是引用的貼文）。用到的欄位：rest_id、core.user_results.result.core.screen_name、
// details.full_text／created_at_ms、media_entities2[].type／media_url_https、url_entities[].url→expanded_url。
const X_EPOCH_MS = 1288834974657n;

/** X 的貼文編號前段就是發文時間；推出來不合理（2010 年以前、未來一天以上）回 null */
export function timeFromXId(id, now = Date.now()) {
    if (typeof id !== 'string' || !/^\d{6,25}$/.test(id)) return null;
    const ms = Number((BigInt(id) >> 22n) + X_EPOCH_MS);
    if (!Number.isFinite(ms) || ms < Date.UTC(2010, 10, 1) || ms > now + 24 * 60 * 60_000) return null;
    return ms;
}

/** 一段 JS 程式裡，用雙引號包著、內容是含貼文的 JSON 的字串：還原成物件 */
function xJsonStrings(code) {
    const out = [];
    let i = 0;
    for (;;) {
        const q = code.indexOf('"', i);
        if (q < 0) break;
        let j = q + 1;
        while (j < code.length && code[j] !== '"') j += code[j] === '\\' ? 2 : 1;
        const raw = code.slice(q + 1, j);
        i = j + 1;
        if (!raw.startsWith('{') || !raw.includes('tweet_results')) continue;
        for (const lit of [raw, raw.replace(/\\x([0-9a-fA-F]{2})/g, '\\u00$1').replace(/\\'/g, "'")]) {
            try {
                out.push(JSON.parse(JSON.parse(`"${lit}"`)));
                break;
            } catch {
                // 照 JSON 的規則還原不了：換寫法再試，還是不行就跳過
            }
        }
    }
    return out;
}

function xTweetNodes(html) {
    const out = [];
    for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
        if (!m[1].includes('tweet_results')) continue;
        for (const root of xJsonStrings(m[1])) {
            walk(root, (o) => {
                if (o.__typename === 'Tweet' || o.__typename === 'TweetWithVisibilityResults') {
                    out.push(o);
                    return false;
                }
            });
        }
    }
    return out;
}

const unwrapX = (n) => (n && n.__typename === 'TweetWithVisibilityResults' ? n.tweet : n);

function xAuthor(t) {
    const u = t?.core?.user_results?.result;
    return str(u?.core?.screen_name) || str(u?.legacy?.screen_name);
}

function xMedia(t) {
    const list = Array.isArray(t?.media_entities2) ? t.media_entities2 : t?.legacy?.extended_entities?.media;
    return Array.isArray(list) ? list.filter((m) => m && typeof m === 'object') : [];
}

/** 圖片拿小一號的（X 的圖片伺服器照網址上的 name 給尺寸） */
const xImage = (u) => (u && !u.includes('?') ? `${u}?name=small` : u);

/** 本文：長文用完整的那份；短網址換回原本的網址；有附圖時拿掉結尾那個指向圖片的短網址 */
function xText(t) {
    const d = t.details ?? {};
    const legacy = t.legacy ?? {};
    let text = str(t.note_tweet?.note_tweet_results?.result?.text) || str(d.full_text) || str(legacy.full_text);
    const urls = [...(Array.isArray(t.url_entities) ? t.url_entities : []), ...(Array.isArray(legacy.entities?.urls) ? legacy.entities.urls : [])];
    for (const e of urls) {
        const short = str(e?.url);
        const full = str(e?.expanded_url);
        if (short.startsWith('https://t.co/') && /^https?:\/\//.test(full)) text = text.split(short).join(full);
    }
    if (xMedia(t).length > 0) text = text.replace(/\s*https:\/\/t\.co\/\w+\s*$/, '');
    return text.trim();
}

export function xTweetToPost(node, account, now = Date.now()) {
    const t = unwrapX(node);
    if (!t || typeof t !== 'object') return null;
    const id = str(t.rest_id) || str(t.legacy?.id_str);
    if (!/^\d{1,25}$/.test(id)) return null;
    const me = String(account).toLowerCase();
    const who = xAuthor(t);
    if (who.toLowerCase() !== me) return null; // 不是本人發的
    const d = t.details ?? {};
    const legacy = t.legacy ?? {};
    const replyTo = str(d.in_reply_to_screen_name) || str(legacy.in_reply_to_screen_name);
    if ((d.in_reply_to_status_id_str || legacy.in_reply_to_status_id_str) && replyTo.toLowerCase() !== me) return null; // 回別人的不算
    const at = num(d.created_at_ms) || Date.parse(str(legacy.created_at)) || timeFromXId(id, now);
    if (!Number.isFinite(at) || at <= 0 || at > now + 24 * 60 * 60_000) return null;

    let text = xText(t);
    let mediaFrom = t;
    // 轉推：內容是別人的，標清楚
    const rt = unwrapX(t.retweeted_tweet_results?.result ?? t.retweeted_status_result?.result ?? legacy.retweeted_status_result?.result);
    if (rt && typeof rt === 'object') {
        const rtWho = xAuthor(rt);
        text = `${SHARED_TAG} ${rtWho ? `@${rtWho}：` : ''}${xText(rt)}`;
        mediaFrom = rt;
    } else {
        const q = unwrapX(t.quoted_tweet_results?.result ?? legacy.quoted_status_result?.result);
        const qt = q && typeof q === 'object' ? xText(q) : '';
        if (qt) {
            const qWho = xAuthor(q);
            text += `${text ? '\n' : ''}${QUOTED_TAG} ${qWho ? `@${qWho}：` : ''}${qt}`;
        }
    }
    const media = xMedia(mediaFrom);
    const photos = media.filter((m) => m.type === 'photo').map((m) => xImage(httpsUrl(m.media_url_https))).filter(Boolean);
    const vid = media.find((m) => m.type === 'video' || m.type === 'animated_gif');
    return {
        id: `x_${id}`,
        platform: 'x',
        url: `https://x.com/${who}/status/${id}`,
        text,
        at,
        images: vid ? [] : photos.slice(0, MAX_IMAGES),
        video: !!vid,
        cover: vid ? xImage(httpsUrl(vid.media_url_https)) : '',
    };
}

export function parseXProfile(html, account, now = Date.now()) {
    const nodes = xTweetNodes(html);
    if (nodes.length === 0) {
        if (/UserUnavailable|This account doesn.t exist/.test(html)) throw new SiteError('gone', 'X 找不到這個帳號（不存在或被停權）');
        if (/protected\\?":true/.test(html)) throw new SiteError('gone', 'X 這個帳號的貼文不公開，不登入看不到');
        throw new SiteError('changed', 'X 公開頁這次沒有帶貼文（可能暫時限制沒登入的瀏覽，或改版了）');
    }
    const posts = uniqueSorted(nodes.map((n) => xTweetToPost(n, account, now)));
    if (posts.length === 0) throw new SiteError('changed', 'X 公開頁找不到這個帳號的貼文（欄位不如預期，可能改版了）');
    return posts;
}

// ── Truth Social（川普：公開存檔 trumpstruth.org 的 RSS）──────────────────
//
// 每則 <item>：<description> 是貼文的 HTML（CDATA）、<pubDate> 發文時間、<truth:originalUrl>／<truth:originalId> Truth Social 的原始網址與編號、
// <archive:postType> original／quote／repost、<archive:removed> 刪掉了沒；圖片是 <media:content url="存檔的原圖" medium="image|video">
// 裡面的 <media:thumbnail url="Truth Social 的小圖">。引用、轉發的那一篇在 <archive:reference>（內文的 <blockquote> 是它的內容）。
// 標題是內文的前面一段，只有圖片的貼文標題是「Image post from …」，所以不用標題。

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** HTML 片段 → 純文字：換行留著、標籤拿掉、&amp; 這類換回來 */
export function htmlToText(html) {
    return String(html || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|blockquote|li)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
            if (e[0] === '#') {
                const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
                return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
            }
            return ENTITIES[e.toLowerCase()] ?? m;
        })
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

const xmlTag = (block, tag) => {
    const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
    if (!m) return '';
    const v = m[1].trim();
    const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(v);
    return cdata ? cdata[1] : v;
};

/** 一則的圖片：小圖優先（Truth Social 的 small），沒有就用存檔的原圖；影片只拿封面 */
function truthMedia(block) {
    const photos = [];
    let video = null;
    const re = /<media:content\b([^>]*)>([\s\S]*?)<\/media:content>|<media:content\b([^>]*)\/>/gi;
    let m;
    while ((m = re.exec(block)) !== null) {
        const attrs = m[1] ?? m[3] ?? '';
        const inner = m[2] ?? '';
        const url = httpsUrl(/\burl="([^"]+)"/.exec(attrs)?.[1]);
        const thumb = httpsUrl(/<media:thumbnail\b[^>]*\burl="([^"]+)"/.exec(inner)?.[1]);
        const medium = /\bmedium="([^"]+)"/.exec(attrs)?.[1] ?? 'image';
        if (medium === 'video') video ??= { cover: thumb };
        else if (thumb || url) photos.push(thumb || url);
    }
    return { photos, video };
}

/** 內文 HTML 拿掉「View image」那幾段（圖片另外列） */
const dropImageLinks = (html) => String(html || '').replace(/<p>\s*<a [^>]*>\s*View (image|video)\s*<\/a>\s*<\/p>/gi, '');

/** 引用、轉發的那一篇是誰：原始網址 https://truthsocial.com/@帳號/編號 取帳號 */
function truthRefWho(ref) {
    const u = xmlTag(ref, 'archive:originalUrl');
    return /^https:\/\/truthsocial\.com\/@([A-Za-z0-9_]{1,30})\//.exec(u)?.[1] ?? '';
}

export function truthItemToPost(block, account, now = Date.now()) {
    if (xmlTag(block, 'archive:removed').toLowerCase() === 'true') return null; // 刪掉的不列
    const id = xmlTag(block, 'truth:originalId');
    if (!/^\d{1,25}$/.test(id)) return null;
    const url = xmlTag(block, 'truth:originalUrl');
    const me = String(account).toLowerCase();
    const own = /^https:\/\/truthsocial\.com\/@([A-Za-z0-9_]{1,30})\/(\d{1,25})$/.exec(url);
    if (!own || own[1].toLowerCase() !== me) return null; // 不是本人那個帳號的
    const at = Date.parse(xmlTag(block, 'pubDate'));
    if (!Number.isFinite(at) || at <= 0 || at > now + 24 * 60 * 60_000) return null;
    const kind = xmlTag(block, 'archive:postType').toLowerCase() || 'original';
    if (kind === 'reply') return null; // 回別人的不算
    const ref = /<archive:reference\b[^>]*>([\s\S]*?)<\/archive:reference>/i.exec(block)?.[1] ?? '';
    const ownBlock = ref ? block.replace(/<archive:reference\b[\s\S]*?<\/archive:reference>/i, '') : block;
    const desc = xmlTag(block, 'description');
    // 引用、轉發：內文是「自己寫的＋Quoted／Reposted 某人＋<blockquote> 那一篇」
    const cut = desc.search(/<p>\s*(Quoted|Reposted)\s+<a /i);
    const ownHtml = (cut >= 0 ? desc.slice(0, cut) : desc).replace(/<span>\s*(<br\s*\/?>)?\s*RT:\s*https?:\/\/\S+?<\/span>/gi, '');
    const quoted = /<blockquote>([\s\S]*?)<\/blockquote>/i.exec(desc)?.[1] ?? '';
    const refWho = ref ? truthRefWho(ref) : '';
    let text;
    let media;
    if (kind === 'repost') {
        // 「［分享的貼文］ @某人：內容」；那一篇只有圖片、影片時不留冒號
        const qt = htmlToText(dropImageLinks(quoted));
        text = `${SHARED_TAG}${refWho ? ` @${refWho}` : ''}${qt ? `：${qt}` : ''}`;
        media = truthMedia(ref || block);
    } else {
        text = htmlToText(dropImageLinks(ownHtml)).replace(/^RT @\S+\s*/, '');
        if (kind === 'quote') {
            const qt = htmlToText(dropImageLinks(quoted));
            if (qt) text += `${text ? '\n' : ''}${QUOTED_TAG} ${refWho ? `@${refWho}：` : ''}${qt}`;
        }
        media = truthMedia(ownBlock);
    }
    return {
        id: `truth_${id}`,
        platform: 'truth',
        url,
        text,
        at,
        images: media.video ? [] : media.photos.slice(0, MAX_IMAGES),
        video: !!media.video,
        cover: media.video?.cover || '',
    };
}

export function parseTruthFeed(xml, account, now = Date.now()) {
    const text = String(xml || '');
    if (!/<rss\b/i.test(text)) throw new SiteError('changed', 'Truth Social 的存檔這次回來的不是 RSS（可能暫時故障或改版了）');
    const items = [...text.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map((m) => m[1]);
    if (items.length === 0) throw new SiteError('changed', 'Truth Social 的存檔這次沒有任何貼文（可能暫時故障或改版了）');
    const posts = uniqueSorted(items.map((b) => truthItemToPost(b, account, now)));
    if (posts.length === 0) throw new SiteError('changed', 'Truth Social 的存檔找不到這個帳號的貼文（欄位不如預期，可能改版了）');
    return posts;
}

// ── 讀一個來源 ─────────────────────────────────────────────────────────────

/**
 * 讀一個人在一個平台的最新貼文（從新到舊）。
 * opt.seen(id)：看過了沒（臉書用：最新一篇是新的才開單篇頁補漏）；opt.deepDue：太久沒補看，照樣開單篇頁
 * 回傳 { posts, deep: 這次有沒有開單篇頁補看 }
 */
export async function readSource(platform, src, opt = {}) {
    const fetchImpl = opt.fetchImpl ?? fetch;
    const now = opt.now ?? Date.now();
    const site = PLATFORMS[platform];
    if (!site) throw new SiteError('bad', `不認得的平台：${platform}`);
    if (platform === 'x' ? !okXAccount(src.account) : platform !== 'fb' && !okAccount(src.account)) throw new SiteError('bad', `${site.name} 帳號不對：${src.account}`);
    if (platform === 'truth') {
        if (String(src.account).toLowerCase() !== TRUTH_ARCHIVE.account.toLowerCase()) throw new SiteError('bad', TRUTH_ONLY_MSG);
        const xml = await getPublicHtml(TRUTH_ARCHIVE.feed, 'truth', fetchImpl);
        return { posts: parseTruthFeed(xml, src.account, now), deep: false };
    }
    const html = await getPublicHtml(site.pageUrl(src), platform, fetchImpl);
    if (platform === 'threads') return { posts: parseThreadsProfile(html, src.account, now), deep: false };
    if (platform === 'ig') return { posts: parseInstagramProfile(html, src.account, now), deep: false };
    if (platform === 'x') return { posts: parseXProfile(html, src.account, now), deep: false };

    const { posts, actor } = parseFacebookPage(html);
    const latest = posts[0];
    const seen = opt.seen ?? (() => false);
    // 首頁只有最新一篇：它是新的、或太久沒補看（有置頂貼文時首頁那篇不會變）→ 開那一篇的單篇頁，拿「最近十篇」補漏
    if (!latest.url || (seen(latest.id) && !opt.deepDue)) return { posts, deep: false };
    try {
        if (opt.sleep) await opt.sleep(1000 + Math.floor((opt.random ?? Math.random)() * 2000));
        const html2 = await getPublicHtml(latest.url, 'fb', fetchImpl);
        return { posts: uniqueSorted([...posts, ...parseFacebookRecent(html2, actor)]), deep: true };
    } catch (e) {
        // 補看失敗不算讀不到：首頁那一篇照用
        return { posts, deep: false, deepError: e instanceof Error ? e.message : String(e) };
    }
}
