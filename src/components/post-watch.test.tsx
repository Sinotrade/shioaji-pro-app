// 名人發文偵測面板：貼文卡片（平台、網址直接印出來、新／勾選前）、狀態列、今日最新／過去 24 小時、追蹤名單（新增、修改、刪除）、頂欄標籤
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PwAiInput, PwAiSaveResult, PwAiView, PwPersonInput, PwPost, PwSaveResult, PwSnapshot, PwView } from '../lib/post-watch';

const m = vi.hoisted(() => ({
    snap: null as unknown as PwSnapshot,
    selected: [] as string[][],
    saved: [] as PwPersonInput[],
    saveResult: { ok: true } as PwSaveResult,
    deleted: [] as string[],
    resets: [] as string[],
    intervals: [] as unknown[],
    explained: [] as number[],
    explainErr: '',
    translated: [] as number[],
    translateErr: '',
    aiSaved: [] as PwAiInput[],
    aiResult: { ok: true } as PwAiSaveResult,
    aiModelsAsked: [] as Partial<PwAiInput>[],
    aiModels: { ok: true, models: ['claude-haiku-5-5', 'claude-opus-5-5'] } as { ok: boolean; models?: string[]; error?: string },
    keyDeleted: 0,
}));
vi.mock('../lib/trade', () => ({ notify: () => {}, logNotice: () => {} }));
vi.mock('../hooks/use-post-watch', () => ({ usePostWatch: () => m.snap }));
vi.mock('../lib/post-watch', async (orig) => ({
    ...(await orig<typeof import('../lib/post-watch')>()),
    selectPeople: async (ids: string[]) => {
        m.selected.push(ids);
        return '';
    },
    markPostsRead: () => {},
    savePerson: async (input: PwPersonInput) => {
        m.saved.push(input);
        return m.saveResult;
    },
    deletePerson: async (id: string) => {
        m.deleted.push(id);
        return '';
    },
    resetPerson: async (id: string) => {
        m.resets.push(id);
        return '';
    },
    setWatchInterval: async (v: unknown) => {
        m.intervals.push(v);
        return '';
    },
    explainPost: async (key: number) => {
        m.explained.push(key);
        return m.explainErr;
    },
    translatePost: async (key: number) => {
        m.translated.push(key);
        return m.translateErr;
    },
    saveAiSettings: async (input: PwAiInput) => {
        m.aiSaved.push(input);
        return m.aiResult;
    },
    listAiModels: async (input: Partial<PwAiInput>) => {
        m.aiModelsAsked.push(input);
        return m.aiModels;
    },
    deleteAiKey: async () => {
        m.keyDeleted += 1;
        return '';
    },
}));

const { PostCard, PostWatchChip, PostWatchPanel, overallStatus } = await import('./post-watch');

const T0 = Date.parse('2026-12-08T10:00:00+08:00');
const view = (over: Partial<PwView> = {}): PwView => ({
    now: T0,
    paused: false,
    seq: 3,
    selected: ['banini'],
    people: [
        {
            id: 'banini',
            name: '巴ZZ',
            intro: '財經網紅',
            selected: true,
            sources: [
                { platform: 'fb', label: 'FB', pageUrl: 'https://www.facebook.com/DieWithoutBang/', state: 'ok', lastOk: T0, lastTry: T0, nextAt: T0 + 600_000, fails: 0, error: '' },
                { platform: 'threads', label: 'Threads', pageUrl: 'https://www.threads.com/@banini31', state: 'ok', lastOk: T0, lastTry: T0, nextAt: T0 + 600_000, fails: 0, error: '' },
                { platform: 'ig', label: 'IG', pageUrl: 'https://www.instagram.com/banini31/', state: 'err', lastOk: 0, lastTry: T0, nextAt: T0 + 900_000, fails: 3, error: 'IG 要求登入' },
            ],
        },
    ],
    ...over,
});
const post = (over: Partial<PwPost> = {}): PwPost => ({
    key: 3,
    rev: 5,
    person: 'banini',
    platform: 'fb',
    id: 'fb_3',
    url: 'https://www.facebook.com/DieWithoutBang/posts/3',
    text: '今天又賠了',
    at: T0 - 5 * 60_000,
    images: ['https://scontent.xx.fbcdn.net/a.jpg'],
    video: false,
    cover: '',
    also: [{ platform: 'threads', url: 'https://www.threads.com/@banini31/post/Abc', id: 'th_9' }],
    found: T0,
    initial: false,
    ...over,
});
const snapOf = (over: Partial<PwSnapshot> = {}): PwSnapshot => ({
    status: 'ok',
    error: '',
    view: view(),
    posts: [post()],
    alerts: [],
    seq: 5,
    readKey: 2,
    unread: 1,
    popup: true,
    fed: true,
    ...over,
});

