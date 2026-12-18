// 名人發文偵測（網頁部分）：文字、通知中心、未讀、偵測程式沒載入、兩個分頁不重複通知
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ notify: [] as { kind: string; title: string; body: string }[], logged: [] as { kind: string; title: string; body: string }[] }));
vi.mock('./trade', () => ({
    notify: (n: { kind: string; title: string; body: string }) => m.notify.push(n),
    logNotice: (n: { kind: string; title: string; body: string }) => m.logged.push(n),
}));

import {
    AI_STALE_MS,
    OLD_BACKEND_AI_MSG,
    OLD_BACKEND_INTERVAL_MSG,
    PW_POLL,
    __resetPostWatch,
    alertNotice,
    BUBBLE_TTL_CHOICES,
    bubblePosts,
    bubbleTtlLabel,
    closeAllBubbles,
    closeBubble,
    expireBubbles,
    fmtAgo,
    fmtClock,
    fmtWhen,
    isForeign,
    explainPost,
    getPostWatch,
    groupPeople,
    listAiModels,
    markPostsRead,
    onAiSetupRequest,
    paceText,
    platformLine,
    previewBubble,
    requestAiSetup,
    saveAiSettings,
    postNotice,
    setBubbleTtl,
    setPopup,
    setWatchInterval,
    snippet,
    sourceStateText,
    splitPosts,
    subscribePostWatch,
    syncPostWatchStorage,
    takeAiSetupRequest,
    type PwAlert,
    type PwFeed,
    type PwIntervalInfo,
    type PwPost,
    type PwView,
} from './post-watch';

const T0 = Date.parse('2026-12-08T10:00:00+08:00');

const view = (over: Partial<PwView> = {}): PwView => ({
    now: T0,
    paused: false,
    seq: 0,
    selected: ['banini'],
    people: [
        {
            id: 'banini',
            name: '巴ZZ',
            intro: '',
            selected: true,
            sources: [{ platform: 'fb', label: 'FB', pageUrl: 'https://www.facebook.com/x/', state: 'ok', lastOk: T0, lastTry: T0, nextAt: T0 + 600_000, fails: 0, error: '' }],
        },
    ],
    ...over,
});

let n = 0;
const post = (over: Partial<PwPost> = {}): PwPost => {
    n += 1;
    return {
        key: n,
        rev: n,
        person: 'banini',
        platform: 'fb',
        id: `fb_${n}`,
        url: `https://www.facebook.com/x/posts/${n}`,
        text: `第 ${n} 篇`,
        at: T0 + n * 1000,
        images: [],
        video: false,
        cover: '',
        also: [],
        found: T0,
        initial: false,
        ...over,
    };
};

// ── 假偵測程式 ──
const server = { view: view(), posts: [] as PwPost[], alerts: [] as PwAlert[], status: 200, calls: [] as string[] };
const seqOf = () => Math.max(0, ...server.posts.map((p) => p.rev), ...server.alerts.map((a) => a.seq));
const res = (status: number, body: unknown, type = 'application/json') => ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k: string) => (k === 'content-type' ? type : null) },
    json: async () => body,
});
const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    server.calls.push(url);
    if (server.status !== 200) return res(server.status, { error: 'method not allowed' });
    if (url === '/postwatch') return res(200, server.view);
    const after = Number(new URL(url, 'http://x').searchParams.get('after'));
    const feed: PwFeed = { seq: seqOf(), posts: server.posts.filter((p) => p.rev > after), alerts: server.alerts.filter((a) => a.seq > after) };
    return res(200, feed);
}) as unknown as typeof fetch;

// ── 假瀏覽器存放區 ──
const store = new Map<string, string>();
const fakeLs = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };

