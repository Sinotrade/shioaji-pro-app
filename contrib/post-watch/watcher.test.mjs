// 名人發文偵測（偵測程式部分）：各平台公開頁的讀法、新貼文怎麼認、跨平台同一則、排程與退避、存檔、圖片轉送
// 完全不連外：網路換成假的（照網址回假頁面），時間用假時鐘。
import { describe, expect, it } from 'vitest';
import {
    PLATFORMS,
    QUOTED_TAG,
    SHARED_TAG,
    SiteError,
    TRUTH_ARCHIVE,
    getPublicHtml,
    htmlToText,
    parseFacebookPage,
    parseFacebookRecent,
    parseInstagramProfile,
    parseSourceInput,
    parseThreadsProfile,
    parseTruthFeed,
    parseXProfile,
    pkFromCode,
    readSource,
    sameSource,
    timeFromPk,
    timeFromXId,
} from './sites.mjs';
import { RULES, createImageCache, createWatcher, intervalMs, isSamePost, okPerson, textKey } from './watcher.mjs';
import { PEOPLE } from './people.mjs';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-08T10:00:00+08:00'); // 星期二，盤中

// ── 假頁面 ──────────────────────────────────────────────────────────────────
const blob = (o) => `<script type="application/json" data-sjs>${JSON.stringify(o)}</script>`;
const page = (...blobs) => `<!doctype html><html><head></head><body>${blobs.join('')}<script type="application/json">{"x":1}</script></body></html>`;

function fbStory({ id, text = '', at, actor = 'P1', photos = [], url, shared }) {
    return {
        __typename: 'Story',
        post_id: id,
        creation_time: Math.floor(at / 1000),
        comet_sections: { content: { story: { message: text ? { text } : null } } },
        actors: [{ id: actor }],
        permalink_url: url ?? `https://www.facebook.com/DieWithoutBang/posts/${id}`,
        attachments: photos.map((u, i) => ({ media: { __typename: 'Photo', id: `ph${id}_${i}`, photo_image: { uri: u } } })),
        ...(shared ? { attached_story: { message: { text: shared } } } : {}),
    };
}
const fbPage = (stories) => page(blob({ require: [[{ timeline_list_feed_units: { edges: stories.map((s) => ({ node: s })) } }]] }));
const fbSingle = (stories) => page(blob({ data: { recent_posts: { edges: stories.map((s) => ({ node: s })) } } }));

const IG_EPOCH = 1314220021721n;
const pkAt = (ms, n = 1) => String(((BigInt(ms) - IG_EPOCH) << 23n) | BigInt(n));

function thItem({ account = 'banini31', pk, code, text = '', at, reply = false, extra = [], quoted }) {
    return {
        thread_items: [
            {
                post: {
                    pk: pk ?? pkAt(at),
                    code: code ?? `C${String(at).slice(-6)}`,
                    taken_at: Math.floor(at / 1000),
                    caption: text ? { text } : null,
                    user: { username: account },
                    like_count: 3,
                    text_post_app_info: { is_reply: reply, direct_reply_count: 1, ...(quoted ? { share_info: { quoted_post: quoted } } : {}) },
                    image_versions2: { candidates: [] },
                },
            },
            ...extra.map((t) => ({ post: { code: 'X', user: { username: account }, caption: { text: t } } })),
        ],
    };
}
const thPage = (items) => page(blob({ data: { mediaData: { edges: items.map((node) => ({ node })) } } }));

function igNode({ account = 'banini31', text = '', at, n = 1, img = '', video = false, reel = false }) {
    return {
        code: `I${String(at).slice(-6)}${n}`,
        pk: pkAt(at, n),
        id: `${pkAt(at, n)}_1`,
        caption: text ? { text } : null,
        user: { username: account },
        display_uri: img,
        media_type: video ? 2 : 1,
        product_type: reel ? 'clips' : 'feed',
    };
}
const igPage = (nodes) => page(blob({ data: { xdt_timeline: { edges: nodes.map((node) => ({ node })) } } }));

// X：個人頁的貼文資料放在串流用的 <script> 裡，整份 JSON 是一個 JS 字串（跟真的頁面一樣的包法）
function xTweet({ id, account = 'banini31', text = '', at, photos = [], video = false, quoted, reply, urls = [] }) {
    return {
        __typename: 'Tweet',
        rest_id: id,
        core: { user_results: { result: { __typename: 'User', core: { screen_name: account } } } },
        details: { full_text: text, ...(at ? { created_at_ms: at } : {}), ...(reply ? { in_reply_to_status_id_str: '1', in_reply_to_screen_name: reply } : {}) },
        media_entities2: [
            ...photos.map((u) => ({ type: 'photo', media_url_https: u })),
            ...(video ? [{ type: 'video', media_url_https: 'https://pbs.twimg.com/amplify_video_thumb/1/img/v.jpg' }] : []),
        ],
        url_entities: urls,
        ...(quoted ? { quoted_tweet_results: { result: quoted } } : {}),
    };
}
function xPage(tweets, { pinned } = {}) {
    const entry = (t) => ({ entry_id: `tweet-${t.rest_id}`, content: { __typename: 'TimelineTimelineItem', content: { __typename: 'TimelineTweet', tweet_results: { result: t } } } });
    const instructions = [...(pinned ? [{ type: 'TimelinePinEntry', entry: entry(pinned) }] : []), { type: 'TimelineAddEntries', entries: tweets.map(entry) }];
    const payload = JSON.stringify({ data: { user: { result: { timeline: { timeline: { instructions } } } } } });
    return `<!doctype html><html><body><script nonce="n">($R=>$R[1].next($R[2]={kind:1,key:"k",data:${JSON.stringify(payload)}}))($R["tsr"])</script></body></html>`;
}

// ── 假網路：照網址回頁面；記下每個請求 ─────────────────────────────────────────
function makeNet() {
    const net = { calls: [], pages: new Map(), fail: new Map() };
    net.fetch = async (url) => {
        net.calls.push(url);
        const f = net.fail.get(url);
        if (f === 'throw') throw new TypeError('fetch failed');
        if (f === 'login') return { url: 'https://www.instagram.com/accounts/login/?next=x', status: 200, ok: true, text: async () => '' };
        if (typeof f === 'number') return { url, status: f, ok: false, text: async () => '' };
        const body = net.pages.get(url);
        if (body === undefined) return { url, status: 404, ok: false, text: async () => '' };
        return { url, status: 200, ok: true, text: async () => body };
    };
    return net;
}

const FB_URL = 'https://www.facebook.com/DieWithoutBang/';
const TH_URL = 'https://www.threads.com/@banini31';
const IG_URL = 'https://www.instagram.com/banini31/';

// 測試用的名單固定只有巴ZZ 一位（內建名單會增減，測試不跟著變）；內建名單本身另外驗格式
const BANINI = PEOPLE.find((p) => p.id === 'banini');