const textOf = (node: ReactTestInstance): string => node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
let view0: ReactTestRenderer | null = null;
async function render(el: ReturnType<typeof createElement>) {
    await act(async () => {
        view0 = create(el);
    });
    return view0 as unknown as ReactTestRenderer;
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    m.snap = snapOf();
    m.selected.length = 0;
    m.saved.length = 0;
    m.deleted.length = 0;
    m.resets.length = 0;
    m.intervals.length = 0;
    m.saveResult = { ok: true };
    m.explained.length = 0;
    m.explainErr = '';
    m.translated.length = 0;
    m.translateErr = '';
    m.aiSaved.length = 0;
    m.aiResult = { ok: true };
    m.aiModelsAsked.length = 0;
    m.keyDeleted = 0;
});

const buttonOf = (root: ReactTestInstance, label: string) => root.findAllByType('button').find((b) => textOf(b).includes(label));
async function openTab(r: ReactTestRenderer, label: string) {
    const tab = r.root.findAllByType('button').find((b) => b.props.role === 'tab' && textOf(b).startsWith(label));
    await act(async () => tab?.props.onClick());
}
afterEach(() => {
    act(() => view0?.unmount());
    view0 = null;
    vi.useRealTimers();
});

describe('貼文卡片', () => {
    it('寫出誰、在哪些平台（主要的在前）、多久前、內文，網址直接印出來', async () => {
        const r = await render(createElement(PostCard, { post: post(), name: '巴ZZ', now: T0, fresh: true }));
        const all = textOf(r.root);
        expect(all).toContain('巴ZZ');
        expect(all).toContain('今天又賠了');
        expect(all).toContain('5 分鐘前');
        expect(all).toContain('新');
        const links = r.root.findAllByType('a').map((a) => a.props.href as string);
        expect(links).toContain('https://www.facebook.com/DieWithoutBang/posts/3');
        expect(links).toContain('https://www.threads.com/@banini31/post/Abc');
        // 網址本身印在畫面上（不是藏在「原文」兩個字後面）
        expect(all).toContain('https://www.facebook.com/DieWithoutBang/posts/3');
        expect(all).toContain('https://www.threads.com/@banini31/post/Abc');
        // 附圖經偵測程式轉送
        const img = r.root.findByType('img');
        expect(img.props.src).toBe(`/postwatch/img?u=${encodeURIComponent('https://scontent.xx.fbcdn.net/a.jpg')}`);
        // 外部連結都開新分頁、不帶來源
        for (const a of r.root.findAllByType('a')) {
            expect(a.props.target).toBe('_blank');
            expect(a.props.rel).toBe('noopener noreferrer');
        }
    });

    it('勾選前的貼文標出來；沒有文字的影片寫是影片', async () => {
        const r = await render(createElement(PostCard, { post: post({ initial: true, text: '', video: true, images: [], also: [] }), name: '巴ZZ', now: T0, fresh: false }));
        const all = textOf(r.root);
        expect(all).toContain('勾選前');
        expect(all).toContain('沒有文字，是一支影片');
        expect(all).not.toContain('新');
    });

    it('很長的貼文先收起來，可以展開', async () => {
        const r = await render(createElement(PostCard, { post: post({ text: '字'.repeat(400) }), name: '巴ZZ', now: T0, fresh: false }));
        const btn = r.root.findAllByType('button').find((b) => textOf(b) === '展開全文');
        expect(btn).toBeTruthy();
        await act(async () => btn?.props.onClick());
        expect(r.root.findAllByType('button').some((b) => textOf(b) === '收起')).toBe(true);
    });
});