let unsub: (() => void) | null = null;
async function open() {
    __resetPostWatch(fakeFetch);
    unsub = subscribePostWatch(() => {});
    await vi.advanceTimersByTimeAsync(0);
}
const nextPoll = () => vi.advanceTimersByTimeAsync(PW_POLL.FEED_MS);

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.stubGlobal('localStorage', fakeLs);
    store.clear();
    m.notify.length = 0;
    m.logged.length = 0;
    n = 0;
    Object.assign(server, { view: view(), posts: [], alerts: [], status: 200, calls: [] });
});
afterEach(() => {
    unsub?.();
    unsub = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('名單分組（groupPeople）', () => {
    const p = (id: string, group?: string, custom = false) => ({ id, name: id, intro: '', group, custom, selected: false, sources: [] });
    it('照第一次出現的順序分組；自己新增的放最後；沒寫分組的（舊後端）歸「其他」', () => {
        const g = groupPeople([p('a', '台灣財經'), p('u-1', '', true), p('b', '國際'), p('c', '台灣財經'), p('d')]);
        expect(g.map((x) => [x.title, x.people.map((y) => y.id)])).toEqual([
            ['台灣財經', ['a', 'c']],
            ['國際', ['b']],
            ['其他', ['d']],
            ['自己新增', ['u-1']],
        ]);
    });
    it('只有一組時照樣回一組（畫面上一組就不寫標題）', () => {
        expect(groupPeople([p('a'), p('b')])).toEqual([{ title: '其他', people: [p('a'), p('b')] }]);
        expect(groupPeople([])).toEqual([]);
    });
});

describe('文字', () => {
    it('平台寫法、節錄、時間', () => {
        expect(platformLine({ platform: 'fb', also: [] })).toBe('FB');
        expect(platformLine({ platform: 'fb', also: [{ platform: 'threads', url: '', id: '' }, { platform: 'ig', url: '', id: '' }] })).toBe('FB（Threads、IG 也有）');
        expect(snippet('第一行\n\n第二行   第三行', 6)).toBe('第一行 第二…');
        expect(fmtClock(T0)).toBe('10:00');
        expect(fmtAgo(T0 - 30_000, T0)).toBe('剛剛');
        expect(fmtAgo(T0 - 5 * 60_000, T0)).toBe('5 分鐘前');
        expect(fmtAgo(T0 - 2 * 3_600_000, T0)).toBe('2 小時前');
        expect(fmtAgo(T0 - 9 * 3_600_000, T0)).toBe('今天 01:00');
        expect(fmtAgo(T0 - 30 * 3_600_000, T0)).toBe('12/7 04:00');
    });

    it('分兩堆：今日最新（今天偵測到的新貼文）、過去 24 小時（勾選前的、昨天的），超過 24 小時不列', () => {
        const H = 3_600_000;
        const ps = [
            post({ text: '今天的新貼文', at: T0 - H }),
            post({ text: '今天但勾選前', at: T0 - 2 * H, initial: true }),
            post({ text: '昨天晚上的', at: T0 - 11 * H }),
            post({ text: '一天多前的', at: T0 - 25 * H }),
            post({ text: '拿掉的', at: T0 - H, gone: true }),
        ];
        const { today, recent } = splitPosts(ps, T0);
        expect(today.map((p) => p.text)).toEqual(['今天的新貼文']);
        expect(recent.map((p) => p.text)).toEqual(['今天但勾選前', '昨天晚上的']);
        // 過了午夜：昨天偵測到的換到過去 24 小時
        expect(splitPosts([post({ at: Date.parse('2026-12-07T23:50:00+08:00') })], Date.parse('2026-12-08T00:10:00+08:00')).today).toHaveLength(0);
    });

    it('偵測間隔寫成一行：同樣分鐘數的平台併在一起；IG 有下限、人多拉長時補一句', () => {
        const M = 60_000;
        const iv = (over: Partial<PwIntervalInfo> = {}): PwIntervalInfo => ({
            value: 'auto',
            choices: [5, 10, 15, 30, 60],
            igMin: 20,
            autoText: '',
            current: { fb: 10 * M, threads: 10 * M, ig: 20 * M },
            plain: { fb: 10 * M, threads: 10 * M, ig: 20 * M },
            ...over,
        });
        expect(paceText(iv(), ['fb', 'threads', 'ig'])).toBe('現在大約：FB、Threads 每 10 分鐘，IG 每 20 分鐘');
        expect(paceText(iv({ value: 5, current: { fb: 5 * M, threads: 5 * M, ig: 20 * M } }), [])).toBe('現在大約：FB、Threads 每 5 分鐘，IG 每 20 分鐘（IG 最快 20 分鐘一次）');
        expect(paceText(iv({ value: 5, current: { fb: 20 * M, threads: 5 * M, ig: 60 * M }, plain: { fb: 5 * M, threads: 5 * M, ig: 20 * M } }), ['fb', 'ig'])).toBe(
            '現在大約：FB 每 20 分鐘，IG 每 60 分鐘（IG 最快 20 分鐘一次；追蹤的人多，已自動拉長）',
        );
        expect(paceText(iv(), ['threads'])).toBe('現在大約：Threads 每 10 分鐘');
        // X 跟 IG 一樣有下限：同樣下限的併在一起
        const withX = iv({ value: 5, floors: { ig: 20, x: 20 }, current: { fb: 5 * M, ig: 20 * M, x: 20 * M }, plain: { fb: 5 * M, ig: 20 * M, x: 20 * M } });
        expect(paceText(withX, ['fb', 'ig', 'x'])).toBe('現在大約：FB 每 5 分鐘，IG、X 每 20 分鐘（IG、X 最快 20 分鐘一次）');
        expect(paceText(withX, ['x'])).toBe('現在大約：X 每 20 分鐘（X 最快 20 分鐘一次）');
        // 被擋過自動放慢：current 比 byLoad 長；人多拉長改看 byLoad
        const slowIv = iv({
            current: { fb: 30 * M, threads: 10 * M, ig: 20 * M },
            byLoad: { fb: 15 * M, threads: 10 * M, ig: 20 * M },
            plain: { fb: 10 * M, threads: 10 * M, ig: 20 * M },
            slow: { fb: 1 },
        });
        expect(paceText(slowIv, ['fb', 'threads'])).toBe('現在大約：Threads 每 10 分鐘，FB 每 30 分鐘（追蹤的人多，已自動拉長；FB 被擋過，已自動放慢）');
        const onlySlow = iv({ current: { fb: 20 * M }, byLoad: { fb: 10 * M }, plain: { fb: 10 * M }, slow: { fb: 1 } });
        expect(paceText(onlySlow, ['fb'])).toBe('現在大約：FB 每 20 分鐘（FB 被擋過，已自動放慢）');
        // 放慢了但選的間隔比較長（沒有變慢）：不寫
        const slowNoEffect = iv({ current: { fb: 10 * M }, byLoad: { fb: 10 * M }, plain: { fb: 10 * M }, slow: { fb: 1 } });
        expect(paceText(slowNoEffect, ['fb'])).toBe('現在大約：FB 每 10 分鐘');
    });

    it('改偵測間隔：送 {interval}；舊版偵測程式（回 400 設定格式不對、或回來沒有間隔）寫要重開', async () => {
        const sent: unknown[] = [];
        const reply = (status: number, body: unknown) =>
            (async (input: RequestInfo | URL, init?: RequestInit) => {
                sent.push([String(input), init?.body]);
                return res(status, body);
            }) as unknown as typeof fetch;
        __resetPostWatch(reply(400, { error: '設定格式不對' }));
        expect(await setWatchInterval(5)).toBe(OLD_BACKEND_INTERVAL_MSG);
        expect(sent[0]).toEqual(['/postwatch/settings', JSON.stringify({ interval: 5 })]);
        __resetPostWatch(reply(200, view()));
        expect(await setWatchInterval(5)).toBe(OLD_BACKEND_INTERVAL_MSG);
        const ok = view({ interval: { value: 5, choices: [5, 10, 15, 30, 60], igMin: 20, autoText: '', current: {}, plain: {} } });
        __resetPostWatch(reply(200, ok));
        expect(await setWatchInterval(5)).toBe('');
        expect(getPostWatch().view?.interval?.value).toBe(5);
    });

    it('AI 解讀：存設定送到 /ai/settings、畫面換成新的設定；解讀、讀模型的錯誤照原因回；舊版偵測程式寫要重開', async () => {
        const sent: unknown[] = [];
        const reply = (status: number, body: unknown) =>
            (async (input: RequestInfo | URL, init?: RequestInit) => {
                sent.push([String(input), init?.body]);
                return res(status, body);
            }) as unknown as typeof fetch;
        const ai = { providers: [], provider: 'anthropic', model: 'claude-opus-5-5', baseUrl: '', auto: true, dailyMax: 50, usedToday: 0, hasKey: true, keyTail: 'abcd', prompt: '', defaultPrompt: '', ready: true, busy: 0 };
        __resetPostWatch(reply(200, view()));
        await vi.advanceTimersByTimeAsync(10); // 先有名單
        __resetPostWatch(reply(200, { ok: true, keyCleared: false, ai }));
        const input = { provider: 'anthropic', model: '', auto: true, dailyMax: 50, prompt: '', key: 'sk-x-12345678' };
        expect(await saveAiSettings(input)).toMatchObject({ ok: true });
        expect(sent.at(-1)).toEqual(['/postwatch/ai/settings', JSON.stringify(input)]);
        __resetPostWatch(reply(200, { ok: false, error: '這篇沒有文字，AI 讀不到圖片和影片' }));
        expect(await explainPost(3)).toBe('這篇沒有文字，AI 讀不到圖片和影片');
        expect(sent.at(-1)).toEqual(['/postwatch/ai/explain', JSON.stringify({ key: 3 })]);
        __resetPostWatch(reply(200, { ok: false, error: '金鑰不對或沒有權限（401）' }));
        expect(await listAiModels({ provider: 'openai' })).toEqual({ ok: false, error: '金鑰不對或沒有權限（401）' });
        // 舊版偵測程式：POST 回 404 not found
        __resetPostWatch(reply(404, { error: 'not found' }));
        expect(await saveAiSettings(input)).toEqual({ ok: false, error: OLD_BACKEND_AI_MSG });
        expect(await explainPost(3)).toBe(OLD_BACKEND_AI_MSG);
    });

    it('通知：標題寫誰在哪裡發文，內文是節錄＋網址（網址直接印出來）；沒有文字寫是什麼', () => {
        const p = post({ text: '今天又賠了', also: [{ platform: 'ig', url: 'https://www.instagram.com/p/x/', id: 'ig_1' }] });
        expect(postNotice(p, '巴ZZ')).toEqual({ kind: 'info', title: '巴ZZ 在 FB（IG 也有） 發文', body: `今天又賠了　${p.url}` });
        expect(postNotice(post({ text: '', video: true }), '巴ZZ').body).toMatch(/^沒有文字，是一支影片　https:/);
        const down: PwAlert = { seq: 1, at: T0, kind: 'down', person: 'banini', platform: 'ig', text: 'IG 要求登入', fails: 3 };
        expect(alertNotice(down, '巴ZZ')).toMatchObject({ kind: 'err', title: '名人發文：巴ZZ 的 IG 連續 3 次讀不到' });
        expect(alertNotice({ ...down, kind: 'up' }, '巴ZZ').title).toBe('名人發文：巴ZZ 的 IG 又讀得到了');
    });

    it('各平台狀態一行字', () => {
        const base = view().people[0]!.sources[0]!;
        expect(sourceStateText(base, T0)).toBe('10:00 讀到・10:10 再看');
        expect(sourceStateText({ ...base, state: 'err', fails: 2, error: 'IG 要求登入', nextAt: T0 + 1_800_000 }, T0)).toBe('讀不到：IG 要求登入（連續 2 次，10:30 再看）');
        expect(sourceStateText({ ...base, state: 'wait' }, T0)).toBe('等第一次讀取');
    });
});

describe('新貼文送進通知中心', () => {
    it('第一次打開：以前的貼文不通知、也不算未讀', async () => {
        server.posts = [post(), post()];
        await open();
        const s = getPostWatch();
        expect(s.status).toBe('ok');
        expect(s.posts).toHaveLength(2);
        expect(s.unread).toBe(0);
        expect(m.notify).toHaveLength(0);
    });

    it('之後的新貼文：記進通知中心、右上角跳氣泡（不跳幾秒就消失的提示）、未讀加一；勾選前的不通知也不算未讀；看過面板歸零', async () => {
        server.posts = [post()];
        await open();
        server.posts.push(post({ text: '新的一篇' }), post({ initial: true }));
        await nextPoll();
        expect(m.notify).toHaveLength(0);
        expect(m.logged.map((x) => x.title)).toEqual(['巴ZZ 在 FB 發文']);
        expect(m.logged[0]?.body).toContain('https://www.facebook.com/x/posts/2');
        expect(getPostWatch().bubbles.map((b) => b.key)).toEqual([2]);
        expect(getPostWatch().unread).toBe(1);
        markPostsRead();
        expect(getPostWatch().unread).toBe(0);
        expect(getPostWatch().bubbles).toHaveLength(1); // 看過面板，氣泡還是要自己按 ✕ 才關
        expect(store.get('sj-postwatch-read')).toBe('3');
    });

    it('一次很多篇：通知中心只記前 3 篇，其餘合成一則；每篇都有氣泡；讀不到的提醒照舊跳一般提示', async () => {
        await open();
        for (let i = 0; i < 5; i += 1) server.posts.push(post());
        server.alerts.push({ seq: 99, at: T0, kind: 'down', person: 'banini', platform: 'ig', text: 'IG 要求登入', fails: 3 });
        await nextPoll();
        expect(m.logged.map((x) => x.title)).toEqual(['巴ZZ 在 FB 發文', '巴ZZ 在 FB 發文', '巴ZZ 在 FB 發文', '名人發文：另外還有 2 篇新貼文']);
        expect(m.notify.map((x) => x.title)).toEqual(['名人發文：巴ZZ 的 IG 連續 3 次讀不到']);
        expect(getPostWatch().bubbles.map((b) => b.key)).toEqual([1, 2, 3, 4, 5]);
        expect(bubblePosts(getPostWatch()).map((p) => p.key)).toEqual([5, 4, 3, 2, 1]); // 新的在前面
    });

    it('不跳氣泡：照樣記在通知中心', async () => {
        await open();
        setPopup(false);
        server.posts.push(post());
        await nextPoll();
        expect(m.notify).toHaveLength(0);
        expect(m.logged).toHaveLength(1);
        expect(getPostWatch().bubbles).toHaveLength(0);
    });

    it('同一個瀏覽器開兩個分頁：另一個分頁不重複通知，但看得到同一個氣泡', async () => {
        await open();
        server.posts.push(post());
        await nextPoll();
        expect(m.logged).toHaveLength(1);
        unsub?.();
        await open(); // 另一個分頁（同一份瀏覽器存放區）
        await nextPoll();
        expect(m.logged).toHaveLength(1);
        expect(bubblePosts(getPostWatch()).map((p) => p.key)).toEqual([1]);
    });

    it('拿掉的貼文（人刪掉、換了帳號）：從畫面上移掉、未讀跟著扣、氣泡跟著收', async () => {
        await open();
        const p = post({ text: '之後會被拿掉' });
        server.posts.push(p);
        await nextPoll();
        expect(getPostWatch().unread).toBe(1);
        expect(getPostWatch().bubbles).toHaveLength(1);
        Object.assign(p, { rev: 60, gone: true, text: '', url: '', id: '' });
        await nextPoll();
        expect(getPostWatch().posts).toHaveLength(0);
        expect(getPostWatch().unread).toBe(0);
        expect(getPostWatch().bubbles).toHaveLength(0);
        expect(m.logged).toHaveLength(1);
    });

    it('後來併進「也發在」的：更新畫面，不再通知；主要平台換了（網址、編號都換）氣泡照樣在', async () => {
        await open();
        const p = post();
        server.posts.push(p);
        await nextPoll();
        Object.assign(p, { rev: 50, also: [{ platform: 'threads', url: 'https://www.threads.com/@x/post/y', id: 'th_1' }] });
        await nextPoll();
        expect(m.logged).toHaveLength(1);
        expect(getPostWatch().posts[0]?.also).toHaveLength(1);
        Object.assign(p, { rev: 51, platform: 'threads', id: 'th_1', url: 'https://www.threads.com/@x/post/y', also: [{ platform: 'fb', url: p.url, id: p.id }] });
        await nextPoll();
        expect(bubblePosts(getPostWatch()).map((x) => x.platform)).toEqual(['threads']);
        expect(m.logged).toHaveLength(1);
    });

    it('偵測程式沒載入偵測程式：狀態寫出來、一分鐘後再問', async () => {
        server.status = 405;
        await open();
        expect(getPostWatch().status).toBe('nobackend');
        const calls = server.calls.length;
        await vi.advanceTimersByTimeAsync(PW_POLL.FEED_MS);
        expect(server.calls.length).toBe(calls);
        await vi.advanceTimersByTimeAsync(PW_POLL.NOBACKEND_MS);
        expect(server.calls.length).toBeGreaterThan(calls);
    });

    it('偵測程式的資料重新開始（流水號變小）：整份重拿，舊的氣泡清掉（編號對不上），不會卡住不通知', async () => {
        server.posts = [post(), post(), post()];
        await open();
        server.posts.push(post());
        await nextPoll();
        expect(getPostWatch().bubbles.map((b) => b.key)).toEqual([4]);
        n = 0;
        server.posts = [post()];
        server.calls.length = 0;
        await nextPoll();
        await vi.advanceTimersByTimeAsync(5); // 假時鐘在一輪裡排的 0 毫秒計時器算 1 毫秒
        expect(server.calls).toEqual(['/postwatch/feed?after=4', '/postwatch/feed?after=0']);
        expect(getPostWatch().posts.map((p) => p.key)).toEqual([1]);
        expect(getPostWatch().bubbles).toHaveLength(0);
        server.posts.push(post());
        await nextPoll();
        expect(m.logged).toHaveLength(2);
        expect(getPostWatch().bubbles.map((b) => b.key)).toEqual([2]);
    });
});

describe('右上角的氣泡', () => {
    it('要按 ✕ 才關：關一個、全部關閉；記在瀏覽器', async () => {
        await open();
        server.posts.push(post(), post());
        await nextPoll();
        await vi.advanceTimersByTimeAsync(PW_POLL.FEED_MS * 30); // 放著不管半天也不會自己消失
        expect(getPostWatch().bubbles.map((b) => b.key)).toEqual([1, 2]);
        closeBubble(1);
        expect(getPostWatch().bubbles.map((b) => b.key)).toEqual([2]);
        expect(JSON.parse(store.get('sj-postwatch-bubbles') ?? '[]')).toEqual([{ key: 2, found: T0, at: T0 + PW_POLL.FEED_MS }]);
        closeAllBubbles();
        expect(getPostWatch().bubbles).toHaveLength(0);
        expect(store.get('sj-postwatch-bubbles')).toBe('[]');
    });

    it('重新整理還在；別的分頁關了，這個分頁跟著關', async () => {
        await open();
        server.posts.push(post());
        await nextPoll();
        unsub?.();
        await open(); // F5
        expect(getPostWatch().bubbles.map((b) => b.key)).toEqual([1]);
        expect(bubblePosts(getPostWatch()).map((p) => p.key)).toEqual([1]);
        store.set('sj-postwatch-bubbles', '[]'); // 別的分頁按了 ✕
        syncPostWatchStorage('sj-postwatch-bubbles');
        expect(getPostWatch().bubbles).toHaveLength(0);
        store.set('sj-postwatch-popup', '0'); // 別的分頁把氣泡關掉
        syncPostWatchStorage('sj-postwatch-popup');
        expect(getPostWatch().popup).toBe(false);
    });

    it('別的分頁先拿到、先跳了的新貼文：這個分頁還沒拿到之前不會當成不見了', async () => {
        await open();
        store.set('sj-postwatch-bubbles', JSON.stringify([{ key: 2, found: T0 }]));
        store.set('sj-postwatch-notified', '2'); // 別的分頁通知過了
        syncPostWatchStorage('sj-postwatch-bubbles');
        await nextPoll(); // 這個分頁拿到的還沒有那一篇
        expect(getPostWatch().bubbles.map((b) => b.key)).toEqual([2]);
        server.posts.push(post(), post());
        await nextPoll();
        expect(m.logged).toHaveLength(0); // 不重複通知
        expect(bubblePosts(getPostWatch()).map((p) => p.key)).toEqual([2]);
    });

    it('同一個編號、不是同一篇（對不上）：拿掉；新來的同編號貼文換掉舊的', async () => {
        server.posts = [post(), post()];
        await open();
        store.set('sj-postwatch-bubbles', JSON.stringify([{ key: 2, found: T0 + 5 }, { key: 3, found: T0 + 5 }]));
        syncPostWatchStorage('sj-postwatch-bubbles');
        server.posts.push(post()); // 編號 3、偵測時間 T0
        await nextPoll();
        expect(getPostWatch().bubbles).toEqual([{ key: 3, found: T0, at: T0 + PW_POLL.FEED_MS }]);
    });

    it('試跳一則：勾選中的人最新那篇；沒有貼文就不跳', async () => {
        await open();
        expect(previewBubble()).toBe(false);
        server.posts.push(post({ initial: true }), post({ initial: true })); // 勾選前的也可以拿來試
        await nextPoll();
        expect(getPostWatch().bubbles).toHaveLength(0);
        expect(previewBubble()).toBe(true);
        expect(getPostWatch().bubbles.map((b) => b.key)).toEqual([2]);
        expect(previewBubble()).toBe(true); // 再按一次不會疊兩個一樣的
        expect(getPostWatch().bubbles).toHaveLength(1);
    });

    it('氣泡上的貼文正在 AI 解讀：改成 5 秒拿一次，好了馬上換上；解讀完回到 20 秒一次', async () => {
        await open();
        const p = post({ ai: { state: 'pending', at: T0 } });
        server.posts.push(p);
        await nextPoll();
        expect(bubblePosts(getPostWatch())[0]?.ai?.state).toBe('pending');
        Object.assign(p, { rev: 40, ai: { state: 'done', text: '重點：測試', provider: 'anthropic', model: 'm', at: T0 } });
        const before = server.calls.length;
        await vi.advanceTimersByTimeAsync(PW_POLL.DETAIL_MS);
        expect(server.calls.length).toBeGreaterThan(before);
        expect(bubblePosts(getPostWatch())[0]?.ai?.state).toBe('done');
        const after = server.calls.length;
        await vi.advanceTimersByTimeAsync(PW_POLL.DETAIL_MS);
        expect(server.calls.length).toBe(after);
    });

    it('解讀中超過 5 分鐘還沒回來：當作中斷了，不再加快拿', async () => {
        await open();
        server.posts.push(post({ ai: { state: 'pending', at: T0 - AI_STALE_MS } }));
        await nextPoll();
        const before = server.calls.length;
        await vi.advanceTimersByTimeAsync(PW_POLL.DETAIL_MS);
        expect(server.calls.length).toBe(before);
    });

    it('氣泡上按「設定 AI 解讀」：面板開著馬上通知（不留著）；還沒開的記著，打開時拿得到一次', () => {
        expect(takeAiSetupRequest()).toBe(false);
        const heard: number[] = [];
        const off = onAiSetupRequest(() => heard.push(1));
        requestAiSetup();
        expect(heard).toHaveLength(1);
        expect(takeAiSetupRequest()).toBe(false);
        off();
        requestAiSetup();
        expect(heard).toHaveLength(1);
        expect(takeAiSetupRequest()).toBe(true);
        expect(takeAiSetupRequest()).toBe(false);
    });

    it('幾秒後自己消失：預設不會；只收選單裡的秒數；記在瀏覽器，別的分頁跟著改；選單的字', async () => {
        await open();
        expect(getPostWatch().bubbleTtl).toBe(0);
        setBubbleTtl(7); // 不在選單裡
        expect(getPostWatch().bubbleTtl).toBe(0);
        setBubbleTtl(30);
        expect(getPostWatch().bubbleTtl).toBe(30);
        expect(store.get('sj-postwatch-bubble-ttl')).toBe('30');
        store.set('sj-postwatch-bubble-ttl', '10'); // 別的分頁改了
        syncPostWatchStorage('sj-postwatch-bubble-ttl');
        expect(getPostWatch().bubbleTtl).toBe(10);
        expect(BUBBLE_TTL_CHOICES[0]).toBe(0);
        expect([bubbleTtlLabel(0), bubbleTtlLabel(15), bubbleTtlLabel(120)]).toEqual(['不會自己消失（要按 X 才關）', '15 秒後自己消失', '2 分鐘後自己消失']);
    });

    it('時間到自己消失（別的分頁跟著關）；設 0 不消失；AI 解讀中的等解讀好了再從頭算；舊版沒有 at 的當作早就跳了', async () => {
        await open();
        const a = post();
        const b = post({ ai: { state: 'pending', at: T0 + PW_POLL.FEED_MS } });
        server.posts.push(a, b);
        await nextPoll(); // 兩則在 T0+20 秒跳出來
        const at = T0 + PW_POLL.FEED_MS;
        expect(expireBubbles(at + 60_000)).toBeNull(); // 還沒設：不會消失
        expect(getPostWatch().bubbles).toHaveLength(2);
        setBubbleTtl(10);
        expect(expireBubbles(at + 5_000)).toBe(at + 10_000); // 還沒到：回下一個到期時間（解讀中那則不算）
        expect(expireBubbles(at + 10_000)).toBeNull();
        expect(getPostWatch().bubbles.map((x) => x.key)).toEqual([2]); // 第一則收掉、解讀中的留著
        expect(JSON.parse(store.get('sj-postwatch-bubbles') ?? '[]').map((x: { key: number }) => x.key)).toEqual([2]);
        Object.assign(b, { rev: 40, ai: { state: 'done', text: '重點：測試', at: at + 30_000 } });
        await vi.advanceTimersByTimeAsync(PW_POLL.DETAIL_MS); // 解讀中：5 秒拿一次
        expect(expireBubbles(at + 35_000)).toBe(at + 40_000); // 解讀好了（+30 秒）才開始算 10 秒
        expect(expireBubbles(at + 40_000)).toBeNull();
        expect(getPostWatch().bubbles).toHaveLength(0);

        store.set('sj-postwatch-bubbles', JSON.stringify([{ key: 1, found: T0 }])); // 舊版記的（沒有 at）
        syncPostWatchStorage('sj-postwatch-bubbles');
        expireBubbles(at + 41_000);
        expect(getPostWatch().bubbles).toHaveLength(0);
    });

    it('最多記 30 個（更舊的放掉，通知中心、面板裡還有）', async () => {
        await open();
        for (let i = 0; i < 35; i += 1) server.posts.push(post());
        await nextPoll();
        const keys = getPostWatch().bubbles.map((b) => b.key);
        expect(keys).toHaveLength(PW_POLL.BUBBLE_KEEP);
        expect(keys[0]).toBe(6);
        expect(keys.at(-1)).toBe(35);
    });

    it('取消勾選的人：氣泡先不顯示（勾回來又出現）', () => {
        const p = post();
        const s = { bubbles: [{ key: p.key, found: p.found, at: 0 }], posts: [p] };
        expect(bubblePosts({ ...s, view: view() })).toHaveLength(1);
        const off = view({ people: view().people.map((x) => ({ ...x, selected: false })) });
        expect(bubblePosts({ ...s, view: off })).toHaveLength(0);
        expect(bubblePosts({ ...s, view: null })).toHaveLength(1); // 名單還沒拿到：先照顯示
    });

    it('瀏覽器裡的格式壞掉：當作沒有氣泡', async () => {
        store.set('sj-postwatch-bubbles', '{壞掉');
        await open();
        expect(getPostWatch().bubbles).toEqual([]);
        store.set('sj-postwatch-bubbles', JSON.stringify([{ key: 'x' }, { key: 2, found: T0 }, null]));
        syncPostWatchStorage('sj-postwatch-bubbles');
        expect(getPostWatch().bubbles).toEqual([{ key: 2, found: T0, at: 0 }]); // 舊版記的沒有 at：當作早就跳了
    });
});

describe('外文貼文與卡片時間', () => {
    it('isForeign 跟偵測程式的 needsTranslation 同一條規則：英文、韓文、有假名的日文算；中文、太短、只有網址或標籤的不算', () => {
        expect(isForeign('Tariffs on chips start Monday!')).toBe(true);
        expect(isForeign('엔비디아 실적이 시장 예상을 크게 웃돌았습니다')).toBe(true);
        expect(isForeign('本日の日経平均は大幅に上昇しました')).toBe(true);
        expect(isForeign('今天NVIDIA財報很強，AI伺服器需求還在，我繼續抱著')).toBe(false);
        expect(isForeign('OK, buy!')).toBe(false);
        expect(isForeign('https://www.example.com/some/very/long/path?with=query')).toBe(false);
        expect(isForeign('台積電 #TSMC #NVIDIA #semiconductor @elonmusk')).toBe(false);
        expect(isForeign('')).toBe(false);
    });

    it('fmtWhen：6 小時內寫幾點加多久前；更早的照 fmtAgo', () => {
        expect(fmtWhen(T0 - 5 * 60_000, T0)).toBe('09:55・5 分鐘前');
        expect(fmtWhen(T0 - 30_000, T0)).toBe('09:59・剛剛');
        expect(fmtWhen(T0 - 2 * 3_600_000, T0)).toBe('08:00・2 小時前');
        expect(fmtWhen(T0 - 7 * 3_600_000, T0)).toBe(fmtAgo(T0 - 7 * 3_600_000, T0));
    });
});
