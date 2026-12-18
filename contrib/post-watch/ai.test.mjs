// launcher-postwatch-ai.test.mjs — 名人發文偵測的 AI 解讀：各家 AI 的請求長相、回應解析、金鑰保護、設定、佇列與每天上限
// 全部用假的網路（不連任何 AI）、假的加密（不叫 PowerShell）。

import { describe, expect, it } from 'vitest';
import {
    AI_PROVIDER_ORDER,
    AI_RULES,
    ANTHROPIC_VERSION,
    DEFAULT_FORMAT,
    SYSTEM_RULES,
    TR_MODES,
    TR_RULES,
    buildPrompt,
    buildTranslatePrompt,
    callAi,
    checkBaseUrl,
    createAi,
    fetchModels,
    needsTranslation,
    scrubKey,
    visionOk,
} from './ai.mjs';

const KEY = 'sk-test-SECRET-1234567890abcd';
const T0 = Date.parse('2026-12-08T10:00:00+08:00');

const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fakeNet(handler) {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
        const call = { url: String(url), method: init.method || 'GET', headers: { ...(init.headers || {}) }, body: init.body ? JSON.parse(init.body) : undefined };
        calls.push(call);
        return handler(call);
    };
    return { calls, fetchImpl };
}

const post = (over = {}) => ({ key: 7, person: 'trump', platform: 'truth', text: 'Tariffs on chips start Monday!', at: T0 - 60_000, also: [{ platform: 'x' }], images: [], ...over });

function fakeWatcher(posts, { oldVersion = false } = {}) {
    const map = new Map(posts.map((p) => [p.key, p]));
    const setter = (field) => (k, v) => {
        const p = map.get(k);
        if (!p) return false;
        if (v) p[field] = v;
        else delete p[field];
        return true;
    };
    const w = { map, postInfo: (k) => (map.has(k) ? { post: map.get(k), name: '川普', intro: '美國總統' } : null), setPostAi: setter('ai') };
    if (!oldVersion) w.setPostTr = setter('tr'); // 舊版偵測程式沒有 setPostTr
    return w;
}

const protect = (s) => `ENC:${Buffer.from(s).toString('base64')}`;
const unprotect = (b) => Buffer.from(String(b).slice(4), 'base64').toString();

function rig({ posts = [post()], net = fakeNet(() => jsonRes({})), disk = new Map(), clock = { t: T0 }, oldVersion = false } = {}) {
    const logs = [];
    const watcher = fakeWatcher(posts, { oldVersion });
    const ai = createAi({
        file: 'C:/data/custom/postwatch-ai.json',
        watcher,
        readFileJson: (f) => (disk.has(f) ? JSON.parse(disk.get(f)) : null),
        writeFileJson: (f, d) => disk.set(f, JSON.stringify(d)),
        log: (m) => logs.push(m),
        fetchImpl: net.fetchImpl,
        now: () => clock.t,
        protect,
        unprotect,
    });
    return { ai, watcher, net, disk, logs, clock };
}

const claudeOk = (text = '重點：川普說週一開始對晶片課關稅。', extra = {}) =>
    jsonRes({ model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }], ...extra });