describe('面板', () => {
    it('狀態列：偵測中、有平台讀不到時寫出來', () => {
        expect(overallStatus(snapOf()).text).toBe('偵測中・1 個平台讀不到');
        expect(overallStatus(snapOf({ view: view({ paused: true }) })).text).toBe('已暫停');
        expect(overallStatus(snapOf({ view: view({ selected: [], people: view().people.map((p) => ({ ...p, selected: false })) }) })).text).toBe('還沒勾選要追蹤的人');
        expect(overallStatus(snapOf({ status: 'nobackend', view: null })).text).toBe('偵測程式沒有載入');
    });

    it('今日最新分頁：未讀數、貼文、頁尾說明', async () => {
        const r = await render(createElement(PostWatchPanel));
        const all = textOf(r.root);
        expect(all).toContain('今日最新1');
        expect(all).toContain('過去 24 小時');
        expect(all).toContain('追蹤名單1/1');
        expect(all).toContain('今天又賠了');
        expect(all).toContain('未經解讀，不構成投資建議');
    });

    it('過去 24 小時：勾選前的、昨天的；超過 24 小時的、取消勾選的人不列', async () => {
        m.snap = snapOf({
            posts: [
                post(),
                post({ key: 4, id: 'fb_4', text: '勾選前就發了', initial: true, at: T0 - 2 * 3_600_000 }),
                post({ key: 5, id: 'fb_5', text: '昨天下午的', at: T0 - 20 * 3_600_000 }),
                post({ key: 6, id: 'fb_6', text: '一天多前的', at: T0 - 30 * 3_600_000 }),
                post({ key: 7, id: 'fb_7', text: '沒勾選的人', person: 'other' }),
            ],
        });
        const r = await render(createElement(PostWatchPanel));
        let all = textOf(r.root);
        expect(all).toContain('今天又賠了');
        expect(all).not.toContain('勾選前就發了');
        expect(all).not.toContain('沒勾選的人');
        expect(all).toContain('過去 24 小時2');
        await openTab(r, '過去 24 小時');
        all = textOf(r.root);
        expect(all).toContain('勾選前就發了');
        expect(all).toContain('昨天下午的');
        expect(all).not.toContain('一天多前的');
        expect(all).not.toContain('今天又賠了');
    });

    it('今日最新還沒有貼文：寫下次檢查的時間，可以跳到過去 24 小時', async () => {
        m.snap = snapOf({ posts: [post({ initial: true, at: T0 - 3_600_000 })], unread: 0 });
        const r = await render(createElement(PostWatchPanel));
        const all = textOf(r.root);
        expect(all).toContain('今天還沒有新貼文');
        expect(all).toContain('下次檢查 10:10');
        const go = buttonOf(r.root, '看過去 24 小時（1 則）');
        expect(go).toBeTruthy();
        await act(async () => go!.props.onClick());
        expect(textOf(r.root)).toContain('今天又賠了');
    });

    it('追蹤名單分頁：每個平台的狀態、勾選會送出', async () => {
        const r = await render(createElement(PostWatchPanel));
        await openTab(r, '追蹤名單');
        const all = textOf(r.root);
        expect(all).toContain('財經網紅');
        expect(all).toContain('10:00 讀到・10:10 再看');
        expect(all).toContain('讀不到：IG 要求登入（連續 3 次，10:15 再看）');
        const box = r.root.findAll((x) => x.type === 'input' && x.props['aria-label'] === '追蹤 巴ZZ')[0];
        expect(box).toBeTruthy();
        await act(async () => box!.props.onChange());
        expect(m.selected).toEqual([[]]);
    });

    it('名單分組：台灣財經、國際、自己新增各一組，寫勾了幾位；沒勾的人只列平台標籤，勾了才列狀態', async () => {
        const off = (id: string, name: string, group: string, pf: 'fb' | 'x', url: string): PwView['people'][number] => ({
            id,
            name,
            intro: '',
            group,
            selected: false,
            sources: [{ platform: pf, label: pf === 'fb' ? 'FB' : 'X', pageUrl: url, state: 'off', lastOk: 0, lastTry: 0, nextAt: 0, fails: 0, error: '' }],
        });
        const base = view().people.map((p) => ({ ...p, group: '台灣財經' }));
        const mine = { ...off('u-1', '我的人', '', 'fb', 'https://www.facebook.com/mine'), custom: true };
        m.snap = snapOf({
            view: view({
                people: [...base, off('musk', '馬斯克', '國際', 'x', 'https://x.com/elonmusk'), mine, off('gooaye', '股癌', '台灣財經', 'fb', 'https://www.facebook.com/gooaye')],
            }),
        });
        const r = await render(createElement(PostWatchPanel));
        await openTab(r, '追蹤名單');
        const all = textOf(r.root);
        const at = (t: string) => all.indexOf(t);
        // 台灣財經（巴ZZ、股癌）→ 國際 → 自己新增（放最後）
        expect(at('台灣財經勾了 1／2')).toBeGreaterThan(-1);
        expect(at('國際勾了 0／1')).toBeGreaterThan(at('股癌'));
        expect(at('自己新增勾了 0／1')).toBeGreaterThan(at('馬斯克'));
        // 沒勾的：平台標籤是連結、沒有「沒有勾選」的狀態列
        expect(all).not.toContain('沒有勾選');
        const links = r.root.findAll((x) => x.type === 'a' && x.props.href === 'https://x.com/elonmusk');
        expect(links).toHaveLength(1);
        expect(textOf(links[0]!)).toBe('X');
        // 勾了的照舊列每個平台的狀態
        expect(all).toContain('10:00 讀到・10:10 再看');
    });

    it('新增追蹤的人：錯誤寫在那一格下面、改好就加入；自己新增的可以修改、刪除', async () => {
        const platforms = [
            { id: 'fb' as const, label: 'FB', placeholder: 'FB網址' },
            { id: 'threads' as const, label: 'Threads', placeholder: 'TH帳號' },
            { id: 'ig' as const, label: 'IG', placeholder: 'IG帳號' },
        ];
        const mine = {
            id: 'u-1',
            name: '新朋友',
            intro: '',
            custom: true,
            selected: true,
            sources: [{ platform: 'ig' as const, label: 'IG', pageUrl: 'https://www.instagram.com/newguy/', input: '@newguy', state: 'wait' as const, lastOk: 0, lastTry: 0, nextAt: 0, fails: 0, error: '' }],
        };
        m.snap = snapOf({ view: view({ platforms, custom: { count: 1, max: 20 }, selected: ['banini', 'u-1'], people: [...view().people, mine] }) });
        const r = await render(createElement(PostWatchPanel));
        await openTab(r, '追蹤名單');
        expect(textOf(r.root)).toContain('自己新增');
        await act(async () => buttonOf(r.root, '新增追蹤的人')!.props.onClick());
        const input = (ph: string) => r.root.find((x) => x.type === 'input' && x.props.placeholder === ph);
        await act(async () => input('例如：某某老師').props.onChange({ target: { value: '另一位' } }));
        await act(async () => input('IG帳號').props.onChange({ target: { value: 'https://www.instagram.com/p/abc/' } }));
        m.saveResult = { ok: false, errors: { ig: '這是單篇貼文的網址' } };
        await act(async () => r.root.findByType('form').props.onSubmit({ preventDefault() {} }));
        expect(textOf(r.root)).toContain('這是單篇貼文的網址');
        await act(async () => input('IG帳號').props.onChange({ target: { value: '@another' } }));
        expect(textOf(r.root)).not.toContain('這是單篇貼文的網址');
        m.saveResult = { ok: true, id: 'u-2' };
        await act(async () => r.root.findByType('form').props.onSubmit({ preventDefault() {} }));
        expect(m.saved[1]).toEqual({ id: undefined, name: '另一位', intro: '', links: { ig: '@another' } });
        expect(r.root.findAllByType('form')).toHaveLength(0);
        // 修改：帶出原本填的
        await act(async () => buttonOf(r.root, '修改')!.props.onClick());
        expect(input('例如：某某老師').props.value).toBe('新朋友');
        expect(input('IG帳號').props.value).toBe('@newguy');
        await act(async () => buttonOf(r.root, '取消')!.props.onClick());
        // 刪除要再按一次確認
        await act(async () => buttonOf(r.root, '刪除')!.props.onClick());
        expect(textOf(r.root)).toContain('確定刪掉「新朋友」');
        const sure = r.root.findAllByType('button').filter((b) => textOf(b) === '刪除');
        await act(async () => sure[sure.length - 1]!.props.onClick());
        expect(m.deleted).toEqual(['u-1']);
    });

    it('舊版偵測程式（偵測程式還沒重開）：新增的按鈕、偵測間隔都不能動，寫出怎麼辦', async () => {
        const r = await render(createElement(PostWatchPanel));
        await openTab(r, '追蹤名單');
        expect(buttonOf(r.root, '新增追蹤的人')!.props.disabled).toBe(true);
        expect(r.root.findByType('select').props.disabled).toBe(true);
        const all = textOf(r.root);
        expect(all).toContain('重開偵測程式（contrib/post-watch）後才能新增');
        expect(all).toContain('重開偵測程式（contrib/post-watch）後才能設定');
    });

    it('偵測間隔：選單、現在大約多久一次、選了會送出；選最密的寫會被擋、IG 有下限', async () => {
        const MIN = 60_000;
        const interval = {
            value: 'auto' as const,
            choices: [5, 10, 15, 30, 60],
            igMin: 20,
            autoText: '平日盤中每 10 分鐘、凌晨 1～7 點每 30 分鐘、其他時間每 15 分鐘',
            current: { fb: 10 * MIN, threads: 10 * MIN, ig: 20 * MIN },
            plain: { fb: 10 * MIN, threads: 10 * MIN, ig: 20 * MIN },
        };
        m.snap = snapOf({ view: view({ interval }) });
        const r = await render(createElement(PostWatchPanel));
        await openTab(r, '追蹤名單');
        let all = textOf(r.root);
        expect(all).toContain('自動：平日盤中每 10 分鐘');
        expect(all).toContain('現在大約：FB、Threads 每 10 分鐘，IG 每 20 分鐘。');
        const sel = r.root.findByType('select');
        expect(sel.props.value).toBe('auto');
        expect(sel.props.disabled).toBe(false);
        expect(sel.findAllByType('option').map((o) => textOf(o))).toEqual(['自動（建議）', '每 5 分鐘（越密越容易被擋）', '每 10 分鐘', '每 15 分鐘', '每 30 分鐘', '每 60 分鐘']);
        await act(async () => sel.props.onChange({ target: { value: '5' } }));
        expect(m.intervals).toEqual([5]);
        await act(async () => r.root.findByType('select').props.onChange({ target: { value: 'auto' } }));
        expect(m.intervals).toEqual([5, 'auto']);
        // 選了最密的：寫會被擋、IG 最快 20 分；選 60 分：寫可能漏
        m.snap = snapOf({ view: view({ interval: { ...interval, value: 5, current: { fb: 5 * MIN, threads: 5 * MIN, ig: 20 * MIN } } }) });
        await act(async () => r.update(createElement(PostWatchPanel)));
        all = textOf(r.root);
        expect(all).toContain('越密越容易被平台暫時擋住');
        expect(all).toContain('現在大約：FB、Threads 每 5 分鐘，IG 每 20 分鐘（IG 最快 20 分鐘一次）');
        expect(all).not.toContain('自動：');
        const hour = { fb: 60 * MIN, threads: 60 * MIN, ig: 60 * MIN };
        m.snap = snapOf({ view: view({ interval: { ...interval, value: 60, current: hour, plain: hour } }) });
        await act(async () => r.update(createElement(PostWatchPanel)));
        all = textOf(r.root);
        expect(all).toContain('比較早的可能漏掉');
        expect(all).not.toContain('越密越容易被平台暫時擋住');
    });

    it('偵測程式沒載入：寫出怎麼辦', async () => {
        m.snap = snapOf({ status: 'nobackend', view: null, posts: [], unread: 0 });
        const r = await render(createElement(PostWatchPanel));
        expect(textOf(r.root)).toContain('重開偵測程式');
    });
});