// Truth Social 公開存檔（trumpstruth.org）RSS 的一則：照 12-08 實際的長相組（description 是 CDATA 的 HTML）
const TS_THUMB = (n) => `https://static-assets-1.truthsocial.com/tmtg:prime-ts-assets/media_attachments/files/117/742/${n}/small/a${n}.jpeg`;
const TS_FULL = (n) => `https://truth-archive.us-iad-1.linodeobjects.com/attachments/${n}/a${n}.jpg`;
function truthItem({ id, text = '', html, at, kind = 'original', removed = false, account = 'realDonaldTrump', media = [], ref, pubDate }) {
    const desc = html ?? `<p>${text}</p>`;
    const mx = (list) =>
        list.map((m) => `<media:content url="${TS_FULL(m.n)}" medium="${m.video ? 'video' : 'image'}"><media:thumbnail url="${TS_THUMB(m.n)}" /></media:content>`).join('\n');
    const refXml = ref
        ? `<archive:reference type="${kind}" originalId="${ref.id}"><archive:link>https://www.trumpstruth.org/statuses/9</archive:link>` +
          `<archive:originalUrl>https://truthsocial.com/@${ref.who}/${ref.id}</archive:originalUrl><dc:creator>${ref.who} ™</dc:creator>` +
          `<archive:publishedAt>2026-12-07T00:06:54+00:00</archive:publishedAt>${mx(ref.media ?? [])}</archive:reference>`
        : '';
    return `<item>
                <title><![CDATA[${text || 'Image post from December 7, 2026'}]]></title>
                <link>https://www.trumpstruth.org/statuses/1</link>
                <description><![CDATA[${desc}]]></description>
                <dc:creator>Donald J. Trump</dc:creator>
                <guid>https://www.trumpstruth.org/statuses/1</guid>
                <pubDate>${pubDate ?? new Date(at).toUTCString()}</pubDate>
                <truth:originalUrl>https://truthsocial.com/@${account}/${id}</truth:originalUrl>
                <truth:originalId>${id}</truth:originalId>
                <archive:postType>${kind}</archive:postType>
                <archive:removed>${removed}</archive:removed>
                ${mx(media)}${refXml}
            </item>`;
}
const truthFeed = (items) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:truth="https://truthsocial.com/ns" xmlns:media="http://search.yahoo.com/mrss/"><channel><title><![CDATA[Trump’s Truth - Latest Posts]]></title>${items.join('\n')}</channel></rss>`;

function rig({ people = [BANINI], disk = new Map(), onNewPosts } = {}) {
    const net = makeNet();
    const clock = { t: T0 };
    const logs = [];
    const file = 'C:/data/custom/postwatch.json';
    const make = () =>
        createWatcher({
            file,
            people,
            fetchImpl: net.fetch,
            now: () => clock.t,
            random: () => 0,
            sleep: async () => {},
            log: (m) => logs.push(m),
            readFileJson: (f) => (disk.has(f) ? JSON.parse(disk.get(f)) : null),
            writeFileJson: (f, d) => disk.set(f, JSON.stringify(d)),
            timers: { setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1, clearTimeout: () => {} },
            ...(onNewPosts ? { onNewPosts } : {}),
        });
    const r = { net, clock, logs, disk, file, w: make() };
    r.restart = () => {
        r.w.stop();
        r.w = make();
        return r.w;
    };
    /** 時間往前走 ms，跑一輪排程，等讀完 */
    r.step = async (ms = 0) => {
        clock.t += ms;
        const n = r.w.tick();
        await r.w.idle();
        return n;
    };
    /** 一直跑到沒有要讀的（每次走 30 秒，最多 n 次） */
    r.drain = async (n = 20) => {
        for (let i = 0; i < n; i += 1) await r.step(30_000);
    };
    return r;
}

// ── 解析 ────────────────────────────────────────────────────────────────────
describe('各平台公開頁的讀法', () => {
    it('臉書粉專：讀出最新一篇的文字、時間、網址、圖；分享別人的貼文標清楚', () => {
        const html = fbPage([fbStory({ id: '111', text: '今天買了', at: T0 - 5 * MIN, photos: ['https://scontent.xx.fbcdn.net/a.jpg', 'https://scontent.xx.fbcdn.net/b.jpg'], shared: '別人寫的新聞' })]);
        const { posts, actor } = parseFacebookPage(html);
        expect(actor).toBe('P1');
        expect(posts).toHaveLength(1);
        expect(posts[0]).toMatchObject({ id: 'fb_111', platform: 'fb', at: Math.floor((T0 - 5 * MIN) / 1000) * 1000, video: false });
        expect(posts[0].text).toBe(`今天買了\n${SHARED_TAG} 別人寫的新聞`);
        expect(posts[0].images).toEqual(['https://scontent.xx.fbcdn.net/a.jpg', 'https://scontent.xx.fbcdn.net/b.jpg']);
        expect(posts[0].url).toBe('https://www.facebook.com/DieWithoutBang/posts/111');
    });

    it('臉書：Reels 網址算影片；單篇頁的「最近貼文」只留同一個粉專的', () => {
        const v = parseFacebookPage(fbPage([fbStory({ id: '5', text: 'x', at: T0, url: 'https://www.facebook.com/reel/123' })])).posts[0];
        expect(v.video).toBe(true);
        expect(v.images).toEqual([]);
        const recent = parseFacebookRecent(fbSingle([fbStory({ id: '7', text: 'a', at: T0 }), fbStory({ id: '8', text: 'b', at: T0, actor: 'OTHER' })]), 'P1');
        expect(recent.map((p) => p.id)).toEqual(['fb_7']);
    });

    it('臉書：要求登入、改版時講明原因', () => {
        const kindOf = (fn) => {
            try {
                fn();
            } catch (e) {
                return e.kind;
            }
            return null;
        };
        expect(kindOf(() => parseFacebookPage('<form id="login_form"></form>'))).toBe('login');
        expect(kindOf(() => parseFacebookPage('<html>沒有東西</html>'))).toBe('changed');
    });

    it('Threads：只收本人的主文；回別人的留言不算；同一串接著寫的接在後面；引用的標清楚', () => {
        const html = thPage([
            thItem({ text: '主文', at: T0 - 2 * MIN, extra: ['補充一句'] }),
            thItem({ text: '回留言', at: T0 - MIN, reply: true }),
            thItem({ account: 'someone', text: '別人的', at: T0 }),
            thItem({ text: '看這個', at: T0 - 3 * MIN, quoted: { caption: { text: '原文' }, user: { username: 'news' } } }),
        ]);
        const posts = parseThreadsProfile(html, 'banini31');
        expect(posts.map((p) => p.text)).toEqual(['主文\n補充一句', `看這個\n${QUOTED_TAG} @news：原文`]);
        expect(posts[0].url).toMatch(/^https:\/\/www\.threads\.com\/@banini31\/post\//);
        expect(posts[0].at).toBe(Math.floor((T0 - 2 * MIN) / 1000) * 1000);
    });

    it('IG：時間從貼文編號推；置頂的舊貼文照時間排到後面；Reels 網址', () => {
        const html = igPage([
            igNode({ text: '置頂舊文', at: T0 - 30 * 24 * HOUR, n: 1 }),
            igNode({ text: '新的', at: T0 - 10 * MIN, n: 2, img: 'https://scontent.cdninstagram.com/x.jpg' }),
            igNode({ text: '影片', at: T0 - 20 * MIN, n: 3, video: true, reel: true, img: 'https://scontent.cdninstagram.com/v.jpg' }),
        ]);
        const posts = parseInstagramProfile(html, 'banini31', T0);
        expect(posts.map((p) => p.text)).toEqual(['新的', '影片', '置頂舊文']);
        expect(Math.abs(posts[0].at - (T0 - 10 * MIN))).toBeLessThan(1000);
        expect(posts[0].images).toEqual(['https://scontent.cdninstagram.com/x.jpg']);
        expect(posts[1]).toMatchObject({ video: true, cover: 'https://scontent.cdninstagram.com/v.jpg', images: [] });
        expect(posts[1].url).toMatch(/^https:\/\/www\.instagram\.com\/reel\//);
    });

    it('X：置頂＋最新幾篇；引用標清楚、短網址換回來、圖拿小一號；回覆別人的、別人的不收；沒有時間從編號推', () => {
        const idTime = '2130110790514749935';
        const html = xPage(
            [
                xTweet({ id: '2130110790514749931', text: '看好這檔 https://t.co/abc', at: T0 - HOUR, urls: [{ url: 'https://t.co/abc', expanded_url: 'https://example.com/a' }], photos: ['https://pbs.twimg.com/media/A.jpg'] }),
                xTweet({ id: '2130110790514749932', text: '我同意', at: T0 - 2 * HOUR, quoted: xTweet({ id: '2130000000000000001', account: 'someone', text: '原文在這', at: T0 - 3 * HOUR }) }),
                xTweet({ id: '2130110790514749933', text: '@someone 回你', at: T0 - 30 * MIN, reply: 'someone' }),
                xTweet({ id: '2130110790514749934', account: 'other', text: '別人的', at: T0 - 10 * MIN }),
                xTweet({ id: idTime, text: '影片在這 https://t.co/vid', video: true }),
            ],
            { pinned: xTweet({ id: '2125797463047258119', text: '置頂的舊文', at: T0 - 12 * 24 * HOUR }) },
        );
        const posts = parseXProfile(html, 'BANINI31', T0);
        expect(posts.map((p) => [p.id, p.text])).toEqual([
            [`x_${idTime}`, '影片在這'],
            ['x_2130110790514749931', '看好這檔 https://example.com/a'],
            ['x_2130110790514749932', `我同意\n${QUOTED_TAG} @someone：原文在這`],
            ['x_2125797463047258119', '置頂的舊文'],
        ]);
        expect(posts[0]).toMatchObject({ platform: 'x', video: true, images: [], cover: 'https://pbs.twimg.com/amplify_video_thumb/1/img/v.jpg?name=small', at: timeFromXId(idTime, T0) });
        expect(posts[1]).toMatchObject({ url: 'https://x.com/banini31/status/2130110790514749931', images: ['https://pbs.twimg.com/media/A.jpg?name=small'], at: T0 - HOUR });
        expect(timeFromXId(idTime, T0)).toBe(Number((BigInt(idTime) >> 22n) + 1288834974657n));
        expect(timeFromXId('12', T0)).toBeNull();
        // 沒帶貼文：不存在、不公開、其他（可能被限制或改版）各自講明
        expect(() => parseXProfile('<html>"UserUnavailable"</html>', 'a', T0)).toThrow('X 找不到這個帳號');
        expect(() => parseXProfile('<html>{\\"protected\\":true}</html>', 'a', T0)).toThrow('不公開');
        expect(() => parseXProfile('<html></html>', 'a', T0)).toThrow('沒有帶貼文');
    });

    it('X：被轉去登入頁算要求登入；讀一個 X 來源走個人頁', async () => {
        const toLogin = async () => ({ url: 'https://x.com/i/flow/login?redirect_after_login=%2Fbanini31', status: 200, ok: true, text: async () => '' });
        await expect(getPublicHtml('https://x.com/banini31', 'x', toLogin)).rejects.toMatchObject({ kind: 'login' });
        const net = makeNet();
        net.pages.set('https://x.com/banini31', xPage([xTweet({ id: '2130110790514749931', text: '哈囉', at: T0 - MIN })]));
        const res = await readSource('x', { platform: 'x', account: 'banini31' }, { fetchImpl: net.fetch, now: T0 });
        expect(res.posts.map((p) => p.text)).toEqual(['哈囉']);
        await expect(readSource('x', { platform: 'x', account: 'bad.name' }, { fetchImpl: net.fetch, now: T0 })).rejects.toMatchObject({ kind: 'bad' });
    });

    it('貼文編號與代碼互換、推出來不合理的時間不收', () => {
        const pk = pkAt(T0);
        expect(timeFromPk(pk, T0)).toBe(T0);
        expect(timeFromPk('123', T0)).toBeNull();
        expect(timeFromPk(pkAt(T0 + 3 * 24 * HOUR), T0)).toBeNull();
        expect(pkFromCode('B')).toBe('1');
        expect(pkFromCode('a*')).toBeNull();
    });

    it('開公開頁：要求登入、429、404、網域不對、連不上，各自講明原因', async () => {
        const net = makeNet();
        net.fail.set(IG_URL, 'login');
        await expect(getPublicHtml(IG_URL, 'ig', net.fetch)).rejects.toMatchObject({ kind: 'login' });
        net.fail.set(IG_URL, 429);
        await expect(getPublicHtml(IG_URL, 'ig', net.fetch)).rejects.toMatchObject({ kind: 'rate' });
        net.fail.set(IG_URL, 404);
        await expect(getPublicHtml(IG_URL, 'ig', net.fetch)).rejects.toMatchObject({ kind: 'gone' });
        net.fail.set(IG_URL, 'throw');
        await expect(getPublicHtml(IG_URL, 'ig', net.fetch)).rejects.toMatchObject({ kind: 'net' });
        await expect(getPublicHtml('https://evil.example.com/', 'ig', net.fetch)).rejects.toMatchObject({ kind: 'bad' });
        const away = async (url) => ({ url: 'https://other.example.com/', status: 200, ok: true, text: async () => '' });
        await expect(getPublicHtml(IG_URL, 'ig', away)).rejects.toMatchObject({ kind: 'changed' });
        expect(new SiteError('net', 'x')).toBeInstanceOf(Error);
    });

    it('臉書：最新一篇是新的才開單篇頁補漏（隔 1～3 秒）；看過了就只讀首頁', async () => {
        const net = makeNet();
        const latest = fbStory({ id: '20', text: '最新', at: T0 });
        net.pages.set(FB_URL, fbPage([latest]));
        net.pages.set(latest.permalink_url, fbSingle([fbStory({ id: '19', text: '前一篇', at: T0 - HOUR }), fbStory({ id: '99', text: '別人', at: T0, actor: 'X' })]));
        const waits = [];
        const r1 = await readSource('fb', { platform: 'fb', url: FB_URL }, { fetchImpl: net.fetch, seen: () => false, sleep: async (ms) => waits.push(ms), random: () => 0.5 });
        expect(r1.deep).toBe(true);
        expect(r1.posts.map((p) => p.id)).toEqual(['fb_20', 'fb_19']);
        expect(waits[0]).toBeGreaterThanOrEqual(1000);
        expect(waits[0]).toBeLessThanOrEqual(3000);
        net.calls.length = 0;
        const r2 = await readSource('fb', { platform: 'fb', url: FB_URL }, { fetchImpl: net.fetch, seen: () => true, deepDue: false });
        expect(r2.deep).toBe(false);
        expect(net.calls).toEqual([FB_URL]);
    });

    it('名單：格式不對的不收（網址、帳號）', () => {
        expect(PEOPLE.every(okPerson)).toBe(true);
        expect(okPerson({ id: 'a', name: 'A', sources: [{ platform: 'ig', account: 'bad/../x' }] })).toBe(false);
        expect(okPerson({ id: 'a', name: 'A', sources: [{ platform: 'fb', url: 'http://www.facebook.com/x' }] })).toBe(false);
        expect(okPerson({ id: 'A B', name: 'A', sources: [{ platform: 'ig', account: 'ok' }] })).toBe(false);
        expect(PLATFORMS.threads.pageUrl({ account: 'banini31' })).toBe(TH_URL);
        // X 帳號照 X 的規則（不能有點）
        expect(okPerson({ id: 'a', name: 'A', sources: [{ platform: 'x', account: 'dr.agree88' }] })).toBe(false);
        expect(okPerson({ id: 'a', name: 'A', sources: [{ platform: 'x', account: 'CathieDWood' }] })).toBe(true);
    });

    it('內建名單：代號、名字不重複；每人有分組、介紹；同一個帳號不出現在兩個人；介紹不寫投資評價', () => {
        expect(PEOPLE.length).toBeGreaterThanOrEqual(15);
        expect(new Set(PEOPLE.map((p) => p.id)).size).toBe(PEOPLE.length);
        expect(new Set(PEOPLE.map((p) => p.name)).size).toBe(PEOPLE.length);
        expect(PEOPLE.every((p) => !p.id.startsWith('u-'))).toBe(true); // u- 留給自己新增的
        for (const p of PEOPLE) {
            expect(['台灣財經', '國際']).toContain(p.group);
            expect(p.intro.length).toBeGreaterThan(0);
            expect(Array.from(p.intro).length).toBeLessThanOrEqual(40);
            expect(p.intro).not.toMatch(/反指標|神準|必看|推薦買|報明牌|穩賺|保證/);
            // 同一個人每個平台最多一個帳號
            expect(new Set(p.sources.map((s) => s.platform)).size).toBe(p.sources.length);
        }
        const keys = PEOPLE.flatMap((p) => p.sources.map((s) => `${s.platform}:${String(s.url ?? s.account).toLowerCase()}`));
        expect(new Set(keys).size).toBe(keys.length);
        // 分組照名單裡第一次出現的順序：台灣財經在前、國際在後，中間不穿插
        const order = PEOPLE.map((p) => p.group).filter((g, i, a) => a.indexOf(g) === i);
        expect(order).toEqual(['台灣財經', '國際']);
        expect(PEOPLE.findIndex((p) => p.group === '國際')).toBe(PEOPLE.filter((p) => p.group === '台灣財經').length);
    });

    it('內建名單的分組交給畫面；自己新增的沒有分組', () => {
        const r = rig({ people: PEOPLE.slice(0, 2).concat(PEOPLE.find((p) => p.group === '國際')) });
        const v = r.w.view();
        expect(v.people.map((p) => p.group)).toEqual(['台灣財經', '台灣財經', '國際']);
    });
});

// ── 同一則貼文發在不同平台 ──────────────────────────────────────────────────────
describe('Truth Social（川普，讀公開存檔的 RSS）', () => {
    const feed = truthFeed([
        truthItem({ id: '117746495643766092', html: '<p>Isn’t it ironic &amp; sad?<br />Second line</p>', at: T0 - 10 * MIN, pubDate: 'Tue, 08 Dec 2026 01:50:00 +0000' }),
        truthItem({
            id: '117742648528826842',
            html: '<p></p><p><a href="https://truth-archive.us-iad-1.linodeobjects.com/attachments/1/a.jpg">View image</a></p>',
            at: T0 - 2 * HOUR,
            media: [{ n: 1 }, { n: 2 }],
        }),
        truthItem({
            id: '117743183635170489',
            kind: 'quote',
            html: '<p><span><br />RT: https://truthsocial.com/users/abc_1/statuses/117742109645214051</span>Great!!!</p><p>Quoted <a href="https://www.trumpstruth.org/statuses/43889">abc ™</a></p><blockquote><p>LOSER</p><p><a href="x">View image</a></p></blockquote>',
            at: T0 - 3 * HOUR,
            ref: { who: 'abc_1', id: '117742109645214051', media: [{ n: 3 }] },
        }),
        truthItem({
            id: '117743177016321593',
            kind: 'repost',
            text: 'RT @abc_1',
            html: '<p>RT <span class="h-card"><a href="https://truthsocial.com/@abc_1" rel="nofollow">@<span>abc_1</span></a></span></p><p>Reposted <a href="https://www.trumpstruth.org/statuses/43887">abc ™</a></p><blockquote><p>Big news</p><p><a href="y">View image</a></p></blockquote>',
            at: T0 - 4 * HOUR,
            ref: { who: 'abc_1', id: '117742708759065999', media: [{ n: 4 }] },
        }),
        truthItem({ id: '117740000000000001', text: 'A video', at: T0 - 5 * HOUR, media: [{ n: 5, video: true }] }),
        truthItem({ id: '117740000000000002', text: '刪掉的', at: T0 - 6 * HOUR, removed: true }),
        truthItem({ id: '117740000000000003', text: '別人的帳號', at: T0 - 6 * HOUR, account: 'someone' }),
        truthItem({ id: '117740000000000004', text: '回覆別人', at: T0 - 6 * HOUR, kind: 'reply' }),
    ]);

    it('原文、只有圖片、引用、轉發、影片都讀得出來；刪掉的、別人的、回覆不列；網址是 Truth Social 的原始網址', () => {
        const posts = parseTruthFeed(feed, 'realDonaldTrump', T0);
        expect(posts.map((p) => p.id)).toEqual(['truth_117746495643766092', 'truth_117742648528826842', 'truth_117743183635170489', 'truth_117743177016321593', 'truth_117740000000000001']);
        expect(posts[0]).toMatchObject({
            platform: 'truth',
            url: 'https://truthsocial.com/@realDonaldTrump/117746495643766092',
            text: 'Isn’t it ironic & sad?\nSecond line',
            at: Date.parse('2026-12-08T01:50:00Z'),
            images: [],
            video: false,
        });
        expect(posts[1]).toMatchObject({ text: '', images: [TS_THUMB(1), TS_THUMB(2)] }); // 只有圖片：用 Truth Social 的小圖
        expect(posts[2].text).toBe(`Great!!!\n${QUOTED_TAG} @abc_1：LOSER`); // 引用：自己寫的＋被引用的那篇；圖片是被引用那篇的，不列
        expect(posts[2].images).toEqual([]);
        expect(posts[3]).toMatchObject({ text: `${SHARED_TAG} @abc_1：Big news`, images: [TS_THUMB(4)] }); // 轉發：內容是別人的，圖也是
        expect(posts[4]).toMatchObject({ video: true, images: [], cover: TS_THUMB(5) });
        // 轉發的那一篇只有圖片：不留冒號
        const onlyImg = truthItem({
            id: '117743166096366678',
            kind: 'repost',
            html: '<p>RT <span class="h-card"><a href="https://truthsocial.com/@HBTX8">@<span>HBTX8</span></a></span></p><p>Reposted <a href="z">HB ™</a></p><blockquote><p></p><p><a href="y">View image</a></p></blockquote>',
            at: T0 - HOUR,
            ref: { who: 'HBTX8', id: '117740000000000009', media: [{ n: 6 }] },
        });
        expect(parseTruthFeed(truthFeed([onlyImg]), 'realDonaldTrump', T0)[0]).toMatchObject({ text: `${SHARED_TAG} @HBTX8`, images: [TS_THUMB(6)] });
        // 帳號大小寫不同也算本人
        expect(parseTruthFeed(feed, 'realdonaldtrump', T0)).toHaveLength(5);
    });

    it('存檔壞掉：不是 RSS、沒有貼文、找不到本人 → 改版或故障的錯', () => {
        expect(() => parseTruthFeed('<!DOCTYPE html><html>Attention Required</html>', 'realDonaldTrump', T0)).toThrow(SiteError);
        expect(() => parseTruthFeed(truthFeed([]), 'realDonaldTrump', T0)).toThrow(/沒有任何貼文/);
        expect(() => parseTruthFeed(truthFeed([truthItem({ id: '1', text: 'x', at: T0, account: 'other' })]), 'realDonaldTrump', T0)).toThrow(/找不到這個帳號/);
    });

    it('只有川普讀得到：讀存檔的 RSS（一次請求）；別的帳號、自己新增時填 Truth Social 都講明原因', async () => {
        const net = makeNet();
        net.pages.set(TRUTH_ARCHIVE.feed, feed);
        const r = await readSource('truth', { platform: 'truth', account: 'realDonaldTrump' }, { fetchImpl: net.fetch, now: T0 });
        expect(r.posts).toHaveLength(5);
        expect(net.calls).toEqual([TRUTH_ARCHIVE.feed]);
        await expect(readSource('truth', { platform: 'truth', account: 'someone' }, { fetchImpl: net.fetch, now: T0 })).rejects.toMatchObject({ kind: 'bad' });
        expect(net.calls).toHaveLength(1);
        expect(parseSourceInput('truth', '')).toEqual({ ok: true, source: null });
        expect(parseSourceInput('truth', '@realDonaldTrump').ok).toBe(false);
        const wrong = parseSourceInput('x', 'https://truthsocial.com/@realDonaldTrump');
        expect(wrong.ok).toBe(false);
        expect(wrong.error).toContain('只有內建的川普讀得到');
        expect(htmlToText('<p>a &lt;b&gt; &#39;c&#39; &#x4E2D;</p><p>d</p>')).toBe("a <b> 'c' 中\nd");
    });

    it('偵測流程：川普勾了就讀存檔；新增表單不放 Truth 那一格；Truth Social 的圖片可以轉送', async () => {
        const trump = { id: 'trump', name: '川普', sources: [{ platform: 'truth', account: 'realDonaldTrump' }] };
        const r = rig({ people: [BANINI, trump] });
        r.net.pages.set(TRUTH_ARCHIVE.feed, feed);
        expect(r.w.view().platforms.map((p) => p.id)).toEqual(['fb', 'threads', 'ig', 'x']);
        r.w.start();
        r.w.select(['trump']);
        await r.drain(4);
        const got = r.w.feed(0).posts.filter((p) => p.person === 'trump');
        expect(got.length).toBeGreaterThan(0);
        expect(got.every((p) => p.platform === 'truth' && p.initial)).toBe(true); // 剛勾選：勾選前的、不通知
        expect(r.w.imageAllowed(TS_THUMB(1))).toBe(true);
        expect(r.w.imageAllowed('https://static-assets-1.truthsocial.com/other.jpg')).toBe(false);
        expect(r.w.imageAllowed('https://truthsocial.com/a.jpg')).toBe(false);
    });
});

describe('跨平台同一則', () => {
    const P = (platform, text, at = T0) => ({ platform, text, at });
    it('文字一樣或幾乎一樣、12 小時內、不同平台才算同一則', () => {
        expect(isSamePost(P('fb', '今天大盤不好，我又賠了'), P('ig', '今天大盤不好，我又賠了 https://x.y'))).toBe(true);
        expect(isSamePost(P('fb', '今天大盤不好，我又賠了'), P('fb', '今天大盤不好，我又賠了'))).toBe(false);
        expect(isSamePost(P('fb', '今天大盤不好，我又賠了'), P('ig', '今天大盤不好，我又賠了', T0 + 13 * HOUR))).toBe(false);
        expect(isSamePost(P('fb', '我錯了'), P('threads', '我錯了', T0 + 2 * HOUR))).toBe(false); // 短句只認一小時內
        expect(isSamePost(P('fb', '我錯了'), P('threads', '我錯了', T0 + 30 * MIN))).toBe(true);
        expect(isSamePost(P('fb', '這是一段夠長的文字用來比對看看'), P('ig', '這是一段夠長的文字用來比對看看，後面多寫一些'))).toBe(true);
        expect(isSamePost(P('fb', ''), P('ig', ''))).toBe(false); // 沒有文字的不比
        expect(textKey(`我的看法\n${SHARED_TAG} 別人寫的`)).toBe('我的看法');
    });
});

// ── 排程與新貼文 ────────────────────────────────────────────────────────────────
describe('偵測流程', () => {
    // 沒給的平台放一篇 40 天前的舊文（帳號照常有貼文，只是都很舊）
    const OLD = T0 - 40 * 24 * HOUR;
    function seedBanini(r, { fb = [], th = [], ig = [] } = {}) {
        const fbs = fb.length ? fb : [fbStory({ id: '1', text: '很舊的臉書', at: OLD })];
        r.net.pages.set(FB_URL, fbPage(fbs));
        for (const s of fbs) if (!r.net.pages.has(s.permalink_url)) r.net.pages.set(s.permalink_url, fbSingle([]));
        r.net.pages.set(TH_URL, thPage(th.length ? th : [thItem({ text: '很舊的串文', at: OLD, code: 'OLDTH' })]));
        r.net.pages.set(IG_URL, igPage(ig.length ? ig : [igNode({ text: '很舊的照片', at: OLD, n: 9 })]));
    }
    const byTime = (posts) => [...posts].sort((a, b) => a.at - b.at);

    it('AI 解讀的接口：新貼文（不是勾選前的）通知一次；結果掛上去會換版號、網頁拿得到；重開時「解讀中」的清掉', async () => {
        const got = [];
        const r = rig({ onNewPosts: (posts) => got.push(posts.map((p) => p.text)) });
        seedBanini(r);
        r.w.start();
        r.w.select(['banini']);
        await r.drain(4);
        expect(got).toEqual([]); // 勾選前的不算新貼文
        r.net.pages.set(TH_URL, thPage([thItem({ text: '剛剛發的', at: T0 + 20 * MIN, code: 'NEW1' }), thItem({ text: '很舊的串文', at: OLD, code: 'OLDTH' })]));
        await r.step(20 * MIN);
        await r.drain(2);
        expect(got).toEqual([['剛剛發的']]);
        const p = r.w.feed(0).posts.find((x) => x.text === '剛剛發的');
        const info = r.w.postInfo(p.key);
        expect(info).toMatchObject({ name: '巴ZZ', intro: BANINI.intro });
        expect(r.w.postInfo(99999)).toBeNull();
        const seq = r.w.feed(0).seq;
        expect(r.w.setPostAi(p.key, { state: 'pending', at: T0 })).toBe(true);
        expect(r.w.feed(seq).posts.map((x) => x.key)).toEqual([p.key]); // 換了版號：網頁下一次就拿到
        // 翻譯：一樣掛在貼文上（tr）、換版號
        const seq2 = r.w.feed(0).seq;
        expect(r.w.setPostTr(p.key, { state: 'pending', at: T0 })).toBe(true);
        expect(r.w.feed(seq2).posts.map((x) => x.key)).toEqual([p.key]);
        expect(r.w.setPostTr(99999, { state: 'pending', at: T0 })).toBe(false);
        r.w.stop();
        const w2 = r.restart();
        expect(w2.feed(0).posts.find((x) => x.key === p.key).ai).toBeUndefined(); // 上次還在解讀的拿掉
        expect(w2.feed(0).posts.find((x) => x.key === p.key).tr).toBeUndefined(); // 上次還在翻譯的也拿掉
        expect(w2.setPostAi(p.key, { state: 'done', text: '重點', at: T0 })).toBe(true);
        expect(w2.setPostTr(p.key, { state: 'done', text: '譯文', at: T0 })).toBe(true);
        w2.stop();
        const w3 = r.restart();
        expect(w3.feed(0).posts.find((x) => x.key === p.key).ai).toMatchObject({ state: 'done', text: '重點' }); // 解讀好的留著
        expect(w3.feed(0).posts.find((x) => x.key === p.key).tr).toMatchObject({ state: 'done', text: '譯文' }); // 翻好的也留著
        // 通知的人自己出錯，不影響偵測
        const r2 = rig({ onNewPosts: () => { throw new Error('boom'); } });
        seedBanini(r2);
        r2.w.start();
        r2.w.select(['banini']);
        await r2.drain(4);
        r2.net.pages.set(TH_URL, thPage([thItem({ text: '又一篇', at: T0 + 20 * MIN, code: 'NEW2' })]));
        await r2.step(20 * MIN);
        await r2.drain(2);
        expect(r2.w.feed(0).posts.some((x) => x.text === '又一篇')).toBe(true);
        expect(r2.logs.some((m) => m.includes('新貼文的後續處理失敗：boom'))).toBe(true);
    });

    it('剛勾選：第一次讀只把最近的列出來、標成勾選前的；同一則在三個平台併成一篇', async () => {
        const r = rig();
        seedBanini(r, {
            fb: [fbStory({ id: '10', text: '同一段話發三個地方喔', at: T0 - HOUR })],
            th: [thItem({ text: '同一段話發三個地方喔', at: T0 - HOUR + 60_000 }), thItem({ text: 'Threads 才有的', at: T0 - 2 * HOUR })],
            ig: [igNode({ text: '同一段話發三個地方喔', at: T0 - HOUR + 120_000, img: 'https://scontent.cdninstagram.com/a.jpg' })],
        });
        r.w.start();
        r.w.select(['banini']);
        await r.drain(4);
        const posts = byTime(r.w.feed(0).posts);
        expect(posts.map((p) => [p.platform, p.text, p.initial])).toEqual([
            ['threads', 'Threads 才有的', true],
            ['fb', '同一段話發三個地方喔', true],
        ]);
        const merged = posts[1];
        expect(merged.also.map((a) => a.platform)).toEqual(['threads', 'ig']);
        expect(merged.images).toEqual(['https://scontent.cdninstagram.com/a.jpg']); // 臉書那篇沒圖，借 IG 的
        expect(r.w.view().people[0].sources.map((s) => s.state)).toEqual(['ok', 'ok', 'ok']);
    });

    it('之後讀到沒看過的才算新的；後到的平台併進去時 rev 變大、網頁拿得到', async () => {
        const r = rig();
        seedBanini(r, { fb: [fbStory({ id: '10', text: '舊的一篇', at: T0 - HOUR })] });
        r.w.start();
        r.w.select(['banini']);
        await r.drain(4);
        const seq0 = r.w.feed(0).seq;
        const fresh = fbStory({ id: '11', text: '剛發的新貼文，大家好', at: T0 + 9 * MIN });
        r.net.pages.set(FB_URL, fbPage([fresh]));
        r.net.pages.set(fresh.permalink_url, fbSingle([]));
        await r.step(11 * MIN);
        await r.drain(2);
        let feed = r.w.feed(seq0);
        expect(feed.posts.map((p) => [p.id, p.initial])).toEqual([['fb_11', false]]);
        const key = feed.posts[0].key;
        r.net.pages.set(TH_URL, thPage([thItem({ text: '剛發的新貼文，大家好', at: T0 + 10 * MIN })]));
        await r.step(11 * MIN);
        await r.drain(2);
        feed = r.w.feed(feed.seq);
        expect(feed.posts).toHaveLength(1);
        expect(feed.posts[0]).toMatchObject({ key, also: [{ platform: 'threads' }] });
        expect(feed.posts[0].rev).toBeGreaterThan(key);
    });

    it('超過 24 小時的、一次超過 6 篇的部分只記成看過', async () => {
        const r = rig();
        seedBanini(r, { th: [thItem({ text: '原本就有', at: T0 - 5 * HOUR })] });
        r.w.start();
        r.w.select(['banini']);
        await r.drain(4);
        const seq0 = r.w.feed(0).seq;
        const many = Array.from({ length: 9 }, (_, i) => thItem({ text: `第${i}篇內容不一樣${'字'.repeat(i)}`, at: T0 + i * MIN, code: `N${i}` }));
        r.net.pages.set(TH_URL, thPage([...many, thItem({ text: '一天多前的', at: T0 - 25 * HOUR, code: 'OLD' })]));
        await r.step(11 * MIN);
        await r.drain(2);
        const got = r.w.feed(seq0).posts;
        expect(got).toHaveLength(RULES.NEW_MAX_PER_READ);
        expect(got.every((p) => !p.initial)).toBe(true);
        expect(got.some((p) => p.text === '一天多前的')).toBe(false);
        // 再讀一次同樣的頁面：全部看過了，不會再列
        await r.step(11 * MIN);
        await r.drain(2);
        expect(r.w.feed(seq0).posts).toHaveLength(RULES.NEW_MAX_PER_READ);
    });

    it('讀不到：退避加倍；連續第 3 次記提醒、恢復再記一則；被要求登入時同平台的人一起停', async () => {
        const two = [BANINI, { id: 'other', name: '另一位', sources: [{ platform: 'ig', account: 'other_one' }] }];
        const r = rig({ people: two });
        seedBanini(r);
        r.net.pages.set('https://www.instagram.com/other_one/', igPage([igNode({ account: 'other_one', text: '舊', at: OLD, n: 3 })]));
        r.net.fail.set(IG_URL, 'login');
        r.w.start();
        r.w.select(['banini', 'other']);
        await r.drain(4);
        const igCalls = () => r.net.calls.filter((u) => u.includes('instagram.com')).length;
        expect(igCalls()).toBe(1); // 第一個被要求登入，整個 IG 停下來，另一位沒有去讀
        const v = r.w.view();
        expect(v.people[0].sources[2]).toMatchObject({ state: 'err', fails: 1 });
        expect(v.people[1].sources[0].state).toBe('cool');
        expect(v.people[1].sources[0].error).toContain('要求登入');
        // 第 2、3 次（每次退避更久）
        for (let i = 0; i < 2; i += 1) {
            await r.step(7 * HOUR);
            await r.drain(3);
        }
        const fails = r.w.view().people[0].sources[2].fails;
        expect(fails).toBeGreaterThanOrEqual(3);
        const downs = r.w.feed(0).alerts.filter((a) => a.kind === 'down');
        expect(downs).toHaveLength(1);
        expect(downs[0]).toMatchObject({ person: 'banini', platform: 'ig', fails: 3 });
        r.net.fail.delete(IG_URL);
        r.net.pages.set(IG_URL, igPage([igNode({ text: '恢復了', at: T0 })]));
        await r.step(7 * HOUR);
        await r.drain(3);
        const ups = r.w.feed(0).alerts.filter((a) => a.kind === 'up');
        expect(ups).toHaveLength(1);
        expect(r.logs.some((m) => m.includes('讀不到'))).toBe(true);
    });

    it('臉書被擋：整個臉書停、自動放慢一級並記在存檔（重開還在、不會一開就又去讀）；同一段被擋不重複放慢；最多兩級；一整天沒被擋才減半', async () => {
        const DAY = 24 * HOUR;
        const OTHER_FB = 'https://www.facebook.com/otherpage/';
        const other = { id: 'other', name: '另一位', sources: [{ platform: 'fb', url: OTHER_FB }] };
        const r = rig({ people: [BANINI, other] });
        seedBanini(r);
        const okBanini = r.net.pages.get(FB_URL);
        const otherStory = fbStory({ id: '77', text: '另一位的舊貼文', at: OLD, url: 'https://www.facebook.com/otherpage/posts/77' });
        const okOther = fbPage([otherStory]);
        r.net.pages.set(OTHER_FB, okOther);
        r.net.pages.set(otherStory.permalink_url, fbSingle([]));
        const LOGIN = '<!doctype html><html><body><form id="login_form"></form></body></html>';
        const block = (on) => {
            r.net.pages.set(FB_URL, on ? LOGIN : okBanini);
            r.net.pages.set(OTHER_FB, on ? LOGIN : okOther);
        };
        const fbCalls = () => r.net.calls.filter((u) => u === FB_URL || u === OTHER_FB).length;
        const iv = () => r.w.view().interval;
        const fbStates = () => r.w.view().people.flatMap((p) => p.sources.filter((x) => x.platform === 'fb').map((x) => x.state));
        r.w.start();
        r.w.select(['banini', 'other']);
        await r.drain(4);
        expect(fbStates()).toEqual(['ok', 'ok']);
        // 兩個臉書：每個來源分 3 分 × 2 ＝ 6 分，比盤中 10 分短，照 10 分
        expect(iv().current.fb).toBe(10 * MIN);
        expect(iv().slow).toEqual({});

        // 被要求登入：先讀的那個被擋、另一個不去讀（整個臉書停）；放慢一級：3 分 × 2 個 × 2 倍 ＝ 12 分
        block(true);
        const n0 = fbCalls();
        await r.step(11 * MIN);
        await r.drain(4);
        expect(fbCalls()).toBe(n0 + 1);
        expect(fbStates().sort()).toEqual(['cool', 'err']);
        expect(iv()).toMatchObject({ slow: { fb: 1 }, current: { fb: 12 * MIN }, byLoad: { fb: 10 * MIN } });
        expect(r.logs.filter((m) => m.includes('FB 被擋，之後自動放慢（每個追蹤的來源至少分到 6 分鐘）'))).toHaveLength(1);

        // 重開：放慢與被擋都還在，臉書照樣等（Threads、IG 照讀）
        r.restart().start();
        await r.step(5 * MIN);
        expect(fbCalls()).toBe(n0 + 1);
        expect(fbStates()).toEqual(['cool', 'cool']);
        expect(iv().slow).toEqual({ fb: 1 });

        // 擋還沒解除（同一段被擋）：退避加倍，不再多放慢
        await r.step(15 * MIN);
        await r.drain(2);
        expect(fbCalls()).toBe(n0 + 2);
        expect(iv().slow).toEqual({ fb: 1 });

        // 解除：讀得到就恢復；還沒過一天，放慢照舊
        block(false);
        await r.step(40 * MIN);
        await r.drain(2);
        expect(fbCalls()).toBe(n0 + 4);
        expect(fbStates()).toEqual(['ok', 'ok']);
        expect(iv().slow).toEqual({ fb: 1 });

        // 又被擋（新的一段）：再放慢一級（4 倍：24 分）；再一段也不會超過兩級
        block(true);
        await r.step(30 * MIN);
        await r.drain(2);
        expect(iv()).toMatchObject({ slow: { fb: 2 }, current: { fb: 24 * MIN } });
        block(false);
        await r.step(40 * MIN);
        await r.drain(2);
        block(true);
        await r.step(40 * MIN);
        await r.drain(2);
        expect(iv().slow).toEqual({ fb: 2 });
        expect(r.logs.filter((m) => m.includes('被擋，之後自動放慢'))).toHaveLength(2);

        // 一整天沒再被擋：讀到時減半一次，再一天取消
        block(false);
        await r.step(DAY + HOUR);
        expect(iv().slow).toEqual({ fb: 1 });
        await r.step(DAY + HOUR);
        expect(iv().slow).toEqual({});
        expect(r.logs.filter((m) => m.includes('一整天沒被擋'))).toHaveLength(2);
    });

    it('存檔裡的放慢與被擋：格式不對的不收；被擋還沒過的照樣等、寫原因', () => {
        const disk = new Map([
            [
                'C:/data/custom/postwatch.json',
                JSON.stringify({
                    selected: ['banini'],
                    slow: { fb: { level: 9, at: T0 }, ig: { level: 1, at: 'x' }, threads: { level: 1, at: T0 }, zz: { level: 1, at: T0 } },
                    cool: { fb: { until: T0 + HOUR, fails: 2, reason: 'Facebook 要求登入' }, x: { until: 'soon', fails: 1 }, ig: { until: T0 + HOUR, fails: 0 } },
                }),
            ],
        ]);
        const r = rig({ disk });
        expect(r.w.view().interval.slow).toEqual({ threads: 1 });
        const src = (pf) => r.w.view().people[0].sources.find((x) => x.platform === pf);
        expect(src('fb')).toMatchObject({ state: 'cool', nextAt: T0 + HOUR, error: 'Facebook 要求登入' });
        expect(src('ig').state).toBe('wait');
    });

    it('同一個平台一次只讀一個帳號、兩個請求至少隔 15 秒', async () => {
        const two = [
            { id: 'a', name: 'A', sources: [{ platform: 'threads', account: 'aaa' }] },
            { id: 'b', name: 'B', sources: [{ platform: 'threads', account: 'bbb' }] },
        ];
        const r = rig({ people: two });
        r.net.pages.set('https://www.threads.com/@aaa', thPage([thItem({ account: 'aaa', text: 'a', at: T0 })]));
        r.net.pages.set('https://www.threads.com/@bbb', thPage([thItem({ account: 'bbb', text: 'b', at: T0 })]));
        r.w.start();
        r.w.select(['a', 'b']);
        expect(await r.step(5000)).toBe(1);
        expect(await r.step(5000)).toBe(0); // 才隔 5 秒
        expect(await r.step(RULES.SITE_GAP_MS)).toBe(1);
        expect(r.net.calls).toEqual(['https://www.threads.com/@aaa', 'https://www.threads.com/@bbb']);
    });

    it('IG 至少隔 20 分鐘；盤中每 10 分、凌晨每 30 分、週末每 15 分', () => {
        expect(intervalMs('fb', T0)).toBe(10 * MIN);
        expect(intervalMs('ig', T0)).toBe(20 * MIN);
        expect(intervalMs('threads', Date.parse('2026-12-08T03:00:00+08:00'))).toBe(30 * MIN);
        expect(intervalMs('fb', Date.parse('2026-12-12T10:00:00+08:00'))).toBe(15 * MIN);
        expect(intervalMs('fb', Date.parse('2026-12-08T13:50:00+08:00'))).toBe(15 * MIN);
    });

    it('偵測間隔：選的分鐘數整天照用、IG 仍至少 20 分、勾的人多自動拉長、不認得的當自動', () => {
        const NIGHT = Date.parse('2026-12-08T03:00:00+08:00');
        expect(intervalMs('fb', NIGHT, 5)).toBe(5 * MIN);
        expect(intervalMs('threads', T0, 60)).toBe(60 * MIN);
        expect(intervalMs('ig', T0, 5)).toBe(20 * MIN);
        expect(intervalMs('ig', T0, 30)).toBe(30 * MIN);
        expect(intervalMs('fb', T0, 'auto')).toBe(10 * MIN);
        expect(intervalMs('fb', NIGHT, 7)).toBe(30 * MIN); // 不認得 → 自動
        expect(intervalMs('fb', T0, '5')).toBe(10 * MIN); // 字串不認（後端收設定時才轉成數字）
        // 同一個 IP 一小時讀同一個平台的次數有上限：Threads 每來源 1 分、臉書與 IG 3 分
        expect(intervalMs('fb', T0, 5, 1)).toBe(5 * MIN);
        expect(intervalMs('fb', T0, 5, 3)).toBe(9 * MIN);
        expect(intervalMs('fb', T0, 5, 20)).toBe(60 * MIN);
        expect(intervalMs('threads', T0, 5, 3)).toBe(5 * MIN);
        expect(intervalMs('threads', T0, 'auto', 21)).toBe(21 * MIN);
        expect(intervalMs('ig', T0, 5, 6)).toBe(20 * MIN);
        expect(intervalMs('ig', T0, 5, 20)).toBe(60 * MIN);
        // X 跟 IG 一樣：至少 20 分、每來源 3 分
        expect(intervalMs('x', T0, 5)).toBe(20 * MIN);
        expect(intervalMs('x', T0, 'auto')).toBe(20 * MIN);
        expect(intervalMs('x', T0, 30)).toBe(30 * MIN);
        expect(intervalMs('x', T0, 5, 20)).toBe(60 * MIN);
    });

    it('被擋過的放慢：每級加倍、最多兩級（4 倍）；不認得的當沒有', () => {
        expect(intervalMs('fb', T0, 10, 5)).toBe(15 * MIN);
        expect(intervalMs('fb', T0, 10, 5, 1)).toBe(30 * MIN);
        expect(intervalMs('fb', T0, 10, 5, 2)).toBe(60 * MIN);
        expect(intervalMs('fb', T0, 10, 5, 9)).toBe(60 * MIN);
        expect(intervalMs('fb', T0, 10, 1, 1)).toBe(10 * MIN); // 一個人：選的間隔比較長，照選的
        expect(intervalMs('fb', T0, 10, 1, 2)).toBe(12 * MIN);
        expect(intervalMs('fb', T0, 10, 5, -1)).toBe(15 * MIN);
        expect(intervalMs('fb', T0, 10, 5, 'x')).toBe(15 * MIN);
        expect(intervalMs('ig', T0, 5, 1, 1)).toBe(20 * MIN); // IG 本來就至少 20 分
    });

    it('改偵測間隔：馬上照新的重排（不早於現在、錯開），退避中的不提早；選項以外的不收；重開還在', async () => {
        const r = rig();
        seedBanini(r);
        r.net.fail.set(IG_URL, 'login');
        r.w.start();
        r.w.select(['banini']);
        await r.drain(4);
        const src = (pf) => r.w.view().people[0].sources.find((x) => x.platform === pf);
        expect(r.w.view().interval).toMatchObject({ value: 'auto', choices: [5, 10, 15, 30, 60], igMin: 20, floors: { ig: 20, x: 20 } });
        expect(r.w.view().interval.current).toEqual({ fb: 10 * MIN, threads: 10 * MIN, ig: 20 * MIN, x: 20 * MIN, truth: 10 * MIN });
        const fb0 = src('fb');
        const ig0 = src('ig');
        expect(ig0.state).toBe('err');
        // 改成每 60 分鐘：下次往後挪到上次讀的時間＋60 分
        expect(r.w.setPace(60).ok).toBe(true);
        expect(src('fb').nextAt - fb0.lastOk).toBeGreaterThanOrEqual(60 * MIN);
        expect(src('ig').nextAt).toBe(ig0.nextAt); // 退避中的照原本
        // 改成每 5 分鐘：臉書、Threads 5 分，IG 仍 20 分；已經超過的排在現在之後、錯開
        r.clock.t += 7 * MIN;
        const v5 = r.w.setPace(5).view;
        expect(v5.interval).toMatchObject({ value: 5, current: { fb: 5 * MIN, threads: 5 * MIN, ig: 20 * MIN } });
        const nexts = v5.people[0].sources.filter((x) => x.platform !== 'ig').map((x) => x.nextAt);
        expect(nexts.every((n) => n > r.clock.t)).toBe(true);
        expect(new Set(nexts).size).toBe(nexts.length);
        expect(src('ig').nextAt).toBe(ig0.nextAt);
        const before = r.net.calls.length;
        await r.drain(1);
        expect(r.net.calls.slice(before).some((u) => u === FB_URL || u === TH_URL)).toBe(true);
        // 選項以外的不收、照原本的
        expect(r.w.setPace(3).ok).toBe(false);
        expect(r.w.setPace(120).ok).toBe(false);
        expect(r.w.setPace('abc').ok).toBe(false);
        expect(r.w.view().interval.value).toBe(5);
        expect(r.w.setPace('15').ok).toBe(true);
        const w2 = r.restart();
        expect(w2.view().interval.value).toBe(15);
        expect(r.logs.some((m) => m.includes('偵測間隔改成每 15 分鐘'))).toBe(true);
    });

    it('立即檢查：不管間隔，但同一個來源一分鐘內不重讀；暫停時不讀', async () => {
        const r = rig();
        seedBanini(r);
        r.w.start();
        r.w.select(['banini']);
        await r.drain(4);
        const n = r.net.calls.length;
        expect(r.w.checkNow().skipped).toBe(0);
        await r.w.idle();
        expect(r.net.calls.length).toBeGreaterThan(n);
        await r.step(20_000);
        expect(r.w.checkNow()).toMatchObject({ queued: 0, skipped: 3 });
        r.w.setPaused(true);
        expect(r.w.checkNow().msg).toBe('偵測暫停中');
        const before = r.net.calls.length;
        await r.step(2 * HOUR);
        expect(r.net.calls.length).toBe(before);
        expect(r.w.view().people[0].sources.every((s) => s.state === 'paused')).toBe(true);
    });

    it('偵測程式重開：勾選、看過的貼文、列表都還在，不會重新通知', async () => {
        const r = rig();
        seedBanini(r, { th: [thItem({ text: '重開前就有', at: T0 - HOUR })] });
        r.w.start();
        r.w.select(['banini']);
        await r.drain(4);
        const before = r.w.feed(0);
        const w2 = r.restart();
        w2.start();
        await r.drain(4);
        const after = w2.feed(0);
        expect(w2.view().selected).toEqual(['banini']);
        expect(after.seq).toBe(before.seq);
        expect(after.posts.map((p) => p.key)).toEqual(before.posts.map((p) => p.key));
    });

    it('取消勾選後再勾回來：那次讀到的照「剛勾選」處理（不通知）', async () => {
        const r = rig();
        seedBanini(r);
        r.w.start();
        r.w.select(['banini']);
        await r.drain(4);
        r.w.select([]);
        r.net.pages.set(TH_URL, thPage([thItem({ text: '沒勾的時候發的', at: T0 + 30 * MIN })]));
        await r.step(HOUR);
        r.w.select(['banini']);
        await r.drain(4);
        const p = r.w.feed(0).posts.find((x) => x.text === '沒勾的時候發的');
        expect(p?.initial).toBe(true);
    });

    it('圖片只轉送列表裡有的、社群網站圖片伺服器上的', async () => {
        const r = rig();
        seedBanini(r, { ig: [igNode({ text: '有圖', at: T0 - HOUR, img: 'https://scontent-tpe1-1.cdninstagram.com/p.jpg' })] });
        r.w.start();
        r.w.select(['banini']);
        await r.drain(4);
        expect(r.w.imageAllowed('https://scontent-tpe1-1.cdninstagram.com/p.jpg')).toBe(true);
        expect(r.w.imageAllowed('https://scontent-tpe1-1.cdninstagram.com/other.jpg')).toBe(false);
        expect(r.w.imageAllowed('https://evil.example.com/p.jpg')).toBe(false);
        expect(r.w.imageAllowed('http://scontent-tpe1-1.cdninstagram.com/p.jpg')).toBe(false);
    });

    it('存檔壞掉或是舊格式：照空的開始，不會當掉', () => {
        const custom = [
            { id: 'u-1', name: '自己加的', sources: [{ platform: 'ig', account: 'ok_acc' }, { platform: 'ig', account: 'dup' }] },
            { id: 'u-2', name: '沒有平台', sources: [] },
            { id: 'nou', name: '代號不是 u- 開頭', sources: [{ platform: 'ig', account: 'zz' }] },
        ];
        const disk = new Map([
            ['C:/data/custom/postwatch.json', JSON.stringify({ selected: ['banini', 'nobody', 'u-1', 'nou'], posts: [{ junk: 1 }], seen: { 'banini/fb': ['fb_1', 2] }, seq: 'x', custom, interval: 7 })],
        ]);
        const r = rig({ disk });
        const v = r.w.view();
        expect(v.interval.value).toBe('auto'); // 不認得的間隔當自動
        expect(v.selected).toEqual(['banini', 'u-1']);
        expect(v.people.map((p) => [p.id, p.custom, p.sources.length])).toEqual([
            ['banini', false, 3],
            ['u-1', true, 1],
        ]);
        expect(r.w.feed(0).posts).toEqual([]);
    });
});

// ── 使用者自己新增的人 ───────────────────────────────────────────────────────────
describe('自己新增追蹤的人', () => {
    const NEW_IG = 'https://www.instagram.com/newguy/';
    const NEW_IG2 = 'https://www.instagram.com/newguy2/';
    const NEW_TH = 'https://www.threads.com/@newguy';

    it('網址或帳號整理成固定的樣子；看不出是誰的、填錯格的講清楚', () => {
        const src = (pf, raw) => parseSourceInput(pf, raw).source;
        const err = (pf, raw) => parseSourceInput(pf, raw).error;
        expect(src('fb', 'https://www.facebook.com/DieWithoutBang/posts/pfbid02abc?__tn__=x')).toEqual({ platform: 'fb', url: FB_URL });
        expect(src('fb', 'm.facebook.com/DieWithoutBang')).toEqual({ platform: 'fb', url: FB_URL });
        expect(src('fb', 'DieWithoutBang')).toEqual({ platform: 'fb', url: FB_URL });
        expect(src('fb', 'https://www.facebook.com/profile.php?id=100064123456789&sk=about')).toEqual({ platform: 'fb', url: 'https://www.facebook.com/profile.php?id=100064123456789' });
        expect(src('fb', 'https://www.facebook.com/people/%E5%B7%B4/100083123456789/')).toEqual({ platform: 'fb', url: 'https://www.facebook.com/people/%E5%B7%B4/100083123456789/' });
        expect(err('fb', 'https://www.facebook.com/groups/123456')).toContain('社團');
        expect(err('fb', 'https://www.facebook.com/share/p/1AbCd/')).toContain('分享連結');
        expect(err('fb', '巴逆逆')).toContain('粉絲專頁的網址');
        expect(err('fb', 'https://www.instagram.com/banini31/')).toContain('「IG」那一格');
        expect(err('fb', 'https://evil.example.com/DieWithoutBang')).toContain('不是 Facebook 的網址');
        expect(src('threads', '@banini31')).toEqual({ platform: 'threads', account: 'banini31' });
        expect(src('threads', 'https://www.threads.net/@banini31/post/DAbc')).toEqual({ platform: 'threads', account: 'banini31' });
        expect(err('threads', 'https://x.com/banini31')).toContain('「X」那一格');
        expect(src('x', '@Banini31')).toEqual({ platform: 'x', account: 'Banini31' });
        expect(src('x', 'https://twitter.com/banini31/status/2130110790514749931?s=20')).toEqual({ platform: 'x', account: 'banini31' });
        expect(src('x', 'x.com/elonmusk')).toEqual({ platform: 'x', account: 'elonmusk' });
        expect(err('x', 'https://x.com/i/status/2130110790514749931')).toContain('單篇貼文');
        expect(err('x', 'https://x.com/home')).toContain('X 個人頁網址');
        expect(err('x', 'banini.31')).toContain('英文、數字和底線');
        expect(err('fb', 'https://x.com/elonmusk')).toContain('「X」那一格');
        expect(src('ig', 'instagram.com/banini31/?hl=zh-tw')).toEqual({ platform: 'ig', account: 'banini31' });
        expect(src('ig', 'banini31')).toEqual({ platform: 'ig', account: 'banini31' });
        expect(err('ig', 'https://www.instagram.com/p/C1234abcd/')).toContain('單篇貼文');
        expect(err('ig', '巴逆逆')).toContain('英文、數字');
        expect(parseSourceInput('ig', '  ')).toEqual({ ok: true, source: null });
        expect(sameSource({ platform: 'fb', url: FB_URL }, { platform: 'fb', url: FB_URL.toLowerCase() })).toBe(true);
    });

    it('新增：馬上開始追蹤、第一次讀照剛勾選（不通知）；名字或帳號重複、填錯的逐格講', async () => {
        const r = rig();
        r.net.pages.set(NEW_IG, igPage([igNode({ account: 'newguy', text: '新朋友的舊貼文', at: T0 - 2 * HOUR, n: 4 })]));
        r.w.start();
        const bad = r.w.savePerson({ name: '  ', links: { fb: 'https://www.facebook.com/groups/1', ig: '' } });
        expect(bad.ok).toBe(false);
        expect(Object.keys(bad.errors).sort()).toEqual(['fb', 'name']);
        expect(r.w.savePerson({ name: '新朋友', links: {} }).errors).toEqual({ _: '至少填一個平台' });
        expect(r.w.savePerson({ name: '巴ZZ', links: { ig: '@someone' } }).errors.name).toBe('名單裡已經有這個名字');
        expect(r.w.savePerson({ name: '另一個', links: { ig: 'https://www.instagram.com/BANINI31/' } }).errors.ig).toContain('巴ZZ');
        expect(r.w.savePerson({ id: 'u-nobody', name: '誰', links: { ig: '@x' } }).errors._).toContain('找不到這個人');
        const ok = r.w.savePerson({ name: ' 新朋友 ', intro: '常在盤中發文', links: { ig: '@newguy' } });
        expect(ok.ok).toBe(true);
        expect(ok.id).toMatch(/^u-/);
        const p = ok.view.people.find((x) => x.id === ok.id);
        expect(p).toMatchObject({ name: '新朋友', intro: '常在盤中發文', custom: true, selected: true });
        expect(p.sources.map((s) => [s.platform, s.input, s.pageUrl])).toEqual([['ig', '@newguy', NEW_IG]]);
        expect(ok.view.people.find((x) => x.id === 'banini').custom).toBe(false);
        expect(ok.view.platforms.map((x) => x.id)).toEqual(['fb', 'threads', 'ig', 'x']);
        await r.drain(4);
        const posts = r.w.feed(0).posts.filter((x) => x.person === ok.id);
        expect(posts.map((x) => [x.text, x.initial])).toEqual([['新朋友的舊貼文', true]]);
    });

    it('修改：換了帳號 → 舊帳號的貼文拿掉、新帳號重新當成剛勾選；刪掉：貼文與勾選一起拿掉；重開還在', async () => {
        const r = rig();
        r.net.pages.set(NEW_IG, igPage([igNode({ account: 'newguy', text: '舊帳號的貼文', at: T0 - 2 * HOUR, n: 4 })]));
        r.net.pages.set(NEW_IG2, igPage([igNode({ account: 'newguy2', text: '新帳號的貼文', at: T0 - HOUR, n: 5 })]));
        r.net.pages.set(NEW_TH, thPage([thItem({ account: 'newguy', text: 'Threads 的貼文', at: T0 - 3 * HOUR, code: 'NG1' })]));
        r.w.start();
        const { id } = r.w.savePerson({ name: '新朋友', links: { ig: '@newguy', threads: 'https://www.threads.net/@newguy' } });
        await r.drain(4);
        const seq0 = r.w.feed(0).seq;
        expect(r.w.savePerson({ id, name: '新朋友', links: { ig: NEW_IG2, threads: '@newguy' } }).ok).toBe(true);
        // 舊 IG 帳號那篇變成空殼（網頁拿到就從畫面上移掉）；Threads 照舊
        expect(r.w.feed(seq0).posts.map((p) => [p.gone, p.text])).toEqual([[true, '']]);
        await r.drain(4);
        const live = () => r.w.feed(0).posts.filter((p) => !p.gone && p.person === id);
        expect(live().map((p) => [p.text, p.initial]).sort()).toEqual([
            ['Threads 的貼文', true],
            ['新帳號的貼文', true],
        ]);
        expect(r.net.calls).toContain(NEW_IG2);
        const w2 = r.restart();
        expect(w2.view().people.find((p) => p.id === id)?.sources.map((s) => s.input)).toEqual(['@newguy', '@newguy2']);
        expect(w2.view().selected).toContain(id);
        expect(w2.deletePerson('banini').error).toContain('內建的人不能刪');
        const del = w2.deletePerson(id);
        expect(del.ok).toBe(true);
        expect(del.view.people.some((p) => p.id === id)).toBe(false);
        expect(del.view.selected).not.toContain(id);
        expect(w2.feed(0).posts.filter((p) => p.person === id && !p.gone)).toEqual([]);
    });

    it('X：自己新增 X 帳號、第一次讀照剛勾選、跟別的平台同一段文字併成一則；X 的圖可以轉送（同網域其他伺服器不行）', async () => {
        const r = rig();
        const X_URL = 'https://x.com/newguy';
        r.net.pages.set(NEW_TH, thPage([thItem({ account: 'newguy', text: '同一段話也發在 X 上面喔', at: T0 - HOUR, code: 'NGX' })]));
        r.net.pages.set(X_URL, xPage([xTweet({ id: '2130110790514749931', account: 'newguy', text: '同一段話也發在 X 上面喔', at: T0 - HOUR + MIN, photos: ['https://pbs.twimg.com/media/A.jpg'] })]));
        r.w.start();
        const ok = r.w.savePerson({ name: '新朋友', links: { threads: '@newguy', x: 'https://x.com/newguy' } });
        expect(ok.ok).toBe(true);
        expect(ok.view.platforms.map((p) => p.id)).toEqual(['fb', 'threads', 'ig', 'x']);
        expect(ok.view.people.find((p) => p.id === ok.id).sources.map((s) => [s.platform, s.input, s.pageUrl])).toEqual([
            ['threads', '@newguy', NEW_TH],
            ['x', '@newguy', X_URL],
        ]);
        await r.drain(4);
        const posts = r.w.feed(0).posts.filter((p) => p.person === ok.id && !p.gone);
        expect(posts).toHaveLength(1);
        expect(posts[0]).toMatchObject({ platform: 'threads', initial: true, also: [{ platform: 'x', url: 'https://x.com/newguy/status/2130110790514749931' }] });
        expect(posts[0].images).toEqual(['https://pbs.twimg.com/media/A.jpg?name=small']); // Threads 那篇沒圖，借 X 的
        expect(r.w.imageAllowed('https://pbs.twimg.com/media/A.jpg?name=small')).toBe(true);
        expect(r.w.imageAllowed('https://video.twimg.com/media/A.jpg?name=small')).toBe(false);
        expect(r.w.imageAllowed('https://abs.twimg.com/media/A.jpg?name=small')).toBe(false);
    });

    it('內建的人也能改：巴ZZ 加 X → 有勾選就當成剛勾選、名單標「改過」、重開還在；改回一樣＝沒改過；還原拿掉加的平台；不能刪；帳號重複照樣擋', async () => {
        const r = rig({ people: PEOPLE });
        const X_URL = 'https://x.com/banini31';
        r.net.pages.set(X_URL, xPage([xTweet({ id: '2130110790514749931', account: 'banini31', text: 'X 上面的舊貼文', at: T0 - HOUR })]));
        r.w.start();
        r.w.select(['banini']);
        const orig = r.w.view().people.find((p) => p.id === 'banini');
        expect(orig).toMatchObject({ builtin: true, edited: false, custom: false });
        const links = Object.fromEntries(orig.sources.map((s) => [s.platform, s.input ?? s.pageUrl]));

        // 帳號重複照樣擋（別人的帳號不能塞給巴ZZ）
        const other = r.w.view().people.find((p) => p.id !== 'banini' && p.sources.some((s) => s.platform === 'ig'));
        const otherIg = other.sources.find((s) => s.platform === 'ig').input;
        expect(r.w.savePerson({ id: 'banini', name: '巴ZZ', intro: orig.intro, links: { ...links, ig: otherIg } }).errors.ig).toContain(other.name);

        const ok = r.w.savePerson({ id: 'banini', name: '巴ZZ', intro: orig.intro, links: { ...links, x: '@banini31' } });
        expect(ok.ok).toBe(true);
        const p = ok.view.people.find((x) => x.id === 'banini');
        expect(p).toMatchObject({ builtin: true, edited: true, custom: false, selected: true });
        expect(p.sources.map((s) => s.platform)).toEqual(['fb', 'threads', 'ig', 'x']);
        expect(ok.view.custom.count).toBe(0); // 改內建的不佔自己新增的名額
        await r.drain(4);
        expect(r.net.calls).toContain(X_URL);
        const xPosts = r.w.feed(0).posts.filter((x) => x.person === 'banini' && x.platform === 'x' && !x.gone);
        expect(xPosts.map((x) => [x.text, x.initial])).toEqual([['X 上面的舊貼文', true]]);

        const w2 = r.restart();
        expect(w2.view().people.find((x) => x.id === 'banini')).toMatchObject({ edited: true });
        expect(w2.view().people.find((x) => x.id === 'banini').sources.map((s) => s.platform)).toEqual(['fb', 'threads', 'ig', 'x']);
        expect(w2.deletePerson('banini').error).toContain('內建的人不能刪');

        // 還原：X 拿掉，X 的貼文從列表拿掉
        const back = w2.resetPerson('banini');
        expect(back.ok).toBe(true);
        expect(back.view.people.find((x) => x.id === 'banini')).toMatchObject({ edited: false });
        expect(back.view.people.find((x) => x.id === 'banini').sources.map((s) => s.platform)).toEqual(['fb', 'threads', 'ig']);
        expect(w2.feed(0).posts.filter((x) => x.person === 'banini' && x.platform === 'x' && !x.gone)).toEqual([]);

        // 改了又改回一模一樣：算沒改過
        expect(w2.savePerson({ id: 'banini', name: '巴逆逆', intro: orig.intro, links }).view.people.find((x) => x.id === 'banini')).toMatchObject({ name: '巴逆逆', edited: true });
        expect(w2.savePerson({ id: 'banini', name: '巴ZZ', intro: orig.intro, links }).view.people.find((x) => x.id === 'banini')).toMatchObject({ name: '巴ZZ', edited: false });
        expect(w2.resetPerson('u-nobody').ok).toBe(false);
    });

    it('存檔裡改過的內建的人：不在內建名單的代號、格式不對的不收', () => {
        // 存檔要在偵測程式建起來之前就在（重開會先把舊的狀態存回去）
        const disk = new Map();
        disk.set('C:/data/custom/postwatch.json', JSON.stringify({
            edits: {
                banini: { name: '巴ZZ', intro: '', sources: [{ platform: 'x', account: 'banini31' }, { platform: 'x', account: 'dup' }] },
                nobody: { name: '誰', intro: '', sources: [{ platform: 'x', account: 'nobody' }] },
                trump: { name: '', intro: '', sources: [] },
            },
        }));
        const people = rig({ people: PEOPLE, disk }).w.view().people;
        expect(people.find((x) => x.id === 'banini').sources.map((s) => [s.platform, s.input])).toEqual([['x', '@banini31']]);
        expect(people.some((x) => x.id === 'nobody')).toBe(false);
        expect(people.filter((x) => x.edited).map((x) => x.id)).toEqual(['banini']);
    });

    it('自己新增的最多 20 位', () => {
        const r = rig();
        for (let i = 0; i < RULES.CUSTOM_MAX; i += 1) expect(r.w.savePerson({ name: `人${i}`, links: { ig: `@acc_${i}` } }).ok).toBe(true);
        expect(r.w.savePerson({ name: '再一個', links: { ig: '@acc_x' } }).errors._).toContain(`最多 ${RULES.CUSTOM_MAX} 位`);
        expect(new Set(r.w.view().people.filter((p) => p.custom).map((p) => p.id)).size).toBe(RULES.CUSTOM_MAX);
    });
});

describe('貼文附圖轉送', () => {
    function imgNet(over = {}) {
        const calls = [];
        const fetchImpl = async (url) => {
            calls.push(url);
            const o = { status: 200, type: 'image/jpeg', size: 10, finalUrl: url, ...over };
            return {
                url: o.finalUrl,
                ok: o.status === 200,
                status: o.status,
                headers: { get: (k) => (k === 'content-type' ? o.type : k === 'content-length' ? String(o.size) : null) },
                arrayBuffer: async () => new Uint8Array(o.size).buffer,
            };
        };
        return { calls, fetchImpl };
    }
    const U = 'https://scontent.xx.fbcdn.net/a.jpg';

    it('拿到就放記憶體，第二次不再連外', async () => {
        const n = imgNet();
        const c = createImageCache({ fetchImpl: n.fetchImpl });
        expect((await c.get(U))?.type).toBe('image/jpeg');
        expect((await c.get(U))?.buf.length).toBe(10);
        expect(n.calls).toHaveLength(1);
    });

    it('不是圖片、太大、被轉到別的網站：不給；失敗的 10 分鐘內不重拿', async () => {
        const t = { now: T0 };
        const html = imgNet({ type: 'text/html' });
        const c1 = createImageCache({ fetchImpl: html.fetchImpl, now: () => t.now });
        expect(await c1.get(U)).toBeNull();
        expect(await c1.get(U)).toBeNull();
        expect(html.calls).toHaveLength(1);
        t.now += 11 * MIN;
        await c1.get(U);
        expect(html.calls).toHaveLength(2);
        expect(await createImageCache({ fetchImpl: imgNet({ size: 5 * 1024 * 1024 }).fetchImpl }).get(U)).toBeNull();
        expect(await createImageCache({ fetchImpl: imgNet({ finalUrl: 'https://evil.example.com/a.jpg' }).fetchImpl }).get(U)).toBeNull();
    });
});