describe('各家 AI 的請求長相', () => {
    const prompt = { system: 'SYS', user: 'USER' };

    it('Claude Opus 5.5：官方 HTTP 介面、API 版本 2026-10-21、effort low、被拒絕時伺服器改用別的模型（fallbacks default＋beta）', async () => {
        const net = fakeNet(() => claudeOk());
        const r = await callAi({ provider: 'anthropic', model: 'claude-opus-5-5' }, KEY, prompt, { fetchImpl: net.fetchImpl });
        expect(r).toEqual({ text: '重點：川普說週一開始對晶片課關稅。', model: 'claude-opus-5-5', cut: false });
        const c = net.calls[0];
        expect(c.url).toBe('https://api.anthropic.com/v1/messages');
        expect(c.headers).toMatchObject({ 'x-api-key': KEY, 'anthropic-version': ANTHROPIC_VERSION, 'anthropic-beta': 'server-side-fallback-2026-07-01', 'content-type': 'application/json' });
        expect(ANTHROPIC_VERSION).toBe('2026-10-21');
        expect(c.body).toEqual({
            model: 'claude-opus-5-5',
            max_tokens: AI_RULES.OUT_TOKENS,
            system: 'SYS',
            messages: [{ role: 'user', content: 'USER' }],
            output_config: { effort: 'low' },
            fallbacks: 'default',
        });
        // 不送已經拿掉的參數
        expect(c.body).not.toHaveProperty('temperature');
        expect(c.body).not.toHaveProperty('thinking');
    });

    it('Claude 舊模型（Haiku 4.5）：不帶 effort、不帶 fallbacks 與 beta 標頭', async () => {
        const net = fakeNet(() => claudeOk('ok'));
        await callAi({ provider: 'anthropic', model: 'claude-haiku-4-5' }, KEY, prompt, { fetchImpl: net.fetchImpl });
        expect(net.calls[0].body).not.toHaveProperty('output_config');
        expect(net.calls[0].body).not.toHaveProperty('fallbacks');
        expect(net.calls[0].headers).not.toHaveProperty('anthropic-beta');
    });

    it('Claude 拒絕（stop_reason refusal）、只寫到一半、沒有文字', async () => {
        const refuse = fakeNet(() => jsonRes({ stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' }, content: [] }));
        await expect(callAi({ provider: 'anthropic', model: 'claude-opus-5-5' }, KEY, prompt, { fetchImpl: refuse.fetchImpl })).rejects.toThrow('AI 拒絕解讀這篇（cyber）');
        const cut = fakeNet(() => claudeOk('重點：一半', { stop_reason: 'max_tokens' }));
        expect((await callAi({ provider: 'anthropic', model: 'claude-opus-5-5' }, KEY, prompt, { fetchImpl: cut.fetchImpl })).cut).toBe(true);
        const empty = fakeNet(() => jsonRes({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }] }));
        await expect(callAi({ provider: 'anthropic', model: 'claude-opus-5-5' }, KEY, prompt, { fetchImpl: empty.fetchImpl })).rejects.toThrow('AI 沒有回文字');
    });

    it('OpenAI：chat/completions、Bearer、max_completion_tokens；DeepSeek 等相容的用 max_tokens；自訂網址照填的', async () => {
        const ok = () => jsonRes({ model: 'gpt-x', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '重點：A' } }] });
        const net = fakeNet(ok);
        expect((await callAi({ provider: 'openai', model: 'gpt-x' }, KEY, prompt, { fetchImpl: net.fetchImpl })).text).toBe('重點：A');
        expect(net.calls[0]).toMatchObject({ url: 'https://api.openai.com/v1/chat/completions', method: 'POST', headers: { authorization: `Bearer ${KEY}` } });
        expect(net.calls[0].body).toEqual({ model: 'gpt-x', messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'USER' }], max_completion_tokens: AI_RULES.OUT_TOKENS });
        const ds = fakeNet(ok);
        await callAi({ provider: 'deepseek', model: 'deepseek-chat' }, KEY, prompt, { fetchImpl: ds.fetchImpl });
        expect(ds.calls[0].url).toBe('https://api.deepseek.com/chat/completions');
        expect(ds.calls[0].body.max_tokens).toBe(AI_RULES.OUT_TOKENS);
        expect(ds.calls[0].body).not.toHaveProperty('max_completion_tokens');
        const cu = fakeNet(ok);
        await callAi({ provider: 'custom', model: 'llama3.1:8b', baseUrl: 'http://127.0.0.1:11434/v1' }, KEY, prompt, { fetchImpl: cu.fetchImpl });
        expect(cu.calls[0].url).toBe('http://127.0.0.1:11434/v1/chat/completions');
        // 拒絕、內容過濾
        const refuse = fakeNet(() => jsonRes({ choices: [{ finish_reason: 'stop', message: { refusal: '不能幫忙' } }] }));
        await expect(callAi({ provider: 'openai', model: 'gpt-x' }, KEY, prompt, { fetchImpl: refuse.fetchImpl })).rejects.toThrow('AI 拒絕解讀這篇：不能幫忙');
        const filtered = fakeNet(() => jsonRes({ choices: [{ finish_reason: 'content_filter', message: { content: '' } }] }));
        await expect(callAi({ provider: 'xai', model: 'grok-x' }, KEY, prompt, { fetchImpl: filtered.fetchImpl })).rejects.toThrow('內容過濾');
    });

    it('Gemini：generateContent、金鑰放 x-goog-api-key 標頭（不在網址上）、思考的段落不算、被擋講原因', async () => {
        const net = fakeNet(() => jsonRes({ modelVersion: 'gemini-x', candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: '想…' }, { text: '重點：B' }] } }] }));
        const r = await callAi({ provider: 'gemini', model: 'models/gemini-x' }, KEY, prompt, { fetchImpl: net.fetchImpl });
        expect(r.text).toBe('重點：B');
        expect(net.calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-x:generateContent');
        expect(net.calls[0].url).not.toContain(KEY);
        expect(net.calls[0].headers['x-goog-api-key']).toBe(KEY);
        expect(net.calls[0].body).toEqual({
            systemInstruction: { parts: [{ text: 'SYS' }] },
            contents: [{ role: 'user', parts: [{ text: 'USER' }] }],
            generationConfig: { maxOutputTokens: AI_RULES.OUT_TOKENS },
        });
        const blocked = fakeNet(() => jsonRes({ promptFeedback: { blockReason: 'SAFETY' } }));
        await expect(callAi({ provider: 'gemini', model: 'gemini-x' }, KEY, prompt, { fetchImpl: blocked.fetchImpl })).rejects.toThrow('AI 拒絕解讀這篇（SAFETY）');
    });

    it('HTTP 錯誤講成人話；連不上、逾時', async () => {
        const cases = [
            [401, '金鑰不對或沒有權限（401）'],
            [404, '找不到這個模型或網址（404）'],
            [429, 'AI 那邊說太頻繁或額度不夠（429）'],
            [500, 'AI 那邊暫時有問題（500）'],
        ];
        for (const [status, msg] of cases) {
            const net = fakeNet(() => jsonRes({ error: { message: 'detail' } }, status));
            await expect(callAi({ provider: 'openai', model: 'gpt-x' }, KEY, prompt, { fetchImpl: net.fetchImpl })).rejects.toThrow(msg);
        }
        const down = { fetchImpl: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); } };
        await expect(callAi({ provider: 'openai', model: 'gpt-x' }, KEY, prompt, down)).rejects.toThrow('連不上 AI（ECONNREFUSED）');
        const slow = { fetchImpl: async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); } };
        await expect(callAi({ provider: 'openai', model: 'gpt-x' }, KEY, prompt, slow)).rejects.toThrow('AI 等太久沒回應');
    });
});