const aiView = (over: Partial<PwAiView> = {}): PwAiView => ({
    providers: [
        { id: 'anthropic', label: 'Claude（Anthropic）', needsBase: false, model: 'claude-opus-5-5' },
        { id: 'openai', label: 'ChatGPT（OpenAI）', needsBase: false, model: '' },
        { id: 'custom', label: '其他（相容 OpenAI 的網址）', needsBase: true, model: '' },
    ],
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    baseUrl: '',
    auto: false,
    dailyMax: 50,
    usedToday: 1,
    hasKey: true,
    keyTail: 'abcd',
    prompt: '',
    defaultPrompt: '照這個格式寫：…',
    ready: true,
    busy: 0,
    ...over,
});

describe('AI 解讀', () => {
    it('貼文卡片：設定好了才有按鈕，按了送出；解讀中、解讀好了（誰的哪個模型、不是投資建議）、失敗可以再試', async () => {
        const r = await render(createElement(PostCard, { post: post(), name: '巴ZZ', now: T0, fresh: false, ai: aiView() }));
        const btn = buttonOf(r.root, 'AI 解讀');
        expect(btn).toBeTruthy();
        await act(async () => btn!.props.onClick());
        expect(m.explained).toEqual([3]);

        // 還沒設定：有給 onSetupAi 才放灰的按鈕，按了到設定、不送解讀；舊的偵測程式（沒有 ai）不放
        const none = await render(createElement(PostCard, { post: post(), name: '巴ZZ', now: T0, fresh: false, ai: aiView({ ready: false }) }));
        expect(buttonOf(none.root, 'AI 解讀')).toBeUndefined();
        let asked = 0;
        const idle = await render(
            createElement(PostCard, {
                post: post(),
                name: '巴ZZ',
                now: T0,
                fresh: false,
                ai: aiView({ ready: false, hasKey: false }),
                onSetupAi: () => {
                    asked += 1;
                },
            }),
        );
        const setupBtn = buttonOf(idle.root, 'AI 解讀');
        expect(setupBtn).toBeTruthy();
        await act(async () => setupBtn!.props.onClick());
        expect(asked).toBe(1);
        expect(m.explained).toEqual([3]);
        const oldBackend = await render(createElement(PostCard, { post: post(), name: '巴ZZ', now: T0, fresh: false, onSetupAi: () => {} }));
        expect(buttonOf(oldBackend.root, 'AI 解讀')).toBeUndefined();
        const noText = await render(createElement(PostCard, { post: post({ text: '' }), name: '巴ZZ', now: T0, fresh: false, ai: aiView() }));
        expect(buttonOf(noText.root, 'AI 解讀')).toBeUndefined();

        const pending = await render(createElement(PostCard, { post: post({ ai: { state: 'pending', at: T0 } }), name: '巴ZZ', now: T0, fresh: false, ai: aiView() }));
        expect(textOf(pending.root)).toContain('AI 解讀中…');

        const done = await render(
            createElement(PostCard, {
                post: post({ ai: { state: 'done', text: '重點：她今天又賠了。\n提到的標的：沒有', provider: 'anthropic', model: 'claude-opus-5-5', at: T0 } }),
                name: '巴ZZ',
                now: T0,
                fresh: false,
                ai: aiView(),
            }),
        );
        const all = textOf(done.root);
        expect(all).toContain('重點：她今天又賠了。\n提到的標的：沒有');
        expect(all).toContain('Claude（Anthropic）・claude-opus-5-5｜用你自己的 AI 金鑰產生，可能有錯，只供參考，不是投資建議');
        expect(buttonOf(done.root, 'AI 解讀')).toBeUndefined();

        const failed = await render(createElement(PostCard, { post: post({ ai: { state: 'error', error: '金鑰不對或沒有權限（401）', at: T0 } }), name: '巴ZZ', now: T0, fresh: false, ai: aiView() }));
        expect(textOf(failed.root)).toContain('AI 解讀失敗：金鑰不對或沒有權限（401）');
        expect(buttonOf(failed.root, '再試一次')).toBeTruthy();
    });

    it('設定：平常收起來只寫一行；打開後金鑰欄只寫後 4 碼、存的時候送出填的內容；讀模型會確認金鑰', async () => {
        m.snap = snapOf({ view: view({ ai: aiView() }) });
        const r = await render(createElement(PostWatchPanel));
        await openTab(r, '追蹤名單');
        expect(textOf(r.root)).toContain('Claude（Anthropic）・claude-opus-5-5・按了才解讀；今天 1／50 次');
        expect(r.root.findAll((x) => x.type === 'form')).toHaveLength(0);
        await act(async () => buttonOf(r.root, '設定AI API')!.props.onClick());
        const keyBox = r.root.findAll((x) => x.type === 'input' && x.props.type === 'password')[0]!;
        expect(keyBox.props.value).toBe('');
        expect(keyBox.props.placeholder).toBe('已存（…abcd）：要換才貼新的');
        expect(JSON.stringify(r.toJSON())).not.toContain('sk-');
        await act(async () => keyBox.props.onChange({ target: { value: '  sk-new-key-123456  ' } }));
        await act(async () => buttonOf(r.root, '讀取可用的模型')!.props.onClick());
        expect(m.aiModelsAsked).toEqual([{ provider: 'anthropic', baseUrl: '', key: 'sk-new-key-123456' }]);
        expect(textOf(r.root)).toContain('金鑰可以用，讀到 2 個模型');
        expect(r.root.findAll((x) => x.type === 'option' && x.props.value === 'claude-haiku-5-5')).toHaveLength(1);
        const autoBox = r.root.findAll((x) => x.type === 'input' && x.props.type === 'checkbox' && textOf(x.parent!).includes('新貼文自動解讀'))[0]!;
        await act(async () => autoBox.props.onChange({ target: { checked: true } }));
        await act(async () => r.root.findByType('form').props.onSubmit({ preventDefault() {} }));
        expect(m.aiSaved).toEqual([{ provider: 'anthropic', model: 'claude-opus-5-5', baseUrl: '', auto: true, dailyMax: 50, prompt: '', key: 'sk-new-key-123456' }]);
        expect(r.root.findAll((x) => x.type === 'form')).toHaveLength(0); // 存好就收起來
    });

    it('設定：存不起來時逐格寫原因；換一家會提醒金鑰要重貼；舊的偵測程式寫要重開', async () => {
        m.snap = snapOf({ view: view({ ai: aiView() }) });
        m.aiResult = { ok: false, errors: { baseUrl: '要用 https 開頭的網址' } };
        const r = await render(createElement(PostWatchPanel));
        await openTab(r, '追蹤名單');
        await act(async () => buttonOf(r.root, '設定AI API')!.props.onClick());
        const sel = r.root.findAll((x) => x.type === 'select' && x.props.value === 'anthropic')[0]!;
        await act(async () => sel.props.onChange({ target: { value: 'custom' } }));
        expect(textOf(r.root)).toContain('換了 AI 公司或網址：存著的金鑰會清掉');
        expect(r.root.findAll((x) => x.type === 'input' && x.props.placeholder === 'https://api.example.com/v1')).toHaveLength(1);
        await act(async () => r.root.findByType('form').props.onSubmit({ preventDefault() {} }));
        expect(textOf(r.root)).toContain('要用 https 開頭的網址');
        expect(r.root.findAll((x) => x.type === 'form')).toHaveLength(1);

        m.snap = snapOf({ view: view() });
        const old = await render(createElement(PostWatchPanel));
        await openTab(old, '追蹤名單');
        expect(textOf(old.root)).toContain('偵測程式是舊版：重開偵測程式（contrib/post-watch）後才有 AI 解讀');
    });

    it('還沒設定：貼文上按「AI 解讀」跳到追蹤名單、直接打開設定；底下那行照有沒有用 AI 改寫', async () => {
        m.snap = snapOf({ view: view({ ai: aiView({ ready: false, hasKey: false, provider: '', model: '' }) }) });
        const r = await render(createElement(PostWatchPanel));
        expect(textOf(r.root)).toContain('未經解讀，不構成投資建議');
        expect(r.root.findAll((x) => x.type === 'form')).toHaveLength(0);
        await act(async () => buttonOf(r.root, 'AI 解讀')!.props.onClick());
        expect(r.root.findAll((x) => x.type === 'form')).toHaveLength(1);
        expect(textOf(r.root)).toContain('先設定 AI 解讀');
        expect(m.explained).toEqual([]);
        // 回到今日最新再回來：不會自己再打開
        await openTab(r, '今日最新');
        await openTab(r, '追蹤名單');
        expect(r.root.findAll((x) => x.type === 'form')).toHaveLength(0);
        // 設定好了：底下那行改寫，不再說「未經解讀」
        m.snap = snapOf({ view: view({ ai: aiView() }) });
        await act(async () => r.update(createElement(PostWatchPanel)));
        expect(textOf(r.root)).toContain('AI 解讀、翻譯用你自己的金鑰產生，只供參考，不構成投資建議');
        expect(textOf(r.root)).not.toContain('未經解讀');
    });
});

