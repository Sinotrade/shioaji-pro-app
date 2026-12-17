// 名人發文偵測（網頁部分）：文字、通知中心、未讀、偵測程式沒載入、兩個分頁不重複通知
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ notify: [] as { kind: string; title: string; body: string }[], logged: [] as { kind: string; title: string; body: string }[] }));
vi.mock('./trade', () => ({
    notify: (n: { kind: string; title: string; body: string }) => m.notify.push(n),
    logNotice: (n: { kind: string; title: string; body: string }) => m.logged.push(n),
}));

import {
    OLD_BACKEND_AI_MSG,
    OLD_BACKEND_INTERVAL_MSG,
    PW_POLL,
    __resetPostWatch,
    alertNotice,
    fmtAgo,
    fmtClock,
    fmtWhen,
    isForeign,
    explainPost,
    getPostWatch,
    groupPeople,
    listAiModels,
    markPostsRead,
    paceText,
    platformLine,
    saveAiSettings,
    postNotice,
    setPopup,
    setWatchInterval,
    snippet,
    sourceStateText,
    splitPosts,
    subscribePostWatch,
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

    it('之後的新貼文：通知一則、未讀加一；勾選前的不通知也不算未讀；看過面板歸零', async () => {
        server.posts = [post()];
        await open();
        server.posts.push(post({ text: '新的一篇' }), post({ initial: true }));
        await nextPoll();
        expect(m.notify.map((x) => x.title)).toEqual(['巴ZZ 在 FB 發文']);
        expect(m.notify[0]?.body).toContain('https://www.facebook.com/x/posts/2');
        expect(getPostWatch().unread).toBe(1);
        markPostsRead();
        expect(getPostWatch().unread).toBe(0);
        expect(store.get('sj-postwatch-read')).toBe('3');
    });

    it('一次很多篇：只跳前 3 篇，其餘合成一則；讀不到的提醒也送', async () => {
        await open();
        for (let i = 0; i < 5; i += 1) server.posts.push(post());
        server.alerts.push({ seq: 99, at: T0, kind: 'down', person: 'banini', platform: 'ig', text: 'IG 要求登入', fails: 3 });
        await nextPoll();
        expect(m.notify.map((x) => x.title)).toEqual([
            '巴ZZ 在 FB 發文',
            '巴ZZ 在 FB 發文',
            '巴ZZ 在 FB 發文',
            '名人發文：另外還有 2 篇新貼文',
            '名人發文：巴ZZ 的 IG 連續 3 次讀不到',
        ]);
    });

    it('不跳出提示：照樣記在通知中心', async () => {
        await open();
        setPopup(false);
        server.posts.push(post());
        await nextPoll();
        expect(m.notify).toHaveLength(0);
        expect(m.logged).toHaveLength(1);
    });

    it('同一個瀏覽器開兩個分頁：另一個分頁不重複通知', async () => {
        await open();
        server.posts.push(post());
        await nextPoll();
        expect(m.notify).toHaveLength(1);
        unsub?.();
        await open(); // 另一個分頁（同一份瀏覽器存放區）
        await nextPoll();
        expect(m.notify).toHaveLength(1);
    });

    it('拿掉的貼文（人刪掉、換了帳號）：從畫面上移掉、未讀跟著扣', async () => {
        await open();
        const p = post({ text: '之後會被拿掉' });
        server.posts.push(p);
        await nextPoll();
        expect(getPostWatch().unread).toBe(1);
        Object.assign(p, { rev: 60, gone: true, text: '', url: '', id: '' });
        await nextPoll();
        expect(getPostWatch().posts).toHaveLength(0);
        expect(getPostWatch().unread).toBe(0);
        expect(m.notify).toHaveLength(1);
    });

    it('後來併進「也發在」的：更新畫面，不再通知', async () => {
        await open();
        const p = post();
        server.posts.push(p);
        await nextPoll();
        Object.assign(p, { rev: 50, also: [{ platform: 'threads', url: 'https://www.threads.com/@x/post/y', id: 'th_1' }] });
        await nextPoll();
        expect(m.notify).toHaveLength(1);
        expect(getPostWatch().posts[0]?.also).toHaveLength(1);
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

    it('偵測程式的資料重新開始（流水號變小）：整份重拿，不會卡住不通知', async () => {
        server.posts = [post(), post(), post()];
        await open();
        n = 0;
        server.posts = [post()];
        server.calls.length = 0;
        await nextPoll();
        await vi.advanceTimersByTimeAsync(5); // 假時鐘在一輪裡排的 0 毫秒計時器算 1 毫秒
        expect(server.calls).toEqual(['/postwatch/feed?after=3', '/postwatch/feed?after=0']);
        expect(getPostWatch().posts.map((p) => p.key)).toEqual([1]);
        server.posts.push(post());
        await nextPoll();
        expect(m.notify).toHaveLength(1);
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