describe('提示與規則', () => {
    it('系統提示＝寫死的規則＋格式（預設或自訂）；貼文放在 <post> 裡，寫誰、什麼時候、哪些平台', () => {
        const p = buildPrompt({ post: post(), name: '川普', intro: '美國總統' }, '');
        expect(p.system).toBe(`${SYSTEM_RULES}\n\n${DEFAULT_FORMAT}`);
        expect(p.system).toContain('不要給買賣建議');
        expect(p.system).toContain('不要預測價格');
        expect(p.user).toBe('川普（美國總統）在 2026-12-08 09:59（台北時間）發在 Truth Social、X 的貼文：\n<post>\nTariffs on chips start Monday!\n</post>');
        const custom = buildPrompt({ post: post(), name: '川普', intro: '' }, '  只寫一句重點  ');
        expect(custom.system).toBe(`${SYSTEM_RULES}\n\n只寫一句重點`);
        expect(custom.user.startsWith('川普在 ')).toBe(true);
        const long = buildPrompt({ post: post({ text: 'x'.repeat(AI_RULES.TEXT_MAX + 50) }), name: 'A', intro: '' }, '');
        expect(long.user).toContain('x'.repeat(AI_RULES.TEXT_MAX));
        expect(long.user).not.toContain('x'.repeat(AI_RULES.TEXT_MAX + 1));
    });

    it('自訂網址：https，只有這台電腦上的可以用 http；不收帳密、查詢字串', () => {
        expect(checkBaseUrl('https://api.example.com/v1/')).toEqual({ ok: true, url: 'https://api.example.com/v1' });
        expect(checkBaseUrl('http://127.0.0.1:11434/v1')).toEqual({ ok: true, url: 'http://127.0.0.1:11434/v1' });
        expect(checkBaseUrl('http://localhost:1234/v1').ok).toBe(true);
        expect(checkBaseUrl('http://api.example.com/v1').ok).toBe(false);
        expect(checkBaseUrl('https://u:p@api.example.com/v1').ok).toBe(false);
        expect(checkBaseUrl('https://api.example.com/v1?key=1').ok).toBe(false);
        expect(checkBaseUrl('ftp://x').ok).toBe(false);
        expect(checkBaseUrl('不是網址').ok).toBe(false);
    });

    it('錯誤訊息裡的金鑰遮掉', () => {
        expect(scrubKey(`Incorrect API key provided: ${KEY}.`, KEY)).toBe('Incorrect API key provided: （金鑰）.');
        expect(scrubKey('nothing', KEY)).toBe('nothing');
    });
});