describe('AI 翻譯（外文貼文）', () => {
    const en = 'Tariffs on chips start Monday. We will make America great again, the market will love it!';
    const trDone = { state: 'done' as const, text: '晶片關稅週一開始。我們會讓美國再次偉大，市場會很喜歡！', provider: 'anthropic', model: 'claude-opus-5-5', at: T0 };

    it('外文貼文：原文下面放「翻譯成中文」，按了送出；中文、翻譯關掉、舊的偵測程式不放', async () => {
        const r = await render(createElement(PostCard, { post: post({ text: en }), name: '川普', now: T0, fresh: false, ai: aiView({ tr: 'manual' }) }));
        const btn = buttonOf(r.root, '翻譯成中文');
        expect(btn).toBeTruthy();
        await act(async () => btn!.props.onClick());
        expect(m.translated).toEqual([3]);

        const zh = await render(createElement(PostCard, { post: post(), name: '巴ZZ', now: T0, fresh: false, ai: aiView({ tr: 'manual' }) }));
        expect(buttonOf(zh.root, '翻譯成中文')).toBeUndefined();
        const off = await render(createElement(PostCard, { post: post({ text: en }), name: '川普', now: T0, fresh: false, ai: aiView({ tr: 'off' }) }));
        expect(buttonOf(off.root, '翻譯成中文')).toBeUndefined();
        const old = await render(createElement(PostCard, { post: post({ text: en }), name: '川普', now: T0, fresh: false, ai: aiView() }));
        expect(buttonOf(old.root, '翻譯成中文')).toBeUndefined();

        // 還沒設定：有給 onSetupAi 才放灰的，按了到設定、不送翻譯
        let asked = 0;
        const idle = await render(
            createElement(PostCard, { post: post({ text: en }), name: '川普', now: T0, fresh: false, ai: aiView({ tr: 'manual', ready: false, hasKey: false }), onSetupAi: () => (asked += 1) }),
        );
        await act(async () => buttonOf(idle.root, '翻譯成中文')!.props.onClick());
        expect(asked).toBe(1);
        expect(m.translated).toEqual([3]);
    });

    it('翻譯中、翻好了（譯文在原文下面、原文收成 3 行、誰的哪個模型、以原文為準）、失敗可以再翻', async () => {
        const pending = await render(createElement(PostCard, { post: post({ text: en, tr: { state: 'pending', at: T0 } }), name: '川普', now: T0, fresh: false, ai: aiView({ tr: 'manual' }) }));
        expect(textOf(pending.root)).toContain('翻譯中…');

        const longEn = `${en}\nSecond line.\nThird line.\nFourth line here.`;
        const done = await render(createElement(PostCard, { post: post({ text: longEn, tr: trDone }), name: '川普', now: T0, fresh: false, ai: aiView({ tr: 'manual' }) }));
        const all = textOf(done.root);
        expect(all).toContain('AI 翻譯');
        expect(all).toContain('晶片關稅週一開始。');
        expect(all).toContain('Claude（Anthropic）・claude-opus-5-5｜AI 翻譯，可能有錯，以原文為準');
        expect(buttonOf(done.root, '展開原文')).toBeTruthy();
        expect(buttonOf(done.root, '翻譯成中文')).toBeUndefined();

        const failed = await render(
            createElement(PostCard, { post: post({ text: en, tr: { state: 'error', error: 'AI 等太久沒回應', at: T0 } }), name: '川普', now: T0, fresh: false, ai: aiView({ tr: 'manual' }) }),
        );
        expect(textOf(failed.root)).toContain('翻譯失敗：AI 等太久沒回應');
        expect(buttonOf(failed.root, '再翻一次')).toBeTruthy();
    });

    it('設定：一行裡寫翻譯怎麼設；打開後可以選按了才翻、自動翻、不翻譯，存的時候一起送', async () => {
        m.snap = snapOf({ view: view({ ai: aiView({ tr: 'manual' }) }) });
        const r = await render(createElement(PostWatchPanel));
        await openTab(r, '追蹤名單');
        expect(textOf(r.root)).toContain('・按了才解讀・外文按了才翻譯；今天 1／50 次');
        await act(async () => buttonOf(r.root, '設定AI API')!.props.onClick());
        const sel = r.root.findAll((x) => x.type === 'select' && x.props.value === 'manual')[0]!;
        expect(sel.findAllByType('option').map((o) => o.props.value)).toEqual(['manual', 'auto', 'off']);
        await act(async () => sel.props.onChange({ target: { value: 'auto' } }));
        await act(async () => r.root.findByType('form').props.onSubmit({ preventDefault() {} }));
        expect(m.aiSaved.at(-1)?.tr).toBe('auto');
    });
});