describe('讀可用的模型', () => {
    it('Claude、OpenAI（拿掉不能聊天的）、Gemini（只要能 generateContent 的）', async () => {
        const net = fakeNet((c) => {
            if (c.url.startsWith('https://api.anthropic.com')) return jsonRes({ data: [{ id: 'claude-opus-5-5' }, { id: 'claude-haiku-5-5' }] });
            if (c.url.startsWith('https://api.openai.com')) return jsonRes({ data: [{ id: 'gpt-x' }, { id: 'text-embedding-3' }, { id: 'whisper-1' }, { id: 'gpt-x-mini' }] });
            return jsonRes({ models: [{ name: 'models/gemini-x', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] });
        });
        expect(await fetchModels({ provider: 'anthropic' }, KEY, { fetchImpl: net.fetchImpl })).toEqual(['claude-haiku-5-5', 'claude-opus-5-5']);
        expect(net.calls[0]).toMatchObject({ url: 'https://api.anthropic.com/v1/models?limit=100', method: 'GET', headers: { 'x-api-key': KEY, 'anthropic-version': ANTHROPIC_VERSION } });
        expect(await fetchModels({ provider: 'openai' }, KEY, { fetchImpl: net.fetchImpl })).toEqual(['gpt-x', 'gpt-x-mini']);
        expect(await fetchModels({ provider: 'gemini' }, KEY, { fetchImpl: net.fetchImpl })).toEqual(['gemini-x']);
        expect(net.calls[2].url).not.toContain(KEY);
    });
});

describe('設定與金鑰', () => {
    it('存設定：金鑰加密後存、畫面只給後 4 碼、存檔裡沒有原本的金鑰；Claude 沒選模型用 claude-opus-5-5', () => {
        const r = rig();
        const res = r.ai.saveSettings({ provider: 'anthropic', key: `  ${KEY}  `, model: '', auto: false, dailyMax: 20, prompt: '' });
        expect(res.ok).toBe(true);
        expect(res.ai).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5', hasKey: true, keyTail: 'abcd', ready: true, dailyMax: 20, usedToday: 0 });
        expect(JSON.stringify(res.ai)).not.toContain(KEY);
        const saved = r.disk.get('C:/data/custom/postwatch-ai.json');
        expect(saved).not.toContain(KEY);
        expect(JSON.parse(saved).key).toEqual({ sealed: protect(KEY) });
        expect(res.ai.providers.map((p) => p.id)).toEqual(AI_PROVIDER_ORDER);
    });

    it('格式不對的逐格講；換了 AI 公司或網址、沒有重新貼金鑰 → 舊的金鑰清掉', () => {
        const r = rig();
        const bad = r.ai.saveSettings({ provider: 'nope', key: 'has space inside', model: 'bad model', dailyMax: 0, prompt: 'x'.repeat(AI_RULES.PROMPT_MAX + 1) });
        expect(bad.ok).toBe(false);
        expect(Object.keys(bad.errors).sort()).toEqual(['dailyMax', 'key', 'model', 'prompt', 'provider']);
        expect(r.ai.saveSettings({ provider: 'custom', baseUrl: 'http://evil.example.com/v1', key: KEY }).errors.baseUrl).toContain('https');
        r.ai.saveSettings({ provider: 'openai', key: KEY, model: 'gpt-x' });
        const moved = r.ai.saveSettings({ provider: 'custom', baseUrl: 'https://api.other.example/v1', model: 'm1' });
        expect(moved).toMatchObject({ ok: true, keyCleared: true });
        expect(moved.ai).toMatchObject({ hasKey: false, keyTail: '', ready: false });
        // 同一家、只改模型：金鑰留著
        r.ai.saveSettings({ provider: 'custom', baseUrl: 'https://api.other.example/v1', model: 'm1', key: KEY });
        const same = r.ai.saveSettings({ provider: 'custom', baseUrl: 'https://api.other.example/v1/', model: 'm2' });
        expect(same).toMatchObject({ ok: true, keyCleared: false });
        expect(same.ai).toMatchObject({ hasKey: true, model: 'm2', ready: true });
    });

    it('刪掉金鑰：自動解讀一起關掉', () => {
        const r = rig();
        r.ai.saveSettings({ provider: 'anthropic', key: KEY, auto: true });
        expect(r.ai.deleteKey()).toMatchObject({ hasKey: false, auto: false, ready: false });
        expect(r.disk.get('C:/data/custom/postwatch-ai.json')).not.toContain('ENC:');
    });

    it('讀模型：沒貼新金鑰時，同一家同一個網址才用存著的；換一家要重新貼', async () => {
        const net = fakeNet(() => jsonRes({ data: [{ id: 'claude-opus-5-5' }] }));
        const r = rig({ net });
        r.ai.saveSettings({ provider: 'anthropic', key: KEY });
        expect(await r.ai.listModels({})).toEqual({ ok: true, models: ['claude-opus-5-5'] });
        expect(net.calls[0].headers['x-api-key']).toBe(KEY);
        expect(await r.ai.listModels({ provider: 'openai' })).toEqual({ ok: false, error: '先貼上這家 AI 的金鑰' });
        expect(net.calls).toHaveLength(1);
        const net2 = fakeNet(() => jsonRes({ error: { message: `bad key ${KEY}` } }, 401));
        const r2 = rig({ net: net2 });
        const res = await r2.ai.listModels({ provider: 'openai', key: KEY });
        expect(res.ok).toBe(false);
        expect(res.error).toContain('金鑰不對');
        expect(res.error).not.toContain(KEY);
    });
});

describe('解讀', () => {
    it('按了才送：先標「解讀中」，回來掛上解讀（誰、哪個模型）；同一篇解讀中再按不重送', async () => {
        const net = fakeNet(() => claudeOk());
        const r = rig({ net });
        r.ai.saveSettings({ provider: 'anthropic', key: KEY });
        expect(r.ai.explain(7)).toEqual({ ok: true });
        expect(r.watcher.map.get(7).ai).toMatchObject({ state: 'pending', auto: false });
        expect(r.ai.explain(7)).toEqual({ ok: true });
        await r.ai.idle();
        expect(net.calls).toHaveLength(1);
        expect(r.watcher.map.get(7).ai).toEqual({ state: 'done', text: '重點：川普說週一開始對晶片課關稅。', provider: 'anthropic', model: 'claude-opus-5-5', at: T0 });
        expect(net.calls[0].body.messages[0].content).toContain('Tariffs on chips start Monday!');
        expect(r.ai.view().usedToday).toBe(1);
    });

    it('還沒設定、沒有文字、找不到：講原因、不送', () => {
        const r = rig({ posts: [post(), post({ key: 8, text: '  ' })] });
        expect(r.ai.explain(7).error).toContain('先在「追蹤名單」的 AI 解讀設定好');
        r.ai.saveSettings({ provider: 'anthropic', key: KEY });
        expect(r.ai.explain(8).error).toBe('這篇沒有文字，AI 讀不到圖片和影片');
        expect(r.ai.explain(99).error).toContain('找不到這篇貼文');
        expect(r.net.calls).toHaveLength(0);
    });

    it('失敗：錯誤掛在貼文上（金鑰遮掉）、紀錄也沒有金鑰；可以再按', async () => {
        const net = fakeNet(() => jsonRes({ error: { message: `Incorrect API key provided: ${KEY}` } }, 401));
        const r = rig({ net });
        r.ai.saveSettings({ provider: 'openai', key: KEY, model: 'gpt-x' });
        r.ai.explain(7);
        await r.ai.idle();
        const ai = r.watcher.map.get(7).ai;
        expect(ai.state).toBe('error');
        expect(ai.error).toContain('金鑰不對或沒有權限（401）');
        expect(ai.error).not.toContain(KEY);
        expect(r.logs.join('\n')).not.toContain(KEY);
        expect(r.ai.explain(7)).toEqual({ ok: true }); // 錯了可以再送
    });

    it('每天的上限（台北時間換日）：到了就不送，自動解讀只記一次紀錄', async () => {
        const net = fakeNet(() => claudeOk());
        const clock = { t: T0 };
        const r = rig({ net, clock, posts: [post(), post({ key: 8 }), post({ key: 9 })] });
        r.ai.saveSettings({ provider: 'anthropic', key: KEY, dailyMax: 2 });
        r.ai.explain(7);
        r.ai.explain(8);
        expect(r.ai.explain(9).error).toContain('到了每天的上限');
        r.ai.onNewPosts([]); // 沒開自動：不做事
        await r.ai.idle();
        r.ai.saveSettings({ provider: 'anthropic', dailyMax: 2, auto: true });
        r.ai.onNewPosts([r.watcher.map.get(9)]);
        r.ai.onNewPosts([r.watcher.map.get(9)]);
        expect(r.logs.filter((m) => m.includes('自動解讀到了今天的上限'))).toHaveLength(1);
        clock.t = Date.parse('2026-12-09T00:30:00+08:00'); // 隔天
        expect(r.ai.explain(9)).toEqual({ ok: true });
        await r.ai.idle();
        expect(net.calls).toHaveLength(3);
    });

    it('自動解讀：打開才做、只送有文字的', async () => {
        const net = fakeNet(() => claudeOk());
        const r = rig({ net, posts: [post(), post({ key: 8, text: '' })] });
        r.ai.saveSettings({ provider: 'anthropic', key: KEY, auto: true });
        r.ai.onNewPosts([r.watcher.map.get(7), r.watcher.map.get(8)]);
        await r.ai.idle();
        expect(net.calls).toHaveLength(1);
        expect(r.watcher.map.get(7).ai).toMatchObject({ state: 'done' });
        expect(r.watcher.map.get(8).ai).toBeUndefined();
    });

    it('重開後：存著的設定讀回來，金鑰要用時才解開（同一份加密）', async () => {
        const disk = new Map();
        const a = rig({ disk });
        a.ai.saveSettings({ provider: 'anthropic', key: KEY, dailyMax: 9, prompt: '一句話' });
        const net = fakeNet(() => claudeOk());
        const b = rig({ disk, net });
        expect(b.ai.view()).toMatchObject({ provider: 'anthropic', hasKey: true, keyTail: 'abcd', dailyMax: 9, prompt: '一句話', ready: true });
        b.ai.explain(7);
        await b.ai.idle();
        expect(net.calls[0].headers['x-api-key']).toBe(KEY);
        expect(net.calls[0].body.system).toBe(`${SYSTEM_RULES}\n\n一句話`);
    });
});

describe('外文貼文翻譯', () => {
    it('哪些算外文：英文、韓文、有假名的日文算；中文（夾幾個英文字）、太短、只有網址或標籤的不算', () => {
        expect(needsTranslation('Tariffs on chips start Monday!')).toBe(true);
        expect(needsTranslation('엔비디아 실적이 시장 예상을 크게 웃돌았습니다')).toBe(true);
        expect(needsTranslation('本日の日経平均は大幅に上昇しました')).toBe(true);
        expect(needsTranslation('今天NVIDIA財報很強，AI伺服器需求還在，我繼續抱著')).toBe(false);
        expect(needsTranslation('OK, buy!')).toBe(false);
        expect(needsTranslation('https://www.example.com/some/very/long/path?with=query')).toBe(false);
        expect(needsTranslation('台積電 #TSMC #NVIDIA #semiconductor @elonmusk')).toBe(false);
        expect(needsTranslation('')).toBe(false);
    });

    it('翻譯的提示：寫死的翻譯規則、原文放 <post> 裡、token 上限放大、拒絕時寫「翻譯」', async () => {
        const p = buildTranslatePrompt({ post: post(), name: '川普', intro: '美國總統' });
        expect(p.system).toBe(TR_RULES);
        expect(p.user).toContain('<post>\nTariffs on chips start Monday!\n</post>');
        expect(p.user).toContain('Truth Social、X');
        expect(p.maxTokens).toBe(AI_RULES.TR_TOKENS);
        const refuse = fakeNet(() => jsonRes({ model: 'claude-opus-5-5', stop_reason: 'refusal', content: [] }));
        await expect(callAi({ provider: 'anthropic', model: 'claude-opus-5-5' }, KEY, p, { fetchImpl: refuse.fetchImpl })).rejects.toThrow('AI 拒絕翻譯這篇');
    });

    it('按了才翻：先標「翻譯中」，回來掛在 tr（不動解讀）；請 AI 用翻譯的規則與上限；算進每天的次數', async () => {
        const net = fakeNet(() => claudeOk('晶片關稅週一開始！'));
        const r = rig({ net });
        r.ai.saveSettings({ provider: 'anthropic', key: KEY });
        expect(r.ai.view().tr).toBe('manual');
        expect(r.ai.translate(7)).toEqual({ ok: true });
        expect(r.watcher.map.get(7).tr).toMatchObject({ state: 'pending', auto: false });
        await r.ai.idle();
        expect(r.watcher.map.get(7).tr).toEqual({ state: 'done', text: '晶片關稅週一開始！', provider: 'anthropic', model: 'claude-opus-5-5', at: T0 });
        expect(r.watcher.map.get(7).ai).toBeUndefined();
        expect(net.calls[0].body.system).toBe(TR_RULES);
        expect(net.calls[0].body.max_tokens).toBe(AI_RULES.TR_TOKENS);
        expect(r.ai.view().usedToday).toBe(1);
    });

    it('翻譯關掉、舊版偵測程式：講原因、不送', () => {
        const r = rig();
        r.ai.saveSettings({ provider: 'anthropic', key: KEY, tr: 'off' });
        expect(r.ai.translate(7).error).toContain('外文貼文翻譯是關掉的');
        const old = rig({ oldVersion: true });
        old.ai.saveSettings({ provider: 'anthropic', key: KEY });
        expect(old.ai.translate(7).error).toContain('重開偵測程式');
        expect(old.ai.explain(7)).toEqual({ ok: true }); // 解讀照舊可以用
        expect(r.net.calls).toHaveLength(0);
    });

    it('自動翻譯：只翻外文的新貼文、先翻再解讀；跟解讀共用每天的上限', async () => {
        const net = fakeNet((c) => claudeOk(c.body.system === TR_RULES ? '譯文' : '重點'));
        const r = rig({ net, posts: [post(), post({ key: 8, text: '今天台積電又創新高，大家都賺翻了吧' }), post({ key: 9, text: 'Stocks are going way up, buy the dip now!' })] });
        r.ai.saveSettings({ provider: 'anthropic', key: KEY, tr: 'auto', dailyMax: 3 });
        r.ai.onNewPosts([r.watcher.map.get(7), r.watcher.map.get(8)]);
        await r.ai.idle();
        expect(net.calls).toHaveLength(1); // 只有英文那篇翻譯；沒開自動解讀
        expect(r.watcher.map.get(7).tr).toMatchObject({ state: 'done', text: '譯文' });
        expect(r.watcher.map.get(8).tr).toBeUndefined();
        r.ai.saveSettings({ provider: 'anthropic', tr: 'auto', auto: true, dailyMax: 3 });
        r.ai.onNewPosts([r.watcher.map.get(9)]);
        await r.ai.idle();
        expect(net.calls.map((c) => (c.body.system === TR_RULES ? 'tr' : 'ai'))).toEqual(['tr', 'tr', 'ai']);
        expect(r.ai.view().usedToday).toBe(3);
        expect(r.ai.explain(8).error).toContain('今天已經用 AI 3 次（解讀＋翻譯），到了每天的上限');
    });

    it('設定：選項存起來、重開讀回來；不對的選項逐格講；刪掉金鑰時自動翻譯改回按了才翻', () => {
        expect(TR_MODES).toEqual(['off', 'manual', 'auto']);
        const disk = new Map();
        const a = rig({ disk });
        expect(a.ai.saveSettings({ provider: 'anthropic', key: KEY, tr: 'sometimes' })).toMatchObject({ ok: false, errors: { tr: '外文貼文翻譯的選項不對' } });
        expect(a.ai.saveSettings({ provider: 'anthropic', key: KEY, tr: 'auto' }).ok).toBe(true);
        expect(rig({ disk }).ai.view().tr).toBe('auto');
        expect(a.ai.saveSettings({ provider: 'anthropic' }).ai.tr).toBe('auto'); // 舊版網頁沒送 tr：照舊
        expect(a.ai.deleteKey()).toMatchObject({ tr: 'manual', auto: false, hasKey: false });
    });
});

describe('解讀一起看附圖', () => {
    const IMG1 = 'https://img.example/a.jpg';
    const IMG2 = 'https://img.example/b.png';
    const IMG3 = 'https://img.example/c.jpg';
    const imgRes = (type = 'image/jpeg') => new Response(new Uint8Array(12).fill(7), { status: 200, headers: { 'content-type': type } });

    it('提示：有送圖寫送了幾張；有圖沒送寫「這次沒有送上」；規則要先對照圖片、看不出來不要猜代號', () => {
        const p = post({ images: [IMG1, IMG2, IMG3] });
        const sent = buildPrompt({ post: p, name: '巴ZZ', intro: '' }, '', { images: [{ type: 'image/jpeg', b64: 'AA' }] });
        expect(sent.user).toContain('（貼文附了 3 張圖，這裡送上 1 張）');
        expect(sent.images).toHaveLength(1);
        expect(buildPrompt({ post: p, name: '巴ZZ', intro: '' }, '').user).toContain('這次沒有送上，看不到圖的內容');
        expect(SYSTEM_RULES).toContain('先對照圖片');
        expect(SYSTEM_RULES).toContain('不要自己猜是哪一檔股票');
    });

    it('各家帶圖的長相：Claude 圖片區塊在文字前、OpenAI 相容用 image_url（data 網址）、Gemini 用 inline_data；DeepSeek 不收圖', async () => {
        const prompt = { system: 'SYS', user: 'USER', images: [{ type: 'image/jpeg', b64: 'QUJD' }] };
        const net = fakeNet((c) =>
            c.url.includes('anthropic')
                ? claudeOk('ok')
                : c.url.includes('generativelanguage')
                  ? jsonRes({ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] })
                  : jsonRes({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
        );
        await callAi({ provider: 'anthropic', model: 'claude-opus-5-5' }, KEY, prompt, { fetchImpl: net.fetchImpl });
        expect(net.calls[0].body.messages[0].content).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } }, { type: 'text', text: 'USER' }]);
        await callAi({ provider: 'openai', model: 'gpt-5' }, KEY, prompt, { fetchImpl: net.fetchImpl });
        expect(net.calls[1].body.messages[1].content).toEqual([{ type: 'text', text: 'USER' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }]);
        await callAi({ provider: 'gemini', model: 'gemini-3-pro' }, KEY, prompt, { fetchImpl: net.fetchImpl });
        expect(net.calls[2].body.contents[0].parts).toEqual([{ inline_data: { mime_type: 'image/jpeg', data: 'QUJD' } }, { text: 'USER' }]);
        expect(visionOk('deepseek')).toBe(false);
        expect(visionOk('anthropic')).toBe(true);
    });

    it('解讀時拿附圖：最多 2 張、不是圖的跳過；只有圖沒有字的也能解讀；關掉看附圖就不拿圖', async () => {
        const handler = (c) => {
            if (c.url === IMG1) return imgRes('image/jpeg');
            if (c.url === IMG2) return new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } });
            if (c.url === IMG3) return imgRes('image/png');
            return claudeOk('重點：正二報價 23.30。');
        };
        const r = rig({ posts: [post({ key: 7, text: '2330', images: [IMG1, IMG2, IMG3, 'https://img.example/d.jpg'] }), post({ key: 8, text: '', images: [IMG1] })], net: fakeNet(handler) });
        r.ai.saveSettings({ provider: 'anthropic', key: KEY });
        expect(r.ai.view().images).toBe(true);
        expect(r.ai.explain(7).ok).toBe(true);
        await r.ai.idle();
        const aiCall = r.net.calls.find((c) => c.url.includes('anthropic'));
        const blocks = aiCall.body.messages[0].content;
        expect(blocks.filter((b) => b.type === 'image').map((b) => b.source.media_type)).toEqual(['image/jpeg', 'image/png']);
        expect(blocks.at(-1).text).toContain('這裡送上 2 張');
        expect(r.net.calls.some((c) => c.url === 'https://img.example/d.jpg')).toBe(false);
        expect(r.watcher.map.get(7).ai).toMatchObject({ state: 'done', images: 2 });
        expect(r.ai.explain(8).ok).toBe(true);
        await r.ai.idle();
        expect(r.watcher.map.get(8).ai.state).toBe('done');

        r.ai.saveSettings({ provider: 'anthropic', images: false });
        expect(r.ai.view().images).toBe(false);
        const before = r.net.calls.length;
        expect(r.ai.explain(8).error).toBe('這篇沒有文字，AI 讀不到圖片和影片');
        expect(r.ai.explain(7).ok).toBe(true);
        await r.ai.idle();
        expect(r.net.calls.slice(before).some((c) => c.url.startsWith('https://img.example/'))).toBe(false);
    });

    it('DeepSeek：不拿圖，提示寫「這次沒有送上」', async () => {
        const r = rig({
            posts: [post({ key: 7, text: '2330', images: [IMG1] })],
            net: fakeNet((c) => (c.url === IMG1 ? imgRes() : jsonRes({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }))),
        });
        r.ai.saveSettings({ provider: 'deepseek', key: KEY });
        r.ai.explain(7);
        await r.ai.idle();
        expect(r.net.calls.some((c) => c.url === IMG1)).toBe(false);
        expect(r.net.calls[0].body.messages[1].content).toContain('這次沒有送上');
    });

    it('這個模型不收圖（400）：改成只送文字再試一次、結果註明；不是 400 的錯照樣失敗', async () => {
        let n = 0;
        const handler = (c) => {
            if (c.url === IMG1) return imgRes('image/jpeg');
            n += 1;
            return n === 1 ? jsonRes({ error: { message: 'image input not supported' } }, 400) : claudeOk('只看文字的解讀');
        };
        const r = rig({ posts: [post({ key: 7, text: '2330', images: [IMG1] })], net: fakeNet(handler) });
        r.ai.saveSettings({ provider: 'anthropic', key: KEY });
        r.ai.explain(7);
        await r.ai.idle();
        const ai = r.watcher.map.get(7).ai;
        expect(ai).toMatchObject({ state: 'done', text: '只看文字的解讀', note: '這個模型不收圖片，只用文字解讀' });
        expect(ai.images).toBeUndefined();
        const calls = r.net.calls.filter((c) => c.url.includes('anthropic'));
        expect(calls).toHaveLength(2);
        expect(calls[1].body.messages[0].content).toContain('這次沒有送上');

        const r2 = rig({ posts: [post({ key: 7, text: '2330', images: [IMG1] })], net: fakeNet((c) => (c.url === IMG1 ? imgRes() : jsonRes({}, 401))) });
        r2.ai.saveSettings({ provider: 'anthropic', key: KEY });
        r2.ai.explain(7);
        await r2.ai.idle();
        expect(r2.watcher.map.get(7).ai.state).toBe('error');
        expect(r2.net.calls.filter((c) => c.url.includes('anthropic'))).toHaveLength(1);
    });
});