describe('頂欄標籤', () => {
    it('有勾人才出現；未讀幾篇；讀不到三次以上變黃', async () => {
        let r = await render(createElement(PostWatchChip, { onClick: () => {} }));
        expect(textOf(r.root)).toBe('發文1');
        expect(String(r.root.findByType('button').props.title)).toContain('有平台讀不到');
        act(() => r.unmount());
        m.snap = snapOf({ view: view({ selected: [], people: view().people.map((p) => ({ ...p, selected: false })) }), unread: 0 });
        r = await render(createElement(PostWatchChip, { onClick: () => {} }));
        expect(r.toJSON()).toBeNull();
    });
});

describe('內建的人也能修改', () => {
    const platforms = [
        { id: 'fb' as const, label: 'FB', placeholder: 'FB網址' },
        { id: 'threads' as const, label: 'Threads', placeholder: 'TH帳號' },
        { id: 'ig' as const, label: 'IG', placeholder: 'IG帳號' },
        { id: 'x' as const, label: 'X', placeholder: 'X帳號' },
    ];

    it('舊的偵測程式（還沒重開，名單沒有 builtin）：內建的不出現「修改」', async () => {
        m.snap = snapOf({ view: view({ platforms }) });
        const r = await render(createElement(PostWatchPanel));
        await openTab(r, '追蹤名單');
        expect(buttonOf(r.root, '修改')).toBeUndefined();
    });

    it('巴ZZ 加 X：按「修改」打開內建的表單、存的時候帶代號；改過的標「改過」、可以還原（先問）', async () => {
        const base = view().people[0]!;
        m.snap = snapOf({ view: view({ platforms, people: [{ ...base, builtin: true, edited: true }] }) });
        const r = await render(createElement(PostWatchPanel));
        await openTab(r, '追蹤名單');
        expect(textOf(r.root)).toContain('改過');
        expect(buttonOf(r.root, '刪除')).toBeUndefined();
        await act(async () => buttonOf(r.root, '修改')!.props.onClick());
        expect(textOf(r.root)).toContain('修改「巴ZZ」（內建）');
        expect(textOf(r.root)).toContain('內建的人可以加平台');
        const input = (ph: string) => r.root.find((x) => x.type === 'input' && x.props.placeholder === ph);
        await act(async () => input('X帳號').props.onChange({ target: { value: '@banini31' } }));
        await act(async () => r.root.findByType('form').props.onSubmit({ preventDefault() {} }));
        expect(m.saved.at(-1)).toMatchObject({ id: 'banini', name: '巴ZZ', links: { x: '@banini31', ig: 'https://www.instagram.com/banini31/' } });
        expect(r.root.findAllByType('form')).toHaveLength(0);

        await act(async () => buttonOf(r.root, '還原')!.props.onClick());
        expect(textOf(r.root)).toContain('還原成內建的設定？');
        expect(m.resets).toEqual([]);
        const yes = r.root.findAllByType('button').filter((b) => textOf(b) === '還原').at(-1)!;
        await act(async () => yes.props.onClick());
        expect(m.resets).toEqual(['banini']);
    });

    it('沒改過的內建：有「修改」、沒有「還原」也沒有「改過」', async () => {
        const base = view().people[0]!;
        m.snap = snapOf({ view: view({ platforms, people: [{ ...base, builtin: true, edited: false }] }) });
        const r = await render(createElement(PostWatchPanel));
        await openTab(r, '追蹤名單');
        expect(buttonOf(r.root, '修改')).toBeDefined();
        expect(buttonOf(r.root, '還原')).toBeUndefined();
        expect(textOf(r.root)).not.toContain('改過');
    });
});
